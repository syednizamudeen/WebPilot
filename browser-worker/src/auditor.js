// One audit, end to end. Everything that touches the network goes through either the
// per-audit egress proxy (browsers), safeFetch (robots.txt, sitemap, link checks) or the
// TLS check in site-checks.js; all use the same validation in url-safety.js.
import { checkUrl, parseAndCheckUrl, UrlRefusedError } from './url-safety.js';
import { startEgressProxy, DEFAULT_PROXY_LIMITS } from './proxy.js';
import { launchBrowser, newSafeContext } from './browser.js';
import { runLighthouse, lighthouseScores, lighthouseFindings } from './lighthouse.js';
import { loadRobots } from './robots.js';
import { safeFetch } from './safe-fetch.js';
import { userAgents, USER_AGENT_FETCH } from './user-agent.js';
import { collectSiteData, collectTextSizes, networkFacts, siteFacts, siteFindings, SMALL_TEXT } from './site-checks.js';
import { selectPages, checkPages, mergeSiteFacts, pagesFindings } from './pages.js';
import { collectPageData, pageFindings, transportFindings, linkFindings, clean } from './checks.js';

export class AuditTimeoutError extends Error {
  constructor(ms) {
    super(`Audit exceeded the ${Math.round(ms / 1000)} s time limit`);
    this.name = 'AuditTimeoutError';
  }
}
export class SiteUnreachableError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SiteUnreachableError';
  }
}

export const DEFAULT_LIMITS = Object.freeze({
  totalTimeoutMs: Number(process.env.AUDIT_TIMEOUT_MS) || 150000,
  navigationTimeoutMs: 30000,
  lighthouseTimeoutMs: 75000,
  maxRequestsPerPage: 300,
  maxLinksToCheck: 10,
  maxExtraPages: 4, // besides the home page
  extraPagesTimeoutMs: 40000, // all of them together
});

const DESKTOP = { width: 1366, height: 768 };
const MOBILE = { width: 390, height: 844 };
const RESTRICTED_STATUSES = new Set([401, 403, 407, 429]);

/** Run `fn` with a hard wall-clock limit; on timeout, run every registered kill function. */
async function withDeadline(ms, fn) {
  const killers = new Set();
  let expired = false;
  // Anything started after the deadline (e.g. Lighthouse's Chrome) is killed at once.
  const register = (k) => (expired ? Promise.resolve().then(k).catch(() => {}) : killers.add(k));
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      expired = true;
      for (const k of killers) Promise.resolve().then(k).catch(() => {});
      reject(new AuditTimeoutError(ms));
    }, ms);
  });
  try {
    return await Promise.race([fn(register), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function sameSite(a, b) {
  const strip = (h) => h.replace(/^www\./, '');
  return strip(a.hostname) === strip(b.hostname);
}

async function loadPage(context, url, navigationTimeoutMs, idleMs = 5000) {
  const page = await context.newPage();
  const requested = [];
  page.on('request', (r) => {
    if (requested.length < 2000) requested.push(r.url());
  });
  const started = Date.now();
  const response = await page.goto(url, { waitUntil: 'load', timeout: navigationTimeoutMs });
  const loadMs = Date.now() - started;
  await page.waitForLoadState('networkidle', { timeout: idleMs }).catch(() => {});
  return { page, response, requested, loadMs };
}

const readOverflow = (page) => page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, viewportWidth: window.innerWidth }));
const isTooWide = (o) => o.scrollWidth > o.viewportWidth + 5;

/** Load one extra page as a phone, in its own throw-away context. */
async function openExtraPage(browser, url, { userAgent, maxRequests, timeoutMs }) {
  const { context } = await newSafeContext(browser, { viewport: MOBILE, userAgent, isMobile: true, maxRequests });
  try {
    const { page, response, requested } = await loadPage(context, url, timeoutMs, 2000);
    const finalUrl = page.url();
    const data = await page.evaluate(collectPageData);
    const overflow = await readOverflow(page);
    if (isTooWide(overflow)) data.mobileHorizontalOverflow = overflow;
    return {
      finalUrl,
      status: response?.status() ?? null,
      data,
      siteData: await page.evaluate(collectSiteData),
      textSizes: await page.evaluate(collectTextSizes, SMALL_TEXT),
      mixed: finalUrl.startsWith('https:') && requested.some((u) => u.startsWith('http:') && u !== url),
    };
  } finally {
    await context.close().catch(() => {});
  }
}

async function checkLinks(links, base, robots, limit) {
  const seen = new Set();
  const sample = [];
  for (const href of links) {
    let u;
    try {
      u = new URL(href);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(u.protocol) || !sameSite(u, base)) continue;
    u.hash = '';
    const key = u.toString();
    if (seen.has(key) || key === base.toString()) continue;
    seen.add(key);
    if (!robots.isAllowed(key)) continue;
    try {
      parseAndCheckUrl(key);
    } catch {
      continue;
    }
    sample.push(key);
    if (sample.length >= limit) break;
  }

  const results = [];
  const check = async (url) => {
    const opts = { timeoutMs: 8000, maxBytes: 64 * 1024, headers: { 'user-agent': USER_AGENT_FETCH } };
    try {
      let res = await safeFetch(url, { ...opts, method: 'HEAD' });
      if ([403, 405, 501].includes(res.status)) res = await safeFetch(url, { ...opts, method: 'GET' });
      const restricted = RESTRICTED_STATUSES.has(res.status);
      results.push({ url, status: res.status, broken: res.status >= 400 && !restricted });
    } catch (err) {
      results.push({ url, error: clean(err.message, 120), broken: !(err instanceof UrlRefusedError) });
    }
  };
  // Small, polite concurrency.
  for (let i = 0; i < sample.length; i += 3) await Promise.all(sample.slice(i, i + 3).map(check));
  return results;
}

/**
 * Audit a URL. Returns the contract payload:
 * { finalUrl, technical, findings, scores, lighthouseReport, screenshots: {desktop, mobile} }
 * Throws UrlRefusedError (→ 422), SiteUnreachableError (→ 502), AuditTimeoutError (→ 504).
 */
export async function runAudit(rawUrl, { limits = DEFAULT_LIMITS, logger } = {}) {
  const lim = { ...DEFAULT_LIMITS, ...limits };
  // 1. Static + DNS validation of the requested URL.
  const { url } = await checkUrl(rawUrl);

  return withDeadline(lim.totalTimeoutMs, async (register) => {
    const startedAt = new Date();

    // 2. robots.txt
    let robots;
    try {
      robots = await loadRobots(url);
    } catch (err) {
      if (err instanceof UrlRefusedError) throw err;
      throw new SiteUnreachableError(`Could not reach ${url.host}: ${clean(err.message, 120)}`);
    }
    if (!robots.isAllowed(url.toString())) {
      throw new UrlRefusedError(
        robots.status >= 500
          ? `robots.txt for ${url.host} returned HTTP ${robots.status}; auditing is refused until it is available`
          : `robots.txt for ${url.host} disallows this URL for automated agents`,
      );
    }

    // 3. Per-audit egress proxy + fresh browser.
    const proxy = await startEgressProxy({ logger });
    register(() => proxy.close());
    let browser;
    try {
      browser = await launchBrowser(proxy.url);
      register(() => browser.close());
      const ua = userAgents(browser.version());

      // 4. Desktop load: checks + screenshot.
      const desktop = await newSafeContext(browser, { viewport: DESKTOP, userAgent: ua.desktop, maxRequests: lim.maxRequestsPerPage });
      let loaded;
      try {
        loaded = await loadPage(desktop.context, url.toString(), lim.navigationTimeoutMs);
      } catch (err) {
        const blocked = proxy.stats.blocked[0];
        if (blocked) throw new UrlRefusedError(`Navigation reached a disallowed destination (${blocked.reason})`);
        throw new SiteUnreachableError(`Could not load ${url.host}: ${clean(err.message.split('\n')[0], 160)}`);
      }
      const { page, response, requested, loadMs } = loaded;
      const httpStatus = response?.status() ?? null;
      if (response?.headers()['x-webpilot-egress'] === 'blocked') {
        const reason = proxy.stats.blocked.at(-1)?.reason ?? 'egress policy';
        throw new UrlRefusedError(`The site redirected to a disallowed destination (${reason})`);
      }
      if (RESTRICTED_STATUSES.has(httpStatus)) {
        throw new UrlRefusedError(`Site responded with HTTP ${httpStatus} (access restricted); WebPilot does not bypass access controls`);
      }
      const finalUrl = page.url();
      const final = new URL(finalUrl);
      let finalRobots = robots;
      if (final.origin !== url.origin) {
        parseAndCheckUrl(finalUrl);
        finalRobots = await loadRobots(final).catch(() => ({ status: null, isAllowed: () => false }));
        if (!finalRobots.isAllowed(finalUrl)) {
          throw new UrlRefusedError(`robots.txt for ${final.host} disallows the redirected URL`);
        }
      }
      const redirectChain = [];
      for (let r = response?.request().redirectedFrom(); r && redirectChain.length < 10; r = r.redirectedFrom()) {
        redirectChain.unshift(r.url());
      }
      const data = await page.evaluate(collectPageData);
      const siteData = await page.evaluate(collectSiteData);
      const cookies = await desktop.context.cookies();
      const responseHeaders = response?.headers() ?? {};
      const desktopShot = await page.screenshot({ type: 'png', fullPage: false, timeout: 15000 });
      const mixedContent = final.protocol === 'https:' ? requested.filter((u) => u.startsWith('http:')) : [];
      await desktop.context.close();

      // 5. Mobile load: screenshot + horizontal overflow check.
      const mobile = await newSafeContext(browser, { viewport: MOBILE, userAgent: ua.mobile, isMobile: true, maxRequests: lim.maxRequestsPerPage });
      let mobileShot = null;
      let textSizes = null;
      try {
        const m = await loadPage(mobile.context, finalUrl, lim.navigationTimeoutMs);
        const overflow = await readOverflow(m.page);
        textSizes = await m.page.evaluate(collectTextSizes, SMALL_TEXT);
        if (isTooWide(overflow)) data.mobileHorizontalOverflow = overflow;
        mobileShot = await m.page.screenshot({ type: 'png', fullPage: false, timeout: 15000 });
      } catch (err) {
        logger?.warn?.({ err: err.message }, 'mobile load failed');
      }
      await mobile.context.close();

      // 6. A few other important pages, a small sample of same-site links, plus certificate,
      //    email DNS and sitemap checks. The pages never use time or data Lighthouse needs.
      const pagesDeadline = Math.min(
        Date.now() + lim.extraPagesTimeoutMs,
        startedAt.getTime() + lim.totalTimeoutMs - lim.lighthouseTimeoutMs - 10000,
      );
      const proxyBusy = () => proxy.stats.totalBytes > DEFAULT_PROXY_LIMITS.maxTotalBytes / 2 || proxy.stats.requests > DEFAULT_PROXY_LIMITS.maxRequests / 2;
      const [pages, linkResults, network] = await Promise.all([
        checkPages(selectPages(siteData.pageLinks, finalUrl, finalRobots, lim.maxExtraPages), {
          open: (u, timeoutMs) => openExtraPage(browser, u, { userAgent: ua.mobile, maxRequests: lim.maxRequestsPerPage, timeoutMs }),
          robots: finalRobots,
          homeUrl: finalUrl,
          homeTitle: data.title,
          timeLeft: () => (proxyBusy() ? 0 : pagesDeadline - Date.now()),
          logger,
        }),
        checkLinks(data.links ?? [], final, finalRobots, lim.maxLinksToCheck),
        networkFacts(finalUrl, finalRobots),
      ]);
      await browser.close();
      browser = null;
      const site = mergeSiteFacts(siteFacts({ finalUrl, headers: responseHeaders, cookies, data: siteData, textSizes, robots: finalRobots, network }), pages);

      // 7. Lighthouse (mobile form factor, simulated throttling), same egress proxy.
      let lhr = null;
      let lighthouseError = null;
      try {
        lhr = await runLighthouse(finalUrl, {
          proxyUrl: proxy.url,
          timeoutMs: lim.lighthouseTimeoutMs,
          userAgent: `${ua.mobile} Chrome-Lighthouse`,
          register,
        });
      } catch (err) {
        lighthouseError = clean(err.message, 200);
        logger?.warn?.({ err: lighthouseError }, 'lighthouse failed');
      }

      const findings = [
        ...transportFindings({ requestedUrl: url.toString(), finalUrl, httpStatus, mixedContent }),
        ...pageFindings(data),
        ...linkFindings(linkResults),
        ...siteFindings(site),
        ...pagesFindings(pages),
        ...(lhr ? lighthouseFindings(lhr) : []),
      ];
      if (lighthouseError) {
        findings.push({
          category: 'performance',
          code: 'lighthouse-unavailable',
          severity: 'INFO',
          title: 'Lighthouse could not complete for this page',
          evidence: { error: lighthouseError },
          recommendation: 'Re-run the audit later; scores below are missing for this run.',
          source: 'lighthouse',
        });
      }

      const technical = {
        requestedUrl: url.toString(),
        finalUrl,
        httpStatus,
        redirectChain: redirectChain.map((u) => clean(u, 300)),
        https: final.protocol === 'https:',
        loadTimeMs: loadMs,
        title: clean(data.title, 200),
        metaDescription: clean(data.metaDescription, 400),
        viewport: clean(data.viewport, 200),
        lang: clean(data.lang, 20),
        headings: {
          h1: (data.headings ?? []).filter((h) => h.level === 1).slice(0, 5).map((h) => clean(h.text, 150)),
          counts: [1, 2, 3, 4, 5, 6].reduce((acc, l) => ({ ...acc, [`h${l}`]: (data.headings ?? []).filter((h) => h.level === l).length }), {}),
        },
        images: { total: data.imagesTotal, missingAlt: data.imagesMissingAlt },
        links: { found: (data.links ?? []).length, checked: linkResults.length, broken: linkResults.filter((r) => r.broken).length },
        mobileHorizontalOverflow: Boolean(data.mobileHorizontalOverflow),
        site,
        pages: pages.map(({ facts, ...p }) => ({ ...p, url: clean(p.url, 300) })),
        network: {
          desktopRequests: desktop.counters.requests,
          abortedRequests: desktop.counters.aborted + mobile.counters.aborted,
          proxyRequests: proxy.stats.requests,
          bytes: proxy.stats.totalBytes,
          blocked: proxy.stats.blocked.slice(0, 10),
        },
        robots: { status: robots.status, allowed: true },
        lighthouse: lhr ? { version: lhr.lighthouseVersion, formFactor: lhr.configSettings?.formFactor } : { error: lighthouseError },
        userAgent: ua.desktop,
        startedAt: startedAt.toISOString(),
        durationMs: Date.now() - startedAt.getTime(),
      };

      return {
        finalUrl,
        technical,
        findings,
        scores: lhr ? lighthouseScores(lhr) : { performance: null, accessibility: null, seo: null, bestPractices: null },
        lighthouseReport: lhr,
        screenshots: {
          desktop: desktopShot.toString('base64'),
          mobile: mobileShot ? mobileShot.toString('base64') : null,
        },
      };
    } finally {
      if (browser) await browser.close().catch(() => {});
      await proxy.close().catch(() => {});
    }
  });
}

// Security, search, phone and AI-search checks of the home page. All passive: they read
// what any visitor or DNS lookup can see. Nothing is probed, guessed or submitted.
//
// `siteFacts()` returns small, normalised facts (stored as technical.site) and
// `siteFindings()` turns the problems among them into findings. A fact is null when it
// could not be checked, so the report can say so instead of guessing.
import dns from 'node:dns';
import net from 'node:net';
import tls from 'node:tls';
import { resolveAndValidate, assertHostnameAllowed, normaliseHostname, parseAndCheckUrl } from './url-safety.js';
import { safeFetch } from './safe-fetch.js';
import { USER_AGENT_FETCH } from './user-agent.js';
import { clean } from './checks.js';

const DAY_MS = 86400000;
/** Certificates normally renew weeks ahead. Ones made to last under a month are renewed late by design. */
const CERT_WARN_DAYS = 7;
const CERT_SHORT_LIFE_DAYS = 30;
/** Same limits as Lighthouse's former "legible font sizes" audit. */
const SMALL_TEXT_PX = 12;
const SMALL_TEXT_LIMIT = 0.4;

// ---- Inside the page (Playwright evaluate): must be self-contained ----------------

export function collectSiteData() {
  const attr = (sel, name) => document.querySelector(sel)?.getAttribute(name) ?? null;
  const read = (fn) => {
    try {
      const v = fn();
      return typeof v === 'string' ? v.slice(0, 40) : null;
    } catch {
      return null;
    }
  };
  // All text in the page, as search and AI tools read it. innerText would miss a page hidden
  // behind a welcome pop-up. The separator keeps numbers in different elements apart.
  const parts = [];
  if (document.body) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n && parts.length < 20000; n = walker.nextNode()) {
      const text = n.textContent.replace(/\s+/g, ' ').trim();
      if (text && !/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(n.parentElement?.tagName)) parts.push(text);
    }
  }
  const body = parts.join(' \n ').slice(0, 200000);
  const anchors = [...document.querySelectorAll('a[href]')].slice(0, 1000);
  const headings = [...document.querySelectorAll('h1,h2,h3,h4,summary,button')].slice(0, 400)
    .map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim());
  const $ = window.jQuery;
  return {
    pageLinks: anchors.map((a) => ({
      href: a.href, text: (a.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 80), menu: Boolean(a.closest('nav,header,[role="navigation"]')),
    })),
    canonical: document.querySelector('link[rel~="canonical" i]')?.href || null,
    ogTitle: attr('meta[property="og:title" i]', 'content'),
    ogImage: attr('meta[property="og:image" i], meta[property="og:image:url" i], meta[property="og:image:secure_url" i]', 'content'),
    generator: attr('meta[name="generator" i]', 'content'),
    jsonLd: [...document.querySelectorAll('script[type="application/ld+json" i]')].slice(0, 20).map((s) => (s.textContent ?? '').slice(0, 100000)),
    microdataTypes: [...document.querySelectorAll('[itemtype]')].slice(0, 100).map((el) => el.getAttribute('itemtype')),
    microdataAddress: Boolean(document.querySelector('[itemtype] [itemprop="address"]')),
    forms: [...document.forms].slice(0, 50).map((f) => ({
      // A field named "action" would shadow f.action, so read the attribute.
      action: f.getAttribute('action') ?? '',
      password: Boolean(f.querySelector('input[type="password" i]')),
      get: (f.getAttribute('method') ?? 'get').toLowerCase() === 'get',
    })),
    libraries: {
      jquery: read(() => $.fn.jquery),
      jqueryUi: read(() => $.ui.version),
      bootstrap: read(() => window.bootstrap?.Tooltip?.VERSION ?? $.fn.tooltip.Constructor.VERSION),
      angularjs: read(() => window.angular.version.full),
    },
    contact: {
      phone: anchors.some((a) => /^tel:/i.test(a.getAttribute('href')))
        || /\+65[\s-]?\d{4}[\s-]?\d{4}\b/.test(body) || /(^|[^\d.,$-])[3689]\d{3}[\s-]?\d{4}(?!\d|[.,-]\d)/.test(body),
      address: /\bsingapore\s*\(?\d{6}\b/i.test(body) || /\bS\s?\(\d{6}\)/.test(body)
        || [...document.querySelectorAll('address')].some((el) => /\d/.test(el.textContent ?? ''))
        || anchors.some((a) => /google\.[a-z.]+\/maps|maps\.google\.|maps\.app\.goo\.gl|goo\.gl\/maps/i.test(a.href)),
      hours: /\b(mon|tue|wed|thu|fri|sat|sun|daily|everyday)[a-z]*\b[\s\S]{0,40}?\d{1,2}([:.]\d{2})?\s*(am|pm|[-–]\s*\d{1,2}[:.]\d{2})/i.test(body),
    },
    faq: headings.some((t) => /\bfaqs?\b|frequently asked/i.test(t))
      || headings.filter((t) => t.length > 10 && t.length < 200 && t.endsWith('?')).length >= 2
      || anchors.some((a) => /\bfaqs?\b|frequently asked/i.test(a.textContent ?? '') || /\/(faqs?|frequently-asked[^/]*)(\/|$|\.|\?|#)/i.test(a.href)),
  };
}

/** Share of visible characters smaller than 12px, measured on the phone page. */
export function collectTextSizes(smallPx) {
  let total = 0;
  let small = 0;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(), i = 0; n && i < 10000; n = walker.nextNode(), i += 1) {
    const length = n.textContent.trim().length;
    const el = n.parentElement;
    if (!length || !el || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(el.tagName)) continue;
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    total += length;
    if (parseFloat(getComputedStyle(el).fontSize) < smallPx) small += length;
  }
  return { total, small };
}
export const SMALL_TEXT = SMALL_TEXT_PX;
export const isSmallText = (share) => share > SMALL_TEXT_LIMIT;

// ---- Certificate and encryption -----------------------------------------------------

/** One plain TLS handshake with the validated IP. Resolves to the socket's facts, or throws. */
function handshake({ address, port, servername, timeoutMs, ...options }) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host: address, port, family: net.isIP(address), servername: net.isIP(servername) ? undefined : servername, ...options,
    });
    const timer = setTimeout(() => socket.destroy(Object.assign(new Error('TLS timeout'), { code: 'ETIMEDOUT' })), timeoutMs);
    socket.once('secureConnect', () => {
      const cert = socket.getPeerCertificate();
      const result = { from: Date.parse(cert?.valid_from), to: Date.parse(cert?.valid_to) };
      clearTimeout(timer);
      socket.end();
      resolve(result);
    });
    socket.once('error', (err) => {
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    });
  });
}

/** { certificateDaysLeft, certificateExpiring, oldEncryption }: each null when it could not be determined. */
export async function checkTls(hostname, { resolver, port = 443, address = null, timeoutMs = 6000, now = Date.now(), ca } = {}) {
  const host = normaliseHostname(hostname);
  const target = { address: address ?? (await resolveAndValidate(host, { resolver }))[0], port, servername: host, timeoutMs, ca };
  const [current, old] = await Promise.allSettled([
    handshake(target),
    // Only asks whether TLS 1.0/1.1 is still accepted, then disconnects.
    handshake({ ...target, minVersion: 'TLSv1', maxVersion: 'TLSv1.1', ciphers: 'DEFAULT@SECLEVEL=0', rejectUnauthorized: false }),
  ]);
  const { from, to } = current.value ?? {};
  const days = Number.isFinite(to) ? Math.floor((to - now) / DAY_MS) : null;
  let oldEncryption = null;
  if (old.status === 'fulfilled') oldEncryption = true;
  // A refusal only counts when the same server answered the normal handshake.
  else if (current.status === 'fulfilled' && old.reason.code !== 'ETIMEDOUT') oldEncryption = false;
  return {
    certificateDaysLeft: days,
    certificateExpiring: days === null ? null : days <= CERT_WARN_DAYS && to - from > CERT_SHORT_LIFE_DAYS * DAY_MS,
    oldEncryption,
  };
}

// ---- Email spoofing protection (public DNS records) -----------------------------------

const SECOND_LEVEL = new Set(['com', 'net', 'org', 'edu', 'gov', 'per', 'co', 'ac', 'or', 'ne']);
/** example.com.sg for shop.example.com.sg; good enough for the domains we audit. */
export function mainDomain(hostname) {
  const labels = normaliseHostname(hostname).split('.');
  const keep = labels.at(-1).length === 2 && SECOND_LEVEL.has(labels.at(-2)) ? 3 : 2;
  return labels.slice(-keep).join('.');
}

/** DNS answer, [] when the record does not exist, or null when the lookup failed. */
async function lookup(fn) {
  try {
    return await fn();
  } catch (err) {
    return ['ENODATA', 'ENOTFOUND'].includes(err?.code) ? [] : null;
  }
}

/**
 * { spf: bool|null, dmarc: 'enforced'|'monitor'|'missing'|null }, or null when the
 * domain does not receive email (then the check does not apply) or could not be checked.
 */
export async function checkEmailProtection(hostname, { dnsResolver = new dns.promises.Resolver({ timeout: 2500, tries: 2 }) } = {}) {
  const host = assertHostnameAllowed(hostname);
  if (net.isIP(host)) return null;
  const domain = mainDomain(host);
  const mx = await lookup(() => dnsResolver.resolveMx(domain));
  // A single "." record means the domain accepts no email (RFC 7505).
  if (!mx?.some((r) => r.exchange && r.exchange !== '.')) return null;
  const [txt, dmarcTxt] = await Promise.all([
    lookup(() => dnsResolver.resolveTxt(domain)),
    lookup(() => dnsResolver.resolveTxt(`_dmarc.${domain}`)),
  ]);
  const record = dmarcTxt?.map((r) => r.join('')).find((r) => /^v=DMARC1\b/i.test(r));
  const policy = /;\s*p\s*=\s*(\w+)/i.exec(record ?? '')?.[1]?.toLowerCase();
  let dmarc = null;
  if (dmarcTxt) dmarc = !record ? 'missing' : ['reject', 'quarantine'].includes(policy) ? 'enforced' : 'monitor';
  return { spf: txt ? txt.some((r) => /^v=spf1\b/i.test(r.join(''))) : null, dmarc };
}

// ---- Sitemap --------------------------------------------------------------------------

/** true/false, or null when the site could not be asked. */
export async function checkSitemap(base, robots, { fetchImpl = safeFetch } = {}) {
  const candidates = [...(robots.sitemaps ?? []).slice(0, 2), '/sitemap.xml', '/wp-sitemap.xml'];
  let answered = false;
  for (const candidate of candidates) {
    try {
      const url = parseAndCheckUrl(new URL(candidate, base).toString());
      if (url.origin === new URL(base).origin && !robots.isAllowed(url.toString())) continue;
      const res = await fetchImpl(url.toString(), { timeoutMs: 6000, maxBytes: 64 * 1024, headers: { 'user-agent': USER_AGENT_FETCH } });
      const gzip = res.body[0] === 0x1f && res.body[1] === 0x8b;
      if (res.status >= 200 && res.status < 300 && (gzip || /<(urlset|sitemapindex)\b/i.test(res.body.toString('utf8')))) return true;
      if (res.status < 500 && ![401, 403, 407, 429].includes(res.status)) answered = true;
    } catch {
      // Try the next place.
    }
  }
  return answered ? false : null;
}

// ---- Structured data --------------------------------------------------------------------

/** Schema types and whether an address is labelled, from JSON-LD blocks and microdata. */
export function readStructuredData({ jsonLd = [], microdataTypes = [], microdataAddress = false }) {
  const types = new Set();
  let address = Boolean(microdataAddress);
  let visited = 0;
  const visit = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 8 || visited > 5000) return;
    visited += 1;
    if (Array.isArray(node)) {
      node.forEach((n) => visit(n, depth + 1));
      return;
    }
    for (const t of [node['@type']].flat()) if (typeof t === 'string') types.add(clean(t.replace(/^.*[/#:]/, ''), 60));
    if (node.address && (typeof node.address === 'string' || node.address.streetAddress || node.address.postalCode)) address = true;
    for (const v of Object.values(node)) if (typeof v === 'object') visit(v, depth + 1);
  };
  for (const text of jsonLd) {
    try {
      visit(JSON.parse(text), 0);
    } catch {
      // Invalid blocks are ignored by search engines too.
    }
  }
  for (const t of microdataTypes) if (/schema\.org\//i.test(t ?? '')) types.add(clean(t.replace(/^.*\//, ''), 60));
  return { types: [...types].slice(0, 30), address };
}

// ---- Software ----------------------------------------------------------------------------

const older = (version, than) => {
  const [a, b] = [version, than].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i += 1) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  return false;
};
// Versions with publicly documented weaknesses, and the first fixed version.
const LIBRARY_RULES = {
  jquery: ['jQuery', (v) => older(v, '3.5.0')], // CVE-2020-11022, CVE-2020-11023
  jqueryUi: ['jQuery UI', (v) => older(v, '1.13.0')], // CVE-2021-41182 to 41184
  bootstrap: ['Bootstrap', (v) => older(v, '3.4.1') || (!older(v, '4.0.0') && older(v, '4.3.1'))], // CVE-2019-8331
  angularjs: ['AngularJS', (v) => older(v, '2.0.0')], // support ended January 2022
};
export function outdatedLibraries(libraries = {}) {
  return Object.entries(LIBRARY_RULES).flatMap(([key, [name, isOutdated]]) => {
    const version = /^\d+\.\d+(\.\d+)?/.exec(libraries?.[key] ?? '')?.[0];
    return version && isOutdated(version) ? [`${name} ${version}`] : [];
  });
}

/** Version numbers the site announces to everyone, e.g. "PHP/7.4.3" or "WordPress 6.1". */
export function announcedVersions({ headers = {}, generator }) {
  return [headers.server, headers['x-powered-by'], headers['x-aspnet-version'] && `ASP.NET ${headers['x-aspnet-version']}`, generator]
    .map((v) => clean(v, 80)).filter((v) => v && /\d+\.\d+/.test(v));
}

// ---- Cookies and forms ---------------------------------------------------------------------

// Known names only: marketing tools also set cookies with "session" in the name.
const LOGIN_COOKIE = /^(PHPSESSID|JSESSIONID|ASP\.NET_SessionId|connect\.sid|laravel_session|ci_session|_?session(_?id)?|sid|wordpress_(logged_in|sec)_.+|wp_woocommerce_session_.+)$/i;

/** Names (never values) of the site's own login/session cookies that lack a protection. */
export function unsafeSessionCookies(cookies, hostname) {
  const own = mainDomain(hostname);
  return cookies
    .filter((c) => mainDomain(c.domain.replace(/^\./, '')) === own)
    .filter((c) => LOGIN_COOKIE.test(c.name))
    .filter((c) => !c.secure || !c.httpOnly)
    .map((c) => clean(c.name, 60)).slice(0, 5);
}

/** Forms that would send what visitors type without protection. */
export function insecureForms(forms, pageUrl) {
  return forms.filter((f) => {
    if (f.password && f.get && f.action) return true; // the password would end up in the address bar
    try {
      return new URL(f.action || pageUrl, pageUrl).protocol === 'http:';
    } catch {
      return false;
    }
  }).length;
}

// ---- Putting it together ----------------------------------------------------------------------

const AI_SEARCH_TOOLS = Object.freeze({ ChatGPT: 'OAI-SearchBot', Perplexity: 'PerplexityBot', Claude: 'Claude-SearchBot' });

/** Everything that needs the network, in parallel. Failures become null. */
export async function networkFacts(finalUrl, robots) {
  const url = new URL(finalUrl);
  const [tlsFacts, email, sitemap] = await Promise.all([
    url.protocol === 'https:' ? checkTls(url.hostname).catch(() => null) : null,
    checkEmailProtection(url.hostname).catch(() => null),
    checkSitemap(finalUrl, robots).catch(() => null),
  ]);
  return { tls: tlsFacts, email, sitemap };
}

/**
 * @param {{finalUrl, headers, cookies, data, textSizes, robots, network}} input
 *   `data` is collectSiteData()'s result; `textSizes` is null when the phone page failed.
 */
export function siteFacts({ finalUrl, headers, cookies, data, textSizes, robots, network }) {
  const url = new URL(finalUrl);
  const structured = readStructuredData(data);
  let canonical = 'missing';
  if (data.canonical) {
    try {
      canonical = mainDomain(new URL(data.canonical).hostname) === mainDomain(url.hostname) ? 'ok' : 'elsewhere';
    } catch {
      canonical = 'missing';
    }
  }
  return {
    security: {
      certificateDaysLeft: network.tls?.certificateDaysLeft ?? null,
      certificateExpiring: network.tls?.certificateExpiring ?? null,
      oldEncryption: network.tls?.oldEncryption ?? null,
      email: network.email ?? null,
      fileTypeProtection: /nosniff/i.test(headers['x-content-type-options'] ?? ''),
      announcedVersions: announcedVersions({ headers, generator: data.generator }),
      outdatedSoftware: outdatedLibraries(data.libraries),
      unsafeCookies: unsafeSessionCookies(cookies, url.hostname),
      forms: { total: data.forms.length, insecure: insecureForms(data.forms, finalUrl) },
    },
    mobile: { smallTextShare: textSizes?.total ? Math.round((textSizes.small / textSizes.total) * 100) / 100 : null },
    search: {
      sitemap: network.sitemap ?? null,
      canonical,
      socialPreview: Boolean(data.ogTitle?.trim() && data.ogImage?.trim()),
      businessDetails: structured.address,
    },
    ai: {
      blockedTools: Object.entries(AI_SEARCH_TOOLS).filter(([, bot]) => !robots.isAllowed(finalUrl, bot)).map(([name]) => name),
      structuredTypes: structured.types,
      contact: data.contact,
      faq: Boolean(data.faq) || structured.types.includes('FAQPage'),
    },
  };
}

const f = (category, code, severity, title, evidence, recommendation) => ({ category, code, severity, title, evidence, recommendation, source: 'rule' });

export function siteFindings({ security: s, mobile, search, ai }) {
  const out = [];
  const add = (when, ...args) => { if (when) out.push(f(...args)); };
  add(s.forms.insecure > 0, 'security', 'insecure-form', 'HIGH', `${s.forms.insecure} form(s) send data without protection`, s.forms,
    'Submit every form to an https:// address, and never send passwords with GET.');
  add(s.certificateExpiring === true, 'security', 'certificate-expiring', 'HIGH',
    `TLS certificate expires in ${s.certificateDaysLeft} day(s)`, { daysLeft: s.certificateDaysLeft }, 'Renew the certificate and turn on automatic renewal.');
  add(s.outdatedSoftware.length > 0, 'security', 'outdated-software', 'MEDIUM', 'Script libraries with publicly known weaknesses',
    { libraries: s.outdatedSoftware }, 'Update the libraries. Some platforms patch old versions, so confirm before relying on this.');
  add(s.unsafeCookies.length > 0, 'security', 'unsafe-cookies', 'MEDIUM', 'Session cookies lack Secure or HttpOnly',
    { cookies: s.unsafeCookies }, 'Set Secure and HttpOnly on login and session cookies.');
  add(s.email?.dmarc === 'missing' || s.email?.spf === false, 'security', 'email-spoofing', 'MEDIUM', 'Email domain is missing SPF or DMARC', s.email,
    'Publish SPF and DMARC records. Start DMARC with p=none, check the reports, then move to quarantine or reject.');
  add(s.email?.dmarc === 'monitor' && s.email.spf !== false, 'security', 'dmarc-monitor-only', 'LOW', 'DMARC only monitors fake emails', s.email,
    'After checking the reports, move the DMARC policy to quarantine or reject.');
  add(s.oldEncryption === true, 'security', 'old-encryption', 'LOW', 'Server still accepts TLS 1.0 or 1.1', { oldEncryption: true },
    'Allow only TLS 1.2 and 1.3.');
  add(!s.fileTypeProtection, 'security', 'missing-nosniff', 'LOW', 'X-Content-Type-Options header is missing', { header: null }, 'Send "X-Content-Type-Options: nosniff".');
  add(s.announcedVersions.length > 0, 'security', 'announced-versions', 'LOW', 'Site announces its software versions', { versions: s.announcedVersions },
    'Hide version numbers in the Server and X-Powered-By headers and the generator tag.');
  add(isSmallText(mobile.smallTextShare), 'mobile', 'small-text', 'MEDIUM', `${Math.round(mobile.smallTextShare * 100)}% of the text is smaller than ${SMALL_TEXT_PX}px on phones`,
    { smallTextShare: mobile.smallTextShare }, 'Use at least 12px on phones, ideally 16px for body text.');
  add(search.sitemap === false, 'seo', 'missing-sitemap', 'LOW', 'No XML sitemap found', { sitemap: false }, 'Publish a sitemap and list it in robots.txt.');
  add(search.canonical === 'missing', 'seo', 'missing-canonical', 'LOW', 'No canonical link', { canonical: null }, 'Add <link rel="canonical"> with the preferred address of the page.');
  add(search.canonical === 'elsewhere', 'seo', 'canonical-elsewhere', 'MEDIUM', 'Canonical link points to another website', { canonical: 'other domain' },
    'Point the canonical link to this website, unless the other one is meant to rank instead.');
  add(!search.socialPreview, 'seo', 'missing-social-preview', 'LOW', 'No social preview (og:title and og:image)', { socialPreview: false }, 'Add Open Graph title and image tags.');
  add(!search.businessDetails, 'seo', 'missing-business-details', 'LOW', 'Business address is not in structured data', { address: false },
    'Add LocalBusiness structured data with name, address, phone and opening hours.');
  add(ai.blockedTools.length > 0, 'ai-search', 'ai-tools-blocked', 'MEDIUM', 'robots.txt blocks AI search tools', { blocked: ai.blockedTools },
    'Allow OAI-SearchBot, PerplexityBot and Claude-SearchBot if you want to appear in AI answers.');
  add(!ai.structuredTypes.length, 'ai-search', 'missing-structured-data', 'LOW', 'No structured data', { types: [] }, 'Add schema.org structured data (JSON-LD).');
  add(!ai.faq, 'ai-search', 'missing-faq', 'LOW', 'No questions and answers found', { faq: false }, 'Answer common customer questions on the site, and link to them from the home page.');
  return out;
}

// Checks a few important pages besides the home page. Each is opened once, as a phone,
// through the same egress proxy and limits as the home page. Read-only: links that could
// change something (cart, login, logout, anything with a query string) are never opened.
import { clean, pageFindings } from './checks.js';
import { siteFacts, isSmallText } from './site-checks.js';
import { parseAndCheckUrl } from './url-safety.js';

// Most important first; at most one page of each kind is picked.
const KINDS = [
  ['Contact', /\b(contact|get in touch|find us|visit us|locations?|our stores|outlets?)\b/i],
  ['Services', /\b(services?|what we do|solutions|treatments?|menu)\b/i],
  ['Products', /\b(products?|shop|store|collections?|catalog(ue)?)\b/i],
  ['FAQ', /\b(faqs?|frequently asked)\b/i],
  ['About', /\b(about|our story|who we are)\b/i],
  ['Pricing', /\b(pricing|prices|price list|rates|packages)\b/i],
];
const NEVER_OPEN = /\b(log ?(in|out|off)|sign ?(in|out|up)|register|(my ?)?account|cart|basket|check ?out|wish ?list|delete|remove|unsubscribe|(wp ?)?admin|wp json|feed|search|(customer )?auth(entication)?)\b/i;
const LEGAL = /\b(privacy|terms|refunds?|disclaimer|policy|policies)\b/i;
const FILE = /\.(?!html?$|php$|aspx?$)[a-z0-9]{2,5}$/i;

const words = (s) => s.replace(/[-_/+.]+/g, ' ');
const hostOf = (u) => u.hostname.replace(/^www\./, '');
const sameAddress = (u) => `${hostOf(u)}${decodePath(u).replace(/\/(index\.(html?|php))?$/i, '')}`.toLowerCase();
function decodePath(u) {
  try {
    return decodeURIComponent(u.pathname);
  } catch {
    return u.pathname;
  }
}

/** Pick up to `limit` pages from the home page's links: [{ label, url }]. */
export function selectPages(links, homeUrl, robots, limit) {
  const home = new URL(homeUrl);
  const seen = new Set([sameAddress(home), hostOf(home)]);
  const candidates = [];
  for (const { href, text, menu } of links ?? []) {
    let u;
    try {
      u = parseAndCheckUrl(href);
    } catch {
      continue;
    }
    u.hash = '';
    const path = decodePath(u);
    if (hostOf(u) !== hostOf(home) || u.search || NEVER_OPEN.test(words(path)) || NEVER_OPEN.test(words(text ?? '')) || FILE.test(path)) continue;
    if (LEGAL.test(words(path)) || LEGAL.test(text ?? '')) continue; // "Terms of service" is not a services page
    if (seen.has(sameAddress(u)) || !robots.isAllowed(u.toString())) continue;
    seen.add(sameAddress(u));
    candidates.push({ url: u.toString(), path: words(path), text: clean(text, 40) ?? '', menu, depth: path.split('/').filter(Boolean).length });
  }
  const picked = [];
  const take = (label, c) => {
    if (!c || picked.length >= limit) return;
    candidates.splice(candidates.indexOf(c), 1);
    picked.push({ label, url: c.url });
  };
  for (const [label, pattern] of KINDS) {
    // The overview page (/products) rather than one item in it (/products/red-shoes).
    take(label, candidates.filter((c) => pattern.test(c.path) || pattern.test(c.text)).sort((a, b) => a.depth - b.depth)[0]);
  }
  for (const c of candidates.filter((x) => x.menu && x.text && x.depth === 1)) take(c.text, c);
  return picked;
}

const PAGE_CODES = {
  'missing-title': 'missing-title',
  'missing-meta-description': 'missing-description',
  'missing-h1': 'missing-heading',
  'empty-h1': 'missing-heading',
  'missing-viewport': 'not-made-for-phones',
  'viewport-not-responsive': 'not-made-for-phones',
  'mobile-horizontal-scroll': 'too-wide',
};

/** Short problem codes for one loaded page. */
export function pageProblems({ url, data, mixed, facts, homeTitle }) {
  const out = new Set(pageFindings(data).map((x) => PAGE_CODES[x.code]).filter(Boolean));
  const title = clean(data.title, 200);
  if (title && title === clean(homeTitle, 200)) out.add('same-title');
  if (mixed || new URL(url).protocol === 'http:') out.add('not-secure');
  if (facts.security.forms.insecure) out.add('insecure-form');
  if (isSmallText(facts.mobile.smallTextShare)) out.add('small-text');
  return [...out];
}

/**
 * Open the selected pages one after the other until `timeLeft()` runs out.
 * `open(url, timeoutMs)` loads one page; see auditor.js. Never throws.
 * Returns [{ label, url, checked, status, problems, facts }]; `facts` is null when not checked.
 */
export async function checkPages(selected, { open, robots, homeUrl, homeTitle, timeLeft, logger }) {
  const results = [];
  for (const { label, url } of selected) {
    const skipped = { label, url, checked: false, status: null, problems: [], facts: null };
    const ms = Math.min(15000, timeLeft());
    if (ms < 4000) {
      results.push(skipped);
      continue;
    }
    try {
      const p = await open(url, ms);
      const final = new URL(p.finalUrl);
      const elsewhere = hostOf(final) !== hostOf(new URL(homeUrl));
      // 401/403/429 and 503 usually mean "no automated visitors", not a broken page.
      if (elsewhere || [401, 403, 407, 429, 503].includes(p.status) || !robots.isAllowed(p.finalUrl)) {
        results.push({ ...skipped, status: p.status });
      } else if (p.status >= 400) {
        results.push({ ...skipped, checked: true, status: p.status, problems: ['page-error'] });
      } else if (sameAddress(final) !== sameAddress(new URL(homeUrl))) {
        const facts = siteFacts({ finalUrl: p.finalUrl, headers: {}, cookies: [], data: p.siteData, textSizes: p.textSizes, robots, network: {} });
        const problems = pageProblems({ url: p.finalUrl, data: p.data, mixed: p.mixed, facts, homeTitle });
        results.push({ label, url, checked: true, status: p.status, problems, facts });
      }
    } catch (err) {
      logger?.warn?.({ url, err: clean(err.message, 200) }, 'extra page could not be checked');
      results.push(skipped);
    }
  }
  return results;
}

const union = (lists, max) => [...new Set(lists.flat())].slice(0, max);

/** Home page facts plus what the other pages add, e.g. the address on the contact page. */
export function mergeSiteFacts(home, pages) {
  const all = [home, ...pages.map((p) => p.facts).filter(Boolean)];
  const any = (read) => all.some((x) => Boolean(read(x)));
  const sum = (read) => all.reduce((n, x) => n + read(x), 0);
  return {
    ...home,
    security: {
      ...home.security,
      outdatedSoftware: union(all.map((x) => x.security.outdatedSoftware), 10),
      forms: { total: sum((x) => x.security.forms.total), insecure: sum((x) => x.security.forms.insecure) },
    },
    search: { ...home.search, businessDetails: any((x) => x.search.businessDetails) },
    ai: {
      ...home.ai,
      structuredTypes: union(all.map((x) => x.ai.structuredTypes), 30),
      contact: { phone: any((x) => x.ai.contact.phone), address: any((x) => x.ai.contact.address), hours: any((x) => x.ai.contact.hours) },
      faq: any((x) => x.ai.faq),
    },
  };
}

// Insecure forms are not listed here: they are part of the merged site facts.
const GROUPS = [
  ['content', 'other-pages-error', 'HIGH', 'return an error', ['page-error'], 'Fix these pages, or remove the links to them.'],
  ['security', 'other-pages-not-secure', 'MEDIUM', 'load without full HTTPS protection', ['not-secure'], 'Serve every page and everything on it over HTTPS.'],
  ['mobile', 'other-pages-mobile', 'MEDIUM', 'do not work well on phones', ['not-made-for-phones', 'too-wide', 'small-text'],
    'Use a responsive layout, a device-width viewport and text of at least 12px.'],
  ['seo', 'other-pages-search', 'LOW', 'miss search basics', ['missing-title', 'same-title', 'missing-description', 'missing-heading'],
    'Give each page its own title, meta description and one H1.'],
];

export function pagesFindings(pages) {
  const checked = pages.filter((p) => p.checked);
  return GROUPS.flatMap(([category, code, severity, text, codes, recommendation]) => {
    const affected = checked.filter((p) => p.problems.some((x) => codes.includes(x)));
    if (!affected.length) return [];
    return [{
      category, code, severity, title: `${affected.length} of ${checked.length} other pages ${text}`,
      evidence: { checked: checked.length, pages: affected.map((p) => `${new URL(p.url).pathname} (${p.problems.filter((x) => codes.includes(x)).join(', ')})`) },
      recommendation, source: 'rule',
    }];
  });
}

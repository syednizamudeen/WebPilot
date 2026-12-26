// Client-facing health report: grade, clear answers and the first things to fix.
// Everything is decided by fixed rules from stored audit data, never by the AI.
// Checks that were not run are left out or marked "Not checked", never guessed.
import fs from 'node:fs/promises';
import { logger } from '../../lib/logger.js';
import { resolveStoragePath } from '../../lib/storage.js';
import { lighthouseFacts } from './facts.js';
import { ISSUES, seconds } from './wording.js';

const MAX_FIXES = 3;
const AI_TOOLS = ['ChatGPT', 'Perplexity', 'Claude'];
const GRADES = ['A', 'B', 'C', 'D', 'F'];
// Google's published limits for "good" and "poor" main-content loading time.
export const GOOD_MS = 2500;
const POOR_MS = 4000;
const VERY_POOR_MS = 8000;

// The worst grade a site can get while it has this problem.
const GRADE_LIMITS = Object.freeze({
  'page-error': 'F',
  'no-https': 'D',
  'hidden-from-search': 'D',
  'not-made-for-phones': 'D',
  'too-wide': 'C',
  'missing-title': 'C',
  'mixed-content': 'C',
  'insecure-form': 'C',
  'certificate-expiring': 'C',
  'canonical-elsewhere': 'C',
  'outdated-software': 'B',
  'other-pages-error': 'C',
  'other-pages-not-secure': 'C',
  'other-pages-mobile': 'B',
  'small-text': 'B',
  'security-headers': 'B',
  slow: 'B',
});

// Problem codes from browser-worker/src/pages.js, in plain words.
const PAGE_PROBLEMS = Object.freeze({
  'page-error': 'shows an error instead of the page',
  'insecure-form': 'has a form that sends details without protection',
  'not-secure': 'has parts that load without protection',
  'not-made-for-phones': 'is not set up for phones',
  'too-wide': 'is wider than a phone screen',
  'small-text': 'has text that is too small on phones',
  'missing-title': 'has no title',
  'same-title': 'has the same title as the home page',
  'missing-description': 'has no description for Google',
  'missing-heading': 'has no main heading',
});
const SERIOUS_PAGE_PROBLEMS = ['page-error', 'insecure-form', 'not-secure', 'not-made-for-phones'];
const PAGE_GROUPS = Object.freeze({
  'other-pages-error': ['page-error'],
  'other-pages-not-secure': ['not-secure'],
  'other-pages-mobile': ['not-made-for-phones', 'too-wide', 'small-text'],
  'other-pages-search': ['missing-title', 'same-title', 'missing-description', 'missing-heading'],
});

const joined = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
function pathOf(url) {
  try {
    return decodeURIComponent(new URL(url).pathname);
  } catch {
    return '';
  }
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const capitalise = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function scoreGrade(score) {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 65) return 'C';
  return score >= 50 ? 'D' : 'F';
}

function detailFor(id, { facts, findings, coreMissing, otherPages }) {
  if (PAGE_GROUPS[id]) {
    const affected = otherPages.filter((p) => p.problems.some((x) => PAGE_GROUPS[id].includes(x)));
    return affected.length ? `Affected: ${joined(affected.map((p) => p.label))}.` : null;
  }
  if (id === 'very-slow' || id === 'slow') {
    const parts = [`The main content took ${seconds(facts.mainContentMs)} seconds to appear.`];
    if (facts.blockingFiles > 1) parts.push(`${facts.blockingFiles} files have to load before anything shows.`);
    if (facts.serverResponseMs > 600) parts.push(`Your server took ${seconds(facts.serverResponseMs)} seconds to start answering.`);
    return parts.join(' ');
  }
  if (id === 'security-headers') return `${plural(coreMissing, 'recommended browser protection is', 'recommended browser protections are')} not switched on.`;
  if (id === 'broken-links') {
    const e = findings.find((f) => f.code === 'broken-links')?.evidence;
    if (e?.broken?.length && e.checked) return `At least ${e.broken.length} of the ${e.checked} links we tested did not work.`;
  }
  if (id === 'image-descriptions') {
    const e = findings.find((f) => f.code === 'images-missing-alt')?.evidence;
    if (e?.missing) return `${e.missing} of ${e.total} images have no description.`;
  }
  if (id === 'outdated-software') {
    const e = findings.find((f) => f.code === 'outdated-software')?.evidence;
    if (e?.libraries?.length) return `The page uses ${e.libraries.slice(0, 3).join(', ')}.`;
  }
  if (id === 'email-spoofing') {
    const e = findings.find((f) => f.code === 'email-spoofing')?.evidence;
    const missing = [e?.spf === false && 'list of approved senders (SPF)', e?.dmarc === 'missing' && 'rule for fake emails (DMARC)'].filter(Boolean);
    if (missing.length) return `Your domain has no ${missing.join(' and no ')}.`;
  }
  return null;
}

/**
 * @param {{audit, findings, lhr}} input `lhr` is the saved Lighthouse report, or null.
 */
export function buildHealthReport({ audit, findings, lhr = null }) {
  const facts = lighthouseFacts(lhr);
  const technical = audit.technicalResults ?? null;
  // Extra checks from browser-worker/src/site-checks.js. Older audits do not have them.
  const site = technical?.site ?? null;
  // Pages besides the home page. Audits made before this check have none.
  const allPages = Array.isArray(technical?.pages) ? technical.pages : [];
  const otherPages = allPages.filter((p) => p.checked);
  const where = otherPages.length ? 'on the pages we checked' : 'on the home page';
  const codes = new Set(findings.map((f) => f.code));
  const has = (id) => ISSUES.find((i) => i.id === id).codes.some((c) => codes.has(c));
  const url = audit.finalUrl ?? audit.targetUrl;
  const https = /^https:/i.test(url) && !codes.has('no-https');
  const headers = https ? (facts?.headers ?? {}) : {};
  const mainMs = facts?.mainContentMs ?? null;
  const coreMissing = [headers.hsts, headers.csp, headers.frame].filter((s) => s === 'missing').length;
  const headersChecked = Object.values(headers).some((s) => s !== null);

  // ---- Problems, most important first --------------------------------------
  const active = ISSUES.filter(({ id }) => {
    if (id === 'very-slow') return mainMs > POOR_MS;
    if (id === 'slow') return mainMs > GOOD_MS && mainMs <= POOR_MS;
    if (id === 'security-headers') return coreMissing > 0;
    if (id === 'low-contrast' && facts && !facts.contrast) return false; // see MIN_CREDIBLE_CONTRAST
    return has(id);
  });
  const issues = active.map((i) => ({
    id: i.id,
    title: i.title,
    why: i.why,
    found: detailFor(i.id, { facts, findings, coreMissing, otherPages }),
    fix: i.fix,
  }));

  // ---- Grade ----------------------------------------------------------------
  let grade = null;
  let gradeNote = 'Some measurements are missing, so this check has no grade.';
  if (audit.overallScore != null && mainMs !== null) {
    grade = scoreGrade(audit.overallScore);
    gradeNote = 'Based on speed, ease of use, search basics and good practice.';
    for (const { id, heldBackBy } of active) {
      let limit = GRADE_LIMITS[id];
      if (id === 'very-slow') limit = mainMs > VERY_POOR_MS ? 'D' : 'C';
      if (id === 'broken-links' && findings.some((f) => f.code === 'broken-links' && f.severity === 'HIGH')) limit = 'C';
      if (limit && GRADES.indexOf(limit) > GRADES.indexOf(grade)) {
        grade = limit;
        gradeNote = `Held back by ${heldBackBy}.`;
      }
    }
  }

  // ---- Clear answers ----------------------------------------------------------
  // The mobile screenshot only exists when the phone check finished.
  const phonesChecked = Boolean(audit.screenshotMobilePath);
  const phones = (() => {
    if (codes.has('missing-viewport')) return ['no', 'The page is not set up for small screens.'];
    if (!phonesChecked) return ['unknown', 'The phone check did not finish.'];
    if (has('too-wide')) return ['partly', 'Visitors have to scroll sideways.'];
    if (has('not-made-for-phones')) return ['partly', 'The layout does not fully adapt to small screens.'];
    if (has('small-text')) return ['partly', 'Fits the screen, but much of the text is too small.'];
    if (facts?.tapTargetsOk === false) return ['partly', 'Fits the screen, but some buttons are too small or too close together.'];
    if (has('other-pages-mobile')) return ['mostly', 'The home page works well, but some other pages do not.'];
    return ['yes', facts?.tapTargetsOk ? 'Fits the screen, and buttons are large enough to tap.' : 'Fits the screen.'];
  })();
  const fast = (() => {
    if (mainMs === null) return ['unknown', 'The speed test did not finish.'];
    const time = `${seconds(mainMs)} seconds to show the main content.`;
    if (mainMs > POOR_MS) return ['no', `${time} Good is 2.5 or less.`];
    if (mainMs > GOOD_MS) return ['partly', `${time} Good is 2.5 or less.`];
    if (audit.performanceScore != null && audit.performanceScore < 75) return ['partly', `${time} The page is then slow to respond.`];
    return ['yes', time];
  })();
  const security = (() => {
    if (!https) return ['no', 'The site has no secure connection.'];
    if (has('mixed-content')) return ['partly', 'Secure connection: yes. Parts of the page load without it.'];
    if (has('other-pages-not-secure')) return ['partly', 'Secure connection: yes. Parts of some other pages load without it.'];
    if (has('insecure-form')) return ['partly', 'Secure connection: yes. A form sends details without protection.'];
    if (has('certificate-expiring')) return ['partly', 'Secure connection: yes, but its certificate is about to run out.'];
    if (!headersChecked) return ['unknown', 'Secure connection: yes. Other protections were not checked.'];
    if (coreMissing) return ['partly', `Secure connection: yes. ${plural(coreMissing, 'recommended protection is', 'recommended protections are')} missing.`];
    if (has('outdated-software')) return ['partly', 'The main protections are on, but some software looks out of date.'];
    if (has('email-spoofing')) return ['mostly', 'The main website protections are on. Protection against fake emails is missing.'];
    if (headers.coop === 'missing' || Object.values(headers).includes('weak')) return ['mostly', 'The main protections are on. Some could be stronger.'];
    return ['yes', 'The basic protections we check are in place.'];
  })();
  const h1 = technical?.headings?.h1;
  const emptyHeading = Array.isArray(h1) && h1.length > 0 && !h1.some((t) => t?.trim());
  const google = (() => {
    if (has('page-error')) return ['no', 'The home page returned an error.'];
    if (has('hidden-from-search')) return ['no', 'The site tells Google not to show it.'];
    if (has('missing-title')) return ['no', 'The page has no title.'];
    const gaps = [has('missing-description') && 'description', (has('missing-heading') || emptyHeading) && 'main heading'].filter(Boolean);
    if (gaps.length === 2) return ['partly', 'The description and main heading are missing or empty.'];
    if (gaps.length) return ['mostly', `The title is in place. The ${gaps[0]} is ${emptyHeading && gaps[0] === 'main heading' ? 'empty' : 'missing'}.`];
    if (has('canonical-elsewhere')) return ['partly', 'The basics are in place, but a setting points Google to another website.'];
    if (has('other-pages-error')) return ['partly', 'The home page has the basics, but at least one important page does not open.'];
    if (has('other-pages-search')) return ['mostly', 'The home page has the basics. Some other pages do not.'];
    const extras = ['no-sitemap', 'no-business-details'].filter(has).length;
    if (extras) return ['mostly', `The title, description and main heading are in place. ${plural(extras, 'extra is', 'extras are')} missing.`];
    return ['yes', 'The title, description and main heading are in place.'];
  })();
  const ai = (() => {
    if (!site) return null;
    const blocked = site.ai.blockedTools;
    if (blocked.length === AI_TOOLS.length) return ['no', 'Your site blocks the main AI search tools.'];
    const { phone, address } = site.ai.contact;
    const gaps = [
      blocked.length && `${blocked.join(' and ')} cannot read it`,
      !(phone && address) && 'your contact details are not all easy to find',
      !site.ai.faq && 'we found no answers to common questions',
      !site.ai.structuredTypes.length && 'details are not labelled for machines',
    ].filter(Boolean);
    if (!gaps.length) return ['yes', 'AI tools can read it, and the key facts are clear.'];
    return [gaps.length === 1 ? 'mostly' : 'partly', `${capitalise(gaps[0])}${gaps[1] ? `, and ${gaps[1]}` : ''}.`];
  })();
  const answer = (question, [status, text]) => ({ question, status, text });
  const answers = [
    answer('Does it work on phones?', phones),
    answer('Is it fast on phones?', fast),
    answer('Is basic security in place?', security),
    answer('Can Google understand it?', google),
    ai && answer('Is it ready for AI search?', ai),
  ].filter(Boolean);

  // ---- Detail rows ------------------------------------------------------------
  const row = (label, status, text, term) => ({ label, status, text, ...(term ? { term } : {}) });
  const headerRow = (state, label, missing, term) => {
    if (!state) return null;
    if (state === 'ok') return row(label, 'good', 'In place.', term);
    return state === 'weak' ? row(label, 'check', 'In place, but could be stronger.', term) : row(label, 'missing', missing, term);
  };
  const outside = facts?.outsideCompanies;
  const securityRows = [
    https
      ? row('Secure connection', 'good', 'Your home page loads over a secure connection.', 'HTTPS')
      : row('Secure connection', 'missing', 'Your home page loads without one.', 'HTTPS'),
    has('mixed-content') ? row('Everything loads securely', 'check', 'Some parts of the page do not.', 'Mixed content') : null,
    headerRow(headers.hsts, 'Always use the secure version', 'Browsers are not told to always use it.', 'HSTS'),
    headerRow(headers.csp, 'Block unwanted code', 'No rules on which code may run on your pages.', 'Content-Security-Policy'),
    headerRow(headers.frame, 'Stop copycat framing', 'Other sites can display yours inside their own page.', 'X-Frame-Options'),
    headers.coop === 'missing'
      ? row('Separate from other windows', 'check', 'Not switched on. A lower-priority extra for sites that use pop-ups.', 'COOP')
      : headerRow(headers.coop, 'Separate from other windows', '', 'COOP'),
    outside
      ? (outside.length
        ? row('Outside code on your site', 'check', `${outside.slice(0, 5).join(', ')}${outside.length > 5 ? ` and ${outside.length - 5} more` : ''}. Keep only what you use.`)
        : row('Outside code on your site', 'good', 'None found on the home page.'))
      : null,
  ].filter(Boolean);

  // Website and email safety: only what was actually checked.
  const s = site?.security;
  const list = (items) => items.slice(0, 3).join(', ');
  const safetyRows = !s ? [] : [
    s.certificateDaysLeft === null ? null : row('Security certificate', s.certificateExpiring ? 'missing' : 'good',
      s.certificateExpiring ? `Runs out in ${plural(Math.max(0, s.certificateDaysLeft), 'day', 'days')}.` : `Valid for another ${plural(s.certificateDaysLeft, 'day', 'days')}.`),
    s.oldEncryption === null ? null : row('Old encryption', s.oldEncryption ? 'check' : 'good',
      s.oldEncryption ? 'Outdated connection types are still accepted.' : 'Outdated connection types are turned off.', 'TLS 1.0 and 1.1'),
    row('Website software', s.outdatedSoftware.length ? 'check' : 'good',
      s.outdatedSoftware.length ? `${list(s.outdatedSoftware)}: older version with a known weakness. Possible risk, not confirmed.` : 'No outdated parts among the common ones we can recognise.'),
    row('Software versions hidden', s.announcedVersions.length ? 'check' : 'good',
      s.announcedVersions.length ? `The site tells everyone it uses ${list(s.announcedVersions)}.` : 'The site does not announce them.'),
    s.forms.total ? row('Forms', s.forms.insecure ? 'missing' : 'good',
      s.forms.insecure ? 'At least one sends details without protection.' : 'What visitors type is sent securely.') : null,
    s.unsafeCookies.length ? row('Login cookies', 'check', 'At least one is missing a standard protection.', 'Secure, HttpOnly') : null,
    row('Stop disguised files', s.fileTypeProtection ? 'good' : 'check',
      s.fileTypeProtection ? 'In place.' : 'Browsers may guess file types, which can be misused.', 'X-Content-Type-Options'),
    s.email?.dmarc ? row('Fake emails in your name', { enforced: 'good', monitor: 'check', missing: 'missing' }[s.email.dmarc], {
      enforced: 'Inboxes are told to reject or quarantine them.',
      monitor: 'They are monitored, but not stopped.',
      missing: 'No rule tells inboxes what to do with them.',
    }[s.email.dmarc], 'DMARC') : null,
    typeof s.email?.spf === 'boolean' ? row('List of approved email senders', s.email.spf ? 'good' : 'missing',
      s.email.spf ? 'In place.' : 'Inboxes cannot check who may send for you.', 'SPF') : null,
  ].filter(Boolean);

  const aiRows = !site ? [] : [
    row('AI tools may read the site', site.ai.blockedTools.length ? 'missing' : 'good',
      site.ai.blockedTools.length ? `Your site's rules block ${list(site.ai.blockedTools)}.` : `Your site's rules allow ${AI_TOOLS.join(', ')}.`),
    (() => {
      const { phone, address, hours } = site.ai.contact;
      const absent = [!phone && 'phone number', !address && 'address', !hours && 'opening hours'].filter(Boolean);
      return row('Clear business facts', !absent.length ? 'good' : phone || address ? 'check' : 'missing',
        absent.length ? `We could not find your ${absent.join(' or ')} ${where}.` : `Phone number, address and opening hours are ${where}.`);
    })(),
    row('Questions and answers', site.ai.faq ? 'good' : 'missing',
      site.ai.faq ? 'In place.' : `We found none ${where}.`),
    row('Details labelled for machines', site.ai.structuredTypes.length ? 'good' : 'missing',
      site.ai.structuredTypes.length ? 'In place.' : 'AI tools have to guess what each part means.', 'Structured data'),
  ];

  const linksChecked = technical?.links?.checked ?? 0;
  const linksBroken = technical?.links?.broken ?? 0;
  const searchRows = [
    facts?.searchAllowed == null ? null : row('Google may show the page', facts.searchAllowed ? 'good' : 'missing',
      facts.searchAllowed ? 'Nothing on the page blocks search engines.' : 'A setting tells search engines not to show it.'),
    has('missing-title') ? row('Page title', 'missing', 'Google has no headline to show.') : row('Page title', 'good', 'In place.'),
    has('missing-description') ? row('Description', 'missing', 'Google has to pick its own text.') : row('Description', 'good', 'In place.'),
    has('missing-heading')
      ? row('Main heading', 'missing', 'No heading is marked as the main one.')
      : emptyHeading ? row('Main heading', 'check', 'There is one, but it contains no text.') : row('Main heading', 'good', 'In place.'),
    site && site.search.sitemap !== null ? row('List of pages for Google', site.search.sitemap ? 'good' : 'missing', site.search.sitemap ? 'In place.' : 'We could not find one.', 'Sitemap') : null,
    site ? row('Preferred address', { ok: 'good', missing: 'check', elsewhere: 'missing' }[site.search.canonical], {
      ok: 'In place.', missing: 'Not set. Google may see copies of the page.', elsewhere: 'It points to another website.',
    }[site.search.canonical], 'Canonical link') : null,
    site ? row('Address labelled for Google', site.search.businessDetails ? 'good' : 'missing', site.search.businessDetails ? 'In place.' : 'Google has to work it out from the page.', 'Structured data') : null,
    site ? row('Preview when shared', site.search.socialPreview ? 'good' : 'check', site.search.socialPreview ? 'Shared links show a title and picture.' : 'Links shared on WhatsApp or Facebook may look plain.') : null,
    linksChecked ? row('Working links', linksBroken ? 'check' : 'good',
      linksBroken ? `${linksBroken} of the ${linksChecked} links we tested did not work.` : `We tested ${plural(linksChecked, 'link', 'links')}. None were broken.`) : null,
    facts?.linkNamesOk === false ? row('Links with no name', 'check', 'At least one link has no name, so screen readers cannot describe it.') : null,
    has('image-descriptions') ? row('Image descriptions', 'check', 'Some images have no description.') : null,
  ].filter(Boolean);

  const pageRows = allPages.map((p) => {
    if (!p.checked) return row(p.label, 'unknown', 'We could not open this page automatically.', pathOf(p.url));
    const problems = Object.keys(PAGE_PROBLEMS).filter((x) => p.problems.includes(x));
    if (!problems.length) return row(p.label, 'good', 'No problems found.', pathOf(p.url));
    return row(p.label, problems.some((x) => SERIOUS_PAGE_PROBLEMS.includes(x)) ? 'problem' : 'check',
      `This page ${joined(problems.map((x) => PAGE_PROBLEMS[x]))}.`, pathOf(p.url));
  });

  // ---- Headline -----------------------------------------------------------------
  const top = active[0];
  const problem = top?.id === 'very-slow' ? `visitors may wait about ${Math.round(mainMs / 1000)} seconds to see it` : top?.headline;
  const strength = phones[0] === 'yes' ? 'works on phones' : https ? 'has a secure connection' : null;
  let headline = 'We found no major problems with your website.';
  if (problem) headline = strength ? `Your website ${strength}, but ${problem}.` : `${capitalise(problem)}.`;

  return {
    grade,
    gradeNote,
    headline,
    answers,
    topFixes: issues.slice(0, MAX_FIXES),
    speed: mainMs === null ? null : { mainContentMs: Math.round(mainMs), goodMs: GOOD_MS },
    contrast: facts?.contrast ?? null,
    securityRows,
    searchRows,
    safetyRows,
    aiRows,
    pageRows,
    pagesChecked: 1 + otherPages.length,
  };
}

/** Builds the report for a stored audit, reading its saved Lighthouse file if there is one. */
export async function loadHealthReport(audit, findings = audit.findings) {
  let lhr = null;
  if (audit.lighthouseReportPath) {
    try {
      lhr = JSON.parse(await fs.readFile(resolveStoragePath(audit.lighthouseReportPath), 'utf8'));
    } catch (err) {
      logger.warn({ auditId: audit.id, err: err.message }, 'saved Lighthouse report could not be read');
    }
  }
  return buildHealthReport({ audit, findings, lhr });
}

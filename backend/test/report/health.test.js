import { describe, it, expect } from 'vitest';
import { buildHealthReport } from '../../src/services/report/health.js';
import { ISSUES } from '../../src/services/report/wording.js';
import { readableColor } from '../../src/services/proposals/pdf.js';

const item = (description) => ({ details: { items: description ? [{ description }] : [] }, scoreDisplayMode: 'informative', score: 1 });
const contrast = (ratio) => ({
  score: 0,
  details: { items: [{ node: { nodeLabel: 'Hello', explanation: `insufficient color contrast of ${ratio} (foreground color: #e2d1a8, background color: #fffdf9, font size` } }] },
});
const lhr = ({ lcp = 1800, audits = {}, entities = [] } = {}) => ({
  entities,
  audits: {
    'largest-contentful-paint': { numericValue: lcp },
    'has-hsts': item(), 'csp-xss': item(), 'clickjacking-mitigation': item(), 'origin-isolation': item(),
    'target-size': { score: 1 }, 'is-crawlable': { score: 1 },
    ...audits,
  },
});
const noHeaders = {
  'has-hsts': item('No HSTS header found'),
  'csp-xss': item('No CSP found in enforcement mode'),
  'clickjacking-mitigation': item('No frame control policy found'),
  'origin-isolation': item('No COOP header found'),
};
const build = ({ codes = [], report = lhr(), ...audit } = {}) => buildHealthReport({
  audit: {
    targetUrl: 'https://shop.test/', overallScore: 95, performanceScore: 95, screenshotMobilePath: 'screenshots/x.png',
    technicalResults: { headings: { h1: ['Shop'] }, links: { checked: 10, broken: 0 } }, ...audit,
  },
  findings: codes.map((c) => (typeof c === 'string' ? { code: c, severity: 'MEDIUM' } : c)),
  lhr: report,
});
const status = (r, word) => r.answers.find((a) => a.question.includes(word)).status;

describe('client health report', () => {
  it('gives a healthy site an A and nothing to fix', () => {
    const r = build();
    expect(r.grade).toBe('A');
    expect(r.answers.map((a) => a.status)).toEqual(['yes', 'yes', 'yes', 'yes']);
    expect(r.topFixes).toEqual([]);
    expect(r.headline).toMatch(/no major problems/);
  });

  it('does not let a good average hide a very slow page', () => {
    const r = build({ overallScore: 84, report: lhr({ lcp: 15837, audits: noHeaders }) });
    expect(r.grade).toBe('D');
    expect(r.gradeNote).toMatch(/slow loading/);
    expect(r.headline).toBe('Your website works on phones, but visitors may wait about 16 seconds to see it.');
    expect(r.topFixes.map((f) => f.id)).toEqual(['very-slow', 'security-headers']);
    expect(status(r, 'fast')).toBe('no');
    expect(status(r, 'security')).toBe('partly');
    expect(r.securityRows.filter((x) => x.status === 'missing')).toHaveLength(3);
  });

  it.each([
    [2500, 'A', 'yes'], [2501, 'B', 'partly'], [4000, 'B', 'partly'], [4001, 'C', 'no'], [8000, 'C', 'no'], [8001, 'D', 'no'],
  ])('main content after %i ms: grade %s, fast %s', (lcp, grade, fast) => {
    const r = build({ report: lhr({ lcp }) });
    expect([r.grade, status(r, 'fast')]).toEqual([grade, fast]);
  });

  it.each([
    ['page-error-status', 'F'], ['no-https', 'D'], ['lighthouse-is-crawlable', 'D'], ['missing-viewport', 'D'],
    ['mobile-horizontal-scroll', 'C'], ['missing-title', 'C'], ['missing-h1', 'A'],
  ])('%s limits the grade to %s', (code, grade) => {
    expect(build({ codes: [code] }).grade).toBe(grade);
  });

  it('never improves a poor score', () => {
    expect(build({ overallScore: 40, codes: ['missing-title'] }).grade).toBe('F');
  });

  it('says "not checked" instead of guessing when measurements are missing', () => {
    const r = build({ report: null, screenshotMobilePath: null, overallScore: null, technicalResults: null });
    expect(r.grade).toBeNull();
    expect(['phones?', 'fast', 'security'].map((w) => status(r, w))).toEqual(['unknown', 'unknown', 'unknown']);
    expect(r.securityRows.map((x) => x.label)).toEqual(['Secure connection']);
    expect(r.searchRows.map((x) => x.label)).not.toContain('Working links');
  });

  it('reports weak settings as "check", and an empty heading as empty', () => {
    const r = build({ report: lhr({ audits: { 'has-hsts': item('`max-age` is too low') } }), technicalResults: { headings: { h1: [' '] } } });
    expect(status(r, 'security')).toBe('mostly');
    expect(r.securityRows.find((x) => x.term === 'HSTS').status).toBe('check');
    expect(r.searchRows.find((x) => x.label === 'Main heading').status).toBe('check');
    expect(status(r, 'Google')).toBe('mostly');
  });

  it('leaves out contrast measured while text was fading in', () => {
    const at = (ratio) => build({ codes: ['lighthouse-color-contrast'], report: lhr({ audits: { 'color-contrast': contrast(ratio) } }) });
    expect(at(1.48).topFixes.map((f) => f.id)).toEqual(['low-contrast']);
    expect(at(1.48).contrast).toMatchObject({ ratio: 1.48, text: 'Hello' });
    expect(at(1.16).topFixes).toEqual([]);
    expect(at(1.16).contrast).toBeNull();
  });

  it('shows at most three fixes, most important first, and names Google once', () => {
    const r = build({
      codes: ['missing-h1', 'missing-meta-description', 'broken-links', 'no-https', 'unknown-code'],
      report: lhr({ entities: [{ name: 'shop.test', isFirstParty: true }, { name: 'Google Analytics' }, { name: 'Google CDN' }, { name: 'Stripe' }] }),
    });
    expect(r.topFixes.map((f) => f.id)).toEqual(['no-https', 'broken-links', 'missing-description']);
    expect(r.securityRows.at(-1).text).toMatch(/^Google, Stripe\./);
  });

  describe('with the extra site checks', () => {
    const site = (over = {}) => ({
      security: {
        certificateDaysLeft: 60, certificateExpiring: false, oldEncryption: false, email: { spf: true, dmarc: 'enforced' }, fileTypeProtection: true,
        announcedVersions: [], outdatedSoftware: [], unsafeCookies: [], forms: { total: 1, insecure: 0 }, ...over.security,
      },
      search: { sitemap: true, canonical: 'ok', socialPreview: true, businessDetails: true, ...over.search },
      ai: { blockedTools: [], structuredTypes: ['Store'], contact: { phone: true, address: true, hours: true }, faq: true, ...over.ai },
    });
    const withSite = (over, codes = []) => build({ codes, technicalResults: { headings: { h1: ['Shop'] }, site: site(over) } });
    const rowOf = (r, label) => [...r.safetyRows, ...r.searchRows, ...r.aiRows].find((x) => x.label.includes(label));

    it('a good site answers yes to all five questions', () => {
      const r = withSite();
      expect(r.answers.map((a) => a.status)).toEqual(['yes', 'yes', 'yes', 'yes', 'yes']);
      expect([...r.safetyRows, ...r.searchRows, ...r.aiRows].every((x) => x.status === 'good')).toBe(true);
    });

    it('older audits keep four questions and no new rows', () => {
      const r = build();
      expect(r.answers).toHaveLength(4);
      expect([r.safetyRows, r.aiRows]).toEqual([[], []]);
    });

    it('leaves out whatever could not be checked', () => {
      const r = withSite({ security: { certificateDaysLeft: null, oldEncryption: null, email: null, forms: { total: 0, insecure: 0 } }, search: { sitemap: null } });
      for (const label of ['certificate', 'encryption', 'Fake emails', 'approved email', 'Forms', 'List of pages']) expect(rowOf(r, label), label).toBeUndefined();
    });

    it.each([
      ['insecure-form', 'C', 'partly'], ['certificate-expiring', 'C', 'partly'], ['outdated-software', 'B', 'partly'], ['email-spoofing', 'A', 'mostly'],
    ])('%s: grade %s, security %s', (code, grade, answer) => {
      const r = withSite({}, [code]);
      expect([r.grade, status(r, 'security')]).toEqual([grade, answer]);
      expect(r.topFixes[0].id).toBe(code);
    });

    it('calls old software a possible risk, never a confirmed one', () => {
      expect(rowOf(withSite({ security: { outdatedSoftware: ['jQuery 3.4.1'] } }), 'Website software').text).toMatch(/jQuery 3\.4\.1.*not confirmed/);
    });

    it('AI answer follows the number of gaps', () => {
      const ai = (over) => status(withSite({ ai: over }), 'AI');
      expect(ai({ faq: false })).toBe('mostly');
      expect(ai({ faq: false, structuredTypes: [] })).toBe('partly');
      expect(ai({ blockedTools: ['ChatGPT', 'Perplexity', 'Claude'] })).toBe('no');
      expect(rowOf(withSite({ ai: { contact: { phone: true, address: false, hours: false } } }), 'business facts').text).toContain('address or opening hours');
    });
  });

  describe('with other pages', () => {
    const page = (label, problems = [], checked = true) => ({ label, url: `https://shop.test/${label.toLowerCase()}`, checked, status: 200, problems });
    const withPages = (pages, codes = []) => build({ codes, technicalResults: { headings: { h1: ['Shop'] }, pages } });

    it('lists each page, and says when one was not checked', () => {
      const r = withPages([page('Contact'), page('About', ['missing-heading', 'same-title']), page('Shop', ['page-error']), page('FAQ', [], false)]);
      expect(r.pageRows.map((x) => x.status)).toEqual(['good', 'check', 'problem', 'unknown']);
      expect(r.pageRows[1]).toMatchObject({ text: 'This page has the same title as the home page and has no main heading.', term: '/about' });
      expect(r.pagesChecked).toBe(4);
    });

    it('older audits have no page rows', () => {
      expect(build()).toMatchObject({ pageRows: [], pagesChecked: 1 });
    });

    it.each([
      ['other-pages-error', 'page-error', 'C', 'Google', 'partly'], ['other-pages-not-secure', 'not-secure', 'C', 'security', 'partly'],
      ['other-pages-mobile', 'too-wide', 'B', 'work on phones', 'mostly'], ['other-pages-search', 'missing-title', 'A', 'Google', 'mostly'],
    ])('%s: grade %s and a named page', (code, problem, grade, question, answer) => {
      const r = withPages([page('Contact', [problem]), page('About', [problem]), page('Shop')], [code]);
      expect([r.grade, status(r, question)]).toEqual([grade, answer]);
      expect(r.topFixes[0]).toMatchObject({ id: code, found: 'Affected: Contact and About.' });
    });
  });

  it('wording never promises results, and has every part', () => {
    for (const i of ISSUES) {
      for (const key of ['title', 'headline', 'heldBackBy', 'why', 'fix']) expect(i[key], `${i.id}.${key}`).toBeTruthy();
    }
    expect(JSON.stringify(ISSUES)).not.toMatch(/guarantee|hacked|compliant/i);
  });

  it('suggests a readable colour on light and dark backgrounds', () => {
    expect(readableColor('#e2d1a8', '#fffdf9')).toMatch(/^#[0-6]/);
    expect(readableColor('#333333', '#000000')).toMatch(/^#[7-9a-f]/);
  });
});

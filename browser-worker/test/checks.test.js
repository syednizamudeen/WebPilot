import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { pageFindings, transportFindings, linkFindings, clean } from '../src/checks.js';
import { lighthouseFindings, lighthouseScores } from '../src/lighthouse.js';
import { loadRobots } from '../src/robots.js';
import { tokenMatches } from '../src/auth.js';

const codes = (fs) => fs.map((f) => f.code).sort();

describe('page checks', () => {
  test('flags missing basics', () => {
    const f = pageFindings({ title: '', metaDescription: null, viewport: null, headings: [], imagesTotal: 6, imagesMissingAlt: 5, links: [] });
    assert.deepEqual(codes(f), ['images-missing-alt', 'missing-h1', 'missing-lang', 'missing-meta-description', 'missing-title', 'missing-viewport']);
    assert.ok(f.every((x) => x.source === 'rule' && x.title && x.severity));
  });
  test('clean page produces no findings', () => {
    const f = pageFindings({
      title: 'Ah Hock Bakery – Fresh bread in Tiong Bahru',
      metaDescription: 'Family bakery in Tiong Bahru since 1985 baking fresh bread, cakes and kaya toast every morning.',
      viewport: 'width=device-width, initial-scale=1',
      lang: 'en',
      headings: [{ level: 1, text: 'Ah Hock' }, { level: 2, text: 'Menu' }],
      imagesTotal: 2,
      imagesMissingAlt: 0,
    });
    assert.deepEqual(f, []);
  });
  test('heading skips, multiple h1, non-responsive viewport, overflow', () => {
    const f = pageFindings({
      title: 'A reasonable page title here',
      metaDescription: 'x'.repeat(100),
      viewport: 'width=1024',
      lang: 'en',
      headings: [{ level: 1, text: 'a' }, { level: 1, text: 'b' }, { level: 4, text: 'c' }],
      imagesTotal: 0,
      imagesMissingAlt: 0,
      mobileHorizontalOverflow: { scrollWidth: 1200, viewportWidth: 390 },
    });
    assert.deepEqual(codes(f), ['heading-levels-skipped', 'mobile-horizontal-scroll', 'multiple-h1', 'viewport-not-responsive']);
  });
  test('page text is cleaned and truncated', () => {
    assert.equal(clean('a\u0000b\nc', 10), 'a b c');
    assert.equal(clean('x'.repeat(1000), 50).length, 50);
  });
});

describe('transport and link checks', () => {
  test('http final url is HIGH no-https', () => {
    const f = transportFindings({ requestedUrl: 'http://a.com/', finalUrl: 'http://a.com/', httpStatus: 200, mixedContent: [] });
    assert.deepEqual(codes(f), ['no-https']);
  });
  test('mixed content and error status', () => {
    const f = transportFindings({ requestedUrl: 'https://a.com/', finalUrl: 'https://a.com/', httpStatus: 500, mixedContent: ['http://a.com/x.png'] });
    assert.deepEqual(codes(f), ['mixed-content', 'page-error-status']);
  });
  test('broken links', () => {
    assert.deepEqual(linkFindings([]), []);
    assert.equal(linkFindings([{ url: 'https://a.com/x', status: 200, broken: false }])[0].code, 'links-ok');
    const f = linkFindings([{ url: 'https://a.com/x', status: 404, broken: true }, { url: 'https://a.com/y', status: 200, broken: false }]);
    assert.equal(f[0].code, 'broken-links');
    assert.equal(f[0].evidence.broken[0].status, 404);
  });
});

describe('lighthouse mapping', () => {
  const lhr = {
    lighthouseVersion: '13.9.1',
    configSettings: { formFactor: 'mobile' },
    categories: {
      performance: { title: 'Performance', score: 0.42, auditRefs: [{ id: 'largest-contentful-paint', weight: 25 }, { id: 'info', weight: 0 }] },
      accessibility: { title: 'Accessibility', score: 0.95, auditRefs: [{ id: 'image-alt', weight: 10 }] },
      seo: { title: 'SEO', score: 0.8, auditRefs: [{ id: 'meta-description', weight: 1 }] },
      'best-practices': { title: 'Best Practices', score: null, auditRefs: [] },
    },
    audits: {
      'largest-contentful-paint': { id: 'largest-contentful-paint', title: 'Largest Contentful Paint', description: 'See [docs](https://x).', score: 0.1, scoreDisplayMode: 'numeric', displayValue: '6.1 s' },
      'image-alt': { id: 'image-alt', title: 'Images have alt', score: 1, scoreDisplayMode: 'binary' },
      'meta-description': { id: 'meta-description', title: 'No meta description', score: 0, scoreDisplayMode: 'binary' },
      info: { id: 'info', title: 'x', score: 0, scoreDisplayMode: 'informative' },
    },
  };
  test('scores are 0–100 ints or null', () => {
    assert.deepEqual(lighthouseScores(lhr), { performance: 42, accessibility: 95, seo: 80, bestPractices: null });
  });
  test('category findings + failing weighted audits only', () => {
    const f = lighthouseFindings(lhr);
    assert.deepEqual(codes(f), [
      'lighthouse-accessibility-score',
      'lighthouse-largest-contentful-paint',
      'lighthouse-meta-description',
      'lighthouse-performance-score',
      'lighthouse-seo-score',
    ]);
    assert.ok(f.every((x) => x.source === 'lighthouse'));
    assert.equal(f.find((x) => x.code === 'lighthouse-performance-score').severity, 'HIGH');
    assert.equal(f.find((x) => x.code === 'lighthouse-largest-contentful-paint').recommendation, 'See docs.');
  });
});

describe('robots.txt', () => {
  const fake = (status, body = '') => async () => ({ status, body: Buffer.from(body), headers: {} });
  test('generic disallow refuses our agent', async () => {
    const r = await loadRobots(new URL('https://a.com/'), { fetchImpl: fake(200, 'User-agent: *\nDisallow: /') });
    assert.equal(r.isAllowed('https://a.com/'), false);
  });
  test('specific group for our agent wins', async () => {
    const r = await loadRobots(new URL('https://a.com/'), {
      fetchImpl: fake(200, 'User-agent: *\nDisallow: /\n\nUser-agent: WebPilotSG-Audit\nAllow: /'),
    });
    assert.equal(r.isAllowed('https://a.com/'), true);
  });
  test('path-specific disallow', async () => {
    const r = await loadRobots(new URL('https://a.com/'), { fetchImpl: fake(200, 'User-agent: *\nDisallow: /private') });
    assert.equal(r.isAllowed('https://a.com/'), true);
    assert.equal(r.isAllowed('https://a.com/private/x'), false);
  });
  test('404 allows everything, 5xx refuses everything', async () => {
    assert.equal((await loadRobots(new URL('https://a.com/'), { fetchImpl: fake(404) })).isAllowed('https://a.com/'), true);
    assert.equal((await loadRobots(new URL('https://a.com/'), { fetchImpl: fake(503) })).isAllowed('https://a.com/'), false);
  });
});

describe('worker auth', () => {
  test('timing-safe bearer check', () => {
    const t = 'a'.repeat(32);
    assert.equal(tokenMatches(`Bearer ${t}`, t), true);
    assert.equal(tokenMatches(`Bearer ${t}x`, t), false);
    assert.equal(tokenMatches(t, t), false);
    assert.equal(tokenMatches(undefined, t), false);
    assert.equal(tokenMatches('Bearer ', ''), false);
  });
});

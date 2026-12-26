import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { selectPages, checkPages, mergeSiteFacts, pagesFindings } from '../src/pages.js';

const HOME = 'https://www.shop.sg/';
const robots = { isAllowed: () => true };
const link = (path, text = '', menu = false) => ({ href: new URL(path, HOME).toString(), text, menu });
const pick = (links, { limit = 4, r = robots } = {}) => selectPages(links, HOME, r, limit).map((p) => `${p.label} ${new URL(p.url).pathname}`);

describe('choosing pages', () => {
  test('important kinds first, overview page before single items', () => {
    assert.deepEqual(pick([link('/blog', 'Blog', true), link('/products/red-shoes'), link('/products'), link('/about-us'), link('/page-7', 'Contact us')]),
      ['Contact /page-7', 'Products /products', 'About /about-us', 'Blog /blog']);
  });
  test('legal pages are not services, but a bakery can sell cookies', () => {
    assert.deepEqual(pick([link('/policies/terms-of-service', 'Terms of service', true), link('/cookies', 'Cookies', true)]), ['Cookies /cookies']);
  });
  test('respects the limit', () => {
    assert.equal(pick(['contact', 'services', 'shop', 'faq', 'about', 'pricing'].map((p) => link(`/${p}`))).length, 4);
  });
  test('never opens pages that could change something, files or other sites', () => {
    assert.deepEqual(pick([
      link('/shop/?add-to-cart=5', 'Shop'), link('/cart', 'Cart', true), link('/my-account', 'Account', true), link('/logout', 'Services'), link('/services/log-out'),
      link('/menu.pdf', 'Menu'), link('https://other.sg/contact'), link('mailto:contact@shop.sg'), link('tel:61234567', 'Contact'), link('http://10.0.0.1/contact'),
      link('/privacy-policy', 'Privacy', true), link('/random', 'Random'), link('/shop/add_to_cart/5'), link('/wp-admin/contact'), link('/search', 'Search', true), link('/customer_authentication/redirect', 'Shop'),
    ]), []);
  });
  test('skips the home page, duplicates and pages robots.txt disallows', () => {
    assert.deepEqual(pick([link('/', 'Shop'), link('/#contact', 'Contact'), link('/index.html', 'Shop'), link('/contact'), link('/contact/#map', 'Find us')]), ['Contact /contact']);
    assert.deepEqual(pick([link('/contact')], { r: { isAllowed: () => false } }), []);
  });
});

const good = (over = {}) => ({
  finalUrl: `${HOME}contact`, status: 200, mixed: false, textSizes: { total: 100, small: 0 },
  data: { title: 'Contact Shop', metaDescription: 'd'.repeat(80), viewport: 'width=device-width', lang: 'en', headings: [{ level: 1, text: 'Contact' }] },
  siteData: { forms: [], jsonLd: [], libraries: {}, contact: { phone: true, address: true, hours: false }, faq: false },
  ...over,
});
const run = (results, { timeLeft = () => 30000, r = robots } = {}) => {
  const opened = [];
  const selected = results.map((_, i) => ({ label: `P${i}`, url: `${HOME}p${i}` }));
  return checkPages(selected, {
    robots: r, homeUrl: HOME, homeTitle: 'Shop', timeLeft,
    open: async (url) => {
      opened.push(url);
      const x = results[opened.length - 1];
      if (x instanceof Error) throw x;
      return x;
    },
  }).then((pages) => ({ pages, opened }));
};

describe('checking pages', () => {
  test('good page has no problems', async () => {
    const { pages: [p] } = await run([good()]);
    assert.deepEqual([p.checked, p.problems], [true, []]);
    assert.deepEqual(pagesFindings([p]), []);
  });
  test('reports each kind of problem', async () => {
    const { pages } = await run([good({
      mixed: true, textSizes: { total: 10, small: 9 },
      data: { title: 'Shop', headings: [], mobileHorizontalOverflow: { scrollWidth: 900, viewportWidth: 390 } },
      siteData: { ...good().siteData, forms: [{ action: 'http://shop.sg/send' }] },
    })]);
    assert.deepEqual(pages[0].problems.sort(), ['insecure-form', 'missing-description', 'missing-heading', 'not-made-for-phones', 'not-secure', 'same-title', 'small-text', 'too-wide']);
    assert.deepEqual(pagesFindings(pages).map((f) => f.code), ['other-pages-not-secure', 'other-pages-mobile', 'other-pages-search']);
  });
  test('broken page is an error; blocked, failed or off-site pages are only "not checked"', async () => {
    const { pages } = await run([good({ status: 404 }), good({ status: 403 }), good({ status: 503 }), new Error('timeout'), good({ finalUrl: 'https://other.sg/' })]);
    assert.deepEqual(pages.map((p) => p.checked), [true, false, false, false, false]);
    const [f] = pagesFindings(pages);
    assert.deepEqual([f.code, f.evidence], ['other-pages-error', { checked: 1, pages: ['/p0 (page-error)'] }]);
  });
  test('a link that leads back to the home page is dropped', async () => {
    assert.deepEqual((await run([good({ finalUrl: 'https://shop.sg' })])).pages, []);
  });
  test('stops opening pages when time runs out', async () => {
    let left = 20000;
    const { pages, opened } = await run([good(), good()], { timeLeft: () => { const v = left; left = 1000; return v; } });
    assert.equal(opened.length, 1);
    assert.deepEqual(pages.map((p) => p.checked), [true, false]);
  });
  test('facts found on other pages count for the whole site', async () => {
    const { pages } = await run([good({ siteData: { ...good().siteData, faq: true, forms: [{ action: 'http://shop.sg/x' }], jsonLd: ['{"@type":"Store","address":"1 Road"}'] } }), new Error('x')]);
    const home = {
      security: { outdatedSoftware: ['jQuery 1.9.0'], forms: { total: 1, insecure: 0 }, email: null }, mobile: {}, search: { businessDetails: false, sitemap: true },
      ai: { structuredTypes: [], contact: { phone: false, address: false, hours: false }, faq: false, blockedTools: [] },
    };
    const m = mergeSiteFacts(home, pages);
    assert.deepEqual([m.ai.contact, m.ai.faq, m.ai.structuredTypes, m.search], [{ phone: true, address: true, hours: false }, true, ['Store'], { businessDetails: true, sitemap: true }]);
    assert.deepEqual(m.security, { outdatedSoftware: ['jQuery 1.9.0'], forms: { total: 2, insecure: 1 }, email: null });
  });
});

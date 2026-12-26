import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import {
  checkTls, checkEmailProtection, checkSitemap, mainDomain, readStructuredData, outdatedLibraries, announcedVersions,
  unsafeSessionCookies, insecureForms, siteFacts, siteFindings,
} from '../src/site-checks.js';
import { loadRobots } from '../src/robots.js';
import { pageFindings } from '../src/checks.js';
import { UrlRefusedError } from '../src/url-safety.js';

describe('certificate and encryption', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'webpilot-tls-'));
  const servers = [];
  let cert;
  const start = (options) => new Promise((resolve) => {
    const server = tls.createServer({ ...cert, ...options }, (s) => s.on('error', () => {}).end());
    server.on('tlsClientError', () => {});
    server.listen(0, '127.0.0.1', () => { servers.push(server); resolve(server.address().port); });
  });
  before(() => {
    const [key, crt] = [path.join(dir, 'k'), path.join(dir, 'c')];
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', crt, '-days', '40',
      '-subj', '/CN=shop.sg', '-addext', 'subjectAltName=DNS:shop.sg'], { stdio: 'ignore' });
    cert = { key: fs.readFileSync(key), cert: fs.readFileSync(crt) };
  });
  after(() => {
    servers.forEach((s) => s.close());
    fs.rmSync(dir, { recursive: true, force: true });
  });
  // `address` bypasses DNS so the test can use a local server.
  const check = (port, now) => checkTls('shop.sg', { address: '127.0.0.1', port, ca: cert.cert, timeoutMs: 3000, now });

  test('modern server: days left, old encryption refused', async () => {
    assert.deepEqual(await check(await start({ minVersion: 'TLSv1.2' })), { certificateDaysLeft: 39, certificateExpiring: false, oldEncryption: false });
  });
  test('server that still accepts TLS 1.0 is recognised', async () => {
    assert.equal((await check(await start({ minVersion: 'TLSv1', ciphers: 'DEFAULT@SECLEVEL=0' }))).oldEncryption, true);
  });
  test('warns when a normal certificate is nearly due', async () => {
    const port = await start({ minVersion: 'TLSv1.2' });
    assert.equal((await check(port, Date.now() + 34 * 86400000)).certificateExpiring, true);
  });
  test('unreachable server gives no answer instead of a guess', async () => {
    assert.deepEqual(await check(1), { certificateDaysLeft: null, certificateExpiring: null, oldEncryption: null });
  });
  test('refuses private addresses like every other connection', async () => {
    await assert.rejects(checkTls('shop.sg', { resolver: async () => ['10.0.0.5'] }), UrlRefusedError);
  });
});

describe('email protection', () => {
  const fail = (code) => Object.assign(new Error(code), { code });
  const dnsWith = ({ mx = [{ exchange: 'mail.shop.sg' }], txt = [], dmarc = [] }) => ({
    resolveMx: async (d) => { assert.equal(d, 'shop.com.sg'); return mx; },
    resolveTxt: async (d) => {
      const v = d.startsWith('_dmarc.') ? dmarc : txt;
      if (v instanceof Error) throw v;
      return v;
    },
  });
  const run = (records) => checkEmailProtection('www.shop.com.sg', { dnsResolver: dnsWith(records) });

  test('reads SPF and the DMARC policy, joining split records', async () => {
    assert.deepEqual(await run({ txt: [['v=spf1 ', 'include:x -all']], dmarc: [['v=DMARC1; p=', 'reject']] }), { spf: true, dmarc: 'enforced' });
    assert.deepEqual(await run({ dmarc: [['v=DMARC1; p=none; sp=reject']] }), { spf: false, dmarc: 'monitor' });
  });
  test('missing record is "missing"; a failed lookup is unknown', async () => {
    assert.deepEqual(await run({ txt: fail('ENODATA'), dmarc: fail('ENOTFOUND') }), { spf: false, dmarc: 'missing' });
    assert.deepEqual(await run({ txt: fail('ETIMEOUT'), dmarc: fail('ESERVFAIL') }), { spf: null, dmarc: null });
  });
  test('does not apply when the domain receives no email', async () => {
    assert.equal(await run({ mx: [] }), null);
    assert.equal(await run({ mx: [{ exchange: '' }] }), null);
  });
  test('main domain', () => {
    for (const [host, want] of [['www.shop.com.sg', 'shop.com.sg'], ['a.b.shop.sg', 'shop.sg'], ['shop.com', 'shop.com']]) assert.equal(mainDomain(host), want);
  });
});

describe('robots, sitemap and AI tools', () => {
  const robotsFor = (body) => loadRobots(new URL('https://shop.sg/'), { fetchImpl: async () => ({ status: 200, body: Buffer.from(body) }) });
  const res = (status, body = '') => ({ status, body: Buffer.from(body) });

  test('lists sitemaps and answers for a named tool', async () => {
    const r = await robotsFor('User-agent: *\nAllow: /\n\nUser-agent: PerplexityBot\nDisallow: /\n\nSitemap: https://shop.sg/map.xml');
    assert.deepEqual(r.sitemaps, ['https://shop.sg/map.xml']);
    assert.equal(r.isAllowed('https://shop.sg/'), true);
    assert.equal(r.isAllowed('https://shop.sg/', 'PerplexityBot'), false);
    assert.equal(r.isAllowed('https://shop.sg/', 'OAI-SearchBot'), true);
  });
  test('sitemap found, absent, and unknown', async () => {
    const robots = { isAllowed: () => true };
    const run = (fetchImpl) => checkSitemap('https://shop.sg/', robots, { fetchImpl });
    assert.equal(await run(async (u) => (u.endsWith('/wp-sitemap.xml') ? res(200, '<sitemapindex>') : res(404))), true);
    assert.equal(await run(async () => res(200, '<html>Not found</html>')), false);
    assert.equal(await run(async () => res(403)), null);
    assert.equal(await run(async () => { throw new Error('down'); }), null);
  });
  test('sitemap respects robots.txt and refuses private addresses', async () => {
    const asked = [];
    const fetchImpl = async (u) => { asked.push(u); return res(404); };
    await checkSitemap('https://shop.sg/', { isAllowed: () => false, sitemaps: ['http://10.0.0.1/x.xml'] }, { fetchImpl });
    assert.deepEqual(asked, []);
  });
});

describe('page facts', () => {
  test('structured data: nested graphs, bad JSON, microdata', () => {
    const jsonLd = ['{bad', JSON.stringify({ '@graph': [{ '@type': ['Store', 'https://schema.org/Organization'], address: { streetAddress: '1 Road' } }] })];
    assert.deepEqual(readStructuredData({ jsonLd, microdataTypes: ['https://schema.org/Product'] }), { types: ['Store', 'Organization', 'Product'], address: true });
    assert.deepEqual(readStructuredData({ jsonLd: ['{"@type":"WebSite"}'] }), { types: ['WebSite'], address: false });
  });
  test('only versions with known weaknesses are listed', () => {
    assert.deepEqual(outdatedLibraries({ jquery: '3.4.1', jqueryUi: '1.13.2', bootstrap: '4.1.0' }), ['jQuery 3.4.1', 'Bootstrap 4.1.0']);
    assert.deepEqual(outdatedLibraries({ jquery: '3.7.1', bootstrap: '3.4.1', angularjs: null }), []);
    assert.deepEqual(outdatedLibraries({ jquery: '<script>1.2' }), []);
    assert.deepEqual(outdatedLibraries(undefined), []);
  });
  test('announced versions need a version number', () => {
    assert.deepEqual(announcedVersions({ headers: { server: 'cloudflare', 'x-powered-by': 'PHP/7.4.3' }, generator: 'WordPress 6.1' }), ['PHP/7.4.3', 'WordPress 6.1']);
  });
  test('session cookies: own site only, names only, marketing and csrf cookies ignored', () => {
    const c = (name, extra = {}) => ({ name, value: 'SECRET', domain: '.shop.sg', secure: true, httpOnly: false, ...extra });
    const out = unsafeSessionCookies([c('PHPSESSID'), c('connect.sid', { httpOnly: true }), c('csrf_session'), c('sbjs_session'), c('_ga'), c('session', { domain: '.other.com' })], 'www.shop.sg');
    assert.deepEqual(out, ['PHPSESSID']);
  });
  test('insecure forms', () => {
    const form = (action, extra = {}) => ({ action, password: false, get: false, ...extra });
    assert.equal(insecureForms([form(''), form('/send'), form('https://x.sg/a'), form('javascript:void(0)')], 'https://shop.sg/'), 0);
    assert.equal(insecureForms([form('http://shop.sg/send'), form('/login', { password: true, get: true })], 'https://shop.sg/'), 2);
    assert.equal(insecureForms([form('')], 'http://shop.sg/'), 1);
  });
  test('H1 without text is reported, not passed', () => {
    const codes = pageFindings({ headings: [{ level: 1, text: ' ' }] }).map((x) => x.code);
    assert.ok(codes.includes('empty-h1') && !codes.includes('missing-h1'));
  });
});

describe('site findings', () => {
  const good = {
    finalUrl: 'https://www.shop.sg/', headers: { 'x-content-type-options': 'nosniff' }, cookies: [], robots: { isAllowed: () => true },
    data: {
      canonical: 'https://shop.sg/', ogTitle: 'Shop', ogImage: '/a.png', forms: [], libraries: {}, faq: true, contact: { phone: true, address: true, hours: true },
      jsonLd: ['{"@type":"Store","address":"1 Road"}'],
    },
    textSizes: { total: 100, small: 40 },
    network: { tls: { certificateDaysLeft: 60, certificateExpiring: false, oldEncryption: false }, email: { spf: true, dmarc: 'enforced' }, sitemap: true },
  };
  const codes = (input) => siteFindings(siteFacts(input)).map((x) => x.code);

  test('a good site has none', () => assert.deepEqual(codes(good), []));
  test('unknown facts never become findings', () => {
    assert.deepEqual(codes({ ...good, textSizes: null, network: { tls: null, email: null, sitemap: null } }), []);
  });
  test('problems are reported', () => {
    const out = codes({
      ...good, headers: { server: 'nginx/1.18.0' }, robots: { isAllowed: (_u, bot) => bot !== 'OAI-SearchBot' }, textSizes: { total: 100, small: 41 },
      data: { ...good.data, canonical: 'https://elsewhere.com/', ogImage: null, faq: false, jsonLd: [] },
      network: { tls: { certificateDaysLeft: 5, certificateExpiring: true, oldEncryption: true }, email: { spf: true, dmarc: 'monitor' }, sitemap: false },
    });
    assert.deepEqual(out, ['certificate-expiring', 'dmarc-monitor-only', 'old-encryption', 'missing-nosniff', 'announced-versions', 'small-text',
      'missing-sitemap', 'canonical-elsewhere', 'missing-social-preview', 'missing-business-details', 'ai-tools-blocked', 'missing-structured-data', 'missing-faq']);
  });
});

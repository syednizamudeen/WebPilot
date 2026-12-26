import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  isPublicIp,
  parseAndCheckUrl,
  resolveAndValidate,
  checkUrl,
  assertHostnameAllowed,
  UrlRefusedError,
} from '../src/url-safety.js';

const fakeResolver = (table) => async (host) => {
  if (!(host in table)) throw new Error('ENOTFOUND');
  return table[host];
};

describe('isPublicIp', () => {
  const blocked = [
    '0.0.0.0', '0.1.2.3', '10.0.0.1', '10.255.255.255', '100.64.0.1', '100.127.255.254',
    '127.0.0.1', '127.1.2.3', '169.254.169.254', '169.254.0.1', '172.16.0.1', '172.31.255.255',
    '172.18.0.2', // typical Docker bridge
    '192.0.0.8', '192.0.2.1', '192.88.99.1', '192.168.1.1', '198.18.0.1', '198.19.255.255',
    '198.51.100.7', '203.0.113.9', '224.0.0.1', '239.255.255.250', '240.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:8.8.8.8', '64:ff9b::a00:1',
    'fc00::1', 'fd12:3456::1', 'fe80::1', 'fe80::1%eth0', 'ff02::1', '2001:db8::1', '2001::1',
    '2002:7f00:1::1', '3fff::1', '100::1',
    'not-an-ip', '', '1.2.3',
  ];
  for (const ip of blocked) test(`refuses ${ip || '(empty)'}`, () => assert.equal(isPublicIp(ip), false));

  const allowed = ['8.8.8.8', '1.1.1.1', '93.184.215.14', '172.15.255.255', '172.32.0.1', '100.63.255.255',
    '100.128.0.1', '2606:4700:4700::1111', '2a00:1450:4001:81b::200e', '2404:6800:4003:c00::64'];
  for (const ip of allowed) test(`allows ${ip}`, () => assert.equal(isPublicIp(ip), true));
});

describe('parseAndCheckUrl', () => {
  const refused = [
    'ftp://example.com/', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,hi', 'ws://example.com/',
    'gopher://example.com/', 'http://localhost/', 'http://LOCALHOST./', 'http://foo.localhost/',
    'http://127.0.0.1/', 'http://2130706433/', 'http://0x7f.0.0.1/', 'http://0177.0.0.1/', 'http://127.1/',
    'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:a9fe:a9fe]/', 'http://[fd00::1]/', 'http://[fe80::1]/', 'http://10.1.2.3/',
    'http://192.168.0.10/', 'http://172.20.0.5/', 'http://100.100.100.200/', 'http://0.0.0.0/',
    'http://webpilot-postgres:5432/', 'http://webpilot-postgres/', 'http://backend:4000/', 'http://browser-worker/',
    'http://host.docker.internal/', 'http://metadata.google.internal/', 'http://printer.local/',
    'http://router.home.arpa/', 'http://example.test/', 'http://user:pass@example.com/', 'http://example.com:8080/',
    'https://example.com:22/', 'http://example.com:6379/', 'not a url', '',
  ];
  for (const u of refused) {
    test(`refuses ${u || '(empty)'}`, () => assert.throws(() => parseAndCheckUrl(u), UrlRefusedError));
  }
  const ok = ['https://example.com/', 'http://example.com', 'https://www.example.com:443/path?q=1', 'http://example.com:80/', 'https://8.8.8.8/'];
  for (const u of ok) test(`accepts ${u}`, () => assert.ok(parseAndCheckUrl(u)));
});

describe('assertHostnameAllowed', () => {
  test('normalises trailing dot and case', () => assert.equal(assertHostnameAllowed('Example.COM.'), 'example.com'));
  test('refuses bracketed loopback', () => assert.throws(() => assertHostnameAllowed('[::1]'), UrlRefusedError));
});

describe('resolveAndValidate (DNS)', () => {
  test('accepts a name whose records are all public', async () => {
    const r = fakeResolver({ 'good.example.com': ['93.184.215.14', '2606:2800:21f:cb07:6820:80da:af6b:8b2c'] });
    assert.deepEqual(await resolveAndValidate('good.example.com', { resolver: r }), ['93.184.215.14', '2606:2800:21f:cb07:6820:80da:af6b:8b2c']);
  });
  test('refuses a name that resolves to loopback', async () => {
    const r = fakeResolver({ 'evil.example.com': ['127.0.0.1'] });
    await assert.rejects(resolveAndValidate('evil.example.com', { resolver: r }), UrlRefusedError);
  });
  test('refuses a name with ANY private record among public ones', async () => {
    const r = fakeResolver({ 'mixed.example.com': ['8.8.8.8', '10.0.0.5'] });
    await assert.rejects(resolveAndValidate('mixed.example.com', { resolver: r }), /non-public/);
  });
  test('refuses metadata IP via DNS', async () => {
    const r = fakeResolver({ 'meta.example.com': ['169.254.169.254'] });
    await assert.rejects(resolveAndValidate('meta.example.com', { resolver: r }), UrlRefusedError);
  });
  test('refuses IPv6-only private answers (ULA, mapped)', async () => {
    const r = fakeResolver({ 'v6.example.com': ['fd00::5'], 'mapped.example.com': ['::ffff:192.168.1.1'] });
    await assert.rejects(resolveAndValidate('v6.example.com', { resolver: r }), UrlRefusedError);
    await assert.rejects(resolveAndValidate('mapped.example.com', { resolver: r }), UrlRefusedError);
  });
  test('refuses a name that does not resolve', async () => {
    await assert.rejects(resolveAndValidate('nx.example.com', { resolver: fakeResolver({}) }), /Could not resolve/);
  });
  test('refuses an empty answer', async () => {
    await assert.rejects(resolveAndValidate('empty.example.com', { resolver: async () => [] }), /no DNS records/);
  });
  test('times out a hanging resolver', async () => {
    const hang = () => new Promise(() => {});
    await assert.rejects(resolveAndValidate('slow.example.com', { resolver: hang, timeoutMs: 50 }), /timeout/);
  });
  test('IP literal skips DNS but is still validated', async () => {
    let called = false;
    const r = async () => {
      called = true;
      return ['8.8.8.8'];
    };
    assert.deepEqual(await resolveAndValidate('8.8.8.8', { resolver: r }), ['8.8.8.8']);
    assert.equal(called, false);
  });
  test('checkUrl combines syntax and DNS', async () => {
    const r = fakeResolver({ 'shop.example.com': ['192.168.0.2'] });
    await assert.rejects(checkUrl('https://shop.example.com/', { resolver: r }), UrlRefusedError);
  });
});

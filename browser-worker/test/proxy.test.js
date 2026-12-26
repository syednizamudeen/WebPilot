// Egress proxy tests. Uses a local HTTP "origin" server and an injected resolver that maps
// a public-looking name to it, proving the proxy connects to the VALIDATED address only.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { startEgressProxy, parseAuthority } from '../src/proxy.js';
import { ALLOWED_PORTS } from '../src/url-safety.js';

function proxyGet(proxyPort, absoluteUrl) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: proxyPort, method: 'GET', path: absoluteUrl, headers: { host: URL.canParse(absoluteUrl) ? new URL(absoluteUrl).host : 'proxy' } });
    req.on('response', (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, body }));
      res.on('error', () => resolve({ status: res.statusCode, body, aborted: true }));
    });
    req.on('error', reject);
    req.end();
  });
}

function proxyConnect(proxyPort, authority) {
  return new Promise((resolve, reject) => {
    const s = net.connect(proxyPort, '127.0.0.1', () => s.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`));
    let buf = '';
    s.on('data', (c) => {
      buf += c.toString();
      if (buf.includes('\r\n\r\n')) {
        s.destroy();
        resolve(buf.split('\r\n')[0]);
      }
    });
    s.on('error', reject);
    s.on('close', () => resolve(buf.split('\r\n')[0]));
  });
}

describe('parseAuthority', () => {
  test('parses host:port and [v6]:port', () => {
    assert.deepEqual(parseAuthority('example.com:443'), { hostname: 'example.com', port: 443 });
    assert.deepEqual(parseAuthority('[::1]:443'), { hostname: '[::1]', port: 443 });
    assert.equal(parseAuthority('example.com:443/x'), null);
  });
});

describe('egress proxy', () => {
  let proxy;
  const resolverCalls = [];
  // Every name resolves to a public address except the "rebind" ones.
  const resolver = async (host) => {
    resolverCalls.push(host);
    if (host === 'rebind.example.com') return ['127.0.0.1'];
    if (host === 'mixed.example.com') return ['8.8.8.8', '10.0.0.1'];
    return ['203.0.113.10']; // documentation range → must be refused too
  };

  before(async () => {
    proxy = await startEgressProxy({ resolver });
  });
  after(async () => proxy.close());

  test('refuses plain HTTP to loopback IP literal', async () => {
    const r = await proxyGet(proxy.port, 'http://127.0.0.1/');
    assert.equal(r.status, 403);
  });
  test('refuses plain HTTP to metadata endpoint', async () => {
    const r = await proxyGet(proxy.port, 'http://169.254.169.254/latest/meta-data/');
    assert.equal(r.status, 403);
  });
  test('refuses a hostname that resolves to loopback (rebinding)', async () => {
    const r = await proxyGet(proxy.port, 'http://rebind.example.com/');
    assert.equal(r.status, 403);
  });
  test('refuses a hostname with a mixed public/private answer', async () => {
    const r = await proxyGet(proxy.port, 'http://mixed.example.com/');
    assert.equal(r.status, 403);
  });
  test('refuses docker service names', async () => {
    assert.equal((await proxyGet(proxy.port, 'http://webpilot-postgres/')).status, 403);
    assert.equal((await proxyGet(proxy.port, 'http://backend/')).status, 403);
  });
  test('refuses non-web ports', async () => {
    const r = await proxyGet(proxy.port, 'http://example.com:6379/');
    assert.equal(r.status, 403);
  });
  test('refuses CONNECT to private targets and odd ports', async () => {
    assert.match(await proxyConnect(proxy.port, '127.0.0.1:443'), /403/);
    assert.match(await proxyConnect(proxy.port, '[::1]:443'), /403/);
    assert.match(await proxyConnect(proxy.port, '169.254.169.254:443'), /403/);
    assert.match(await proxyConnect(proxy.port, 'rebind.example.com:443'), /403/);
    assert.match(await proxyConnect(proxy.port, 'example.com:22'), /403/);
    assert.match(await proxyConnect(proxy.port, 'webpilot-postgres:5432'), /403/);
  });
  test('refuses requests that are not absolute-form', async () => {
    const r = await proxyGet(proxy.port, '/relative');
    assert.equal(r.status, 400);
  });
  test('records blocked attempts', () => {
    assert.ok(proxy.stats.blocked.length > 5);
  });
});

describe('egress proxy forwarding to the validated address', () => {
  let origin;
  let originPort;
  before(async () => {
    origin = http.createServer((req, res) => {
      if (req.url === '/big') {
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        res.end(Buffer.alloc(64 * 1024));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(`hello ${req.headers.host}`);
    });
    await new Promise((r) => origin.listen(0, '127.0.0.1', r));
    originPort = origin.address().port;
  });
  after(() => new Promise((r) => origin.close(r)));

  // The dialer stands in for the network: it records which IP the proxy asked for and
  // connects to the local origin instead. The policy itself is NOT weakened.
  const makeProxy = (dialed, limits) =>
    startEgressProxy({
      resolver: async () => ['93.184.215.14'],
      dial: ({ host, port }) => {
        dialed.push({ host, port });
        return net.connect(originPort, '127.0.0.1');
      },
      limits,
    });

  test('forwards plain HTTP to exactly the validated IP, keeping the Host header', async () => {
    const dialed = [];
    const proxy = await makeProxy(dialed);
    try {
      const r = await proxyGet(proxy.port, 'http://site.example.com/');
      assert.equal(r.status, 200);
      assert.equal(r.body, 'hello site.example.com');
      assert.deepEqual(dialed, [{ host: '93.184.215.14', port: 80 }]);
    } finally {
      await proxy.close();
    }
  });
  test('CONNECT tunnels go to exactly the validated IP', async () => {
    const dialed = [];
    const proxy = await makeProxy(dialed);
    try {
      assert.match(await proxyConnect(proxy.port, 'site.example.com:443'), /200/);
      assert.deepEqual(dialed, [{ host: '93.184.215.14', port: 443 }]);
    } finally {
      await proxy.close();
    }
  });
  test('cuts off a response larger than the per-response limit', async () => {
    const proxy = await makeProxy([], { maxResponseBytes: 1024 });
    try {
      const r = await proxyGet(proxy.port, 'http://site.example.com/big').catch(() => ({ aborted: true }));
      assert.ok(r.aborted || (r.body ?? '').length < 64 * 1024);
      assert.ok(proxy.stats.blocked.some((b) => /size/.test(b.reason)));
    } finally {
      await proxy.close();
    }
  });
  test('allowed ports are only 80 and 443', () => assert.deepEqual([...ALLOWED_PORTS], [80, 443]));
});

describe('request budget', () => {
  test('returns 429 once the per-audit request budget is spent', async () => {
    const proxy = await startEgressProxy({ resolver: async () => ['127.0.0.1'], limits: { maxRequests: 2 } });
    try {
      await proxyGet(proxy.port, 'http://a.example.com/');
      await proxyGet(proxy.port, 'http://b.example.com/');
      const third = await proxyGet(proxy.port, 'http://c.example.com/');
      assert.equal(third.status, 429);
    } finally {
      await proxy.close();
    }
  });
});

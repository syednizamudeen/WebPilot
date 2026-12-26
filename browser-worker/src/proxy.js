// In-process egress proxy. Chromium (Playwright) and Lighthouse's Chrome are both
// started with --proxy-server pointing here, so EVERY request they make — the page,
// redirects, sub-resources, iframes, fetch/XHR, navigations — arrives here first.
//
// For each request the proxy:
//   1. parses the target, allows only ports 80/443,
//   2. resolves the hostname itself and validates EVERY A/AAAA record,
//   3. opens the TCP connection to that exact validated IP (no second DNS lookup),
// so DNS rebinding and "redirect to 169.254.169.254" tricks cannot reach private space.
//
// It also enforces per-audit limits: request count, bytes per response/tunnel, total bytes.
import http from 'node:http';
import net from 'node:net';
import { assertHostnameAllowed, resolveAndValidate, ALLOWED_PORTS, UrlRefusedError } from './url-safety.js';

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

export const DEFAULT_PROXY_LIMITS = Object.freeze({
  maxRequests: 1500, // HTTP requests + CONNECT tunnels per audit
  maxResponseBytes: 15 * 1024 * 1024, // per plain-HTTP response
  maxTunnelBytes: 40 * 1024 * 1024, // per HTTPS tunnel (HTTP/2 multiplexes many requests in one)
  maxTotalBytes: 200 * 1024 * 1024, // per audit, all traffic
  connectTimeoutMs: 10000,
  idleTimeoutMs: 30000,
});

/** Parse "host:port" / "[v6]:port" from a CONNECT request line. */
export function parseAuthority(authority) {
  let url;
  try {
    url = new URL(`http://${authority}`);
  } catch {
    return null;
  }
  if (url.pathname !== '/' || url.search || url.username) return null;
  const port = Number(url.port || 0);
  return { hostname: url.hostname, port };
}

/**
 * Start a proxy on 127.0.0.1 (random port). Returns { port, url, stats, close }.
 * `resolver` and `dial` (opens the TCP socket to the validated IP) are injectable for tests.
 */
const defaultDial = ({ host, port }) => net.connect({ host, port, family: net.isIP(host) });

export async function startEgressProxy({ resolver, limits = {}, logger = null, dial = defaultDial } = {}) {
  const lim = { ...DEFAULT_PROXY_LIMITS, ...limits };
  const stats = { requests: 0, tunnels: 0, blocked: [], totalBytes: 0, budgetExceeded: false };
  const sockets = new Set();

  const block = (target, reason) => {
    if (stats.blocked.length < 50) stats.blocked.push({ target: String(target).slice(0, 200), reason });
    logger?.debug?.({ target, reason }, 'egress blocked');
  };
  const countBytes = (n) => {
    stats.totalBytes += n;
    if (stats.totalBytes > lim.maxTotalBytes) {
      stats.budgetExceeded = true;
      return false;
    }
    return true;
  };
  const overRequestLimit = () => {
    stats.requests += 1;
    return stats.requests > lim.maxRequests;
  };

  async function validateTarget(hostname, port) {
    if (!ALLOWED_PORTS.includes(port)) throw new UrlRefusedError(`Port ${port} is not allowed`);
    assertHostnameAllowed(hostname);
    const [address] = await resolveAndValidate(hostname, { resolver });
    return address;
  }

  const server = http.createServer(async (req, res) => {
    // Plain HTTP, absolute-form request: "GET http://host/path HTTP/1.1"
    let target;
    try {
      target = new URL(req.url);
    } catch {
      res.writeHead(400).end('Bad proxy request');
      return;
    }
    if (target.protocol !== 'http:' || target.username || target.password) {
      block(req.url, 'scheme/credentials');
      res.writeHead(403, { 'x-webpilot-egress': 'blocked' }).end('Blocked');
      return;
    }
    if (overRequestLimit() || stats.budgetExceeded) {
      block(req.url, 'request or byte budget exceeded');
      res.writeHead(429).end('Audit request budget exceeded');
      return;
    }
    const port = Number(target.port || 80);
    let address;
    try {
      address = await validateTarget(target.hostname, port);
    } catch (err) {
      block(req.url, err.message);
      // Marker header so the auditor can tell "our proxy refused" from "the site said 403".
      res.writeHead(403, { 'x-webpilot-egress': 'blocked' }).end('Blocked by WebPilot egress policy');
      return;
    }

    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) if (!HOP_BY_HOP.has(k)) headers[k] = v;
    headers.host = target.host;

    const upstream = http.request({
      host: address,
      port,
      family: net.isIP(address),
      method: req.method,
      path: `${target.pathname}${target.search}`,
      headers,
      // No agent: the socket comes only from dial() → the validated IP, never a pooled one.
      createConnection: () => dial({ host: address, port }),
      timeout: lim.idleTimeoutMs,
    });
    upstream.on('response', (up) => {
      const outHeaders = {};
      for (const [k, v] of Object.entries(up.headers)) if (!HOP_BY_HOP.has(k)) outHeaders[k] = v;
      const declared = Number(up.headers['content-length'] ?? 0);
      if (declared > lim.maxResponseBytes) {
        block(req.url, 'response too large');
        up.destroy();
        res.writeHead(502).end('Response too large');
        return;
      }
      res.writeHead(up.statusCode ?? 502, outHeaders);
      let size = 0;
      up.on('data', (chunk) => {
        size += chunk.length;
        if (size > lim.maxResponseBytes || !countBytes(chunk.length)) {
          block(req.url, 'response size limit');
          up.destroy();
          res.destroy();
          return;
        }
        res.write(chunk);
      });
      up.on('end', () => res.end());
      up.on('error', () => res.destroy());
    });
    upstream.on('timeout', () => upstream.destroy(new Error('upstream timeout')));
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502).end('Upstream error');
      else res.destroy();
    });
    req.pipe(upstream);
  });

  // HTTPS (and wss) arrive as CONNECT tunnels. TLS stays end-to-end between Chromium and
  // the site (certificates are verified by Chromium against the real hostname); we only
  // choose — and validate — the IP the tunnel goes to.
  server.on('connect', async (req, clientSocket, head) => {
    sockets.add(clientSocket);
    clientSocket.on('close', () => sockets.delete(clientSocket));
    clientSocket.on('error', () => {});
    const auth = parseAuthority(req.url);
    if (!auth) {
      block(req.url, 'bad CONNECT authority');
      clientSocket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      return;
    }
    if (overRequestLimit() || stats.budgetExceeded) {
      block(req.url, 'request or byte budget exceeded');
      clientSocket.end('HTTP/1.1 429 Too Many Requests\r\n\r\n');
      return;
    }
    let address;
    try {
      address = await validateTarget(auth.hostname, auth.port);
    } catch (err) {
      block(req.url, err.message);
      clientSocket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    stats.tunnels += 1;
    const upstream = dial({ host: address, port: auth.port });
    sockets.add(upstream);
    upstream.on('close', () => sockets.delete(upstream));
    const connectTimer = setTimeout(() => upstream.destroy(new Error('connect timeout')), lim.connectTimeoutMs);
    upstream.setTimeout(lim.idleTimeoutMs, () => upstream.destroy());
    clientSocket.setTimeout(lim.idleTimeoutMs, () => clientSocket.destroy());

    let tunnelBytes = 0;
    const meter = (chunk) => {
      tunnelBytes += chunk.length;
      if (tunnelBytes > lim.maxTunnelBytes || !countBytes(chunk.length)) {
        block(req.url, 'tunnel byte limit');
        upstream.destroy();
        clientSocket.destroy();
        return false;
      }
      return true;
    };

    upstream.on('connect', () => {
      clearTimeout(connectTimer);
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) upstream.write(head);
      upstream.on('data', (chunk) => {
        if (meter(chunk)) clientSocket.write(chunk);
      });
      clientSocket.on('data', (chunk) => {
        if (meter(chunk)) upstream.write(chunk);
      });
      upstream.on('end', () => clientSocket.end());
      clientSocket.on('end', () => upstream.end());
    });
    upstream.on('error', () => {
      clearTimeout(connectTimer);
      if (!clientSocket.destroyed) clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    });
    clientSocket.on('close', () => upstream.destroy());
  });

  // Upgrade requests (plain ws://) are refused outright.
  server.on('upgrade', (req, socket) => {
    block(req.url, 'websocket upgrade');
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  server.on('clientError', (_err, socket) => socket.destroy());

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();

  return {
    port,
    url: `http://127.0.0.1:${port}`,
    stats,
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

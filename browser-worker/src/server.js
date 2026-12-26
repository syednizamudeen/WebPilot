// Internal HTTP API (docs/architecture.md §6.3). Never publish this port.
//   POST /audit  { url }   Authorization: Bearer <BROWSER_WORKER_TOKEN>
//   GET  /health
import http from 'node:http';
import { tokenMatches } from './auth.js';
import { runAudit, AuditTimeoutError, SiteUnreachableError } from './auditor.js';
import { UrlRefusedError } from './url-safety.js';

const PORT = Number(process.env.PORT) || 4100;
const TOKEN = process.env.BROWSER_WORKER_TOKEN ?? '';
const MAX_CONCURRENCY = Math.max(1, Number(process.env.MAX_CONCURRENCY) || 1);

if (TOKEN.length < 16) {
  console.error('BROWSER_WORKER_TOKEN is missing or too short (min 16 chars). Run scripts/setup-secrets.sh.');
  process.exit(1);
}

// Minimal JSON logger. Never logs the token or page content.
const log = (level, obj, msg) => console.log(JSON.stringify({ level, time: new Date().toISOString(), msg, ...obj }));
const logger = {
  debug: () => {},
  info: (o, m) => log('info', o, m),
  warn: (o, m) => log('warn', o, m),
  error: (o, m) => log('error', o, m),
};

function send(res, status, body, extraHeaders = {}) {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(json),
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(json);
}

function readJson(req, limit = 8 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('Body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(Object.assign(new Error('Invalid JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

let active = 0;

const server = http.createServer(async (req, res) => {
  const path = (req.url ?? '').split('?')[0];

  if (req.method === 'GET' && path === '/health') {
    return send(res, 200, { status: 'ok', active, maxConcurrency: MAX_CONCURRENCY });
  }
  if (path !== '/audit') return send(res, 404, { error: 'Not found' });
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  if (!tokenMatches(req.headers.authorization, TOKEN)) return send(res, 401, { error: 'Unauthorized' });

  let body;
  try {
    body = await readJson(req);
  } catch (err) {
    return send(res, err.status ?? 400, { error: err.message });
  }
  if (typeof body?.url !== 'string' || body.url.length > 2048) {
    return send(res, 400, { error: 'Body must be {"url": "https://..."}' });
  }
  if (active >= MAX_CONCURRENCY) {
    return send(res, 429, { error: 'Browser worker is busy; retry later' }, { 'retry-after': '30' });
  }

  active += 1;
  const started = Date.now();
  let host = null;
  try {
    host = new URL(body.url).host;
  } catch {
    /* validated below */
  }
  try {
    const result = await runAudit(body.url, { logger });
    logger.info({ host, ms: Date.now() - started, findings: result.findings.length }, 'audit completed');
    return send(res, 200, result);
  } catch (err) {
    if (err instanceof UrlRefusedError) {
      logger.warn({ host, reason: err.message }, 'audit refused');
      return send(res, 422, { error: err.message });
    }
    if (err instanceof AuditTimeoutError) {
      logger.warn({ host }, 'audit timed out');
      return send(res, 504, { error: err.message });
    }
    if (err instanceof SiteUnreachableError) {
      logger.warn({ host, reason: err.message }, 'site unreachable');
      return send(res, 502, { error: err.message });
    }
    logger.error({ host, err: err?.message }, 'audit failed');
    return send(res, 500, { error: 'Audit failed inside the browser worker' });
  } finally {
    active -= 1;
  }
});

server.requestTimeout = 0; // audits are long; runAudit enforces its own deadline
server.headersTimeout = 10000;
server.listen(PORT, '0.0.0.0', () => logger.info({ port: PORT, maxConcurrency: MAX_CONCURRENCY }, 'browser worker listening'));

const shutdown = () => server.close(() => process.exit(0));
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

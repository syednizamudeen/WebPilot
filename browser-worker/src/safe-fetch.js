// Server-side HTTP client for robots.txt and link checks.
// Every hop (including redirects) is validated, and the TCP connection is made to
// the exact IP address that was validated, so DNS rebinding cannot redirect it.
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { parseAndCheckUrl, resolveAndValidate, portOf, normaliseHostname } from './url-safety.js';

export class FetchError extends Error {
  constructor(message, { status } = {}) {
    super(message);
    this.name = 'FetchError';
    this.status = status;
  }
}

/**
 * Fetch a URL safely. Returns { status, url, headers, body (Buffer), truncated }.
 * Redirects are followed manually (each target re-validated). Bodies are capped.
 */
export async function safeFetch(
  input,
  { method = 'GET', headers = {}, maxBytes = 512 * 1024, timeoutMs = 10000, maxRedirects = 5, resolver } = {},
) {
  let current = input;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const url = parseAndCheckUrl(current);
    const [address] = await resolveAndValidate(url.hostname, { resolver });
    const res = await requestOnce(url, address, { method, headers, maxBytes, timeoutMs });
    if (res.status >= 300 && res.status < 400 && res.headers.location) {
      current = new URL(res.headers.location, url).toString();
      continue;
    }
    return { ...res, url: url.toString() };
  }
  throw new FetchError('Too many redirects');
}

function requestOnce(url, address, { method, headers, maxBytes, timeoutMs }) {
  const isHttps = url.protocol === 'https:';
  const hostname = normaliseHostname(url.hostname);
  const lib = isHttps ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        host: address, // connect to the validated IP only
        port: portOf(url),
        family: net.isIP(address),
        method,
        path: `${url.pathname}${url.search}`,
        servername: isHttps && !net.isIP(hostname) ? hostname : undefined, // TLS SNI + cert check
        headers: { ...headers, host: url.host, accept: headers.accept ?? '*/*' },
        agent: false,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        let size = 0;
        let truncated = false;
        res.on('data', (chunk) => {
          if (truncated) return;
          size += chunk.length;
          if (size > maxBytes) {
            truncated = true;
            chunks.push(chunk.subarray(0, chunk.length - (size - maxBytes)));
            res.destroy();
            finish();
            return;
          }
          chunks.push(chunk);
        });
        const finish = () =>
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), truncated });
        res.on('end', finish);
        res.on('error', (err) => (truncated ? finish() : reject(new FetchError(err.message))));
      },
    );
    const deadline = setTimeout(() => req.destroy(new FetchError('Request timed out')), timeoutMs);
    req.on('timeout', () => req.destroy(new FetchError('Request timed out')));
    req.on('error', (err) => reject(err instanceof FetchError ? err : new FetchError(err.message)));
    req.on('close', () => clearTimeout(deadline));
    req.end();
  });
}

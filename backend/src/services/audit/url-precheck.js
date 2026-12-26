// Cheap URL check before an audit is queued. The browser worker does the full SSRF
// validation (DNS for every A/AAAA record, every redirect and sub-request); this only
// rejects obviously unusable input early so the operator gets an immediate answer.
import net from 'node:net';
import { unprocessable } from '../../lib/http-errors.js';

const PRIVATE_V4 = new net.BlockList();
for (const [a, p] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) PRIVATE_V4.addSubnet(a, p, 'ipv4');

const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa', '.arpa', '.localdomain'];

/**
 * Returns a normalised absolute URL string, or throws 422 with a plain-English reason.
 * Accepts "example.com" (assumes https://).
 */
export function precheckAuditUrl(input) {
  const raw = String(input ?? '').trim();
  if (!raw) throw unprocessable('No website URL to audit');
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw unprocessable('Website URL is not valid');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw unprocessable('Only http and https websites can be audited');
  if (url.username || url.password) throw unprocessable('Website URL must not contain a username or password');
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  if (![80, 443].includes(port)) throw unprocessable('Only standard web ports (80/443) can be audited');

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const ipFamily = net.isIP(host);
  if (ipFamily === 4 && PRIVATE_V4.check(host, 'ipv4')) throw unprocessable('Private or local addresses cannot be audited');
  if (ipFamily === 6) {
    // Public IPv6 literals are rare for small-business sites; leave the full check to the worker,
    // but refuse the obvious local ones here.
    if (/^(::1?|f[cd]|fe[89ab]|::ffff:)/.test(host)) throw unprocessable('Private or local addresses cannot be audited');
  }
  if (!ipFamily) {
    if (host === 'localhost' || !host.includes('.') || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) {
      throw unprocessable('Website host is not a public domain name');
    }
  }
  url.hash = '';
  return url.toString();
}

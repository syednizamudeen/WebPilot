// SSRF protection: decides whether a URL / host / IP may be contacted.
//
// Every outbound connection made by this service (Chromium via the egress proxy,
// Lighthouse's Chrome via the same proxy, robots.txt and link checks via safeFetch)
// is validated here. The rule is an ALLOW-list of public unicast space minus a
// deny-list of special-purpose ranges, so anything unusual is refused by default.
import net from 'node:net';
import dns from 'node:dns';

export class UrlRefusedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UrlRefusedError';
    this.refused = true;
  }
}

/** Ports Chromium may connect to. Only the standard web ports. */
export const ALLOWED_PORTS = Object.freeze([80, 443]);
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);

// --- IPv4: refuse every special-purpose range (IANA special-purpose registry). ---
const IPV4_DENY = [
  ['0.0.0.0', 8], //  "this network" / unspecified
  ['10.0.0.0', 8], // RFC1918 private
  ['100.64.0.0', 10], // CGNAT shared address space
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, incl. cloud metadata 169.254.169.254
  ['172.16.0.0', 12], // RFC1918 private (Docker default bridge networks live here)
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation TEST-NET-1
  ['192.31.196.0', 24], // AS112
  ['192.52.193.0', 24], // AMT
  ['192.88.99.0', 24], // deprecated 6to4 relay anycast
  ['192.168.0.0', 16], // RFC1918 private
  ['192.175.48.0', 24], // AS112 direct delegation
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation TEST-NET-2
  ['203.0.113.0', 24], // documentation TEST-NET-3
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved + 255.255.255.255 broadcast
];

// --- IPv6: allow only global unicast 2000::/3, then refuse special ranges inside it. ---
// Everything outside 2000::/3 (::, ::1, ::ffff:0:0/96 IPv4-mapped, 64:ff9b::/96 NAT64,
// fc00::/7 ULA, fe80::/10 link-local, ff00::/8 multicast, ...) is refused automatically.
const IPV6_GLOBAL = new net.BlockList();
IPV6_GLOBAL.addSubnet('2000::', 3, 'ipv6');
const IPV6_DENY = [
  ['2001::', 23], // IETF protocol assignments (Teredo 2001::/32, benchmarking, ORCHID)
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4 (embeds an IPv4 address, could point at private space)
  ['3fff::', 20], // documentation (RFC 9637)
];

const deny = new net.BlockList();
for (const [addr, prefix] of IPV4_DENY) deny.addSubnet(addr, prefix, 'ipv4');
for (const [addr, prefix] of IPV6_DENY) deny.addSubnet(addr, prefix, 'ipv6');

/** True only for a publicly routable unicast IP address. */
export function isPublicIp(address) {
  const family = net.isIP(address);
  if (family === 4) return !deny.check(address, 'ipv4');
  if (family === 6) {
    const a = address.toLowerCase().split('%')[0]; // strip zone id
    if (!IPV6_GLOBAL.check(a, 'ipv6')) return false;
    return !deny.check(a, 'ipv6');
  }
  return false;
}

// Names that are never public websites (Docker service names, mDNS, internal zones).
const BLOCKED_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.lan',
  '.home',
  '.corp',
  '.intranet',
  '.private',
  '.home.arpa',
  '.arpa',
  '.localdomain',
  '.test',
  '.example',
  '.invalid',
  '.onion',
];

/** Strip IPv6 brackets and a trailing dot; lower-case. */
export function normaliseHostname(hostname) {
  let h = String(hostname ?? '').trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  while (h.endsWith('.')) h = h.slice(0, -1);
  return h;
}

/**
 * Synchronous checks on a hostname (no DNS). Throws UrlRefusedError.
 * IP literals must be public; names must look like public DNS names.
 */
export function assertHostnameAllowed(hostname) {
  const h = normaliseHostname(hostname);
  if (!h) throw new UrlRefusedError('URL has no host');
  if (net.isIP(h)) {
    if (!isPublicIp(h)) throw new UrlRefusedError(`Address ${h} is not a public internet address`);
    return h;
  }
  if (h === 'localhost') throw new UrlRefusedError('localhost is not allowed');
  if (!h.includes('.')) {
    // Single-label names resolve via Docker's embedded DNS / search domains (e.g. "backend").
    throw new UrlRefusedError(`Host "${h}" is not a public domain name`);
  }
  if (BLOCKED_SUFFIXES.some((s) => h.endsWith(s))) {
    throw new UrlRefusedError(`Host "${h}" uses a private or reserved domain`);
  }
  if (!/^[a-z0-9.-]+$/.test(h) || h.length > 253) {
    throw new UrlRefusedError(`Host "${h}" is not a valid domain name`);
  }
  return h;
}

/** Effective port of a parsed URL. */
export function portOf(url) {
  if (url.port) return Number(url.port);
  return url.protocol === 'https:' ? 443 : 80;
}

/**
 * Synchronous checks on a URL string (scheme, credentials, port, host).
 * Returns the parsed URL. Throws UrlRefusedError.
 */
export function parseAndCheckUrl(input) {
  let url;
  try {
    url = new URL(String(input));
  } catch {
    throw new UrlRefusedError('Not a valid URL');
  }
  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    throw new UrlRefusedError(`Scheme "${url.protocol.replace(':', '')}" is not allowed (only http and https)`);
  }
  if (url.username || url.password) throw new UrlRefusedError('URLs with embedded credentials are not allowed');
  const port = portOf(url);
  if (!ALLOWED_PORTS.includes(port)) throw new UrlRefusedError(`Port ${port} is not allowed (only 80 and 443)`);
  assertHostnameAllowed(url.hostname);
  return url;
}

/** Default resolver: every A and AAAA record the system resolver returns. */
export async function systemResolver(hostname) {
  const records = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  return records.map((r) => r.address);
}

const DNS_TIMEOUT_MS = 5000;

/**
 * Resolve a hostname and validate EVERY returned address. Returns the validated
 * address list (first one is what callers connect to). Throws UrlRefusedError
 * if any address is non-public, or if the name does not resolve.
 */
export async function resolveAndValidate(hostname, { resolver = systemResolver, timeoutMs = DNS_TIMEOUT_MS } = {}) {
  const h = assertHostnameAllowed(hostname);
  if (net.isIP(h)) return [h];
  let addresses;
  let timer;
  try {
    addresses = await Promise.race([
      resolver(h),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('DNS timeout')), timeoutMs);
      }),
    ]);
  } catch (err) {
    throw new UrlRefusedError(`Could not resolve "${h}"${err?.message === 'DNS timeout' ? ' (timeout)' : ''}`);
  } finally {
    clearTimeout(timer);
  }
  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new UrlRefusedError(`"${h}" has no DNS records`);
  }
  for (const a of addresses) {
    if (!isPublicIp(a)) {
      // Refuse the whole name: a mixed answer is a classic rebinding/SSRF trick.
      throw new UrlRefusedError(`"${h}" resolves to a non-public address (${a})`);
    }
  }
  return addresses;
}

/** Full check of a URL: syntax + DNS for all records. Returns { url, addresses }. */
export async function checkUrl(input, opts = {}) {
  const url = parseAndCheckUrl(input);
  const addresses = await resolveAndValidate(url.hostname, opts);
  return { url, addresses };
}

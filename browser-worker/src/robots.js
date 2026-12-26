// robots.txt handling (RFC 9309). We identify as "WebPilotSG-Audit"; if robots.txt has
// no group for us, the generic "*" group applies.
import robotsParser from 'robots-parser';
import { safeFetch } from './safe-fetch.js';
import { ROBOTS_TOKEN, USER_AGENT_FETCH } from './user-agent.js';

/**
 * Fetch and parse robots.txt for the URL's origin.
 * Returns { status, isAllowed(url, agent = us), sitemaps }:
 *  - 2xx: rules apply
 *  - 4xx (incl. 404): everything allowed (RFC 9309 §2.3.1.3)
 *  - 5xx: everything disallowed (RFC 9309 §2.3.1.4)
 * Network errors propagate (the site is unreachable).
 */
export async function loadRobots(url, { resolver, fetchImpl = safeFetch } = {}) {
  const robotsUrl = new URL('/robots.txt', url).toString();
  const res = await fetchImpl(robotsUrl, {
    resolver,
    maxBytes: 500 * 1024, // RFC 9309: parse at least 500 KiB
    timeoutMs: 10000,
    headers: { 'user-agent': USER_AGENT_FETCH, accept: 'text/plain,*/*' },
  });
  if (res.status >= 200 && res.status < 300) {
    const robots = robotsParser(robotsUrl, res.body.toString('utf8'));
    return {
      status: res.status,
      // A URL on another origin is judged by that origin's robots.txt, not this one.
      isAllowed: (u, agent = ROBOTS_TOKEN) => robots.isAllowed(u, agent) !== false,
      sitemaps: robots.getSitemaps(),
    };
  }
  if (res.status >= 500) return { status: res.status, isAllowed: () => false };
  return { status: res.status, isAllowed: () => true };
}

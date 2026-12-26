// Chromium launch + disposable, locked-down browser contexts.
import { chromium } from 'playwright';

/**
 * Flags shared by Playwright's Chromium and Lighthouse's Chrome. The key ones:
 *  --proxy-server + --proxy-bypass-list=<-loopback>: ALL traffic (even to localhost)
 *    goes through the egress proxy, which validates every destination.
 *  WebRTC limited to proxied TCP so pages cannot open UDP sockets to internal hosts.
 */
export function chromiumFlags(proxyUrl) {
  return [
    `--proxy-server=${proxyUrl}`,
    '--proxy-bypass-list=<-loopback>',
    '--disable-quic',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-domain-reliability',
    '--disable-sync',
    '--disable-extensions',
    '--disable-breakpad',
    '--no-first-run',
    '--no-pings',
    '--metrics-recording-only',
    '--mute-audio',
  ];
}

/** Whether Chromium's own sandbox is used (needs a seccomp profile in Docker; see docs/security.md). */
export const chromiumSandbox = process.env.CHROMIUM_SANDBOX === 'true';

export async function launchBrowser(proxyUrl) {
  return chromium.launch({
    headless: true,
    chromiumSandbox,
    // Playwright adds "<-loopback>" itself when a proxy is set; we pass it explicitly too.
    proxy: { server: proxyUrl, bypass: '<-loopback>' },
    args: chromiumFlags(proxyUrl).filter((f) => !f.startsWith('--proxy-')),
    timeout: 30000,
  });
}

/**
 * New incognito context: no cookies/storage carried over, downloads refused,
 * service workers blocked, websockets closed, no permissions granted.
 */
export async function newSafeContext(browser, { viewport, userAgent, isMobile = false, maxRequests = 300 }) {
  const context = await browser.newContext({
    viewport,
    userAgent,
    isMobile,
    hasTouch: isMobile,
    deviceScaleFactor: isMobile ? 2 : 1,
    acceptDownloads: false,
    serviceWorkers: 'block',
    permissions: [],
    javaScriptEnabled: true,
    ignoreHTTPSErrors: false,
    bypassCSP: false,
    locale: 'en-SG',
    timezoneId: 'Asia/Singapore',
  });
  context.setDefaultNavigationTimeout(30000);
  context.setDefaultTimeout(15000);

  // Defence in depth on top of the proxy: cap request count per context and refuse
  // anything that is not plain http(s).
  const counters = { requests: 0, aborted: 0 };
  await context.route('**/*', (route) => {
    counters.requests += 1;
    const u = route.request().url();
    if (counters.requests > maxRequests || !/^https?:/i.test(u)) {
      counters.aborted += 1;
      return route.abort('blockedbyclient');
    }
    return route.continue();
  });
  await context.routeWebSocket(/.*/, (ws) => ws.close({ code: 1008, reason: 'WebSockets disabled during audit' }));
  await context.addInitScript(() => {
    // No peer-to-peer connections from audited pages.
    for (const k of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel']) {
      try {
        delete window[k];
      } catch {
        /* ignore */
      }
    }
  });
  return { context, counters };
}

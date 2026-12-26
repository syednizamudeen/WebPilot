// Honest user agents: they render like Chrome but clearly identify the WebPilot SG audit.
export const ROBOTS_TOKEN = 'WebPilotSG-Audit';
const SUFFIX = `${ROBOTS_TOKEN}/1.0 (website quality audit; read-only)`;

/** @param {string} chromeVersion e.g. "147.0.7300.0" from browser.version() */
export function userAgents(chromeVersion = '0.0.0.0') {
  const major = String(chromeVersion).split('.')[0] || '0';
  const chrome = `Chrome/${major}.0.0.0`;
  return {
    desktop: `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) ${chrome} Safari/537.36 ${SUFFIX}`,
    mobile: `Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) ${chrome} Mobile Safari/537.36 ${SUFFIX}`,
  };
}

/** Used for robots.txt and link checks (no browser involved). */
export const USER_AGENT_FETCH = `Mozilla/5.0 (compatible; ${SUFFIX})`;

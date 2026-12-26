// Lighthouse run in its own throw-away Chrome (fresh temp profile), forced through the
// same egress proxy as Playwright, with a hard timeout that kills Chrome.
import lighthouse from 'lighthouse';
import * as chromeLauncher from 'chrome-launcher';
import { chromium } from 'playwright';
import { chromiumFlags, chromiumSandbox } from './browser.js';

const CATEGORIES = ['performance', 'accessibility', 'seo', 'best-practices'];

/** Ask Chrome (via its local DevTools endpoint) to refuse all downloads. */
async function denyDownloads(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/version`);
  const { webSocketDebuggerUrl } = await res.json();
  await new Promise((resolve, reject) => {
    const ws = new WebSocket(webSocketDebuggerUrl);
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('CDP timeout'));
    }, 5000);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Browser.setDownloadBehavior', params: { behavior: 'deny' } }));
    ws.onmessage = () => {
      clearTimeout(timer);
      ws.close();
      resolve();
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error('CDP connection failed'));
    };
  });
}

/**
 * Run Lighthouse against `url`. Returns the LHR (Lighthouse result object).
 * `register(killFn)` lets the caller kill Chrome if the whole audit times out.
 */
export async function runLighthouse(url, { proxyUrl, timeoutMs = 75000, userAgent, register = () => {} }) {
  const chrome = await chromeLauncher.launch({
    chromePath: chromium.executablePath(),
    chromeFlags: ['--headless=new', ...(chromiumSandbox ? [] : ['--no-sandbox']), ...chromiumFlags(proxyUrl)],
    logLevel: 'silent',
    handleSIGINT: false,
    maxConnectionRetries: 100,
  });
  const kill = () => {
    try {
      chrome.kill();
    } catch {
      /* already gone */
    }
  };
  register(kill);
  let timer;
  try {
    await denyDownloads(chrome.port);
    const run = lighthouse(url, {
      port: chrome.port,
      output: 'json',
      logLevel: 'error',
      onlyCategories: CATEGORIES,
      maxWaitForLoad: 35000,
      maxWaitForFcp: 20000,
      disableFullPageScreenshot: true,
      emulatedUserAgent: userAgent,
    });
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Lighthouse timed out after ${timeoutMs} ms`)), timeoutMs);
    });
    const result = await Promise.race([run, timeout]);
    if (!result?.lhr) throw new Error('Lighthouse returned no result');
    if (result.lhr.runtimeError) throw new Error(`Lighthouse: ${result.lhr.runtimeError.code}`);
    return result.lhr;
  } finally {
    clearTimeout(timer);
    kill();
  }
}

/** Category scores as 0–100 integers (null if unavailable). */
export function lighthouseScores(lhr) {
  const s = (k) => {
    const v = lhr?.categories?.[k]?.score;
    return typeof v === 'number' ? Math.round(v * 100) : null;
  };
  return {
    performance: s('performance'),
    accessibility: s('accessibility'),
    seo: s('seo'),
    bestPractices: s('best-practices'),
  };
}

const stripMarkdown = (text) =>
  String(text ?? '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 400);

/** Category-score findings plus the top failing weighted audits. */
export function lighthouseFindings(lhr, { maxAudits = 12 } = {}) {
  const findings = [];
  for (const key of CATEGORIES) {
    const cat = lhr?.categories?.[key];
    if (!cat || typeof cat.score !== 'number') continue;
    const score = Math.round(cat.score * 100);
    findings.push({
      category: key,
      code: `lighthouse-${key}-score`,
      severity: score < 50 ? 'HIGH' : score < 90 ? 'MEDIUM' : 'INFO',
      title: `Lighthouse ${cat.title} score: ${score}/100`,
      evidence: { score, lighthouseVersion: lhr.lighthouseVersion, formFactor: lhr.configSettings?.formFactor },
      recommendation:
        score >= 90 ? 'Good. Keep monitoring after changes.' : `Improve the ${cat.title.toLowerCase()} issues listed below.`,
      source: 'lighthouse',
    });
  }

  const failing = new Map();
  for (const key of CATEGORIES) {
    for (const ref of lhr?.categories?.[key]?.auditRefs ?? []) {
      const audit = lhr.audits?.[ref.id];
      if (!audit || !(ref.weight > 0)) continue;
      if (typeof audit.score !== 'number' || audit.score >= 0.9) continue;
      if (!['binary', 'numeric', 'metricSavings'].includes(audit.scoreDisplayMode)) continue;
      const prev = failing.get(ref.id);
      if (!prev || prev.weight < ref.weight) failing.set(ref.id, { key, weight: ref.weight, audit });
    }
  }
  const top = [...failing.values()]
    .sort((a, b) => b.weight - a.weight || a.audit.score - b.audit.score)
    .slice(0, maxAudits);
  for (const { key, audit, weight } of top) {
    findings.push({
      category: key,
      code: `lighthouse-${audit.id}`,
      severity: audit.score < 0.5 ? 'MEDIUM' : 'LOW',
      title: stripMarkdown(audit.title).slice(0, 200),
      evidence: {
        auditId: audit.id,
        score: Math.round(audit.score * 100),
        displayValue: audit.displayValue ? String(audit.displayValue).slice(0, 200) : undefined,
        weight,
      },
      recommendation: stripMarkdown(audit.description),
      source: 'lighthouse',
    });
  }
  return findings;
}

// HTTP client for the private browser worker (docs/architecture.md §6.3).
import { config } from '../../config/index.js';

// The worker enforces its own ~150 s wall clock per audit; allow some slack on top.
export const BROWSER_WORKER_TIMEOUT_MS = 180000;

export class BrowserWorkerError extends Error {
  /**
   * @param {string} message safe, user-facing message (no stack traces, no secrets)
   * @param {{status?: number, retryable?: boolean}} opts
   */
  constructor(message, { status = null, retryable = false } = {}) {
    super(message);
    this.name = 'BrowserWorkerError';
    this.status = status;
    this.retryable = retryable;
  }
}

/**
 * Ask the browser worker to audit `url`.
 * Resolves to { finalUrl, technical, findings, scores, lighthouseReport, screenshots }.
 * Throws BrowserWorkerError: retryable for network errors, timeouts, 429 and 5xx;
 * not retryable for 422 (URL refused) and other 4xx.
 */
export async function runBrowserAudit(url, { fetchImpl = fetch, timeoutMs = BROWSER_WORKER_TIMEOUT_MS } = {}) {
  let res;
  try {
    res = await fetchImpl(new URL('/audit', config.BROWSER_WORKER_URL), {
      method: 'POST',
      headers: { authorization: `Bearer ${config.BROWSER_WORKER_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ url }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    throw new BrowserWorkerError(
      timedOut ? 'Browser worker did not answer in time' : 'Browser worker is unreachable',
      { retryable: true },
    );
  }

  let body = null;
  try {
    body = await res.json();
  } catch {
    /* non-JSON body */
  }
  if (res.ok) {
    if (!body || typeof body !== 'object' || !Array.isArray(body.findings)) {
      throw new BrowserWorkerError('Browser worker returned an invalid result', { status: res.status, retryable: false });
    }
    return body;
  }

  const reason = typeof body?.error === 'string' ? body.error.slice(0, 500) : `HTTP ${res.status}`;
  if (res.status === 422) throw new BrowserWorkerError(`Audit refused: ${reason}`, { status: 422, retryable: false });
  if (res.status === 401) {
    throw new BrowserWorkerError('Browser worker rejected the token (check BROWSER_WORKER_TOKEN)', { status: 401 });
  }
  const retryable = res.status === 429 || res.status >= 500;
  throw new BrowserWorkerError(`Browser worker error: ${reason}`, { status: res.status, retryable });
}

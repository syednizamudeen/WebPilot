// Low-level HTTP helper for Twenty's REST API (records: /rest/<objects>,
// data model: /rest/metadata/...). Auth is `Authorization: Bearer <API key>`.
// Adds a timeout to every call and retries 429 / 5xx with exponential backoff.

export class TwentyError extends Error {
  constructor(message, { status = null, body, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'TwentyError';
    this.status = status; // HTTP status, or null for network errors / timeouts
    if (body !== undefined) this.body = body;
  }
}

const IDEMPOTENT = new Set(['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE']);
const MAX_RETRY_AFTER_MS = 30_000;

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function errorMessageFrom(body, status) {
  if (body && typeof body === 'object') {
    if (Array.isArray(body.messages) && body.messages.length) return body.messages.join('; ');
    if (typeof body.message === 'string') return body.message;
    if (Array.isArray(body.message)) return body.message.join('; ');
    if (typeof body.error === 'string') return body.error;
  }
  if (typeof body === 'string' && body.trim()) return body.trim().slice(0, 300);
  return `HTTP ${status}`;
}

function retryAfterMs(response) {
  const value = response.headers?.get?.('retry-after');
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.min(Math.max(date - Date.now(), 0), MAX_RETRY_AFTER_MS);
}

export function createTwentyHttp({
  apiUrl,
  apiKey,
  fetchImpl = globalThis.fetch,
  timeoutMs = 15000,
  maxRetries = 3,
  retryBaseMs = 500,
  sleep = defaultSleep,
}) {
  const baseUrl = String(apiUrl ?? '').replace(/\/+$/, '');

  async function attempt(method, url, body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        method,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      const text = await response.text();
      let parsed = text;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        // keep raw text
      }
      return { response, body: parsed };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * @param {string} method
   * @param {string} path   e.g. '/rest/companies' (must start with /)
   * @param {{ query?: Record<string, string|number|undefined>, body?: unknown }} [opts]
   * @returns {Promise<any>} parsed JSON body
   */
  async function request(method, path, { query, body } = {}) {
    if (!apiKey) throw new TwentyError('Twenty is not configured (TWENTY_API_KEY is empty)');
    const qs = new URLSearchParams();
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== null) qs.set(key, String(value));
    }
    const url = `${baseUrl}${path}${qs.size ? `?${qs}` : ''}`;
    const label = `Twenty ${method} ${path}`;

    for (let tryNo = 0; ; tryNo += 1) {
      const canRetry = tryNo < maxRetries;
      let result;
      try {
        result = await attempt(method, url, body);
      } catch (err) {
        const timedOut = err?.name === 'AbortError';
        // A network failure on POST may still have created the record, so only retry idempotent calls.
        if (canRetry && IDEMPOTENT.has(method)) {
          await sleep(retryBaseMs * 2 ** tryNo);
          continue;
        }
        throw new TwentyError(
          timedOut ? `${label} timed out after ${timeoutMs} ms` : `${label} failed: ${err?.message ?? err}`,
          { cause: err },
        );
      }

      const { response, body: resBody } = result;
      if (response.ok) return resBody;

      const status = response.status;
      if (canRetry && (status === 429 || status >= 500)) {
        const wait = retryAfterMs(response) ?? retryBaseMs * 2 ** tryNo + Math.floor(Math.random() * retryBaseMs);
        await sleep(wait);
        continue;
      }
      throw new TwentyError(`${label} → ${status}: ${errorMessageFrom(resBody, status)}`, { status, body: resBody });
    }
  }

  return { request, isConfigured: Boolean(apiKey && baseUrl) };
}

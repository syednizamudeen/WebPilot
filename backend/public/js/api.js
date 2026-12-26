// Small fetch wrapper for the WebPilot API.
// - Sends the session cookie (same origin) and the CSRF token on every non-GET request.
// - The CSRF token lives only in memory. The password is never stored.
// - Turns every failure into an ApiError with a plain-language message.

let csrfToken = null;
let onUnauthorized = () => {};

export class ApiError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export function setUnauthorizedHandler(fn) { onUnauthorized = fn; }
export function setCsrfToken(token) { csrfToken = token ?? null; }

function friendlyMessage(status, serverMessage) {
  if (status === 404 && serverMessage === 'Route not found') {
    return 'This part of WebPilot is not available on the server yet. It may still be being built.';
  }
  if (serverMessage) return serverMessage;
  if (status === 0) return 'Cannot reach the WebPilot server. Check that it is running, then try again.';
  if (status === 401) return 'Your session has ended. Please sign in again.';
  if (status === 403) return 'That action was refused. Try reloading the page.';
  if (status === 404) return 'We could not find that item. It may have been removed.';
  if (status === 413) return 'That file is too large. The limit is 1 MB.';
  if (status === 429) return 'Too many requests in a short time. Wait a minute and try again.';
  if (status >= 500) return 'Something went wrong on the server. Try again; if it keeps happening, check the server logs.';
  return `The request failed (code ${status}).`;
}

async function parseBody(res) {
  const type = res.headers.get('content-type') || '';
  if (res.status === 204) return null;
  if (type.includes('application/json')) {
    try { return await res.json(); } catch { return null; }
  }
  return res.text();
}

async function rawRequest(path, { method = 'GET', body, form } = {}) {
  const headers = { Accept: 'application/json' };
  let payload;
  if (form) {
    payload = form; // FormData: the browser sets the multipart boundary itself.
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  if (method !== 'GET' && csrfToken) headers['X-CSRF-Token'] = csrfToken;
  try {
    return await fetch(path, { method, headers, body: payload, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, friendlyMessage(0));
  }
}

/**
 * Call the API. Options: { method, body (JSON), form (FormData), handle401 (default true) }.
 * Resolves with the parsed body; rejects with ApiError.
 */
export async function api(path, options = {}) {
  const { handle401 = true } = options;
  let res = await rawRequest(path, options);

  // A missing/old CSRF token (e.g. after a server restart): refresh it once and retry.
  if (res.status === 403 && (options.method ?? 'GET') !== 'GET') {
    const me = await getSession().catch(() => null);
    if (me?.authenticated) res = await rawRequest(path, options);
  }

  const data = await parseBody(res);
  if (res.ok) return data;

  const err = data && typeof data === 'object' ? data.error : null;
  const apiError = new ApiError(res.status, friendlyMessage(res.status, err?.message), err?.details);
  if (res.status === 401 && handle401) {
    setCsrfToken(null);
    onUnauthorized(apiError);
  }
  throw apiError;
}

export const get = (path) => api(path);
export const post = (path, body) => api(path, { method: 'POST', body: body ?? {} });
export const patch = (path, body) => api(path, { method: 'PATCH', body });
export const del = (path) => api(path, { method: 'DELETE' });

// Build "?a=1&b=2", skipping empty values.
export function qs(params) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

// ---- Auth ----
export async function getSession() {
  const me = await api('/auth/me', { handle401: false });
  setCsrfToken(me?.authenticated ? me.csrfToken : null);
  return me;
}

export async function login(password) {
  const res = await api('/auth/login', { method: 'POST', body: { password }, handle401: false });
  setCsrfToken(res.csrfToken);
  return res;
}

export async function logout() {
  try { await api('/auth/logout', { method: 'POST', body: {}, handle401: false }); }
  finally { setCsrfToken(null); }
}

// Lists come back as { items, total, page, pageSize }; tolerate a bare array too.
export function asList(data) {
  if (Array.isArray(data)) return { items: data, total: data.length, page: 1, pageSize: data.length || 25 };
  return {
    items: data?.items ?? [],
    total: data?.total ?? data?.items?.length ?? 0,
    page: data?.page ?? 1,
    pageSize: data?.pageSize ?? 25,
  };
}

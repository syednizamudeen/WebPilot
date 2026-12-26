// Scripted fake `fetch` for Twenty client tests. Each call takes the next queued
// response; every request is recorded so tests can assert method, URL and body.
export function jsonResponse(status, body, headers = {}) {
  return { status, body, headers };
}

export function fakeFetch(responses) {
  const queue = [...responses];
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const call = {
      url: new URL(url),
      method: init.method,
      headers: init.headers,
      body: init.body ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const next = queue.shift();
    if (!next) throw new Error(`Unexpected request: ${init.method} ${url}`);
    if (next instanceof Error) throw next;
    const text = next.body === undefined ? '' : JSON.stringify(next.body);
    const headers = new Map(Object.entries(next.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      headers: { get: (name) => headers.get(name.toLowerCase()) ?? null },
      text: async () => text,
    };
  };
  return { fetchImpl, calls, remaining: () => queue.length };
}

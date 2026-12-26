import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { createOllamaClient, OllamaError } from '../../src/services/ollama/client.js';

const schema = z.object({ answer: z.string(), score: z.number() });

function chatResponse(content, status = 200) {
  return new Response(JSON.stringify({ message: { role: 'assistant', content } }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function client(fetchImpl, opts = {}) {
  return createOllamaClient({ baseUrl: 'http://ollama.test:11434', model: 'test-model', timeoutMs: 5000, fetchImpl, ...opts });
}

describe('ollama client', () => {
  it('returns schema-validated JSON and sends a structured-output request', async () => {
    const fetchImpl = vi.fn(async () => chatResponse(JSON.stringify({ answer: 'ok', score: 3 })));
    const result = await client(fetchImpl).generateJson({ system: 'sys', prompt: 'hello', schema });

    expect(result).toEqual({ answer: 'ok', score: 3 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('http://ollama.test:11434/api/chat');
    const body = JSON.parse(init.body);
    expect(body.model).toBe('test-model');
    expect(body.stream).toBe(false);
    expect(body.format).toMatchObject({ type: 'object', properties: { answer: { type: 'string' } } });
    expect(body.options.temperature).toBeLessThanOrEqual(0.2);
    expect(body.messages[0]).toEqual({ role: 'system', content: 'sys' });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('retries once when the model returns invalid JSON', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(chatResponse('this is not json {'))
      .mockResolvedValueOnce(chatResponse(JSON.stringify({ answer: 'fixed', score: 1 })));
    const result = await client(fetchImpl).generateJson({ prompt: 'p', schema });

    expect(result).toEqual({ answer: 'fixed', score: 1 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const retryBody = JSON.parse(fetchImpl.mock.calls[1][1].body);
    expect(retryBody.messages.at(-1).content).toMatch(/not valid JSON/);
  });

  it('throws INVALID_OUTPUT after the retry also fails schema validation', async () => {
    const fetchImpl = vi.fn(async () => chatResponse(JSON.stringify({ answer: 42 })));
    const err = await client(fetchImpl).generateJson({ prompt: 'p', schema }).catch((e) => e);

    expect(err).toBeInstanceOf(OllamaError);
    expect(err.code).toBe('INVALID_OUTPUT');
    expect(err.retryable).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('throws a retryable TIMEOUT error when Ollama is too slow', async () => {
    const fetchImpl = vi.fn(
      (_url, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );
    const err = await client(fetchImpl).generateJson({ prompt: 'p', schema, timeoutMs: 50 }).catch((e) => e);

    expect(err).toBeInstanceOf(OllamaError);
    expect(err.code).toBe('TIMEOUT');
    expect(err.retryable).toBe(true);
  });

  it('reports UNAVAILABLE when the server cannot be reached', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    const err = await client(fetchImpl).generateJson({ prompt: 'p', schema }).catch((e) => e);
    expect(err).toBeInstanceOf(OllamaError);
    expect(err.code).toBe('UNAVAILABLE');
    expect(err.retryable).toBe(true);
  });

  it('reports MODEL_NOT_FOUND (not retryable) on HTTP 404', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"error":"model not found"}', { status: 404 }));
    const err = await client(fetchImpl).generateJson({ prompt: 'p', schema }).catch((e) => e);
    expect(err.code).toBe('MODEL_NOT_FOUND');
    expect(err.retryable).toBe(false);
  });

  it('isAvailable() reflects whether /api/version answers', async () => {
    const up = vi.fn(async () => new Response('{"version":"0.0.0"}', { status: 200 }));
    const down = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    expect(await client(up).isAvailable()).toBe(true);
    expect(up.mock.calls[0][0]).toBe('http://ollama.test:11434/api/version');
    expect(await client(down).isAvailable()).toBe(false);
  });
});

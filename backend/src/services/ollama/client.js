// Ollama JSON client (Phase 6, contract: docs/architecture.md §6.2).
// Uses /api/chat with structured outputs (`format` = JSON schema), validates the
// reply with zod and retries once when the model returns invalid JSON.
import { z } from 'zod';
import { config } from '../../config/index.js';

export class OllamaError extends Error {
  /**
   * @param {string} message
   * @param {{code?: string, retryable?: boolean, cause?: unknown}} [opts]
   *   code: UNAVAILABLE | TIMEOUT | HTTP_ERROR | MODEL_NOT_FOUND | INVALID_OUTPUT
   *   retryable: true when trying again later could succeed (server down, timeout, 5xx)
   */
  constructor(message, { code = 'ERROR', retryable = false, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'OllamaError';
    this.code = code;
    this.retryable = retryable;
  }
}

const DEFAULT_OPTIONS = Object.freeze({ temperature: 0.1, num_ctx: 8192 });

/** JSON schema for Ollama's `format` field, derived from a zod schema. */
export function toOllamaFormat(zodSchema) {
  const { $schema: _ignored, ...jsonSchema } = z.toJSONSchema(zodSchema);
  return jsonSchema;
}

export function createOllamaClient({
  baseUrl = config.OLLAMA_URL,
  model: defaultModel = config.OLLAMA_MODEL,
  timeoutMs: defaultTimeoutMs = config.OLLAMA_TIMEOUT_MS,
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  const url = (path) => new URL(path, baseUrl).toString();

  async function isAvailable() {
    try {
      const res = await fetchImpl(url('/api/version'), { signal: AbortSignal.timeout(3000) });
      return res.ok;
    } catch {
      return false;
    }
  }

  async function chat(body, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetchImpl(url('/api/chat'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        const notFound = res.status === 404;
        throw new OllamaError(
          notFound
            ? `Ollama model "${body.model}" is not installed (run: ollama pull ${body.model})`
            : `Ollama returned HTTP ${res.status}`,
          { code: notFound ? 'MODEL_NOT_FOUND' : 'HTTP_ERROR', retryable: res.status >= 500 },
        );
      }
      let envelope;
      try {
        envelope = JSON.parse(text);
      } catch (cause) {
        throw new OllamaError('Ollama returned a non-JSON response', { code: 'HTTP_ERROR', retryable: true, cause });
      }
      return envelope?.message?.content ?? '';
    } catch (err) {
      if (err instanceof OllamaError) throw err;
      if (controller.signal.aborted) {
        throw new OllamaError(`Ollama did not answer within ${timeoutMs} ms`, { code: 'TIMEOUT', retryable: true, cause: err });
      }
      throw new OllamaError(`Cannot reach Ollama at ${baseUrl}`, { code: 'UNAVAILABLE', retryable: true, cause: err });
    } finally {
      clearTimeout(timer);
    }
  }

  function parseAndValidate(content, schema) {
    let data;
    try {
      data = JSON.parse(content);
    } catch {
      return { ok: false, problem: 'The reply was not valid JSON.' };
    }
    const result = schema.safeParse(data);
    if (!result.success) {
      const problems = result.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
      return { ok: false, problem: `The JSON did not match the schema: ${problems.join('; ')}` };
    }
    return { ok: true, data: result.data };
  }

  /**
   * Ask the model for JSON matching `schema` (zod). Returns the parsed, validated object.
   * `jsonSchema` optionally overrides the schema sent to Ollama (e.g. to add enums as
   * guidance while validating with a more lenient zod schema).
   * Throws OllamaError on timeout, connection problems or invalid output (after one retry).
   */
  async function generateJson({ system, prompt, schema, jsonSchema, model, timeoutMs, options } = {}) {
    if (!schema) throw new TypeError('generateJson requires a zod schema');
    const messages = [
      ...(system ? [{ role: 'system', content: system }] : []),
      { role: 'user', content: prompt },
    ];
    const body = {
      model: model ?? defaultModel,
      messages,
      stream: false,
      // Reasoning traces are not needed and slow small models down.
      think: false,
      format: jsonSchema ?? toOllamaFormat(schema),
      options: { ...DEFAULT_OPTIONS, ...options },
    };

    let lastProblem;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const content = await chat(body, timeoutMs ?? defaultTimeoutMs);
      const result = parseAndValidate(content, schema);
      if (result.ok) return result.data;
      lastProblem = result.problem;
      // One retry: tell the model what was wrong.
      body.messages = [
        ...messages,
        { role: 'assistant', content: String(content).slice(0, 4000) },
        { role: 'user', content: `${result.problem} Reply again with only a JSON object that matches the schema.` },
      ];
    }
    throw new OllamaError(`Ollama output was invalid after retry: ${lastProblem}`, { code: 'INVALID_OUTPUT', retryable: false });
  }

  return { isAvailable, generateJson, model: defaultModel };
}

const defaultClient = createOllamaClient();

export async function isAvailable() {
  return defaultClient.isAvailable();
}

export async function generateJson(args) {
  return defaultClient.generateJson(args);
}

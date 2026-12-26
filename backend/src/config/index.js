// Loads and validates environment variables once. Import `config` everywhere;
// never read process.env directly elsewhere.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const bool = z
  .union([z.boolean(), z.string()])
  .transform((v) => v === true || v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.string().default('info'),
  PORT: z.coerce.number().int().default(4000),
  APP_BASE_URL: z.string().url().default('http://localhost:4000'),
  // Number of reverse proxies in front of the app (e.g. 1 behind Caddy/nginx). 0 = none.
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),

  WEBPILOT_API_KEY: z.string().min(16),
  OPERATOR_PASSWORD: z.string().min(12),
  SESSION_SECRET: z.string().min(32),
  UNSUBSCRIBE_SECRET: z.string().min(32),

  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().default('redis://localhost:6380'),

  BROWSER_WORKER_URL: z.string().url().default('http://localhost:4100'),
  BROWSER_WORKER_TOKEN: z.string().min(16),

  TWENTY_API_URL: z.string().url().default('http://localhost:3000'),
  TWENTY_API_KEY: z.string().optional().default(''),
  // Address people open Twenty at (TWENTY_API_URL may be private to Docker). Empty = this Mac, or no links in production.
  TWENTY_PUBLIC_URL: z.string().regex(/^(https?:\/\/\S+)?$/, 'must start with http:// or https://').default(''),

  OLLAMA_URL: z.string().url().default('http://localhost:11434'),
  OLLAMA_MODEL: z.string().default('qwen3.5:4b'),
  OLLAMA_TIMEOUT_MS: z.coerce.number().int().default(120000),

  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().int().default(1025),
  SMTP_SECURE: bool.default(false),
  SMTP_USER: z.string().optional().default(''),
  SMTP_PASS: z.string().optional().default(''),
  MAIL_FROM_NAME: z.string().default('WebPilot SG'),
  MAIL_FROM_ADDRESS: z.string().email().default('hello@example.com'),
  MAIL_SENDER_IDENTITY: z.string().default('WebPilot SG, Singapore'),
  INBOUND_WEBHOOK_TOKEN: z.string().min(16),
  // Safety switch: email may only go to a non-local SMTP server when this is true.
  OUTREACH_LIVE_SENDING: bool.default(false),
  // Maximum outreach emails per day (Singapore time) across all prospects. 0 = no limit.
  OUTREACH_DAILY_SEND_LIMIT: z.coerce.number().int().min(0).default(10),

  STORAGE_DIR: z.string().default('../storage'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const missing = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
  // Never print values, only which keys are wrong.
  throw new Error(`Invalid environment configuration:\n${missing}\nRun ./scripts/setup-secrets.sh and check .env`);
}

const env = parsed.data;

export const config = Object.freeze({
  ...env,
  isTest: env.NODE_ENV === 'test',
  isProduction: env.NODE_ENV === 'production',
  crmUrl: (env.TWENTY_PUBLIC_URL || (env.NODE_ENV === 'production' ? '' : 'http://localhost:3000')).replace(/\/+$/, '') || null,
  twentyEnabled: Boolean(env.TWENTY_API_KEY),
  storageDir: path.resolve(backendRoot, env.STORAGE_DIR),
  backendRoot,
});

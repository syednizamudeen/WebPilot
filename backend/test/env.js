// Environment for tests: your ../.env, but with a separate database and Redis space, so
// tests never touch your real businesses, activity log or job queue.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** "…/webpilot" → "…/webpilot_test". Safe to call twice. */
export function testDatabaseUrl(value) {
  const url = new URL(value);
  if (!url.pathname.endsWith('_test')) url.pathname += '_test';
  return url.toString();
}

export function loadTestEnv() {
  const envPath = path.resolve(backendDir, '../.env');
  if (fs.existsSync(envPath)) process.loadEnvFile(envPath);
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = testDatabaseUrl(process.env.DATABASE_URL);
  const redis = new URL(process.env.REDIS_URL ?? 'redis://localhost:6380');
  redis.pathname = '/1'; // the app uses Redis database 0
  process.env.REDIS_URL = redis.toString();
  // Tests of the daily limit pass an explicit dailyLimit instead.
  process.env.OUTREACH_DAILY_SEND_LIMIT = '0';
}

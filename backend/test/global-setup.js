// Runs once before all tests: creates the test database if needed and brings it up to date.
import { execFileSync } from 'node:child_process';
import pg from 'pg';
import { backendDir, loadTestEnv } from './env.js';

export default async function setup() {
  loadTestEnv();
  const url = new URL(process.env.DATABASE_URL);
  const name = url.pathname.slice(1);
  if (!/^\w+_test$/.test(name)) throw new Error(`Refusing to run tests on database "${name}"`);
  url.pathname = '/postgres';
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (!rowCount) await client.query(`CREATE DATABASE "${name}"`);
  } finally {
    await client.end();
  }
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], { cwd: backendDir, env: process.env, stdio: 'pipe' });
}

// Runs before every test file. Needs `docker compose up -d webpilot-postgres webpilot-redis mailpit`.
import { loadTestEnv } from './env.js';

loadTestEnv();

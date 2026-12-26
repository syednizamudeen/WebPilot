import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, env } from 'prisma/config';

// Running the Prisma CLI on your Mac: read DATABASE_URL from the project's private ../.env.
// In Docker, DATABASE_URL comes from docker-compose.yml instead.
const rootEnv = fileURLToPath(new URL('../.env', import.meta.url));
if (!process.env.DATABASE_URL && fs.existsSync(rootEnv)) process.loadEnvFile(rootEnv);

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: env('DATABASE_URL') },
});

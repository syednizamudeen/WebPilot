import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { redisPing } from '../lib/queues.js';

const router = Router();

// Public, no secrets. Reports whether the database and Redis are reachable.
router.get('/', async (_req, res) => {
  const checks = { database: 'down', redis: 'down' };
  try {
    await prisma.$queryRaw`SELECT 1`;
    checks.database = 'up';
  } catch {}
  try {
    if (await redisPing()) checks.redis = 'up';
  } catch {}
  const ok = Object.values(checks).every((v) => v === 'up');
  res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'degraded', checks });
});

export default router;

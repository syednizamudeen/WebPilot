// Background worker process: one BullMQ Worker per queue.
// Each job module exports `default async function process(job)` and optional `concurrency`.
import { Worker } from 'bullmq';
import { QUEUES, createRedisConnection, closeQueues } from '../lib/queues.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';

import * as auditJob from '../jobs/audit.js'; // Phase 5
import * as analysisJob from '../jobs/analysis.js'; // Phase 6
import * as emailSendJob from '../jobs/email-send.js'; // Phase 7
import * as replyClassifyJob from '../jobs/reply-classify.js'; // Phase 7
import * as twentySyncJob from '../jobs/twenty-sync.js'; // Phase 4

const handlers = {
  [QUEUES.AUDIT]: auditJob,
  [QUEUES.ANALYSIS]: analysisJob,
  [QUEUES.EMAIL_SEND]: emailSendJob,
  [QUEUES.REPLY_CLASSIFY]: replyClassifyJob,
  [QUEUES.TWENTY_SYNC]: twentySyncJob,
};

const workers = Object.entries(handlers).map(([name, mod]) => {
  const worker = new Worker(name, mod.default, {
    connection: createRedisConnection(),
    concurrency: mod.concurrency ?? 1,
  });
  worker.on('completed', (job) => logger.info({ queue: name, jobId: job.id }, 'job completed'));
  worker.on('failed', (job, err) => logger.error({ queue: name, jobId: job?.id, err: err.message }, 'job failed'));
  return worker;
});

logger.info({ queues: Object.keys(handlers) }, 'WebPilot worker started');

async function shutdown() {
  await Promise.all(workers.map((w) => w.close()));
  await closeQueues();
  await prisma.$disconnect();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

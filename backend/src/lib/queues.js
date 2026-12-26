// Single source of truth for BullMQ queue names and job enqueueing.
// Owners: audit → Phase 5, analysis → Phase 6, email-send / reply-classify → Phase 7,
// twenty-sync → Phase 4.
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { config } from '../config/index.js';

export const QUEUES = Object.freeze({
  AUDIT: 'audit',
  ANALYSIS: 'analysis',
  EMAIL_SEND: 'email-send',
  REPLY_CLASSIFY: 'reply-classify',
  TWENTY_SYNC: 'twenty-sync',
});

export function createRedisConnection() {
  // BullMQ requires maxRetriesPerRequest: null for blocking workers.
  return new IORedis(config.REDIS_URL, { maxRetriesPerRequest: null });
}

let connection;
const queues = new Map();

export function getQueue(name) {
  if (!Object.values(QUEUES).includes(name)) throw new Error(`Unknown queue: ${name}`);
  if (!queues.has(name)) {
    connection ??= createRedisConnection();
    queues.set(name, new Queue(name, { connection }));
  }
  return queues.get(name);
}

const DEFAULT_JOB_OPTS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: 500,
  removeOnFail: 1000,
};

/**
 * Enqueue a job. Pass `jobId` to make enqueueing idempotent (BullMQ ignores
 * a second add with the same jobId while the first still exists).
 */
export async function enqueue(name, data, opts = {}) {
  return getQueue(name).add(name, data, { ...DEFAULT_JOB_OPTS, ...opts });
}

/** Health check helper: true when Redis answers PING. */
export async function redisPing() {
  connection ??= createRedisConnection();
  return (await connection.ping()) === 'PONG';
}

export async function closeQueues() {
  await Promise.all([...queues.values()].map((q) => q.close()));
  queues.clear();
  if (connection) await connection.quit().catch(() => {});
  connection = undefined;
}

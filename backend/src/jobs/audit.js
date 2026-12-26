// Queue "audit", job data { auditId }. Phase 5.
// QUEUED → RUNNING → (browser worker) → COMPLETED | FAILED.
// On success: business → AUDITED, then queue AI analysis and a Twenty sync.
// Refusals (422) fail immediately; network/5xx errors are retried by BullMQ.
import { prisma } from '../lib/prisma.js';
import { logger } from '../lib/logger.js';
import { enqueue, QUEUES } from '../lib/queues.js';
import { advanceStatus } from '../lib/status.js';
import { logActivity } from '../lib/activity.js';
import { runBrowserAudit, BrowserWorkerError } from '../services/audit/client.js';
import { persistAuditResult } from '../services/audit/persist.js';

export const concurrency = 1;

async function safeEnqueue(name, data) {
  try {
    await enqueue(name, data);
  } catch (err) {
    logger.warn({ queue: name, err: err.message }, 'could not enqueue follow-up job');
  }
}

/** Short, safe error text for the database (never a stack trace). */
function errorText(err) {
  if (err instanceof BrowserWorkerError) return err.message;
  return 'Internal error while saving the audit';
}

export default async function process(job) {
  const db = prisma;
  const { auditId } = job.data ?? {};
  const audit = await db.websiteAudit.findUnique({ where: { id: auditId ?? '' } });
  if (!audit) {
    logger.warn({ auditId }, 'audit job for a missing audit; skipping');
    return { skipped: 'missing' };
  }
  if (audit.status === 'COMPLETED' || audit.status === 'FAILED') {
    return { skipped: audit.status }; // already finished (duplicate delivery)
  }

  await db.websiteAudit.update({
    where: { id: auditId },
    data: { status: 'RUNNING', startedAt: new Date(), error: null },
  });

  let result;
  try {
    result = await runBrowserAudit(audit.targetUrl);
  } catch (err) {
    const maxAttempts = job.opts?.attempts ?? 1;
    const isLastAttempt = (job.attemptsMade ?? 0) + 1 >= maxAttempts;
    const retry = err instanceof BrowserWorkerError && err.retryable && !isLastAttempt;
    const message = errorText(err);
    if (!(err instanceof BrowserWorkerError)) logger.error({ auditId, err: err?.message }, 'audit job crashed');

    if (retry) {
      // Back to QUEUED; BullMQ will run this job again after its backoff.
      await db.websiteAudit.update({ where: { id: auditId }, data: { status: 'QUEUED', error: `${message} (retrying)` } });
      throw err;
    }
    await db.websiteAudit.update({
      where: { id: auditId },
      data: { status: 'FAILED', error: message, completedAt: new Date(), idempotencyKey: null },
    });
    await logActivity({ actor: 'worker', action: 'audit.failed', entityType: 'WebsiteAudit', entityId: auditId, details: { error: message } }, db);
    await safeEnqueue(QUEUES.TWENTY_SYNC, { businessId: audit.businessId });
    // Retryable errors on the last attempt are rethrown so BullMQ records the failure;
    // refusals (422) and other permanent errors end here without a retry.
    if (err instanceof BrowserWorkerError && err.retryable) throw err;
    return { status: 'FAILED', error: message };
  }

  let saved;
  try {
    saved = await persistAuditResult(auditId, result, db);
  } catch (err) {
    logger.error({ auditId, err: err?.message }, 'saving audit result failed');
    await db.websiteAudit.update({
      where: { id: auditId },
      data: { status: 'FAILED', error: errorText(err), completedAt: new Date(), idempotencyKey: null },
    });
    throw err;
  }

  await advanceStatus(audit.businessId, 'AUDITED', db);
  await logActivity(
    {
      actor: 'worker',
      action: 'audit.completed',
      entityType: 'WebsiteAudit',
      entityId: auditId,
      details: { overallScore: saved.overallScore, findings: Array.isArray(result.findings) ? result.findings.length : 0 },
    },
    db,
  );
  await safeEnqueue(QUEUES.ANALYSIS, { auditId });
  await safeEnqueue(QUEUES.TWENTY_SYNC, { businessId: audit.businessId });
  return { status: 'COMPLETED', overallScore: saved.overallScore };
}

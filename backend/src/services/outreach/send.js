// Sends one approved message. Called only by jobs/email-send.js. No AI involved.
import { prisma } from '../../lib/prisma.js';
import { logActivity } from '../../lib/activity.js';
import { advanceStatus } from '../../lib/status.js';
import { enqueue, QUEUES } from '../../lib/queues.js';
import { logger } from '../../lib/logger.js';
import { composeEmail } from '../email/compose.js';
import { sendEmail } from '../email/transport.js';
import { runPreSendChecks } from './checks.js';

/** @returns {Promise<{ outcome: 'skipped'|'blocked'|'sent'|'failed', reasons?: string[], error?: string }>} */
export async function sendApprovedMessage(outreachMessageId) {
  // Atomic claim: only one worker can move APPROVED → SENDING. Prevents double sends.
  const claimed = await prisma.outreachMessage.updateMany({
    where: { id: outreachMessageId, status: 'APPROVED' },
    data: { status: 'SENDING' },
  });
  if (claimed.count === 0) {
    logger.info({ outreachMessageId }, 'email-send: message not APPROVED, skipping');
    return { outcome: 'skipped' };
  }

  const message = await prisma.outreachMessage.findUnique({
    where: { id: outreachMessageId },
    include: { business: true },
  });

  const { ok, reasons } = await runPreSendChecks(message, { expectedStatuses: ['SENDING'] });
  if (!ok) {
    await prisma.outreachMessage.update({
      where: { id: message.id },
      data: { status: 'BLOCKED', blockedReason: reasons.join('; ') },
    });
    await logActivity({
      actor: 'worker',
      action: 'outreach.blocked',
      entityType: 'OutreachMessage',
      entityId: message.id,
      details: { stage: 'send', reasons },
    });
    return { outcome: 'blocked', reasons };
  }

  let providerMessageId;
  try {
    ({ messageId: providerMessageId } = await sendEmail(composeEmail(message)));
  } catch (err) {
    await prisma.outreachMessage.update({
      where: { id: message.id },
      data: { status: 'FAILED', error: String(err.message).slice(0, 1000) },
    });
    await logActivity({
      actor: 'worker',
      action: 'outreach.send_failed',
      entityType: 'OutreachMessage',
      entityId: message.id,
      details: { error: String(err.message).slice(0, 300) },
    });
    return { outcome: 'failed', error: err.message };
  }

  await prisma.outreachMessage.update({
    where: { id: message.id },
    data: { status: 'SENT', sentAt: new Date(), providerMessageId, error: null },
  });
  await logActivity({
    actor: 'worker',
    action: 'outreach.sent',
    entityType: 'OutreachMessage',
    entityId: message.id,
    details: { providerMessageId },
  });
  await advanceStatus(message.businessId, 'CONTACTED');
  try {
    await enqueue(QUEUES.TWENTY_SYNC, { businessId: message.businessId });
  } catch (err) {
    logger.warn({ err: err.message }, 'email-send: could not enqueue twenty sync');
  }
  return { outcome: 'sent' };
}

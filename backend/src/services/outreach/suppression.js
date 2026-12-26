// Suppression list and opt-out handling. An opt-out is final: only a human can
// remove a suppression entry (DELETE /api/suppression/:id).
import { prisma } from '../../lib/prisma.js';
import { logActivity } from '../../lib/activity.js';
import { enqueue, QUEUES } from '../../lib/queues.js';
import { logger } from '../../lib/logger.js';
import { normaliseEmail } from '../email/unsubscribe-token.js';

export { normaliseEmail };

export function normaliseDomain(domain) {
  return String(domain ?? '')
    .trim()
    .toLowerCase()
    .replace(/^@/, '')
    .replace(/^www\./, '')
    .replace(/\.$/, '');
}

export function emailDomain(email) {
  const e = normaliseEmail(email);
  const at = e.lastIndexOf('@');
  return at > 0 ? e.slice(at + 1) : '';
}

/** Returns the matching SuppressionEntry (email, email domain or any extra domain) or null. */
export async function findSuppression(email, extraDomains = [], db = prisma) {
  const e = normaliseEmail(email);
  const domains = [...new Set([emailDomain(e), ...extraDomains.map(normaliseDomain)].filter(Boolean))];
  const or = [];
  if (e) or.push({ email: e });
  if (domains.length) or.push({ domain: { in: domains } });
  if (!or.length) return null;
  return db.suppressionEntry.findFirst({ where: { OR: or } });
}

async function syncToTwenty(businessId) {
  try {
    await enqueue(QUEUES.TWENTY_SYNC, { businessId });
  } catch (err) {
    logger.warn({ err: err.message, businessId }, 'could not enqueue twenty sync after opt-out');
  }
}

/**
 * Apply an opt-out for an email address: suppression entry, business → DO_NOT_CONTACT,
 * and every not-yet-sent message to that address → BLOCKED. Idempotent.
 * @returns {{ email, suppressionId, businessIds: string[], blockedMessages: number }}
 */
export async function applyOptOut(email, { reason, source, actor, businessId } = {}) {
  const e = normaliseEmail(email);
  if (!e) throw new Error('applyOptOut needs an email');

  const entry = await prisma.suppressionEntry.upsert({
    where: { email: e },
    create: { email: e, reason: reason ?? 'Opted out', source: source ?? 'unknown' },
    update: {},
  });

  const messages = await prisma.outreachMessage.findMany({
    where: { recipientEmail: { equals: e, mode: 'insensitive' } },
    select: { businessId: true },
  });
  const businesses = await prisma.business.findMany({
    where: { contactEmail: { equals: e, mode: 'insensitive' } },
    select: { id: true },
  });
  const businessIds = [
    ...new Set([...messages.map((m) => m.businessId), ...businesses.map((b) => b.id), businessId].filter(Boolean)),
  ];

  const changed = await prisma.business.findMany({
    where: { id: { in: businessIds }, status: { not: 'DO_NOT_CONTACT' } },
    select: { id: true, status: true },
  });
  if (changed.length) {
    await prisma.business.updateMany({
      where: { id: { in: changed.map((b) => b.id) } },
      data: { status: 'DO_NOT_CONTACT' },
    });
  }

  const blocked = await prisma.outreachMessage.updateMany({
    where: {
      recipientEmail: { equals: e, mode: 'insensitive' },
      status: { in: ['PENDING_APPROVAL', 'APPROVED'] },
    },
    data: { status: 'BLOCKED', blockedReason: 'Recipient opted out' },
  });

  await logActivity({
    actor: actor ?? 'system',
    action: 'suppression.opt_out',
    entityType: 'SuppressionEntry',
    entityId: entry.id,
    details: { source: source ?? 'unknown', businessIds, blockedMessages: blocked.count },
  });
  for (const b of changed) {
    await logActivity({
      actor: actor ?? 'system',
      action: 'business.status_changed',
      entityType: 'Business',
      entityId: b.id,
      details: { from: b.status, to: 'DO_NOT_CONTACT', reason: 'opt-out' },
    });
    await syncToTwenty(b.id);
  }

  return { email: e, suppressionId: entry.id, businessIds, blockedMessages: blocked.count };
}

// Pre-send checks. Run at approve time AND again in the send job immediately
// before sending. Returns every failing reason, never just the first.
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { config } from '../../config/index.js';
import { liveSendingAllowed } from '../email/transport.js';
import { findSuppression, normaliseEmail } from './suppression.js';

export const RESEND_WINDOW_DAYS = 30;
const SGT_OFFSET_MS = 8 * 60 * 60 * 1000; // Singapore is UTC+8 all year (no daylight saving).

/** Midnight at the start of the current day in Singapore time, as a UTC Date. */
export function startOfSingaporeDay(now = new Date()) {
  const local = new Date(now.getTime() + SGT_OFFSET_MS);
  local.setUTCHours(0, 0, 0, 0);
  return new Date(local.getTime() - SGT_OFFSET_MS);
}

/**
 * Emails that count against today's limit: SENT since midnight (Singapore time)
 * plus any already APPROVED (queued) or SENDING. `excludeId` leaves out the
 * message being checked.
 */
export async function countTodaysSends({ excludeId, now = new Date() } = {}) {
  return prisma.outreachMessage.count({
    where: {
      ...(excludeId ? { id: { not: excludeId } } : {}),
      OR: [{ status: 'SENT', sentAt: { gte: startOfSingaporeDay(now) } }, { status: { in: ['APPROVED', 'SENDING'] } }],
    },
  });
}
const emailSchema = z.string().email();
const isBlank = (v) => !v || !String(v).trim();

/**
 * @param {object} message OutreachMessage row (business is loaded if missing)
 * @param {{ expectedStatuses: string[], smtpHost?: string, liveSending?: boolean, dailyLimit?: number, now?: Date }} opts
 * @returns {Promise<{ ok: boolean, reasons: string[] }>}
 */
export async function runPreSendChecks(message, opts) {
  const {
    expectedStatuses,
    smtpHost = config.SMTP_HOST,
    liveSending = config.OUTREACH_LIVE_SENDING,
    dailyLimit = config.OUTREACH_DAILY_SEND_LIMIT,
    now = new Date(),
  } = opts;
  const reasons = [];
  const recipient = normaliseEmail(message.recipientEmail);
  const business =
    message.business ??
    (await prisma.business.findUnique({ where: { id: message.businessId }, select: { status: true, domain: true } }));

  if (!expectedStatuses.includes(message.status)) {
    reasons.push(`Message status is ${message.status}; expected ${expectedStatuses.join(' or ')}`);
  }

  if (isBlank(recipient)) {
    reasons.push('Recipient email is missing');
  } else if (!emailSchema.safeParse(recipient).success) {
    reasons.push(`Recipient email "${recipient}" is not a valid address`);
  } else {
    const hit = await findSuppression(recipient, business?.domain ? [business.domain] : []);
    if (hit) {
      reasons.push(
        hit.email ? 'Recipient email is on the suppression list' : `Domain ${hit.domain} is on the suppression list`,
      );
    }
  }

  if (!business) {
    reasons.push('Business not found');
  } else if (['DO_NOT_CONTACT', 'LOST'].includes(business.status)) {
    reasons.push(`Business status is ${business.status}`);
  }

  if (isBlank(message.contactSource)) reasons.push('Contact source is not recorded (where the email address came from)');
  if (isBlank(message.permissibilityNote)) {
    reasons.push('Permissibility note is not recorded (why contacting this recipient is permissible)');
  }

  if (recipient) {
    const since = new Date(now.getTime() - RESEND_WINDOW_DAYS * 24 * 60 * 60 * 1000);
    const recent = await prisma.outreachMessage.findFirst({
      where: {
        id: { not: message.id },
        recipientEmail: { equals: recipient, mode: 'insensitive' },
        OR: [{ status: 'SENT', sentAt: { gte: since } }, { status: 'SENDING' }],
      },
      select: { id: true },
    });
    if (recent) reasons.push(`Another email to this recipient was sent in the last ${RESEND_WINDOW_DAYS} days`);
  }

  // Daily cap across ALL outreach (0 = no limit). Counted in Singapore time.
  if (dailyLimit > 0) {
    const used = await countTodaysSends({ excludeId: message.id, now });
    if (used >= dailyLimit) {
      reasons.push(
        `Daily sending limit reached (${used} of ${dailyLimit} today). Approve again tomorrow, or change OUTREACH_DAILY_SEND_LIMIT`,
      );
    }
  }

  if (!liveSendingAllowed({ host: smtpHost, live: liveSending })) {
    reasons.push('Live sending is disabled: SMTP_HOST is not a local test server and OUTREACH_LIVE_SENDING is false');
  }

  return { ok: reasons.length === 0, reasons };
}

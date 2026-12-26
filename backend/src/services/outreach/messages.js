// Outreach message lifecycle: draft → approve (pre-send checks) → queued for sending,
// or reject. Every state change is written to the activity log.
import { prisma } from '../../lib/prisma.js';
import { logActivity } from '../../lib/activity.js';
import { advanceStatus } from '../../lib/status.js';
import { enqueue, QUEUES } from '../../lib/queues.js';
import { conflict, notFound, unprocessable, badRequest } from '../../lib/http-errors.js';
import { runPreSendChecks } from './checks.js';
import { buildDefaultContent, idempotencyKeyFor } from './drafts.js';
import { normaliseEmail } from './suppression.js';

export const EDITABLE_STATUSES = ['PENDING_APPROVAL', 'BLOCKED'];
export const APPROVABLE_STATUSES = ['PENDING_APPROVAL', 'BLOCKED'];
export const REJECTABLE_STATUSES = ['PENDING_APPROVAL', 'BLOCKED', 'APPROVED'];

export const sendJobId = (id) => `send-${id}`;

const blank = (v) => (v == null || !String(v).trim() ? null : String(v).trim());

export async function createDraft(input, actor) {
  const proposal = await prisma.proposal.findUnique({
    where: { id: input.proposalId },
    include: { business: true },
  });
  if (!proposal) throw notFound('Proposal not found');
  if (['FAILED', 'ARCHIVED'].includes(proposal.status)) {
    throw unprocessable(`Proposal status is ${proposal.status}; cannot draft outreach from it`);
  }
  const business = proposal.business;

  const recipientEmail = normaliseEmail(input.recipientEmail ?? business.contactEmail);
  if (!recipientEmail) {
    throw badRequest('No recipient email: pass recipientEmail or set the business contact email');
  }
  const recipientName = blank(input.recipientName) ?? blank(business.contactName);
  const idempotencyKey = idempotencyKeyFor(proposal.id, recipientEmail);

  const existing = await prisma.outreachMessage.findUnique({ where: { idempotencyKey }, select: { id: true } });
  if (existing) throw conflict('An outreach message for this proposal and recipient already exists', [{ id: existing.id }]);

  const defaults = await buildDefaultContent({ business, proposal, recipientName });
  const contactSource =
    blank(input.contactSource) ?? ([business.sourceName, business.sourceUrl].filter(Boolean).join(' — ') || null);

  const message = await prisma.outreachMessage.create({
    data: {
      businessId: business.id,
      proposalId: proposal.id,
      recipientEmail,
      recipientName,
      subject: blank(input.subject) ?? defaults.subject,
      bodyText: input.bodyText?.trim() ? input.bodyText : defaults.bodyText,
      contactSource,
      permissibilityNote: blank(input.permissibilityNote) ?? blank(business.permissibilityNote),
      idempotencyKey,
      status: 'PENDING_APPROVAL',
    },
  });
  await logActivity({
    actor,
    action: 'outreach.drafted',
    entityType: 'OutreachMessage',
    entityId: message.id,
    details: { businessId: business.id, proposalId: proposal.id },
  });
  return message;
}

export async function updateDraft(id, changes, actor) {
  const message = await prisma.outreachMessage.findUnique({ where: { id } });
  if (!message) throw notFound('Outreach message not found');
  if (!EDITABLE_STATUSES.includes(message.status)) {
    throw conflict(`Only ${EDITABLE_STATUSES.join('/')} messages can be edited (status is ${message.status})`);
  }
  const data = {};
  if (changes.recipientEmail !== undefined) {
    data.recipientEmail = normaliseEmail(changes.recipientEmail);
    data.idempotencyKey = message.proposalId
      ? idempotencyKeyFor(message.proposalId, data.recipientEmail)
      : message.idempotencyKey;
  }
  for (const f of ['recipientName', 'contactSource', 'permissibilityNote']) {
    if (changes[f] !== undefined) data[f] = blank(changes[f]);
  }
  if (changes.subject !== undefined) data.subject = changes.subject.trim();
  if (changes.bodyText !== undefined) data.bodyText = changes.bodyText;
  // Editing a blocked message sends it back to the approval queue.
  data.status = 'PENDING_APPROVAL';
  data.blockedReason = null;

  const updated = await prisma.outreachMessage.updateMany({
    where: { id, status: { in: EDITABLE_STATUSES } },
    data,
  });
  if (updated.count === 0) throw conflict('Message changed status while editing; reload and try again');
  await logActivity({
    actor,
    action: 'outreach.edited',
    entityType: 'OutreachMessage',
    entityId: id,
    details: { fields: Object.keys(changes), previousStatus: message.status },
  });
  return prisma.outreachMessage.findUnique({ where: { id } });
}

/**
 * Human approval. Runs pre-send checks; if any fail the message becomes BLOCKED
 * and a 422 with every reason is thrown. Otherwise APPROVED and queued.
 */
export async function approveMessage(id, actor) {
  const message = await prisma.outreachMessage.findUnique({ where: { id }, include: { business: true } });
  if (!message) throw notFound('Outreach message not found');
  if (!APPROVABLE_STATUSES.includes(message.status)) {
    throw conflict(`Message is ${message.status}; only ${APPROVABLE_STATUSES.join('/')} messages can be approved`);
  }

  const { ok, reasons } = await runPreSendChecks(message, { expectedStatuses: APPROVABLE_STATUSES });
  if (!ok) {
    await prisma.outreachMessage.updateMany({
      where: { id, status: { in: APPROVABLE_STATUSES } },
      data: { status: 'BLOCKED', blockedReason: reasons.join('; ') },
    });
    await logActivity({
      actor,
      action: 'outreach.blocked',
      entityType: 'OutreachMessage',
      entityId: id,
      details: { stage: 'approve', reasons },
    });
    throw unprocessable('Pre-send checks failed', reasons);
  }

  const approvedAt = new Date();
  const moved = await prisma.outreachMessage.updateMany({
    where: { id, status: { in: APPROVABLE_STATUSES } },
    data: { status: 'APPROVED', approvedAt, approvedBy: actor, blockedReason: null },
  });
  if (moved.count === 0) throw conflict('Message changed status during approval; reload and try again');

  await logActivity({
    actor,
    action: 'outreach.approved',
    entityType: 'OutreachMessage',
    entityId: id,
    details: { recipientDomain: message.recipientEmail.split('@')[1] ?? null },
  });
  await advanceStatus(message.businessId, 'APPROVED_FOR_OUTREACH');
  try {
    await enqueue(QUEUES.EMAIL_SEND, { outreachMessageId: id }, { jobId: sendJobId(id) });
  } catch (err) {
    // Could not queue: put it back in the approval queue so it is not stuck as APPROVED.
    await prisma.outreachMessage.updateMany({
      where: { id, status: 'APPROVED' },
      data: { status: 'PENDING_APPROVAL', approvedAt: null, approvedBy: null, error: `Queueing failed: ${err.message}` },
    });
    await logActivity({ actor, action: 'outreach.queue_failed', entityType: 'OutreachMessage', entityId: id });
    throw err;
  }
  return prisma.outreachMessage.findUnique({ where: { id } });
}

export async function rejectMessage(id, actor, reason) {
  const message = await prisma.outreachMessage.findUnique({ where: { id }, select: { status: true } });
  if (!message) throw notFound('Outreach message not found');
  const moved = await prisma.outreachMessage.updateMany({
    where: { id, status: { in: REJECTABLE_STATUSES } },
    data: { status: 'REJECTED', rejectedAt: new Date() },
  });
  if (moved.count === 0) {
    throw conflict(`Message is ${message.status}; only ${REJECTABLE_STATUSES.join('/')} messages can be rejected`);
  }
  await logActivity({
    actor,
    action: 'outreach.rejected',
    entityType: 'OutreachMessage',
    entityId: id,
    details: { previousStatus: message.status, ...(reason ? { reason } : {}) },
  });
  return prisma.outreachMessage.findUnique({ where: { id } });
}

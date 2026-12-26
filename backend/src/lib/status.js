// Lead status helpers. Pipeline order mirrors the Twenty pipeline stages.
import { prisma } from './prisma.js';

export const PIPELINE = [
  'DISCOVERED',
  'NEEDS_REVIEW',
  'QUALIFIED',
  'AUDIT_PENDING',
  'AUDITED',
  'PROPOSAL_READY',
  'APPROVED_FOR_OUTREACH',
  'CONTACTED',
  'INTERESTED',
  'NEGOTIATING',
  'CUSTOMER',
];
// Terminal states are never changed automatically.
export const TERMINAL = ['LOST', 'DO_NOT_CONTACT', 'CUSTOMER'];

/**
 * Move a business forward to `target` only if that is further along the
 * pipeline than its current status. Never moves backwards and never touches
 * LOST / DO_NOT_CONTACT / CUSTOMER. Returns true if the status changed.
 */
export async function advanceStatus(businessId, target, db = prisma) {
  const business = await db.business.findUnique({ where: { id: businessId }, select: { status: true } });
  if (!business || TERMINAL.includes(business.status)) return false;
  if (PIPELINE.indexOf(target) <= PIPELINE.indexOf(business.status)) return false;
  await db.business.update({ where: { id: businessId }, data: { status: target } });
  return true;
}

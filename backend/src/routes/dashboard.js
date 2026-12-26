// Dashboard summary: pipeline counts and recent activity. Phase 3.
import { Router } from 'express';
import { AuditStatus, LeadStatus } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { listActivity } from '../services/activity.js';

const router = Router();

/** groupBy result → { KEY: count } with every enum key present (0 when missing). */
function countsByKey(keys, groups, field) {
  const out = Object.fromEntries(keys.map((k) => [k, 0]));
  for (const g of groups) out[g[field]] = g._count._all;
  return out;
}

router.get('/', async (_req, res) => {
  const [businesses, byStatus, audits, proposalsReady, outreachPendingApproval, repliesUnreviewed, suppressed, recent] =
    await Promise.all([
      prisma.business.count(),
      prisma.business.groupBy({ by: ['status'], _count: { _all: true } }),
      prisma.websiteAudit.groupBy({ by: ['status'], _count: { _all: true } }),
      prisma.proposal.count({ where: { status: 'READY' } }),
      prisma.outreachMessage.count({ where: { status: 'PENDING_APPROVAL' } }),
      prisma.emailReply.count({ where: { reviewedAt: null } }),
      prisma.suppressionEntry.count(),
      listActivity({ take: 8 }),
    ]);

  res.json({
    counts: {
      businesses,
      byStatus: countsByKey(Object.values(LeadStatus), byStatus, 'status'),
      audits: countsByKey(Object.values(AuditStatus), audits, 'status'),
      proposalsReady,
      outreachPendingApproval,
      repliesUnreviewed,
      suppressed,
    },
    recentActivity: recent.items,
  });
});

export default router;

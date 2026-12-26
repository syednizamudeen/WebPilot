// Reads the activity log for the dashboard: who did what, and to which business.
import { prisma } from '../lib/prisma.js';

// Before December 2026 AI work was recorded under "worker", so these count as AI too.
const AI_ACTIONS = ['audit.analyzed', 'audit.analysis_failed'];

// Nobody signed in, so it could be anyone who can reach the sign-in page.
const FAILED_LOGIN = 'auth.login_failed';

const BY_AI = { OR: [{ actor: 'ai' }, { action: { in: AI_ACTIONS } }] };
export const WHO = Object.freeze({
  you: { actor: 'operator', NOT: { action: FAILED_LOGIN } },
  ai: BY_AI,
  system: { actor: { in: ['worker', 'system'] }, NOT: { action: { in: AI_ACTIONS } } },
  api: { actor: 'api' },
});
const startsWith = (...prefixes) => ({ OR: prefixes.map((p) => ({ action: { startsWith: p } })) });
export const TOPICS = Object.freeze({
  businesses: startsWith('business.'),
  audits: startsWith('audit.'),
  proposals: startsWith('proposal.'),
  emails: startsWith('outreach.', 'reply.', 'suppression.'),
  signins: startsWith('auth.'),
});

function whoOf({ actor, action }) {
  if (actor === 'ai' || AI_ACTIONS.includes(action)) return 'ai';
  if (action === FAILED_LOGIN) return 'unknown';
  if (actor === 'operator') return 'you';
  return actor === 'api' ? 'api' : 'system';
}

/** Adds `who` and the related `business` ({ id, name } or null) to log rows. */
async function describe(rows) {
  const idsOf = (type) => [...new Set(rows.filter((r) => r.entityType === type && r.entityId).map((r) => r.entityId))];
  const business = { select: { id: true, name: true } };
  const byId = (type) => ({ where: { id: { in: idsOf(type) } } });
  const [businesses, audits, proposals, messages, replies] = await Promise.all([
    prisma.business.findMany({ ...byId('Business'), ...business }),
    prisma.websiteAudit.findMany({ ...byId('WebsiteAudit'), select: { id: true, business } }),
    prisma.proposal.findMany({ ...byId('Proposal'), select: { id: true, business } }),
    prisma.outreachMessage.findMany({ ...byId('OutreachMessage'), select: { id: true, business } }),
    prisma.emailReply.findMany({ ...byId('EmailReply'), select: { id: true, outreachMessage: { select: { business } } } }),
  ]);
  const found = new Map([
    ...businesses.map((b) => [b.id, b]),
    ...[...audits, ...proposals, ...messages].map((x) => [x.id, x.business]),
    ...replies.map((r) => [r.id, r.outreachMessage?.business]),
  ]);
  return rows.map((r) => ({ ...r, who: whoOf(r), business: found.get(r.entityId) ?? null }));
}

export async function listActivity({ who, topic, skip = 0, take = 25 } = {}) {
  const where = { AND: [WHO[who] ?? {}, TOPICS[topic] ?? {}] };
  const [rows, total] = await Promise.all([
    prisma.activityLog.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip, take }),
    prisma.activityLog.count({ where }),
  ]);
  return { items: await describe(rows), total };
}

import { prisma } from './prisma.js';
import { logger } from './logger.js';

/**
 * Append an audit-trail entry. `actor` is "operator", "api", "ai", "worker" or "system". Never throws: logging must not break the action.
 * @param {{actor: string, action: string, entityType?: string, entityId?: string, details?: object}} entry
 */
export async function logActivity(entry, db = prisma) {
  try {
    await db.activityLog.create({ data: entry });
  } catch (err) {
    logger.error({ err, action: entry.action }, 'failed to write activity log');
  }
}

/** Actor string for a request: "operator" (dashboard session) or "api" (bearer key). */
export function actorFor(req) {
  return req.auth?.kind === 'session' ? 'operator' : 'api';
}

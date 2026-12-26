// Website audits. Phase 5. See docs/architecture.md §7 (Audits).
import fs from 'node:fs/promises';
import { Router } from 'express';
import { z } from 'zod';
import { AuditStatus } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { validate } from '../middleware/validate.js';
import { conflict, notFound, unprocessable, HttpError } from '../lib/http-errors.js';
import { logActivity, actorFor } from '../lib/activity.js';
import { enqueue, QUEUES } from '../lib/queues.js';
import { advanceStatus } from '../lib/status.js';
import { resolveStoragePath } from '../lib/storage.js';
import { logger } from '../lib/logger.js';
import { loadHealthReport } from '../services/report/health.js';
import { precheckAuditUrl } from '../services/audit/url-precheck.js';

const router = Router();

const ACTIVE = ['QUEUED', 'RUNNING'];
const activeKey = (businessId) => `active:${businessId}`;
const businessSummary = { select: { id: true, name: true, domain: true } };

const createBody = z.object({
  businessId: z.string().trim().min(1).max(64),
  url: z.string().trim().max(2048).optional(),
});

const listQuery = z.object({
  businessId: z.string().trim().max(64).optional(),
  status: z.enum(Object.values(AuditStatus)).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

async function queueTwentySync(businessId) {
  try {
    await enqueue(QUEUES.TWENTY_SYNC, { businessId });
  } catch (err) {
    logger.warn({ businessId, err: err.message }, 'could not enqueue twenty-sync');
  }
}

// POST /api/audits { businessId, url? } → 202 { audit } (200 with the existing one if active)
router.post('/', validate(createBody), async (req, res) => {
  const { businessId, url } = req.valid.body;
  const business = await prisma.business.findUnique({ where: { id: businessId } });
  if (!business) throw notFound('Business not found');

  const existing = await prisma.websiteAudit.findFirst({
    where: { businessId, status: { in: ACTIVE } },
    orderBy: { createdAt: 'desc' },
  });
  if (existing) return res.status(200).json({ audit: existing });

  const targetUrl = precheckAuditUrl(url ?? business.websiteUrl ?? (business.domain ? `https://${business.domain}/` : ''));

  let audit;
  try {
    // idempotencyKey is unique: a concurrent second request fails here instead of
    // creating a duplicate audit. It is cleared when the audit finishes.
    audit = await prisma.websiteAudit.create({
      data: { businessId, targetUrl, status: 'QUEUED', idempotencyKey: activeKey(businessId) },
    });
  } catch (err) {
    if (err?.code !== 'P2002') throw err;
    const active = await prisma.websiteAudit.findUnique({ where: { idempotencyKey: activeKey(businessId) } });
    if (active) return res.status(200).json({ audit: active });
    throw conflict('An audit for this business is already being created; try again');
  }

  try {
    await enqueue(QUEUES.AUDIT, { auditId: audit.id }, { jobId: `audit-${audit.id}` });
  } catch (err) {
    logger.error({ auditId: audit.id, err: err.message }, 'could not enqueue audit');
    await prisma.websiteAudit.update({
      where: { id: audit.id },
      data: { status: 'FAILED', error: 'Could not queue the audit (is Redis running?)', idempotencyKey: null, completedAt: new Date() },
    });
    throw new HttpError(503, 'Could not queue the audit; check that Redis is running');
  }

  const changed = await advanceStatus(businessId, 'AUDIT_PENDING');
  await logActivity({
    actor: actorFor(req),
    action: 'audit.queued',
    entityType: 'WebsiteAudit',
    entityId: audit.id,
    details: { businessId, targetUrl },
  });
  if (changed) await queueTwentySync(businessId);
  res.status(202).json({ audit });
});

// GET /api/audits?businessId=&status=
router.get('/', validate(listQuery, 'query'), async (req, res) => {
  const { businessId, status, page, pageSize } = req.valid.query;
  const where = { ...(businessId ? { businessId } : {}), ...(status ? { status } : {}) };
  const [items, total] = await Promise.all([
    prisma.websiteAudit.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      // The Lighthouse report and full technical results are fetched per audit.
      omit: { technicalResults: true, aiAnalysis: true },
      include: { business: businessSummary },
    }),
    prisma.websiteAudit.count({ where }),
  ]);
  res.json({ items, total, page, pageSize });
});

async function findAudit(id) {
  const audit = await prisma.websiteAudit.findUnique({ where: { id } });
  if (!audit) throw notFound('Audit not found');
  return audit;
}

// GET /api/audits/:id → audit + findings + business + report (completed audits only)
router.get('/:id', async (req, res) => {
  const audit = await prisma.websiteAudit.findUnique({
    where: { id: req.params.id },
    include: {
      findings: { orderBy: [{ severity: 'asc' }, { category: 'asc' }, { code: 'asc' }] },
      business: businessSummary,
    },
  });
  if (!audit) throw notFound('Audit not found');
  res.json({ ...audit, report: audit.status === 'COMPLETED' ? await loadHealthReport(audit) : null });
});

async function sendStoredFile(res, relativePath, type, missingMessage) {
  if (!relativePath) throw notFound(missingMessage);
  const full = resolveStoragePath(relativePath);
  try {
    await fs.access(full);
  } catch {
    throw notFound(missingMessage);
  }
  res.set('Cache-Control', 'private, max-age=300');
  res.type(type);
  res.sendFile(full);
}

// GET /api/audits/:id/screenshots/:kind (desktop|mobile) → PNG
router.get('/:id/screenshots/:kind', async (req, res) => {
  const { kind } = req.params;
  if (kind !== 'desktop' && kind !== 'mobile') throw notFound('Screenshot kind must be desktop or mobile');
  const audit = await findAudit(req.params.id);
  const path = kind === 'desktop' ? audit.screenshotDesktopPath : audit.screenshotMobilePath;
  await sendStoredFile(res, path, 'png', 'Screenshot not available');
});

// GET /api/audits/:id/lighthouse → Lighthouse JSON
router.get('/:id/lighthouse', async (req, res) => {
  const audit = await findAudit(req.params.id);
  await sendStoredFile(res, audit.lighthouseReportPath, 'json', 'Lighthouse report not available');
});

// POST /api/audits/:id/analyze → 202 (re-run AI analysis)
router.post('/:id/analyze', async (req, res) => {
  const audit = await findAudit(req.params.id);
  if (audit.status !== 'COMPLETED') throw unprocessable('Only completed audits can be analysed');
  try {
    await enqueue(QUEUES.ANALYSIS, { auditId: audit.id });
  } catch (err) {
    logger.error({ auditId: audit.id, err: err.message }, 'could not enqueue analysis');
    throw new HttpError(503, 'Could not queue the analysis; check that Redis is running');
  }
  await logActivity({ actor: actorFor(req), action: 'audit.analysis_requested', entityType: 'WebsiteAudit', entityId: audit.id });
  res.status(202).json({ queued: true, auditId: audit.id });
});

export default router;

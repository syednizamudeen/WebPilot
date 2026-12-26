// Proposals API (Phase 6). Mounted at /api/proposals behind requireAuth.
import fs from 'node:fs/promises';
import { Router } from 'express';
import { z } from 'zod';
import { PACKAGES, PACKAGE_CODES } from '../config/packages.js';
import { prisma } from '../lib/prisma.js';
import { actorFor } from '../lib/activity.js';
import { notFound } from '../lib/http-errors.js';
import { resolveStoragePath } from '../lib/storage.js';
import { validate } from '../middleware/validate.js';
import { createProposal, regenerateProposal } from '../services/proposals/service.js';

const router = Router();

const packageCode = z.enum(PACKAGE_CODES);
const createSchema = z.object({ auditId: z.string().uuid(), packageCode: packageCode.optional() }).strict();
const regenerateSchema = z.object({ packageCode: packageCode.optional() }).strict().default({});
const listSchema = z.object({
  businessId: z.string().uuid().optional(),
  status: z.enum(['DRAFT', 'READY', 'FAILED', 'ARCHIVED']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
const idSchema = z.object({ id: z.string().uuid() });

const businessSummary = { select: { id: true, name: true, domain: true, contactName: true, contactEmail: true } };

async function findProposalOr404(id) {
  const proposal = await prisma.proposal.findUnique({ where: { id }, include: { business: businessSummary } });
  if (!proposal) throw notFound('Proposal not found');
  return proposal;
}

// Must be defined before /:id.
router.get('/packages', (_req, res) => {
  res.json(
    PACKAGES.map(({ code, name, monthlyPriceCents, currency, scope }) => ({ code, name, monthlyPriceCents, currency, scope })),
  );
});

router.get('/', validate(listSchema, 'query'), async (req, res) => {
  const { businessId, status, page, pageSize } = req.valid.query;
  const where = { ...(businessId ? { businessId } : {}), ...(status ? { status } : {}) };
  const [items, total] = await Promise.all([
    prisma.proposal.findMany({
      where,
      omit: { content: true },
      include: { business: businessSummary },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.proposal.count({ where }),
  ]);
  res.json({ items, total, page, pageSize });
});

router.post('/', validate(createSchema), async (req, res) => {
  const proposal = await createProposal(req.valid.body, { actor: actorFor(req) });
  res.status(201).json(await findProposalOr404(proposal.id));
});

router.get('/:id', validate(idSchema, 'params'), async (req, res) => {
  res.json(await findProposalOr404(req.valid.params.id));
});

router.get('/:id/pdf', validate(idSchema, 'params'), async (req, res) => {
  const proposal = await findProposalOr404(req.valid.params.id);
  if (!proposal.pdfPath) throw notFound('Proposal PDF has not been generated');
  const fullPath = resolveStoragePath(proposal.pdfPath);
  try {
    await fs.access(fullPath);
  } catch {
    throw notFound('Proposal PDF file is missing');
  }
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `inline; filename="proposal-${proposal.id}.pdf"`);
  res.sendFile(fullPath, { headers: { 'Content-Type': 'application/pdf' } });
});

router.post('/:id/regenerate', validate(idSchema, 'params'), validate(regenerateSchema), async (req, res) => {
  await regenerateProposal(req.valid.params.id, req.valid.body, { actor: actorFor(req) });
  res.json(await findProposalOr404(req.valid.params.id));
});

export default router;

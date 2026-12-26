// Phase 7 — suppression list. Entries are stored lower-case; exactly one of email/domain.
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { actorFor, logActivity } from '../lib/activity.js';
import { conflict, notFound } from '../lib/http-errors.js';
import { validate } from '../middleware/validate.js';
import { normaliseDomain } from '../services/outreach/suppression.js';
import { pageQuery, paging } from '../services/outreach/pagination.js';

const router = Router();

const createSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(254).optional(),
    domain: z
      .string()
      .transform(normaliseDomain)
      .pipe(z.string().regex(/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'Invalid domain'))
      .optional(),
    reason: z.string().trim().min(1).max(1000),
  })
  .refine((v) => Boolean(v.email) !== Boolean(v.domain), { message: 'Provide exactly one of email or domain' });

const listQuery = z.object({ q: z.string().max(254).optional(), ...pageQuery });

router.get('/', validate(listQuery, 'query'), async (req, res) => {
  const { q, page, pageSize } = req.valid.query;
  const term = q?.trim().toLowerCase();
  const where = term ? { OR: [{ email: { contains: term } }, { domain: { contains: term } }] } : {};
  const [items, total] = await Promise.all([
    prisma.suppressionEntry.findMany({ where, orderBy: { createdAt: 'desc' }, ...paging({ page, pageSize }) }),
    prisma.suppressionEntry.count({ where }),
  ]);
  res.json({ items, total, page, pageSize });
});

router.post('/', validate(createSchema), async (req, res) => {
  const { email, domain, reason } = req.valid.body;
  const existing = await prisma.suppressionEntry.findFirst({ where: email ? { email } : { domain } });
  if (existing) throw conflict('Already suppressed', [{ id: existing.id }]);
  const entry = await prisma.suppressionEntry.create({
    data: { email: email ?? null, domain: domain ?? null, reason, source: 'manual' },
  });
  await logActivity({
    actor: actorFor(req),
    action: 'suppression.added',
    entityType: 'SuppressionEntry',
    entityId: entry.id,
    details: { kind: email ? 'email' : 'domain' },
  });
  res.status(201).json(entry);
});

router.delete('/:id', validate(z.object({ id: z.string().uuid() }), 'params'), async (req, res) => {
  const entry = await prisma.suppressionEntry.findUnique({ where: { id: req.valid.params.id } });
  if (!entry) throw notFound('Suppression entry not found');
  await prisma.suppressionEntry.delete({ where: { id: entry.id } });
  await logActivity({
    actor: actorFor(req),
    action: 'suppression.removed',
    entityType: 'SuppressionEntry',
    entityId: entry.id,
    details: { kind: entry.email ? 'email' : 'domain', source: entry.source },
  });
  res.status(204).end();
});

export default router;

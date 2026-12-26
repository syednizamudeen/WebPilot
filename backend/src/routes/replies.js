// Phase 7 — replies. Manual entry here; the inbound webhook lives in routes/public.js.
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { actorFor } from '../lib/activity.js';
import { notFound } from '../lib/http-errors.js';
import { validate } from '../middleware/validate.js';
import { recordReply, reviewReply } from '../services/outreach/replies.js';
import { pageQuery, paging } from '../services/outreach/pagination.js';

const router = Router();
const CLASSES = ['INTERESTED', 'QUESTION', 'NOT_INTERESTED', 'OPT_OUT', 'UNKNOWN'];
const idParam = z.object({ id: z.string().uuid() });

const createSchema = z.object({
  fromEmail: z.string().trim().toLowerCase().email().max(254),
  subject: z.string().max(500).optional(),
  bodyText: z.string().min(1).max(50000),
  inReplyTo: z.string().max(500).optional(),
});

const listQuery = z.object({
  unreviewed: z.enum(['true', 'false']).optional(),
  classification: z.enum(CLASSES).optional(),
  ...pageQuery,
});

const includeMessage = {
  outreachMessage: {
    select: { id: true, subject: true, recipientEmail: true, businessId: true, business: { select: { id: true, name: true } } },
  },
};

router.post('/', validate(createSchema), async (req, res) => {
  const { reply } = await recordReply(req.valid.body, actorFor(req));
  res.status(201).json(reply);
});

router.get('/', validate(listQuery, 'query'), async (req, res) => {
  const { unreviewed, classification, page, pageSize } = req.valid.query;
  const where = {
    ...(unreviewed === 'true' ? { reviewedAt: null } : unreviewed === 'false' ? { reviewedAt: { not: null } } : {}),
    ...(classification ? { classification } : {}),
  };
  const [items, total] = await Promise.all([
    prisma.emailReply.findMany({ where, orderBy: { receivedAt: 'desc' }, ...paging({ page, pageSize }), include: includeMessage }),
    prisma.emailReply.count({ where }),
  ]);
  res.json({ items, total, page, pageSize });
});

router.get('/:id', validate(idParam, 'params'), async (req, res) => {
  const reply = await prisma.emailReply.findUnique({ where: { id: req.valid.params.id }, include: includeMessage });
  if (!reply) throw notFound('Reply not found');
  res.json(reply);
});

router.post(
  '/:id/review',
  validate(idParam, 'params'),
  validate(z.object({ classification: z.enum(CLASSES) })),
  async (req, res) => {
    const reply = await reviewReply(req.valid.params.id, req.valid.body.classification, actorFor(req));
    if (!reply) throw notFound('Reply not found');
    res.json(reply);
  },
);

export default router;

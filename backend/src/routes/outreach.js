// Phase 7 — human-approved outreach. Nothing is sent without POST /:id/approve {confirm:true}
// and passing pre-send checks (services/outreach/checks.js).
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { actorFor } from '../lib/activity.js';
import { notFound } from '../lib/http-errors.js';
import { validate } from '../middleware/validate.js';
import { composeEmail } from '../services/email/compose.js';
import { createDraft, updateDraft, approveMessage, rejectMessage } from '../services/outreach/messages.js';
import { pageQuery, paging } from '../services/outreach/pagination.js';

const router = Router();

const STATUSES = ['PENDING_APPROVAL', 'APPROVED', 'SENDING', 'SENT', 'FAILED', 'REJECTED', 'BLOCKED'];
const idParam = z.object({ id: z.string().uuid() });
const email = z.string().trim().toLowerCase().email().max(254);

const createSchema = z.object({
  proposalId: z.string().uuid(),
  recipientEmail: email.optional(),
  recipientName: z.string().max(200).optional(),
  subject: z.string().max(200).optional(),
  bodyText: z.string().max(20000).optional(),
  contactSource: z.string().max(1000).optional(),
  permissibilityNote: z.string().max(2000).optional(),
});

const patchSchema = z
  .object({
    recipientEmail: email,
    recipientName: z.string().max(200).nullable(),
    subject: z.string().trim().min(1).max(200),
    bodyText: z.string().min(1).max(20000),
    contactSource: z.string().max(1000).nullable(),
    permissibilityNote: z.string().max(2000).nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

const listQuery = z.object({
  status: z.enum(STATUSES).optional(),
  businessId: z.string().uuid().optional(),
  ...pageQuery,
});

router.post('/', validate(createSchema), async (req, res) => {
  const message = await createDraft(req.valid.body, actorFor(req));
  res.status(201).json(message);
});

router.get('/', validate(listQuery, 'query'), async (req, res) => {
  const { status, businessId, page, pageSize } = req.valid.query;
  const where = { ...(status ? { status } : {}), ...(businessId ? { businessId } : {}) };
  const [items, total] = await Promise.all([
    prisma.outreachMessage.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      ...paging({ page, pageSize }),
      include: { business: { select: { id: true, name: true, domain: true, status: true } } },
    }),
    prisma.outreachMessage.count({ where }),
  ]);
  res.json({ items, total, page, pageSize });
});

router.get('/:id', validate(idParam, 'params'), async (req, res) => {
  const message = await prisma.outreachMessage.findUnique({
    where: { id: req.valid.params.id },
    include: {
      business: { select: { id: true, name: true, domain: true, status: true, contactEmail: true } },
      proposal: { select: { id: true, packageCode: true, status: true, monthlyPriceCents: true, currency: true } },
      replies: { orderBy: { receivedAt: 'desc' } },
    },
  });
  if (!message) throw notFound('Outreach message not found');
  res.json(message);
});

router.get('/:id/preview', validate(idParam, 'params'), async (req, res) => {
  const message = await prisma.outreachMessage.findUnique({ where: { id: req.valid.params.id } });
  if (!message) throw notFound('Outreach message not found');
  const { to, from, subject, text, html } = composeEmail(message);
  res.json({ to, from, subject, text, html });
});

router.patch('/:id', validate(idParam, 'params'), validate(patchSchema), async (req, res) => {
  res.json(await updateDraft(req.valid.params.id, req.valid.body, actorFor(req)));
});

router.post(
  '/:id/approve',
  validate(idParam, 'params'),
  validate(z.object({ confirm: z.literal(true, { message: 'Approval requires { "confirm": true }' }) })),
  async (req, res) => {
    const message = await approveMessage(req.valid.params.id, actorFor(req));
    res.status(202).json(message);
  },
);

router.post(
  '/:id/reject',
  validate(idParam, 'params'),
  validate(z.object({ reason: z.string().max(1000).optional() }).optional().default({})),
  async (req, res) => {
    res.json(await rejectMessage(req.valid.params.id, actorFor(req), req.valid.body?.reason));
  },
);

export default router;

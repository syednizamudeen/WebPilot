// Businesses (leads): list, create, read, edit, CSV import, Twenty sync. Phase 3/4.
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { LeadStatus } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { validate } from '../middleware/validate.js';
import { badRequest, conflict, notFound, HttpError } from '../lib/http-errors.js';
import { logActivity, actorFor } from '../lib/activity.js';
import { enqueue, QUEUES } from '../lib/queues.js';
import { importCsv, queueTwentySync } from '../services/discovery/import.js';
import { NormaliseError, normaliseEmail, normaliseUrl, normaliseWebsite, normaliseDate } from '../services/discovery/normalise.js';

const router = Router();

const MAX_CSV_BYTES = 1024 * 1024;
// Browsers and curl label .csv files inconsistently; the content is parsed as CSV regardless.
const CSV_MIME_TYPES = new Set(['text/csv', 'application/csv', 'text/plain', 'application/vnd.ms-excel', 'application/octet-stream']);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_CSV_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    const isCsv = file.originalname.toLowerCase().endsWith('.csv') && CSV_MIME_TYPES.has(file.mimetype);
    cb(isCsv ? null : badRequest('Only .csv files are accepted'), isCsv);
  },
});

// Wrap multer so its errors use our { error: { message } } shape.
function uploadCsv(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (!err) return next();
    if (err instanceof HttpError) return next(err);
    if (err.code === 'LIMIT_FILE_SIZE') return next(new HttpError(413, 'CSV file is larger than 1 MB'));
    return next(badRequest(`Upload failed: ${err.message}`));
  });
}

const statusEnum = z.enum(Object.values(LeadStatus));
const text = (max) => z.string().trim().max(max).nullish();

const listQuery = z.object({
  status: statusEnum.optional(),
  q: z.string().trim().max(200).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

const businessFields = {
  websiteUrl: text(2048),
  industry: text(200),
  contactName: text(200),
  contactEmail: text(320),
  phone: text(50),
  sourceName: text(200),
  sourceUrl: text(2048),
  collectedAt: text(64),
  notes: text(5000),
};

const createBody = z.object({
  name: z.string().trim().min(1).max(200),
  ...businessFields,
  permissibilityNote: text(2000),
});

const patchBody = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    ...businessFields,
    status: statusEnum.optional(),
    permissibilityNote: text(2000),
    reviewReason: text(2000),
  })
  .refine((b) => Object.keys(b).length > 0, { message: 'Nothing to update' });

const importJson = z.object({
  csv: z.string().min(1).max(MAX_CSV_BYTES),
  fileName: z.string().trim().max(255).optional(),
});

/**
 * Normalise API input (camelCase) into Business columns. Only keys present
 * in `body` are returned, so PATCH leaves other fields alone.
 */
function toBusinessData(body) {
  const data = {};
  const blank = (v) => v === null || v === '';
  try {
    for (const [key, value] of Object.entries(body)) {
      if (key === 'websiteUrl') {
        const site = blank(value) ? null : normaliseWebsite(value, 'websiteUrl');
        data.websiteUrl = site?.websiteUrl ?? null;
        data.domain = site?.domain ?? null;
      } else if (key === 'contactEmail') data.contactEmail = blank(value) ? null : normaliseEmail(value, 'contactEmail');
      else if (key === 'sourceUrl') data.sourceUrl = blank(value) ? null : normaliseUrl(value, 'sourceUrl');
      else if (key === 'collectedAt') data.collectedAt = blank(value) ? null : normaliseDate(value, 'collectedAt');
      else data[key] = blank(value) ? null : value;
    }
  } catch (err) {
    if (err instanceof NormaliseError) throw badRequest('Validation failed', [{ message: err.message }]);
    throw err;
  }
  return data;
}

async function ensureDomainFree(domain, exceptId) {
  if (!domain) return;
  const existing = await prisma.business.findUnique({ where: { domain }, select: { id: true } });
  if (existing && existing.id !== exceptId) {
    throw conflict('A business with this website domain already exists', [{ businessId: existing.id, domain }]);
  }
}

router.get('/', validate(listQuery, 'query'), async (req, res) => {
  const { status, q, page, pageSize } = req.valid.query;
  const where = {};
  if (status) where.status = status;
  if (q) {
    where.OR = [
      { name: { contains: q, mode: 'insensitive' } },
      { domain: { contains: q.toLowerCase(), mode: 'insensitive' } },
    ];
  }
  const [items, total] = await Promise.all([
    prisma.business.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
    prisma.business.count({ where }),
  ]);
  res.json({ items, total, page, pageSize });
});

router.post('/', validate(createBody), async (req, res) => {
  const data = toBusinessData(req.valid.body);
  data.sourceName ??= 'Manual entry';
  await ensureDomainFree(data.domain);
  const business = await prisma.business.create({ data });
  await logActivity({ actor: actorFor(req), action: 'business.create', entityType: 'Business', entityId: business.id });
  await queueTwentySync(business.id);
  res.status(201).json(business);
});

router.post('/import', uploadCsv, async (req, res) => {
  let csvText;
  let fileName = null;
  if (req.file) {
    csvText = req.file.buffer.toString('utf8');
    fileName = req.file.originalname.slice(0, 255);
  } else {
    const parsed = importJson.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw badRequest('Send a CSV file in form field "file", or JSON { "csv": "..." }');
    }
    csvText = parsed.data.csv;
    fileName = parsed.data.fileName ?? null;
  }
  const result = await importCsv(csvText, { fileName });
  await logActivity({
    actor: actorFor(req),
    action: 'business.import',
    entityType: 'ImportBatch',
    entityId: result.batchId,
    details: { fileName, totalRows: result.totalRows, created: result.created, updated: result.updated, needsReview: result.needsReview, failed: result.failed },
  });
  res.json(result);
});

router.get('/:id', async (req, res) => {
  const business = await prisma.business.findUnique({
    where: { id: req.params.id },
    include: {
      audits: { orderBy: { createdAt: 'desc' }, take: 5 },
      proposals: { orderBy: { createdAt: 'desc' } },
      outreachMessages: { orderBy: { createdAt: 'desc' } },
    },
  });
  if (!business) throw notFound('Business not found');
  res.json(business);
});

router.patch('/:id', validate(patchBody), async (req, res) => {
  const existing = await prisma.business.findUnique({ where: { id: req.params.id }, select: { id: true } });
  if (!existing) throw notFound('Business not found');
  const data = toBusinessData(req.valid.body);
  if ('domain' in data) await ensureDomainFree(data.domain, existing.id);
  const business = await prisma.business.update({ where: { id: existing.id }, data });
  await logActivity({
    actor: actorFor(req),
    action: 'business.update',
    entityType: 'Business',
    entityId: business.id,
    details: { fields: Object.keys(data) },
  });
  await queueTwentySync(business.id);
  res.json(business);
});

router.post('/:id/sync', async (req, res) => {
  const existing = await prisma.business.findUnique({ where: { id: req.params.id }, select: { id: true } });
  if (!existing) throw notFound('Business not found');
  // Unlike background syncs, an explicit request reports a queue failure.
  const job = await enqueue(QUEUES.TWENTY_SYNC, { businessId: existing.id });
  await logActivity({ actor: actorFor(req), action: 'business.sync_requested', entityType: 'Business', entityId: existing.id });
  res.status(202).json({ queued: true, jobId: job?.id ?? null });
});

export default router;

// CSV lead import: parse → normalise → de-duplicate → store, with provenance
// and per-row error reporting. Bad rows never stop good rows from importing.
import { parse } from 'csv-parse/sync';
import { prisma } from '../../lib/prisma.js';
import { logger } from '../../lib/logger.js';
import { enqueue, QUEUES } from '../../lib/queues.js';
import { badRequest } from '../../lib/http-errors.js';
import { NormaliseError, clean, normaliseDate, normaliseEmail, normaliseUrl, normaliseWebsite } from './normalise.js';

export const CSV_HEADERS = [
  'business_name',
  'website_url',
  'industry',
  'contact_name',
  'business_email',
  'phone',
  'source_name',
  'source_url',
  'date_collected',
  'notes',
];

// Fields that a later import may fill in when the stored value is empty.
const MERGE_FIELDS = [
  'websiteUrl',
  'industry',
  'contactName',
  'contactEmail',
  'phone',
  'sourceName',
  'sourceUrl',
  'collectedAt',
  'notes',
];

const DEFAULT_SOURCE_NAME = 'CSV import';

const normaliseHeader = (h) => String(h).trim().toLowerCase().replace(/[\s-]+/g, '_');

/** Parse CSV text into header-keyed records. Throws 400 on unreadable CSV. */
export function parseCsv(text) {
  let records;
  try {
    records = parse(text, {
      bom: true,
      columns: (headers) => headers.map(normaliseHeader),
      skip_empty_lines: true,
      relax_column_count: true,
      trim: true,
    });
  } catch (err) {
    throw badRequest(`Could not read CSV: ${err.message}`);
  }
  if (records.length === 0) throw badRequest('CSV has no data rows');
  if (!Object.hasOwn(records[0], 'business_name')) {
    throw badRequest('CSV is missing the required "business_name" column', { expectedHeaders: CSV_HEADERS });
  }
  return records;
}

/** Turn one CSV record into Business fields. Throws NormaliseError on bad data. */
export function rowToBusiness(record) {
  const name = clean(record.business_name, 200);
  if (!name) throw new NormaliseError('business_name is required');
  const website = normaliseWebsite(record.website_url);
  return {
    name,
    websiteUrl: website?.websiteUrl ?? null,
    domain: website?.domain ?? null,
    industry: clean(record.industry, 200),
    contactName: clean(record.contact_name, 200),
    contactEmail: normaliseEmail(record.business_email),
    phone: clean(record.phone, 50),
    sourceName: clean(record.source_name, 200) ?? DEFAULT_SOURCE_NAME,
    sourceUrl: normaliseUrl(record.source_url, 'source_url'),
    collectedAt: normaliseDate(record.date_collected),
    notes: clean(record.notes, 5000),
  };
}

const isEmpty = (v) => v === null || v === undefined || v === '';
const sameText = (a, b) => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

/** Only fill fields that are empty in the stored record; never overwrite with blanks. */
function fillEmpty(existing, incoming) {
  const data = {};
  for (const field of MERGE_FIELDS) {
    if (isEmpty(existing[field]) && !isEmpty(incoming[field])) data[field] = incoming[field];
  }
  return data;
}

async function mergeInto(existing, row, db) {
  const data = fillEmpty(existing, row);
  if (Object.keys(data).length > 0) await db.business.update({ where: { id: existing.id }, data });
  return existing.id;
}

/**
 * Store one normalised row. Returns { outcome: 'created'|'updated'|'needsReview', businessId }.
 */
async function storeRow(row, batchId, db) {
  if (row.domain) {
    const existing = await db.business.findUnique({ where: { domain: row.domain } });
    if (existing) return { outcome: 'updated', businessId: await mergeInto(existing, row, db) };
    try {
      const created = await db.business.create({ data: { ...row, importBatchId: batchId } });
      return { outcome: 'created', businessId: created.id };
    } catch (err) {
      // Another import created the same domain a moment ago → merge instead.
      if (err?.code !== 'P2002') throw err;
      const raced = await db.business.findUnique({ where: { domain: row.domain } });
      if (!raced) throw err;
      return { outcome: 'updated', businessId: await mergeInto(raced, row, db) };
    }
  }

  // No website: the name is the only hint, which is not reliable enough to merge.
  const sameName = await db.business.findMany({
    where: { name: { equals: row.name, mode: 'insensitive' } },
    orderBy: { createdAt: 'asc' },
  });
  // Same name, no domain and same contact details → it is the same lead imported again.
  const sameLead = sameName.find(
    (b) => !b.domain && sameText(b.contactEmail, row.contactEmail) && sameText(b.phone, row.phone),
  );
  if (sameLead) return { outcome: 'updated', businessId: await mergeInto(sameLead, row, db) };

  if (sameName.length > 0) {
    const created = await db.business.create({
      data: {
        ...row,
        importBatchId: batchId,
        status: 'NEEDS_REVIEW',
        reviewReason: `No website given and the name matches existing business ${sameName
          .slice(0, 3)
          .map((b) => b.id)
          .join(', ')}. Check whether this is a duplicate.`,
      },
    });
    return { outcome: 'needsReview', businessId: created.id };
  }

  const created = await db.business.create({ data: { ...row, importBatchId: batchId } });
  return { outcome: 'created', businessId: created.id };
}

/** Queue a Twenty sync. Never fails the caller: a missed sync can be re-run later. */
export async function queueTwentySync(businessId) {
  try {
    await enqueue(QUEUES.TWENTY_SYNC, { businessId });
    return true;
  } catch (err) {
    logger.warn({ businessId, err: err.message }, 'could not enqueue twenty-sync');
    return false;
  }
}

/**
 * Import CSV text. Returns the contract response:
 * { batchId, totalRows, created, updated, needsReview, failed, errors: [{row, message}] }
 * `row` is the spreadsheet row number (header = row 1).
 */
export async function importCsv(text, { fileName = null, db = prisma } = {}) {
  const records = parseCsv(text);
  const batch = await db.importBatch.create({ data: { fileName, totalRows: records.length } });
  const counts = { created: 0, updated: 0, needsReview: 0, failed: 0 };
  const errors = [];
  const touched = new Set();

  for (const [index, record] of records.entries()) {
    const rowNumber = index + 2;
    try {
      const row = rowToBusiness(record);
      const { outcome, businessId } = await storeRow(row, batch.id, db);
      counts[outcome] += 1;
      touched.add(businessId);
    } catch (err) {
      counts.failed += 1;
      if (err instanceof NormaliseError) {
        errors.push({ row: rowNumber, message: err.message });
      } else {
        logger.error({ err, row: rowNumber, batchId: batch.id }, 'import row failed');
        errors.push({ row: rowNumber, message: 'Could not save this row (internal error)' });
      }
    }
  }

  await db.importBatch.update({ where: { id: batch.id }, data: { ...counts, errors } });
  for (const businessId of touched) await queueTwentySync(businessId);

  return { batchId: batch.id, totalRows: records.length, ...counts, errors };
}

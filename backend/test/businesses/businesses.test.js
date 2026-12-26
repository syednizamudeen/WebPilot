import { describe, it, expect, afterAll, vi, beforeEach } from 'vitest';
import request from 'supertest';

// No real Redis jobs from these tests.
const { enqueueMock } = vi.hoisted(() => ({ enqueueMock: vi.fn(async () => ({ id: 'test-job' })) }));
vi.mock('../../src/lib/queues.js', async (importOriginal) => ({ ...(await importOriginal()), enqueue: enqueueMock }));

const { createApp } = await import('../../src/app.js');
const { prisma } = await import('../../src/lib/prisma.js');
const { closeQueues } = await import('../../src/lib/queues.js');

const app = createApp();
const auth = { Authorization: `Bearer ${process.env.WEBPILOT_API_KEY}` };
const suffix = Math.random().toString(36).slice(2, 8);
const tag = `wpt-${suffix}`; // appears in every name/domain we create
const batchIds = [];

const header = 'Business Name,Website URL,Industry,Contact Name,Business Email,Phone,Source Name,Source URL,Date Collected,Notes';

async function importCsv(csv, fileName) {
  const res = await request(app).post('/api/businesses/import').set(auth).send({ csv, fileName });
  if (res.body.batchId) batchIds.push(res.body.batchId);
  return res;
}

beforeEach(() => enqueueMock.mockClear());

afterAll(async () => {
  const ours = await prisma.business.findMany({ where: { name: { contains: tag, mode: 'insensitive' } }, select: { id: true } });
  const ids = ours.map((b) => b.id);
  await prisma.activityLog.deleteMany({ where: { OR: [{ entityId: { in: ids } }, { entityId: { in: batchIds } }] } });
  await prisma.business.deleteMany({ where: { id: { in: ids } } });
  await prisma.importBatch.deleteMany({ where: { id: { in: batchIds } } });
  await closeQueues();
  await prisma.$disconnect();
});

describe('auth', () => {
  it('requires authentication', async () => {
    expect((await request(app).get('/api/businesses')).status).toBe(401);
    expect((await request(app).post('/api/businesses/import').send({ csv: 'x' })).status).toBe(401);
  });
});

describe('CSV import', () => {
  const csv = [
    header,
    `Bakery ${tag},bakery-${suffix}.test,Food,Ann,Hello@Bakery-${suffix}.test,+65 6000 0001,Directory,https://directory.test/x,2026-12-01,first`,
    `Dental ${tag},https://WWW.Dental-${suffix}.test/home,Health,,,,,,,`,
    // Same domain as row 2 (www + http variant) → merged into it; non-empty fields are kept.
    `Bakery Dup ${tag},http://www.bakery-${suffix}.test/,,Bob,,,,,,dup row`,
  ].join('\n');

  it('imports rows, normalises URLs and merges in-file duplicates', async () => {
    const res = await importCsv(csv, 'leads.csv');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ totalRows: 3, created: 2, updated: 1, needsReview: 0, failed: 0, errors: [] });

    const bakery = await prisma.business.findUnique({ where: { domain: `bakery-${suffix}.test` } });
    expect(bakery.websiteUrl).toBe(`https://bakery-${suffix}.test`);
    expect(bakery.contactEmail).toBe(`hello@bakery-${suffix}.test`);
    expect(bakery.contactName).toBe('Ann'); // not overwritten by "Bob"
    expect(bakery.notes).toBe('first');
    expect(bakery.sourceName).toBe('Directory');
    expect(bakery.collectedAt.toISOString().slice(0, 10)).toBe('2026-12-01');
    expect(bakery.importBatchId).toBe(res.body.batchId);

    const dental = await prisma.business.findUnique({ where: { domain: `dental-${suffix}.test` } });
    expect(dental.websiteUrl).toBe(`https://www.dental-${suffix}.test/home`);
    expect(dental.sourceName).toBe('CSV import');

    const batch = await prisma.importBatch.findUnique({ where: { id: res.body.batchId } });
    expect(batch).toMatchObject({ fileName: 'leads.csv', totalRows: 3, created: 2, updated: 1, failed: 0 });

    // One sync job per touched business.
    expect(enqueueMock).toHaveBeenCalledTimes(2);
    expect(enqueueMock).toHaveBeenCalledWith('twenty-sync', { businessId: bakery.id });
  });

  it('re-importing the same file creates no duplicates and fills empty fields only', async () => {
    const before = await prisma.business.count({ where: { name: { contains: tag } } });
    const csv2 = [header, `Dental ${tag},dental-${suffix}.test,,,,+65 6000 0002,,,,`].join('\n');
    const res = await importCsv(csv + '\n' + csv2.split('\n')[1]);
    expect(res.body).toMatchObject({ totalRows: 4, created: 0, updated: 4, failed: 0 });
    expect(await prisma.business.count({ where: { name: { contains: tag } } })).toBe(before);
    const dental = await prisma.business.findUnique({ where: { domain: `dental-${suffix}.test` } });
    expect(dental.phone).toBe('+65 6000 0002');
    expect(dental.industry).toBe('Health');
  });

  it('flags a website-less row whose name matches an existing business as NEEDS_REVIEW', async () => {
    const res = await importCsv([header, `bakery ${tag.toUpperCase()},,,,,,,,,no site`].join('\n'));
    expect(res.body).toMatchObject({ created: 0, needsReview: 1, failed: 0 });
    const flagged = await prisma.business.findFirst({ where: { notes: 'no site', name: { contains: tag, mode: 'insensitive' } } });
    expect(flagged.status).toBe('NEEDS_REVIEW');
    expect(flagged.reviewReason).toMatch(/matches existing business/);

    // Importing that same row again is recognised as the same lead, not a new duplicate.
    const again = await importCsv([header, `bakery ${tag.toUpperCase()},,,,,,,,,no site`].join('\n'));
    expect(again.body).toMatchObject({ created: 0, updated: 1, needsReview: 0 });
  });

  it('reports bad rows with row numbers and still imports good rows', async () => {
    const res = await importCsv(
      [
        header,
        `Good ${tag},good-${suffix}.test,,,,,,,,`,
        `,nameless-${suffix}.test,,,,,,,,`,
        `Bad Email ${tag},bademail-${suffix}.test,,,not-an-email,,,,,`,
        `Bad Url ${tag},javascript:alert(1),,,,,,,,`,
        `Bad Ftp ${tag},ftp://files-${suffix}.test,,,,,,,,`,
        `Bad Date ${tag},baddate-${suffix}.test,,,,,,,someday,`,
      ].join('\n'),
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ totalRows: 6, created: 1, failed: 5 });
    expect(res.body.errors.map((e) => e.row)).toEqual([3, 4, 5, 6, 7]);
    expect(res.body.errors[0].message).toMatch(/business_name/);
    expect(res.body.errors[1].message).toMatch(/email/);
    expect(res.body.errors[2].message).toMatch(/http/);
    expect(await prisma.business.findUnique({ where: { domain: `good-${suffix}.test` } })).not.toBeNull();
    expect(await prisma.business.findUnique({ where: { domain: `bademail-${suffix}.test` } })).toBeNull();
  });

  it('accepts a multipart CSV upload', async () => {
    const body = [header, `Upload ${tag},upload-${suffix}.test,Retail,,,,,,,`].join('\n');
    const res = await request(app)
      .post('/api/businesses/import')
      .set(auth)
      .attach('file', Buffer.from(body), { filename: 'upload.csv', contentType: 'text/csv' });
    if (res.body.batchId) batchIds.push(res.body.batchId);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ totalRows: 1, created: 1 });
  });

  it('rejects non-CSV uploads, missing headers and empty input', async () => {
    const notCsv = await request(app)
      .post('/api/businesses/import')
      .set(auth)
      .attach('file', Buffer.from('{}'), { filename: 'leads.json', contentType: 'application/json' });
    expect(notCsv.status).toBe(400);
    expect((await importCsv('name,website\nx,y.test')).status).toBe(400);
    expect((await importCsv(header)).status).toBe(400);
    expect((await request(app).post('/api/businesses/import').set(auth).send({})).status).toBe(400);
  });

  it('rejects uploads over 1 MB', async () => {
    const big = Buffer.alloc(1024 * 1024 + 10, 'a');
    const res = await request(app)
      .post('/api/businesses/import')
      .set(auth)
      .attach('file', big, { filename: 'big.csv', contentType: 'text/csv' });
    expect(res.status).toBe(413);
  });
});

describe('businesses CRUD', () => {
  let id;

  it('creates a business with a normalised website', async () => {
    const res = await request(app)
      .post('/api/businesses')
      .set(auth)
      .send({ name: `Cafe ${tag}`, websiteUrl: `Cafe-${suffix}.TEST`, contactEmail: `Owner@cafe-${suffix}.test`, permissibilityNote: 'Existing client referral' });
    expect(res.status).toBe(201);
    expect(res.body.permissibilityNote).toBe('Existing client referral');
    expect(res.body).toMatchObject({ domain: `cafe-${suffix}.test`, websiteUrl: `https://cafe-${suffix}.test`, contactEmail: `owner@cafe-${suffix}.test`, status: 'DISCOVERED' });
    id = res.body.id;
    expect(enqueueMock).toHaveBeenCalledWith('twenty-sync', { businessId: id });
  });

  it('refuses a second business with the same domain (409) and invalid input (400)', async () => {
    const dup = await request(app).post('/api/businesses').set(auth).send({ name: `Cafe2 ${tag}`, websiteUrl: `https://www.cafe-${suffix}.test` });
    expect(dup.status).toBe(409);
    const bad = await request(app).post('/api/businesses').set(auth).send({ name: `Bad ${tag}`, contactEmail: 'nope' });
    expect(bad.status).toBe(400);
    expect((await request(app).post('/api/businesses').set(auth).send({})).status).toBe(400);
  });

  it('lists with status/q filters and pagination', async () => {
    const res = await request(app).get('/api/businesses').set(auth).query({ q: tag, pageSize: 2 });
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(2);
    expect(res.body.total).toBeGreaterThan(2);
    expect(res.body).toMatchObject({ page: 1, pageSize: 2 });

    const byDomain = await request(app).get('/api/businesses').set(auth).query({ q: `cafe-${suffix}` });
    expect(byDomain.body.items.map((b) => b.id)).toEqual([id]);

    const review = await request(app).get('/api/businesses').set(auth).query({ q: tag, status: 'NEEDS_REVIEW' });
    expect(review.body.items.length).toBeGreaterThan(0);
    expect(review.body.items.every((b) => b.status === 'NEEDS_REVIEW')).toBe(true);

    expect((await request(app).get('/api/businesses').set(auth).query({ status: 'NOPE' })).status).toBe(400);
    expect((await request(app).get('/api/businesses').set(auth).query({ pageSize: 101 })).status).toBe(400);
  });

  it('gets one business with its related records', async () => {
    const res = await request(app).get(`/api/businesses/${id}`).set(auth);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id, audits: [], proposals: [], outreachMessages: [] });
    expect((await request(app).get('/api/businesses/does-not-exist').set(auth)).status).toBe(404);
  });

  it('patches fields, status and permissibility note', async () => {
    const res = await request(app)
      .patch(`/api/businesses/${id}`)
      .set(auth)
      .send({ status: 'QUALIFIED', permissibilityNote: 'Public business email on own site', websiteUrl: `cafe2-${suffix}.test`, notes: '' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'QUALIFIED', domain: `cafe2-${suffix}.test`, notes: null });
    const log = await prisma.activityLog.findFirst({ where: { entityId: id, action: 'business.update' } });
    expect(log.actor).toBe('api');
    expect((await request(app).patch(`/api/businesses/${id}`).set(auth).send({})).status).toBe(400);
    expect((await request(app).patch('/api/businesses/does-not-exist').set(auth).send({ notes: 'x' })).status).toBe(404);
  });

  it('queues a Twenty sync', async () => {
    const res = await request(app).post(`/api/businesses/${id}/sync`).set(auth);
    expect(res.status).toBe(202);
    expect(enqueueMock).toHaveBeenCalledWith('twenty-sync', { businessId: id });
    expect((await request(app).post('/api/businesses/does-not-exist/sync').set(auth)).status).toBe(404);
  });
});

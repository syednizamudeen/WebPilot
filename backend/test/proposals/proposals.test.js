import fs from 'node:fs/promises';
import { describe, it, expect, vi, afterAll } from 'vitest';
import request from 'supertest';

vi.mock('../../src/lib/queues.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, enqueue: vi.fn(async () => ({ id: 'mock-job' })) };
});

const { createApp } = await import('../../src/app.js');
const { prisma } = await import('../../src/lib/prisma.js');
const { enqueue, QUEUES, closeQueues } = await import('../../src/lib/queues.js');
const { resolveStoragePath, writeStorageFile } = await import('../../src/lib/storage.js');
const { PACKAGES, getPackage } = await import('../../src/config/packages.js');
const { createTracker } = await import('./fixtures.js');

const app = createApp();
const auth = { Authorization: `Bearer ${process.env.WEBPILOT_API_KEY}` };
const tracker = createTracker();

afterAll(async () => {
  await tracker.cleanup();
  await closeQueues();
  await prisma.$disconnect();
});

const aiAnalysis = (recommendedPackage) => ({
  summary: 'The site loads slowly because of large images.',
  keyIssues: [{ findingCode: 'large-images', explanation: 'Images are large.', businessImpact: 'Visitors may leave.' }],
  quickWins: ['Compress images.'],
  recommendedPackage,
  // Even if something price-like ended up in stored AI data, it is never used.
  monthlyPriceCents: 100,
});

describe('proposals API', () => {
  it('requires authentication', async () => {
    expect((await request(app).get('/api/proposals/packages')).status).toBe(401);
    expect((await request(app).post('/api/proposals').send({})).status).toBe(401);
  });

  it('GET /packages returns configured packages with capped scope', async () => {
    const res = await request(app).get('/api/proposals/packages').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.map((p) => [p.code, p.monthlyPriceCents])).toEqual([
      ['basic', 7900],
      ['business', 14900],
      ['growth', 24900],
    ]);
    for (const p of res.body) {
      expect(p.currency).toBe('SGD');
      expect(p.scope.contentChanges.perMonth).toBeGreaterThan(0);
      expect(p.scope.exclusions.length).toBeGreaterThan(0);
    }
    expect(JSON.stringify(res.body)).not.toMatch(/unlimited/i);
  });

  it('uses the AI-recommended package but always the configured price', async () => {
    const { business, audit } = await tracker.createAuditFixture({ aiAnalysis: aiAnalysis('growth'), aiModel: 'test-model' });
    enqueue.mockClear();

    const res = await request(app).post('/api/proposals').set(auth).send({ auditId: audit.id });
    expect(res.status).toBe(201);
    tracker.trackProposal(res.body.id);

    const growth = getPackage('growth');
    expect(res.body.status).toBe('READY');
    expect(res.body.packageCode).toBe('growth');
    expect(res.body.monthlyPriceCents).toBe(growth.monthlyPriceCents);
    expect(res.body.content.recommendedPlan.monthlyPriceCents).toBe(growth.monthlyPriceCents);
    expect(res.body.content.recommendedPlan.selectedBy).toBe('ai');
    expect(res.body.content.whatThisMeans.source).toBe('ai');
    expect(res.body.content.whatWeFound.findings).toHaveLength(3);
    expect(res.body.aiModel).toBe('test-model');
    // The client report is built by rules; this audit has no saved Lighthouse file.
    expect(res.body.content.report.answers).toHaveLength(4);
    expect(res.body.content.report.topFixes.map((f) => f.id)).toEqual(['missing-description']);
    expect(res.body.summary).toBe(res.body.content.report.headline);

    // PDF exists on disk and is a real PDF.
    const pdf = await fs.readFile(resolveStoragePath(res.body.pdfPath));
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');

    // Business advanced, CRM sync queued, activity logged.
    const updated = await prisma.business.findUnique({ where: { id: business.id } });
    expect(updated.status).toBe('PROPOSAL_READY');
    expect(enqueue).toHaveBeenCalledWith(QUEUES.TWENTY_SYNC, { businessId: business.id });
    const log = await prisma.activityLog.findFirst({ where: { entityId: res.body.id, action: 'proposal.created' } });
    expect(log).toBeTruthy();
  });

  it('ignores an AI package code that is not configured and falls back to "business"', async () => {
    const { audit } = await tracker.createAuditFixture({ aiAnalysis: aiAnalysis('platinum') });
    const res = await request(app).post('/api/proposals').set(auth).send({ auditId: audit.id });
    expect(res.status).toBe(201);
    tracker.trackProposal(res.body.id);
    expect(res.body.packageCode).toBe('business');
    expect(res.body.monthlyPriceCents).toBe(14900);
    expect(res.body.content.recommendedPlan.selectedBy).toBe('default');
  });

  it('operator package choice wins and works without AI analysis (fallback text)', async () => {
    const { audit } = await tracker.createAuditFixture({ aiAnalysis: null });
    const res = await request(app).post('/api/proposals').set(auth).send({ auditId: audit.id, packageCode: 'basic' });
    expect(res.status).toBe(201);
    tracker.trackProposal(res.body.id);
    expect(res.body.packageCode).toBe('basic');
    expect(res.body.monthlyPriceCents).toBe(7900);
    expect(res.body.content.whatThisMeans.source).toBe('fallback');
    expect(res.body.content.whatThisMeans.summary).toMatch(/3 findings/);
    expect(res.body.aiModel).toBeNull();
  });

  it('validates input', async () => {
    const bad = await request(app).post('/api/proposals').set(auth).send({ auditId: 'nope', packageCode: 'platinum' });
    expect(bad.status).toBe(400);
    const missing = await request(app)
      .post('/api/proposals')
      .set(auth)
      .send({ auditId: '00000000-0000-4000-8000-000000000000' });
    expect(missing.status).toBe(404);
  });

  it('rejects audits that are not completed', async () => {
    const { audit } = await tracker.createAuditFixture({ extra: { status: 'RUNNING', completedAt: null } });
    const res = await request(app).post('/api/proposals').set(auth).send({ auditId: audit.id });
    expect(res.status).toBe(422);
  });

  it('lists, gets, streams the PDF and regenerates', async () => {
    const { business, audit } = await tracker.createAuditFixture({ aiAnalysis: aiAnalysis('basic'), aiModel: 'test-model' });
    const created = await request(app).post('/api/proposals').set(auth).send({ auditId: audit.id });
    tracker.trackProposal(created.body.id);
    const id = created.body.id;

    const list = await request(app).get(`/api/proposals?businessId=${business.id}`).set(auth);
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({ total: 1, page: 1, pageSize: 25 });
    expect(list.body.items[0].id).toBe(id);
    expect(list.body.items[0].content).toBeUndefined();

    const one = await request(app).get(`/api/proposals/${id}`).set(auth);
    expect(one.status).toBe(200);
    expect(one.body.business.id).toBe(business.id);

    const pdf = await request(app)
      .get(`/api/proposals/${id}/pdf`)
      .set(auth)
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toMatch(/^application\/pdf/);
    expect(pdf.body.subarray(0, 4).toString()).toBe('%PDF');

    const regen = await request(app).post(`/api/proposals/${id}/regenerate`).set(auth).send({ packageCode: 'growth' });
    expect(regen.status).toBe(200);
    expect(regen.body.packageCode).toBe('growth');
    expect(regen.body.monthlyPriceCents).toBe(24900);

    const regenSame = await request(app).post(`/api/proposals/${id}/regenerate`).set(auth);
    expect(regenSame.status).toBe(200);
    expect(regenSame.body.packageCode).toBe('growth');

    expect((await request(app).get('/api/proposals/00000000-0000-4000-8000-000000000000').set(auth)).status).toBe(404);
  });

  it('renders long content across multiple pages', async () => {
    const findings = Array.from({ length: 60 }, (_, i) => ({
      category: 'seo',
      code: `long-finding-${i}`,
      severity: ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'][i % 5],
      title: `Finding ${i} with a fairly long title that should wrap onto more than one line in the PDF layout`,
      evidence: { detail: 'x '.repeat(200), unicode: '中文 emoji 🚀 “quotes”' },
      recommendation: 'Do the thing. '.repeat(20),
      source: 'rule',
    }));
    const { audit } = await tracker.createAuditFixture({ findings });
    const res = await request(app).post('/api/proposals').set(auth).send({ auditId: audit.id });
    expect(res.status).toBe(201);
    tracker.trackProposal(res.body.id);
    const pdf = await fs.readFile(resolveStoragePath(res.body.pdfPath));
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
    const pages = (pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
    expect(pages).toBeGreaterThan(3);
  });

  it('still creates the PDF when the screenshot is missing or damaged', async () => {
    const damaged = await writeStorageFile('screenshots', `test-damaged-${Date.now()}.png`, Buffer.from('not a png'));
    try {
      for (const screenshotMobilePath of ['screenshots/does-not-exist.png', damaged]) {
        const { audit } = await tracker.createAuditFixture({ extra: { screenshotMobilePath } });
        const res = await request(app).post('/api/proposals').set(auth).send({ auditId: audit.id });
        expect(res.status).toBe(201);
        tracker.trackProposal(res.body.id);
        expect(res.body.status).toBe('READY');
      }
    } finally {
      await fs.rm(resolveStoragePath(damaged), { force: true });
    }
  });

  it('GET /api/audits/:id includes the report only when the audit is completed', async () => {
    const done = await tracker.createAuditFixture();
    const running = await tracker.createAuditFixture({ extra: { status: 'RUNNING', completedAt: null } });
    const get = (id) => request(app).get(`/api/audits/${id}`).set(auth);
    expect((await get(done.audit.id)).body.report.answers).toHaveLength(4);
    expect((await get(running.audit.id)).body.report).toBeNull();
  });

  it('package list in config never says unlimited', () => {
    expect(JSON.stringify(PACKAGES)).not.toMatch(/unlimited/i);
  });
});

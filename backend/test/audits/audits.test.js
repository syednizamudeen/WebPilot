import { describe, it, expect, afterAll, beforeAll, beforeEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import request from 'supertest';

// No real Redis jobs and no real browser worker in these tests.
const { enqueueMock, runBrowserAuditMock } = vi.hoisted(() => ({
  enqueueMock: vi.fn(async () => ({ id: 'test-job' })),
  runBrowserAuditMock: vi.fn(),
}));
vi.mock('../../src/lib/queues.js', async (importOriginal) => ({ ...(await importOriginal()), enqueue: enqueueMock }));
vi.mock('../../src/services/audit/client.js', async (importOriginal) => ({
  ...(await importOriginal()),
  runBrowserAudit: runBrowserAuditMock,
}));

const { createApp } = await import('../../src/app.js');
const { prisma } = await import('../../src/lib/prisma.js');
const { closeQueues, QUEUES } = await import('../../src/lib/queues.js');
const { resolveStoragePath } = await import('../../src/lib/storage.js');
const { BrowserWorkerError } = await import('../../src/services/audit/client.js');
const { precheckAuditUrl } = await import('../../src/services/audit/url-precheck.js');
const { default: processAudit } = await import('../../src/jobs/audit.js');

const app = createApp();
const auth = { Authorization: `Bearer ${process.env.WEBPILOT_API_KEY}` };
const suffix = Math.random().toString(36).slice(2, 8);
const tag = `wpt-audit-${suffix}`;
const businessIds = [];

// 1x1 transparent PNG
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

function workerResult() {
  return {
    finalUrl: `https://www.${tag}.test/`,
    technical: { httpStatus: 200, title: 'Test page' },
    findings: [
      { category: 'seo', code: 'missing-meta-description', severity: 'MEDIUM', title: 'Page has no meta description', evidence: { metaDescription: null }, recommendation: 'Add one', source: 'rule' },
      { category: 'performance', code: 'lighthouse-performance-score', severity: 'HIGH', title: 'Lighthouse Performance score: 40/100', evidence: { score: 40 }, recommendation: 'Improve', source: 'lighthouse' },
      { category: 'x', code: 'weird', severity: 'NOT-A-SEVERITY', title: 'Bad severity is coerced', source: 'something-else' },
    ],
    scores: { performance: 40, accessibility: 90, seo: 81.6, bestPractices: null },
    lighthouseReport: { lighthouseVersion: '13.9.1', categories: {} },
    screenshots: { desktop: PNG_B64, mobile: PNG_B64 },
  };
}

async function makeBusiness(name, extra = {}) {
  const b = await prisma.business.create({
    data: { name: `${name} ${tag}`, domain: `${name.toLowerCase()}-${tag}.test`, websiteUrl: `https://${name.toLowerCase()}-${tag}.test/`, status: 'QUALIFIED', ...extra },
  });
  businessIds.push(b.id);
  return b;
}

const fakeJob = (auditId, attemptsMade = 0) => ({ data: { auditId }, opts: { attempts: 3 }, attemptsMade, queueName: 'audit' });

beforeEach(() => {
  enqueueMock.mockClear();
  runBrowserAuditMock.mockReset();
});

afterAll(async () => {
  const audits = await prisma.websiteAudit.findMany({ where: { businessId: { in: businessIds } }, select: { id: true } });
  const auditIds = audits.map((a) => a.id);
  await prisma.activityLog.deleteMany({ where: { entityId: { in: [...auditIds, ...businessIds] } } });
  await prisma.business.deleteMany({ where: { id: { in: businessIds } } }); // cascades audits + findings
  for (const id of auditIds) {
    for (const rel of [`screenshots/${id}-desktop.png`, `screenshots/${id}-mobile.png`, `reports/${id}-lighthouse.json`]) {
      await fs.rm(resolveStoragePath(rel), { force: true });
    }
  }
  await closeQueues();
  await prisma.$disconnect();
});

describe('auth', () => {
  it('requires authentication on every audit route', async () => {
    expect((await request(app).get('/api/audits')).status).toBe(401);
    expect((await request(app).post('/api/audits').send({ businessId: 'x' })).status).toBe(401);
    expect((await request(app).get('/api/audits/x/screenshots/desktop')).status).toBe(401);
    expect((await request(app).get('/api/audits/x').set({ Authorization: 'Bearer wrong-key-123456' })).status).toBe(401);
  });
});

describe('POST /api/audits', () => {
  let business;
  beforeAll(async () => {
    business = await makeBusiness('Bakery');
  });

  it('creates a QUEUED audit, enqueues it and moves the business to AUDIT_PENDING', async () => {
    const res = await request(app).post('/api/audits').set(auth).send({ businessId: business.id });
    expect(res.status).toBe(202);
    expect(res.body.audit).toMatchObject({ businessId: business.id, status: 'QUEUED', targetUrl: business.websiteUrl });
    expect(enqueueMock).toHaveBeenCalledWith(QUEUES.AUDIT, { auditId: res.body.audit.id }, { jobId: `audit-${res.body.audit.id}` });
    const b = await prisma.business.findUnique({ where: { id: business.id } });
    expect(b.status).toBe('AUDIT_PENDING');
  });

  it('is idempotent while an audit is QUEUED/RUNNING (returns 200 with the same audit)', async () => {
    const first = await prisma.websiteAudit.findFirst({ where: { businessId: business.id } });
    const res = await request(app).post('/api/audits').set(auth).send({ businessId: business.id, url: 'https://other.example.com/' });
    expect(res.status).toBe(200);
    expect(res.body.audit.id).toBe(first.id);
    expect(enqueueMock).not.toHaveBeenCalled();
    expect(await prisma.websiteAudit.count({ where: { businessId: business.id } })).toBe(1);
  });

  it('concurrent requests create only one audit', async () => {
    const b = await makeBusiness('Florist');
    const results = await Promise.all(
      [1, 2, 3].map(() => request(app).post('/api/audits').set(auth).send({ businessId: b.id })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 202]);
    expect(new Set(results.map((r) => r.body.audit.id)).size).toBe(1);
    expect(await prisma.websiteAudit.count({ where: { businessId: b.id } })).toBe(1);
  });

  it('uses an explicit url when given', async () => {
    const b = await makeBusiness('Dental');
    const res = await request(app).post('/api/audits').set(auth).send({ businessId: b.id, url: 'example.com' });
    expect(res.status).toBe(202);
    expect(res.body.audit.targetUrl).toBe('https://example.com/');
  });

  it('rejects unsafe URLs before queueing (422)', async () => {
    const b = await makeBusiness('Gym');
    for (const url of ['http://localhost/', 'http://169.254.169.254/', 'ftp://example.com/', 'http://10.0.0.1/', 'http://webpilot-postgres:5432/', 'http://example.com:8080/']) {
      const res = await request(app).post('/api/audits').set(auth).send({ businessId: b.id, url });
      expect(res.status, url).toBe(422);
      expect(res.body.error.message).toBeTruthy();
    }
    expect(enqueueMock).not.toHaveBeenCalled();
    expect(await prisma.websiteAudit.count({ where: { businessId: b.id } })).toBe(0);
  });

  it('404 for an unknown business, 400 for a bad body', async () => {
    expect((await request(app).post('/api/audits').set(auth).send({ businessId: 'does-not-exist' })).status).toBe(404);
    expect((await request(app).post('/api/audits').set(auth).send({})).status).toBe(400);
  });
});

describe('audit job', () => {
  it('persists findings, scores and files, then queues analysis + Twenty sync', async () => {
    const b = await makeBusiness('Cafe');
    const { body } = await request(app).post('/api/audits').set(auth).send({ businessId: b.id });
    const auditId = body.audit.id;
    runBrowserAuditMock.mockResolvedValueOnce(workerResult());
    enqueueMock.mockClear();

    const out = await processAudit(fakeJob(auditId));
    expect(out.status).toBe('COMPLETED');
    expect(runBrowserAuditMock).toHaveBeenCalledWith(b.websiteUrl);

    const audit = await prisma.websiteAudit.findUnique({ where: { id: auditId }, include: { findings: true } });
    expect(audit).toMatchObject({
      status: 'COMPLETED',
      performanceScore: 40,
      accessibilityScore: 90,
      seoScore: 82,
      bestPracticesScore: null,
      overallScore: 71, // (40 + 90 + 82) / 3
      error: null,
      idempotencyKey: null,
      finalUrl: `https://www.${tag}.test/`,
    });
    expect(audit.startedAt).toBeTruthy();
    expect(audit.completedAt).toBeTruthy();
    expect(audit.technicalResults).toEqual({ httpStatus: 200, title: 'Test page' });
    expect(audit.findings).toHaveLength(3);
    const weird = audit.findings.find((f) => f.code === 'weird');
    expect(weird).toMatchObject({ severity: 'INFO', source: 'rule' });
    expect(audit.findings.find((f) => f.code === 'lighthouse-performance-score').source).toBe('lighthouse');

    expect(audit.screenshotDesktopPath).toBe(`screenshots/${auditId}-desktop.png`);
    expect(audit.lighthouseReportPath).toBe(`reports/${auditId}-lighthouse.json`);
    const png = await fs.readFile(resolveStoragePath(audit.screenshotDesktopPath));
    expect(png.subarray(1, 4).toString()).toBe('PNG');

    expect((await prisma.business.findUnique({ where: { id: b.id } })).status).toBe('AUDITED');
    expect(enqueueMock).toHaveBeenCalledWith(QUEUES.ANALYSIS, { auditId });
    expect(enqueueMock).toHaveBeenCalledWith(QUEUES.TWENTY_SYNC, { businessId: b.id });

    // Routes serve the stored evidence.
    const shot = await request(app).get(`/api/audits/${auditId}/screenshots/desktop`).set(auth);
    expect(shot.status).toBe(200);
    expect(shot.headers['content-type']).toMatch(/image\/png/);
    expect(Buffer.compare(shot.body, png)).toBe(0);
    expect((await request(app).get(`/api/audits/${auditId}/screenshots/mobile`).set(auth)).status).toBe(200);
    expect((await request(app).get(`/api/audits/${auditId}/screenshots/thumbnail`).set(auth)).status).toBe(404);
    const lh = await request(app).get(`/api/audits/${auditId}/lighthouse`).set(auth);
    expect(lh.status).toBe(200);
    expect(lh.body.lighthouseVersion).toBe('13.9.1');

    const detail = await request(app).get(`/api/audits/${auditId}`).set(auth);
    expect(detail.status).toBe(200);
    expect(detail.body.business).toEqual({ id: b.id, name: b.name, domain: b.domain });
    expect(detail.body.findings[0].severity).toBe('HIGH'); // most severe first

    // A finished audit frees the slot: a new POST creates a new audit.
    const again = await request(app).post('/api/audits').set(auth).send({ businessId: b.id });
    expect(again.status).toBe(202);
    expect(again.body.audit.id).not.toBe(auditId);

    // Re-run AI analysis on the completed audit.
    enqueueMock.mockClear();
    const analyze = await request(app).post(`/api/audits/${auditId}/analyze`).set(auth);
    expect(analyze.status).toBe(202);
    expect(enqueueMock).toHaveBeenCalledWith(QUEUES.ANALYSIS, { auditId });
  });

  it('a 422 refusal marks the audit FAILED without retrying', async () => {
    const b = await makeBusiness('Salon');
    const { body } = await request(app).post('/api/audits').set(auth).send({ businessId: b.id });
    runBrowserAuditMock.mockRejectedValueOnce(
      new BrowserWorkerError('Audit refused: robots.txt disallows this URL', { status: 422, retryable: false }),
    );
    const out = await processAudit(fakeJob(body.audit.id)); // resolves → BullMQ will not retry
    expect(out.status).toBe('FAILED');
    const audit = await prisma.websiteAudit.findUnique({ where: { id: body.audit.id } });
    expect(audit).toMatchObject({ status: 'FAILED', error: 'Audit refused: robots.txt disallows this URL', idempotencyKey: null });
    expect(audit.error).not.toMatch(/\n\s+at /); // no stack trace
    expect((await prisma.business.findUnique({ where: { id: b.id } })).status).toBe('AUDIT_PENDING');
    expect(enqueueMock).not.toHaveBeenCalledWith(QUEUES.ANALYSIS, expect.anything());
    expect((await request(app).post(`/api/audits/${body.audit.id}/analyze`).set(auth)).status).toBe(422);
  });

  it('a retryable error rethrows (BullMQ retries) and puts the audit back to QUEUED', async () => {
    const b = await makeBusiness('Bistro');
    const { body } = await request(app).post('/api/audits').set(auth).send({ businessId: b.id });
    const err = new BrowserWorkerError('Browser worker is unreachable', { retryable: true });
    runBrowserAuditMock.mockRejectedValueOnce(err);
    await expect(processAudit(fakeJob(body.audit.id, 0))).rejects.toBe(err);
    let audit = await prisma.websiteAudit.findUnique({ where: { id: body.audit.id } });
    expect(audit.status).toBe('QUEUED');
    expect(audit.error).toMatch(/retrying/);

    // Last attempt: FAILED and still rethrown so BullMQ records the failure.
    runBrowserAuditMock.mockRejectedValueOnce(err);
    await expect(processAudit(fakeJob(body.audit.id, 2))).rejects.toBe(err);
    audit = await prisma.websiteAudit.findUnique({ where: { id: body.audit.id } });
    expect(audit).toMatchObject({ status: 'FAILED', error: 'Browser worker is unreachable', idempotencyKey: null });
  });

  it('skips missing and already-finished audits', async () => {
    expect(await processAudit(fakeJob('no-such-audit'))).toEqual({ skipped: 'missing' });
    expect(runBrowserAuditMock).not.toHaveBeenCalled();
  });
});

describe('GET /api/audits', () => {
  it('lists with filters and pagination', async () => {
    const res = await request(app).get('/api/audits').query({ businessId: businessIds[0], pageSize: 5 }).set(auth);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ total: 1, page: 1, pageSize: 5 });
    expect(res.body.items[0].business.id).toBe(businessIds[0]);
    expect(res.body.items[0].technicalResults).toBeUndefined();
    const bad = await request(app).get('/api/audits').query({ status: 'NOPE' }).set(auth);
    expect(bad.status).toBe(400);
  });

  it('404s for unknown audits and missing files', async () => {
    expect((await request(app).get('/api/audits/nope').set(auth)).status).toBe(404);
    expect((await request(app).get('/api/audits/nope/lighthouse').set(auth)).status).toBe(404);
    const queued = await prisma.websiteAudit.findFirst({ where: { businessId: businessIds[0] } });
    expect((await request(app).get(`/api/audits/${queued.id}/screenshots/desktop`).set(auth)).status).toBe(404);
  });
});

describe('precheckAuditUrl', () => {
  it('normalises and refuses obvious internal targets', () => {
    expect(precheckAuditUrl('Example.com')).toBe('https://example.com/');
    expect(precheckAuditUrl('http://example.com/a#frag')).toBe('http://example.com/a');
    for (const u of ['', 'javascript:alert(1)', 'http://u:p@example.com/', 'http://127.0.0.1/', 'http://[::1]/', 'http://[fd00::1]/', 'http://foo.local/', 'http://intranet/', 'https://example.com:8443/']) {
      expect(() => precheckAuditUrl(u), u).toThrow();
    }
  });
});

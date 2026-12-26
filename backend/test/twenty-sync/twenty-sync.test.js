import { describe, it, expect, afterAll, beforeEach, vi } from 'vitest';

// The real Twenty client is replaced by a mock that follows docs/architecture.md §6.1.
const { twentyMock } = vi.hoisted(() => ({
  twentyMock: { isConfigured: false, upsertCompany: vi.fn(), upsertPerson: vi.fn() },
}));
vi.mock('../../src/services/twenty/client.js', () => ({ twentyClient: twentyMock, createTwentyClient: () => twentyMock }));

const { default: processJob } = await import('../../src/jobs/twenty-sync.js');
const { prisma } = await import('../../src/lib/prisma.js');

const tag = `wpt-sync-${Math.random().toString(36).slice(2, 8)}`;
const job = (businessId) => ({ data: { businessId }, queueName: 'twenty-sync' });

beforeEach(() => {
  twentyMock.isConfigured = false;
  twentyMock.upsertCompany.mockReset();
  twentyMock.upsertPerson.mockReset();
});

afterAll(async () => {
  await prisma.business.deleteMany({ where: { name: { contains: tag } } });
  await prisma.$disconnect();
});

describe('twenty-sync job', () => {
  it('skips when Twenty is not configured', async () => {
    const result = await processJob(job('anything'));
    expect(result).toEqual({ skipped: true, reason: 'twenty-not-configured' });
    expect(twentyMock.upsertCompany).not.toHaveBeenCalled();
  });

  it('skips a business that no longer exists', async () => {
    twentyMock.isConfigured = true;
    const result = await processJob(job('00000000-0000-0000-0000-000000000000'));
    expect(result).toMatchObject({ skipped: true });
  });

  it('upserts company and person and stores the Twenty IDs', async () => {
    twentyMock.isConfigured = true;
    const companyId = `co-${tag}`;
    const personId = `pe-${tag}`;
    twentyMock.upsertCompany.mockResolvedValue({ id: companyId });
    twentyMock.upsertPerson.mockResolvedValue({ id: personId });
    const business = await prisma.business.create({
      data: {
        name: `Sync ${tag}`,
        domain: `${tag}.test`,
        websiteUrl: `https://${tag}.test`,
        contactName: 'Ann',
        contactEmail: `ann@${tag}.test`,
        sourceName: 'Directory',
        twentySyncError: 'old error',
      },
    });

    const result = await processJob(job(business.id));
    expect(result).toEqual({ companyId, personId });
    expect(twentyMock.upsertCompany).toHaveBeenCalledWith(
      expect.objectContaining({ name: `Sync ${tag}`, domain: `${tag}.test`, webpilotBusinessId: business.id, webpilotStatus: 'DISCOVERED', leadSource: 'Directory', doNotContact: false }),
    );
    expect(twentyMock.upsertPerson).toHaveBeenCalledWith(expect.objectContaining({ companyId, email: `ann@${tag}.test`, name: 'Ann' }));

    const saved = await prisma.business.findUnique({ where: { id: business.id } });
    expect(saved).toMatchObject({ twentyCompanyId: companyId, twentyPersonId: personId, twentySyncError: null });
    expect(saved.twentySyncedAt).toBeInstanceOf(Date);

    // Second sync passes the stored IDs so Twenty updates instead of creating.
    await processJob(job(business.id));
    expect(twentyMock.upsertCompany).toHaveBeenLastCalledWith(expect.objectContaining({ twentyCompanyId: companyId }));
    expect(twentyMock.upsertPerson).toHaveBeenLastCalledWith(expect.objectContaining({ twentyPersonId: personId }));
  });

  it('does not create a person when there is no contact', async () => {
    twentyMock.isConfigured = true;
    twentyMock.upsertCompany.mockResolvedValue({ id: `co2-${tag}` });
    const business = await prisma.business.create({ data: { name: `NoContact ${tag}` } });
    await processJob(job(business.id));
    expect(twentyMock.upsertPerson).not.toHaveBeenCalled();
    const saved = await prisma.business.findUnique({ where: { id: business.id } });
    expect(saved).toMatchObject({ twentyCompanyId: `co2-${tag}`, twentyPersonId: null });
  });

  it('keeps the company link when only the contact fails', async () => {
    twentyMock.isConfigured = true;
    twentyMock.upsertCompany.mockResolvedValue({ id: `co3-${tag}` });
    twentyMock.upsertPerson.mockRejectedValue(new Error('email belongs to another company'));
    const business = await prisma.business.create({ data: { name: `BadContact ${tag}`, contactEmail: `shared@${tag}.test` } });
    await expect(processJob(job(business.id))).rejects.toThrow('another company');
    const saved = await prisma.business.findUnique({ where: { id: business.id } });
    expect(saved).toMatchObject({ twentyCompanyId: `co3-${tag}`, twentySyncedAt: null, twentySyncError: 'email belongs to another company' });
  });

  it('stores the error and rethrows so BullMQ retries', async () => {
    twentyMock.isConfigured = true;
    twentyMock.upsertCompany.mockRejectedValue(Object.assign(new Error('Twenty returned 503'), { status: 503 }));
    const business = await prisma.business.create({ data: { name: `Fail ${tag}` } });
    await expect(processJob(job(business.id))).rejects.toThrow('Twenty returned 503');
    const saved = await prisma.business.findUnique({ where: { id: business.id } });
    expect(saved.twentySyncError).toBe('Twenty returned 503');
    expect(saved.twentySyncedAt).toBeNull();

    // Only the last attempt is written to the activity log.
    const logged = () => prisma.activityLog.findMany({ where: { entityId: business.id }, select: { action: true, details: true } });
    await prisma.activityLog.deleteMany({ where: { entityId: business.id } });
    await expect(processJob({ ...job(business.id), attemptsMade: 0, opts: { attempts: 3 } })).rejects.toThrow();
    expect(await logged()).toEqual([]);
    await expect(processJob({ ...job(business.id), attemptsMade: 2, opts: { attempts: 3 } })).rejects.toThrow();
    expect(await logged()).toEqual([{ action: 'business.sync_failed', details: { error: 'Twenty returned 503' } }]);
  });
});

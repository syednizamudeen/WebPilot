import { describe, it, expect, afterAll } from 'vitest';

const { prisma } = await import('../../src/lib/prisma.js');
const { closeQueues } = await import('../../src/lib/queues.js');
const { runPreSendChecks, countTodaysSends, startOfSingaporeDay } = await import('../../src/services/outreach/checks.js');
const { createFixtures } = await import('./helpers.js');

const fx = createFixtures();
afterAll(async () => {
  await fx.cleanup();
  await closeQueues();
  await prisma.$disconnect();
});

async function message(f, data) {
  return prisma.outreachMessage.create({
    data: {
      businessId: f.business.id,
      proposalId: f.proposal.id,
      recipientEmail: f.email,
      subject: 'Daily limit test',
      bodyText: 'Body',
      contactSource: 'Test directory',
      permissibilityNote: 'Test fixture',
      idempotencyKey: `daily-${fx.tag}-${Math.random()}`,
      ...data,
    },
    include: { business: true },
  });
}

const limitReason = (reasons) => reasons.find((r) => r.startsWith('Daily sending limit reached'));

describe('daily sending limit', () => {
  it('starts the day at midnight Singapore time', () => {
    // 2026-12-21 17:30 UTC is 01:30 on 22 Dec in Singapore → day starts 21 Dec 16:00 UTC.
    expect(startOfSingaporeDay(new Date('2026-12-21T17:30:00Z')).toISOString()).toBe('2026-12-21T16:00:00.000Z');
    // 2026-12-21 15:59 UTC is 23:59 on 21 Dec in Singapore → day started 20 Dec 16:00 UTC.
    expect(startOfSingaporeDay(new Date('2026-12-21T15:59:00Z')).toISOString()).toBe('2026-12-20T16:00:00.000Z');
  });

  it('blocks once sent + queued emails reach the limit, and 0 disables it', async () => {
    const a = await fx.makeProposal();
    const b = await fx.makeProposal();
    const candidate = await fx.makeProposal();
    await message(a, { status: 'SENT', sentAt: new Date() });
    await message(b, { status: 'APPROVED' });
    const draft = await message(candidate, { status: 'PENDING_APPROVAL' });

    const used = await countTodaysSends({ excludeId: draft.id });
    expect(used).toBeGreaterThanOrEqual(2);
    const base = { expectedStatuses: ['PENDING_APPROVAL'], liveSending: false, smtpHost: 'localhost' };

    const atLimit = await runPreSendChecks(draft, { ...base, dailyLimit: used });
    expect(limitReason(atLimit.reasons)).toBeTruthy();

    const underLimit = await runPreSendChecks(draft, { ...base, dailyLimit: used + 1 });
    expect(limitReason(underLimit.reasons)).toBeUndefined();

    const disabled = await runPreSendChecks(draft, { ...base, dailyLimit: 0 });
    expect(limitReason(disabled.reasons)).toBeUndefined();
  });

  it('does not count emails sent before today', async () => {
    const f = await fx.makeProposal();
    const before = await countTodaysSends();
    await message(f, { status: 'SENT', sentAt: new Date(startOfSingaporeDay().getTime() - 60_000) });
    expect(await countTodaysSends()).toBe(before);
  });
});

import { describe, it, expect, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/lib/prisma.js';
import { closeQueues } from '../../src/lib/queues.js';

const app = createApp();
const auth = { Authorization: `Bearer ${process.env.WEBPILOT_API_KEY}` };
const tag = `wpt-dash-${Math.random().toString(36).slice(2, 8)}`;

afterAll(async () => {
  await prisma.business.deleteMany({ where: { name: { contains: tag } } });
  await closeQueues();
  await prisma.$disconnect();
});

describe('GET /api/dashboard', () => {
  it('requires authentication', async () => {
    expect((await request(app).get('/api/dashboard')).status).toBe(401);
  });

  it('returns counts in the contract shape', async () => {
    const res = await request(app).get('/api/dashboard').set(auth);
    expect(res.status).toBe(200);
    const { counts, recentActivity } = res.body;
    expect(Object.keys(counts).sort()).toEqual(
      ['audits', 'businesses', 'byStatus', 'outreachPendingApproval', 'proposalsReady', 'repliesUnreviewed', 'suppressed'].sort(),
    );
    expect(Object.keys(counts.audits).sort()).toEqual(['COMPLETED', 'FAILED', 'QUEUED', 'RUNNING']);
    expect(counts.byStatus).toHaveProperty('DISCOVERED');
    expect(counts.byStatus).toHaveProperty('DO_NOT_CONTACT');
    expect(Object.keys(counts.byStatus)).toHaveLength(13);
    for (const key of ['businesses', 'proposalsReady', 'outreachPendingApproval', 'repliesUnreviewed', 'suppressed']) {
      expect(Number.isInteger(counts[key])).toBe(true);
    }
    expect(Array.isArray(recentActivity)).toBe(true);
    expect(recentActivity.length).toBeLessThanOrEqual(20);
  });

  it('counts reflect new businesses', async () => {
    const before = (await request(app).get('/api/dashboard').set(auth)).body.counts;
    await prisma.business.create({ data: { name: `Dash ${tag}`, status: 'LOST' } });
    const after = (await request(app).get('/api/dashboard').set(auth)).body.counts;
    // The dev DB is shared with other test runs, so only check that ours was counted.
    expect(after.businesses).toBeGreaterThanOrEqual(before.businesses + 1);
    expect(after.byStatus.LOST).toBeGreaterThanOrEqual(before.byStatus.LOST + 1);
  });
});

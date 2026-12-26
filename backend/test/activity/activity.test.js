import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { config } from '../../src/config/index.js';
import { prisma } from '../../src/lib/prisma.js';
import { testDatabaseUrl } from '../env.js';
import { activityLabel, activityDetail } from '../../public/js/format.js';

const app = createApp();
const auth = { Authorization: `Bearer ${process.env.WEBPILOT_API_KEY}` };
const list = async (query = '') => (await request(app).get(`/api/activity${query}`).set(auth)).body;
let business;

beforeAll(async () => {
  await prisma.activityLog.deleteMany();
  business = await prisma.business.create({ data: { name: 'Activity test shop' } });
  const audit = await prisma.websiteAudit.create({ data: { businessId: business.id, targetUrl: 'https://activity.test/' } });
  const entry = (minute, actor, action, entityType, entityId) => ({ actor, action, entityType, entityId, createdAt: new Date(Date.UTC(2026, 0, 1, 0, minute)) });
  await prisma.activityLog.createMany({ data: [
    entry(1, 'operator', 'auth.login'),
    entry(2, 'operator', 'audit.queued', 'WebsiteAudit', audit.id),
    entry(3, 'worker', 'audit.completed', 'WebsiteAudit', audit.id),
    entry(4, 'worker', 'audit.analyzed', 'WebsiteAudit', audit.id), // how AI work was recorded before
    entry(5, 'ai', 'reply.classified', 'EmailReply', 'gone'),
    entry(0, 'operator', 'auth.login_failed'),
    entry(6, 'worker', 'business.synced', 'Business', business.id),
  ] });
});

afterAll(async () => {
  await prisma.activityLog.deleteMany();
  await prisma.business.delete({ where: { id: business.id } });
  await prisma.$disconnect();
});

describe('test safety', () => {
  it('uses a separate database and Redis space', () => {
    expect(new URL(config.DATABASE_URL).pathname).toMatch(/_test$/);
    expect(new URL(config.REDIS_URL).pathname).toBe('/1');
    const url = testDatabaseUrl('postgresql://u:p@localhost:5433/webpilot');
    expect(url).toBe('postgresql://u:p@localhost:5433/webpilot_test');
    expect(testDatabaseUrl(url)).toBe(url);
  });
});

describe('GET /api/activity', () => {
  it('requires authentication and refuses unknown filters', async () => {
    expect((await request(app).get('/api/activity')).status).toBe(401);
    expect((await request(app).get('/api/activity?who=nobody').set(auth)).status).toBe(400);
  });

  it('lists newest first with who did it and the business', async () => {
    const body = await list();
    expect(body.total).toBe(7);
    expect(body.items.map((x) => x.who)).toEqual(['system', 'ai', 'ai', 'system', 'you', 'you', 'unknown']);
    expect(body.items[0].business).toEqual({ id: business.id, name: 'Activity test shop' });
    expect(body.items[3].business.id).toBe(business.id);
    expect([body.items[1].business, body.items[5].business]).toEqual([null, null]);
  });

  it('filters by who and topic, and pages', async () => {
    expect((await list('?who=ai')).items.map((x) => x.action)).toEqual(['reply.classified', 'audit.analyzed']);
    expect((await list('?who=system')).items.map((x) => x.action)).toEqual(['business.synced', 'audit.completed']);
    expect((await list('?who=ai&topic=audits')).total).toBe(1);
    expect((await list('?who=you')).items.map((x) => x.action)).toEqual(['audit.queued', 'auth.login']);
    const page2 = await list('?page=2&pageSize=4');
    expect([page2.items.length, page2.total, page2.page]).toEqual([3, 7, 2]);
  });
});

describe('activity wording', () => {
  it('uses plain words and short details', () => {
    expect(activityLabel('auth.login_failed')).toBe('Failed sign-in (wrong password)');
    expect(activityLabel('something.new_thing')).toBe('Something new thing');
    expect(activityDetail({ action: 'audit.analyzed', details: { model: 'qwen', durationMs: 23400 } })).toBe('Model: qwen, 23 seconds');
    expect(activityDetail({ action: 'outreach.blocked', details: { reasons: ['a', 'b'] } })).toBe('a; b');
    expect(activityDetail({ action: 'auth.login', details: null })).toBeNull();
  });
});

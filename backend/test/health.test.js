import { describe, it, expect, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { closeQueues } from '../src/lib/queues.js';

const app = createApp();
afterAll(async () => {
  await closeQueues();
  await prisma.$disconnect();
});

describe('foundation', () => {
  it('GET /health reports database and redis up', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.checks).toEqual({ database: 'up', redis: 'up' });
  });

  it('rejects /api without credentials', async () => {
    const res = await request(app).get('/api/dashboard');
    expect(res.status).toBe(401);
  });

  it('dashboard session requires CSRF token for writes', async () => {
    const agent = request.agent(app);
    const login = await agent.post('/auth/login').send({ password: process.env.OPERATOR_PASSWORD });
    expect(login.status).toBe(200);
    const noCsrf = await agent.post('/api/businesses').send({});
    expect(noCsrf.status).toBe(403);
  });

  it('rejects a wrong password', async () => {
    const res = await request(app).post('/auth/login').send({ password: 'wrong-password' });
    expect(res.status).toBe(401);
  });
});

describe('settings', () => {
  it('GET /api/settings reports test mode and the daily limit without secrets', async () => {
    const res = await request(app).get('/api/settings').set('Authorization', `Bearer ${process.env.WEBPILOT_API_KEY}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ realEmailSending: false, localTestInbox: true, crmUrl: 'http://localhost:3000' });
    expect(typeof res.body.dailySendLimit).toBe('number');
    expect(JSON.stringify(res.body)).not.toContain(process.env.WEBPILOT_API_KEY);
  });
});

import crypto from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';

vi.mock('../../src/lib/queues.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, enqueue: vi.fn(async () => ({ id: 'mock-job' })) };
});
vi.mock('../../src/services/ollama/client.js', () => ({
  OllamaError: class OllamaError extends Error {},
  isAvailable: vi.fn(async () => false),
  generateJson: vi.fn(),
}));

const { createApp } = await import('../../src/app.js');
const { prisma } = await import('../../src/lib/prisma.js');
const { enqueue, QUEUES, closeQueues } = await import('../../src/lib/queues.js');
const { generateJson } = await import('../../src/services/ollama/client.js');
const { closeTransport } = await import('../../src/services/email/transport.js');
const { signUnsubscribeToken } = await import('../../src/services/email/unsubscribe-token.js');
const { runPreSendChecks } = await import('../../src/services/outreach/checks.js');
const sendJob = (await import('../../src/jobs/email-send.js')).default;
const classifyJob = (await import('../../src/jobs/reply-classify.js')).default;
const { AUTH, createFixtures, mailpitCount, mailpitMessage, mailpitDeleteFor } = await import('./helpers.js');

const app = createApp();
const fx = createFixtures();

afterAll(async () => {
  for (const e of fx.emails) await mailpitDeleteFor(e).catch(() => {});
  await fx.cleanup();
  closeTransport();
  await closeQueues();
  await prisma.$disconnect();
});
beforeEach(() => {
  enqueue.mockClear();
  generateJson.mockReset();
});

async function draft(fixture, body = {}) {
  const res = await request(app).post('/api/outreach').set(AUTH()).send({ proposalId: fixture.proposal.id, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}

async function approvedMessage(opts) {
  const f = await fx.makeProposal(opts);
  const msg = await draft(f);
  const res = await request(app).post(`/api/outreach/${msg.id}/approve`).set(AUTH()).send({ confirm: true });
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  return { f, msg };
}

describe('drafts', () => {
  it('creates a PENDING_APPROVAL draft from the proposal and rejects a duplicate with 409', async () => {
    const f = await fx.makeProposal();
    const msg = await draft(f);
    expect(msg.status).toBe('PENDING_APPROVAL');
    expect(msg.recipientEmail).toBe(f.email);
    expect(msg.recipientName).toBe('Pat Owner');
    expect(msg.subject).toContain(f.business.name);
    // Plain words from the client report, not the technical finding titles.
    expect(msg.bodyText).toContain('- Some images have no description');
    expect(msg.bodyText).toContain('- There is no description for Google');
    expect(msg.bodyText).not.toContain('Missing meta description');
    expect(msg.bodyText).not.toContain('Informational note');
    expect(msg.bodyText).toContain('Basic Care');
    expect(msg.contactSource).toContain('Test directory');
    expect(msg.permissibilityNote).toBe('Existing B2B relationship: test fixture');
    expect(msg.idempotencyKey).toBe(crypto.createHash('sha256').update(`${f.proposal.id}|${f.email}`).digest('hex'));

    const biz = await prisma.business.findUnique({ where: { id: f.business.id } });
    expect(biz.status).toBe('PROPOSAL_READY'); // not advanced on draft

    const dup = await request(app)
      .post('/api/outreach')
      .set(AUTH())
      .send({ proposalId: f.proposal.id, recipientEmail: f.email.toUpperCase() });
    expect(dup.status).toBe(409);
  });

  it('preview shows the footer with identity, unsubscribe link and STOP', async () => {
    const f = await fx.makeProposal();
    const msg = await draft(f);
    const res = await request(app).get(`/api/outreach/${msg.id}/preview`).set(AUTH());
    expect(res.status).toBe(200);
    expect(res.body.to).toContain(f.email);
    expect(res.body.text).toContain(`/unsubscribe/${signUnsubscribeToken(f.email)}`);
    expect(res.body.text).toContain('reply STOP');
    expect(res.body.text).toContain('Sent by ');
    expect(res.body.html).toContain(`/unsubscribe/${signUnsubscribeToken(f.email)}`);
    expect(res.body.html).toContain('reply STOP');
    expect(res.body.html).toContain('Sent by ');
  });

  it('PATCH edits a pending draft', async () => {
    const f = await fx.makeProposal();
    const msg = await draft(f);
    const res = await request(app).patch(`/api/outreach/${msg.id}`).set(AUTH()).send({ subject: 'Edited subject' });
    expect(res.status).toBe(200);
    expect(res.body.subject).toBe('Edited subject');
  });
});

describe('approval and pre-send checks', () => {
  it('approve without confirm:true → 400', async () => {
    const f = await fx.makeProposal();
    const msg = await draft(f);
    const res = await request(app).post(`/api/outreach/${msg.id}/approve`).set(AUTH()).send({});
    expect(res.status).toBe(400);
    const again = await request(app).post(`/api/outreach/${msg.id}/approve`).set(AUTH()).send({ confirm: 'yes' });
    expect(again.status).toBe(400);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('suppressed recipient → 422 and BLOCKED', async () => {
    const f = await fx.makeProposal();
    const msg = await draft(f);
    await prisma.suppressionEntry.create({ data: { email: f.email, reason: 'test', source: 'test' } });
    const res = await request(app).post(`/api/outreach/${msg.id}/approve`).set(AUTH()).send({ confirm: true });
    expect(res.status).toBe(422);
    expect(res.body.error.details.join(' ')).toMatch(/suppression list/);
    const row = await prisma.outreachMessage.findUnique({ where: { id: msg.id } });
    expect(row.status).toBe('BLOCKED');
    expect(row.blockedReason).toMatch(/suppression/);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('suppressed domain → 422', async () => {
    const f = await fx.makeProposal();
    const msg = await draft(f);
    await prisma.suppressionEntry.create({ data: { domain: f.domain, reason: 'test', source: 'test' } });
    const res = await request(app).post(`/api/outreach/${msg.id}/approve`).set(AUTH()).send({ confirm: true });
    expect(res.status).toBe(422);
    expect(res.body.error.details.join(' ')).toMatch(new RegExp(`Domain ${f.domain}`));
  });

  it('missing permissibility note → 422 BLOCKED; editing it returns the draft to the queue and approval succeeds', async () => {
    const f = await fx.makeProposal({ permissibilityNote: null });
    const msg = await draft(f);
    const res = await request(app).post(`/api/outreach/${msg.id}/approve`).set(AUTH()).send({ confirm: true });
    expect(res.status).toBe(422);
    expect(res.body.error.details.join(' ')).toMatch(/Permissibility note/);
    expect((await prisma.outreachMessage.findUnique({ where: { id: msg.id } })).status).toBe('BLOCKED');

    const patch = await request(app)
      .patch(`/api/outreach/${msg.id}`)
      .set(AUTH())
      .send({ permissibilityNote: 'Business asked us for a quote at a trade fair' });
    expect(patch.body.status).toBe('PENDING_APPROVAL');
    const ok = await request(app).post(`/api/outreach/${msg.id}/approve`).set(AUTH()).send({ confirm: true });
    expect(ok.status).toBe(202);
  });

  it('DO_NOT_CONTACT business → 422', async () => {
    const f = await fx.makeProposal();
    const msg = await draft(f);
    await prisma.business.update({ where: { id: f.business.id }, data: { status: 'DO_NOT_CONTACT' } });
    const res = await request(app).post(`/api/outreach/${msg.id}/approve`).set(AUTH()).send({ confirm: true });
    expect(res.status).toBe(422);
    expect(res.body.error.details.join(' ')).toMatch(/DO_NOT_CONTACT/);
  });

  it('approve success → APPROVED, business advanced, send job enqueued', async () => {
    const { f, msg } = await approvedMessage();
    const row = await prisma.outreachMessage.findUnique({ where: { id: msg.id } });
    expect(row.status).toBe('APPROVED');
    expect(row.approvedBy).toBe('api');
    expect(row.approvedAt).toBeTruthy();
    expect((await prisma.business.findUnique({ where: { id: f.business.id } })).status).toBe('APPROVED_FOR_OUTREACH');
    expect(enqueue).toHaveBeenCalledWith(QUEUES.EMAIL_SEND, { outreachMessageId: msg.id }, { jobId: `send-${msg.id}` });
    const log = await prisma.activityLog.findFirst({ where: { entityId: msg.id, action: 'outreach.approved' } });
    expect(log).toBeTruthy();
  });

  it('live-sending guard blocks non-local SMTP unless OUTREACH_LIVE_SENDING', async () => {
    const f = await fx.makeProposal();
    const msg = await draft(f);
    const row = await prisma.outreachMessage.findUnique({ where: { id: msg.id }, include: { business: true } });
    const base = { expectedStatuses: ['PENDING_APPROVAL'] };
    const blocked = await runPreSendChecks(row, { ...base, smtpHost: 'smtp.example.com', liveSending: false });
    expect(blocked.ok).toBe(false);
    expect(blocked.reasons.join(' ')).toMatch(/Live sending is disabled/);
    const allowed = await runPreSendChecks(row, { ...base, smtpHost: 'smtp.example.com', liveSending: true });
    expect(allowed.ok).toBe(true);
    for (const host of ['localhost', '127.0.0.1', 'mailpit']) {
      expect((await runPreSendChecks(row, { ...base, smtpHost: host, liveSending: false })).ok).toBe(true);
    }
  });

  it('reports every failing reason at once', async () => {
    const f = await fx.makeProposal({ permissibilityNote: null });
    const msg = await draft(f);
    await prisma.outreachMessage.update({ where: { id: msg.id }, data: { contactSource: null } });
    await prisma.suppressionEntry.create({ data: { email: f.email, reason: 'test', source: 'test' } });
    const res = await request(app).post(`/api/outreach/${msg.id}/approve`).set(AUTH()).send({ confirm: true });
    expect(res.status).toBe(422);
    expect(res.body.error.details.length).toBeGreaterThanOrEqual(3);
  });
});

describe('email-send job', () => {
  it('sends exactly once to Mailpit even when run twice concurrently and again later', async () => {
    const { f, msg } = await approvedMessage();
    const job = { data: { outreachMessageId: msg.id }, queueName: 'email-send' };
    const results = await Promise.all([sendJob(job), sendJob(job)]);
    const third = await sendJob(job);
    expect(results.map((r) => r.outcome).sort()).toEqual(['sent', 'skipped']);
    expect(third.outcome).toBe('skipped');

    const row = await prisma.outreachMessage.findUnique({ where: { id: msg.id } });
    expect(row.status).toBe('SENT');
    expect(row.sentAt).toBeTruthy();
    expect(row.providerMessageId).toBeTruthy();
    expect((await prisma.business.findUnique({ where: { id: f.business.id } })).status).toBe('CONTACTED');
    expect(enqueue).toHaveBeenCalledWith(QUEUES.TWENTY_SYNC, { businessId: f.business.id });

    const { count, messages } = await mailpitCount(f.email);
    expect(count).toBe(1);
    const full = await mailpitMessage(messages[0].ID);
    expect(full.Text).toContain(`/unsubscribe/${signUnsubscribeToken(f.email)}`);
    expect(full.Text).toContain('reply STOP');
    expect(full.HTML).toContain(`/unsubscribe/${signUnsubscribeToken(f.email)}`);
    expect(full.HTML).toContain('Reply for the full report');
  });

  it('re-runs checks before sending: suppression added after approval → BLOCKED, nothing sent', async () => {
    const { f, msg } = await approvedMessage();
    await prisma.suppressionEntry.create({ data: { email: f.email, reason: 'late opt-out', source: 'test' } });
    const out = await sendJob({ data: { outreachMessageId: msg.id } });
    expect(out.outcome).toBe('blocked');
    expect((await prisma.outreachMessage.findUnique({ where: { id: msg.id } })).status).toBe('BLOCKED');
    expect((await mailpitCount(f.email)).count).toBe(0);
  });

  it('blocks a second message to the same recipient within 30 days', async () => {
    const { f, msg } = await approvedMessage();
    await sendJob({ data: { outreachMessageId: msg.id } });
    // Second proposal for the same business/recipient.
    const p2 = await prisma.proposal.create({
      data: { businessId: f.business.id, auditId: f.audit.id, packageCode: 'basic', monthlyPriceCents: 7900, scope: {}, status: 'READY' },
    });
    const m2 = await request(app).post('/api/outreach').set(AUTH()).send({ proposalId: p2.id });
    expect(m2.status).toBe(201);
    const res = await request(app).post(`/api/outreach/${m2.body.id}/approve`).set(AUTH()).send({ confirm: true });
    expect(res.status).toBe(422);
    expect(res.body.error.details.join(' ')).toMatch(/last 30 days/);
  });

  it('rejected message is never sent', async () => {
    const { f, msg } = await approvedMessage();
    const rej = await request(app).post(`/api/outreach/${msg.id}/reject`).set(AUTH()).send({});
    expect(rej.status).toBe(200);
    expect(rej.body.status).toBe('REJECTED');
    expect((await sendJob({ data: { outreachMessageId: msg.id } })).outcome).toBe('skipped');
    expect((await mailpitCount(f.email)).count).toBe(0);
  });
});

describe('unsubscribe', () => {
  it('rejects a tampered token with 400 on GET and POST', async () => {
    const f = await fx.makeProposal();
    const token = signUnsubscribeToken(f.email);
    const otherEmail = Buffer.from(`victim@${f.domain}`).toString('base64url');
    const tampered = `${otherEmail}.${token.split('.')[1]}`;
    expect((await request(app).get(`/unsubscribe/${tampered}`)).status).toBe(400);
    expect((await request(app).post(`/unsubscribe/${tampered}`)).status).toBe(400);
    expect((await request(app).get(`/unsubscribe/${token.slice(0, -2)}xx`)).status).toBe(400);
    expect((await request(app).get('/unsubscribe/garbage')).status).toBe(400);
    expect(await prisma.suppressionEntry.findFirst({ where: { email: `victim@${f.domain}` } })).toBeNull();
  });

  it('GET shows a confirm form; POST suppresses, sets DO_NOT_CONTACT and blocks pending messages', async () => {
    const f = await fx.makeProposal();
    const msg = await draft(f);
    const token = signUnsubscribeToken(f.email);

    const get = await request(app).get(`/unsubscribe/${token}`);
    expect(get.status).toBe(200);
    expect(get.text).toContain('<form method="post"');
    expect(get.text).not.toMatch(/<script/i);
    // GET alone must not unsubscribe (link scanners prefetch URLs).
    expect(await prisma.suppressionEntry.findUnique({ where: { email: f.email } })).toBeNull();

    const post = await request(app).post(`/unsubscribe/${token}`).type('form').send({});
    expect(post.status).toBe(200);
    expect(post.text).toContain('You have been unsubscribed');
    expect(await prisma.suppressionEntry.findUnique({ where: { email: f.email } })).toBeTruthy();
    expect((await prisma.business.findUnique({ where: { id: f.business.id } })).status).toBe('DO_NOT_CONTACT');
    const row = await prisma.outreachMessage.findUnique({ where: { id: msg.id } });
    expect(row.status).toBe('BLOCKED');
    expect(row.blockedReason).toMatch(/opted out/);

    // Idempotent
    expect((await request(app).post(`/unsubscribe/${token}`)).status).toBe(200);
  });
});

describe('replies', () => {
  const WEBHOOK = () => ({ 'X-Webhook-Token': process.env.INBOUND_WEBHOOK_TOKEN });

  it('webhook rejects a wrong token', async () => {
    const res = await request(app)
      .post('/webhooks/inbound-email')
      .set('X-Webhook-Token', 'wrong-token-wrong-token')
      .send({ from: 'a@b.test', text: 'hi' });
    expect(res.status).toBe(401);
  });

  it('STOP reply via webhook → matched, OPT_OUT by rules, suppression + DNC + pending blocked (AI not called)', async () => {
    const { f, msg } = await approvedMessage();
    await sendJob({ data: { outreachMessageId: msg.id } });
    const sent = await prisma.outreachMessage.findUnique({ where: { id: msg.id } });
    // A second, still-pending draft to the same address.
    const p2 = await prisma.proposal.create({
      data: { businessId: f.business.id, auditId: f.audit.id, packageCode: 'basic', monthlyPriceCents: 7900, scope: {}, status: 'READY' },
    });
    const pending = (await request(app).post('/api/outreach').set(AUTH()).send({ proposalId: p2.id })).body;

    const res = await request(app)
      .post('/webhooks/inbound-email')
      .set(WEBHOOK())
      .send({
        from: `Pat Owner <${f.email.toUpperCase()}>`,
        subject: `Re: ${sent.subject}`,
        text: 'STOP\n\n> earlier message',
        inReplyTo: sent.providerMessageId,
        messageId: `<reply-${fx.tag}-${msg.id}@p7.test>`,
      });
    expect(res.status).toBe(202);
    const reply = await prisma.emailReply.findUnique({ where: { id: res.body.id } });
    expect(reply.outreachMessageId).toBe(msg.id);
    expect(reply.fromEmail).toBe(f.email);
    expect(enqueue).toHaveBeenCalledWith(QUEUES.REPLY_CLASSIFY, { replyId: reply.id }, { jobId: `classify-${reply.id}` });

    // Webhook retry with the same messageId is idempotent.
    const retry = await request(app)
      .post('/webhooks/inbound-email')
      .set(WEBHOOK())
      .send({ from: f.email, text: 'STOP', messageId: `<reply-${fx.tag}-${msg.id}@p7.test>` });
    expect(retry.status).toBe(200);
    expect(retry.body.duplicate).toBe(true);

    const out = await classifyJob({ data: { replyId: reply.id } });
    expect(out).toMatchObject({ classification: 'OPT_OUT', classifiedBy: 'rules' });
    expect(generateJson).not.toHaveBeenCalled();
    const after = await prisma.emailReply.findUnique({ where: { id: reply.id } });
    expect(after.classification).toBe('OPT_OUT');
    expect(after.classifiedBy).toBe('rules');
    expect(await prisma.suppressionEntry.findUnique({ where: { email: f.email } })).toBeTruthy();
    expect((await prisma.business.findUnique({ where: { id: f.business.id } })).status).toBe('DO_NOT_CONTACT');
    expect((await prisma.outreachMessage.findUnique({ where: { id: pending.id } })).status).toBe('BLOCKED');

    // Re-classifying never reverses an opt-out.
    generateJson.mockResolvedValue({ classification: 'INTERESTED', confidence: 0.99 });
    await classifyJob({ data: { replyId: reply.id } });
    expect((await prisma.emailReply.findUnique({ where: { id: reply.id } })).classification).toBe('OPT_OUT');
  });

  it('AI failure → UNKNOWN (fallback); AI success → its label', async () => {
    const f = await fx.makeProposal();
    const r1 = await request(app)
      .post('/api/replies')
      .set(AUTH())
      .send({ fromEmail: f.email, subject: 'Re: hello', bodyText: 'Could you tell me more about pricing?' });
    expect(r1.status).toBe(201);
    generateJson.mockRejectedValueOnce(new Error('ollama down'));
    const out1 = await classifyJob({ data: { replyId: r1.body.id } });
    expect(out1).toMatchObject({ classification: 'UNKNOWN', classifiedBy: 'fallback' });

    const r2 = await request(app).post('/api/replies').set(AUTH()).send({ fromEmail: f.email, bodyText: 'Yes, keen to chat!' });
    generateJson.mockResolvedValueOnce({ classification: 'INTERESTED', confidence: 0.9 });
    const out2 = await classifyJob({ data: { replyId: r2.body.id } });
    expect(out2).toMatchObject({ classification: 'INTERESTED', classifiedBy: 'ai' });
    const row = await prisma.emailReply.findUnique({ where: { id: r2.body.id } });
    expect(row.classificationConfidence).toBeCloseTo(0.9);

    const r3 = await request(app).post('/api/replies').set(AUTH()).send({ fromEmail: f.email, bodyText: 'ok' });
    generateJson.mockResolvedValueOnce({ classification: 'OPT_OUT', confidence: 1 }); // not allowed from AI
    const out3 = await classifyJob({ data: { replyId: r3.body.id } });
    expect(out3).toMatchObject({ classification: 'UNKNOWN', classifiedBy: 'fallback' });

    const list = await request(app).get('/api/replies?unreviewed=true&pageSize=100').set(AUTH());
    expect(list.status).toBe(200);
    expect(list.body.items.map((i) => i.id)).toEqual(expect.arrayContaining([r1.body.id, r2.body.id]));
  });

  it('human review to OPT_OUT applies suppression; review marks reviewedAt', async () => {
    const f = await fx.makeProposal();
    const msg = await draft(f);
    const r = await request(app).post('/api/replies').set(AUTH()).send({ fromEmail: f.email, bodyText: 'Please leave us alone' });
    const rev = await request(app).post(`/api/replies/${r.body.id}/review`).set(AUTH()).send({ classification: 'OPT_OUT' });
    expect(rev.status).toBe(200);
    expect(rev.body.classifiedBy).toBe('human');
    expect(rev.body.reviewedAt).toBeTruthy();
    expect(await prisma.suppressionEntry.findUnique({ where: { email: f.email } })).toBeTruthy();
    expect((await prisma.outreachMessage.findUnique({ where: { id: msg.id } })).status).toBe('BLOCKED');
    expect((await request(app).post(`/api/replies/${r.body.id}/review`).set(AUTH()).send({ classification: 'NOPE' })).status).toBe(400);
  });
});

describe('suppression routes', () => {
  it('adds email/domain (lower-case), rejects both/neither and duplicates, deletes', async () => {
    const f = await fx.makeProposal();
    const e = await request(app).post('/api/suppression').set(AUTH()).send({ email: f.email.toUpperCase(), reason: 'asked' });
    expect(e.status).toBe(201);
    expect(e.body.email).toBe(f.email);
    expect(e.body.source).toBe('manual');
    const d = await request(app).post('/api/suppression').set(AUTH()).send({ domain: `WWW.${f.domain.toUpperCase()}`, reason: 'asked' });
    expect(d.status).toBe(201);
    expect(d.body.domain).toBe(f.domain);
    expect((await request(app).post('/api/suppression').set(AUTH()).send({ email: f.email, domain: f.domain, reason: 'x' })).status).toBe(400);
    expect((await request(app).post('/api/suppression').set(AUTH()).send({ reason: 'x' })).status).toBe(400);
    expect((await request(app).post('/api/suppression').set(AUTH()).send({ email: f.email, reason: 'again' })).status).toBe(409);
    const list = await request(app).get(`/api/suppression?q=${f.domain}`).set(AUTH());
    expect(list.body.total).toBe(2);
    expect((await request(app).delete(`/api/suppression/${e.body.id}`).set(AUTH())).status).toBe(204);
    expect((await request(app).delete(`/api/suppression/${e.body.id}`).set(AUTH())).status).toBe(404);
  });
});

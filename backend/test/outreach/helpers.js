// Fixtures for Phase 7 tests. Every row uses a unique *.test domain and is removed in cleanup().
import crypto from 'node:crypto';
import { prisma } from '../../src/lib/prisma.js';

export const AUTH = () => ({ Authorization: `Bearer ${process.env.WEBPILOT_API_KEY}` });

export function createFixtures() {
  const tag = crypto.randomUUID().slice(0, 8);
  const businessIds = [];
  const emails = new Set();
  const domains = new Set();
  let n = 0;

  async function makeProposal({ permissibilityNote = 'Existing B2B relationship: test fixture', status = 'PROPOSAL_READY', withEmail = true } = {}) {
    n += 1;
    const domain = `p7-${tag}-${n}.test`;
    const email = `owner@${domain}`;
    domains.add(domain);
    emails.add(email);
    const business = await prisma.business.create({
      data: {
        name: `P7 Test Biz ${tag}-${n}`,
        domain,
        websiteUrl: `https://${domain}`,
        contactName: 'Pat Owner',
        contactEmail: withEmail ? email : null,
        sourceName: 'Test directory',
        sourceUrl: `https://directory.test/${tag}-${n}`,
        permissibilityNote,
        status,
      },
    });
    businessIds.push(business.id);
    const audit = await prisma.websiteAudit.create({
      data: {
        businessId: business.id,
        targetUrl: `https://${domain}`,
        status: 'COMPLETED',
        findings: {
          create: [
            { category: 'seo', code: 'missing-meta-description', severity: 'HIGH', title: 'Missing meta description' },
            { category: 'accessibility', code: 'images-missing-alt', severity: 'CRITICAL', title: 'Images without alt text' },
            { category: 'content', code: 'info-only', severity: 'INFO', title: 'Informational note' },
          ],
        },
      },
    });
    const proposal = await prisma.proposal.create({
      data: {
        businessId: business.id,
        auditId: audit.id,
        packageCode: 'basic',
        monthlyPriceCents: 7900,
        scope: { test: true },
        status: 'READY',
      },
    });
    return { business, audit, proposal, email, domain };
  }

  async function cleanup() {
    const msgs = await prisma.outreachMessage.findMany({ where: { businessId: { in: businessIds } }, select: { id: true } });
    const replies = await prisma.emailReply.findMany({ where: { fromEmail: { in: [...emails] } }, select: { id: true } });
    const supp = await prisma.suppressionEntry.findMany({
      where: { OR: [{ email: { in: [...emails] } }, { domain: { in: [...domains] } }] },
      select: { id: true },
    });
    const entityIds = [...businessIds, ...msgs.map((m) => m.id), ...replies.map((r) => r.id), ...supp.map((s) => s.id)];
    await prisma.emailReply.deleteMany({ where: { id: { in: replies.map((r) => r.id) } } });
    await prisma.suppressionEntry.deleteMany({ where: { id: { in: supp.map((s) => s.id) } } });
    await prisma.business.deleteMany({ where: { id: { in: businessIds } } }); // cascades audits, proposals, messages
    await prisma.activityLog.deleteMany({ where: { entityId: { in: entityIds } } });
  }

  return { tag, makeProposal, cleanup, emails, domains };
}

export async function mailpitCount(email) {
  const res = await fetch(`http://localhost:8025/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`);
  const body = await res.json();
  return { count: body.messages_count, messages: body.messages };
}

export async function mailpitMessage(id) {
  const res = await fetch(`http://localhost:8025/api/v1/message/${id}`);
  return res.json();
}

export async function mailpitDeleteFor(email) {
  await fetch(`http://localhost:8025/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`, { method: 'DELETE' });
}

// Twenty sync job (Phase 4). Data: { businessId }.
// Pushes one WebPilot business (plus its latest audit/proposal/outreach summary)
// to Twenty as a Company, and its contact as a Person. Skipped when Twenty is
// not configured, so WebPilot works without the CRM.
import { prisma } from '../lib/prisma.js';
import { logger } from '../lib/logger.js';
import { logActivity } from '../lib/activity.js';
import { twentyClient } from '../services/twenty/client.js';

export const concurrency = 2;

export default async function process(job) {
  const { businessId } = job.data ?? {};
  if (!twentyClient.isConfigured) {
    logger.info({ businessId }, 'twenty-sync skipped: TWENTY_API_KEY not set');
    return { skipped: true, reason: 'twenty-not-configured' };
  }

  const business = await prisma.business.findUnique({
    where: { id: businessId },
    include: {
      audits: { orderBy: { createdAt: 'desc' }, take: 1 },
      proposals: { orderBy: { createdAt: 'desc' }, take: 1 },
      outreachMessages: { where: { status: 'SENT' }, orderBy: { sentAt: 'desc' }, take: 1 },
    },
  });
  if (!business) {
    logger.warn({ businessId }, 'twenty-sync skipped: business not found');
    return { skipped: true, reason: 'business-not-found' };
  }

  const [audit] = business.audits;
  const [proposal] = business.proposals;
  const [sent] = business.outreachMessages;

  let company;
  try {
    company = await twentyClient.upsertCompany({
      twentyCompanyId: business.twentyCompanyId ?? undefined,
      name: business.name,
      domain: business.domain ?? undefined,
      websiteUrl: business.websiteUrl ?? undefined,
      industry: business.industry ?? undefined,
      leadSource: business.sourceName ?? undefined,
      sourceUrl: business.sourceUrl ?? undefined,
      collectedAt: business.collectedAt ?? undefined,
      webpilotStatus: business.status,
      auditStatus: audit?.status,
      auditScore: audit?.overallScore ?? undefined,
      proposalStatus: proposal?.status,
      proposalPackage: proposal?.packageCode,
      lastContactedAt: sent?.sentAt ?? undefined,
      doNotContact: business.status === 'DO_NOT_CONTACT',
      webpilotBusinessId: business.id,
    });

    let personId = business.twentyPersonId;
    if (business.contactEmail || business.contactName) {
      const person = await twentyClient.upsertPerson({
        twentyPersonId: business.twentyPersonId ?? undefined,
        companyId: company.id,
        name: business.contactName ?? undefined,
        email: business.contactEmail ?? undefined,
        phone: business.phone ?? undefined,
      });
      personId = person.id;
    }

    await prisma.business.update({
      where: { id: business.id },
      data: { twentyCompanyId: company.id, twentyPersonId: personId ?? null, twentySyncedAt: new Date(), twentySyncError: null },
    });
    await logActivity({ actor: 'worker', action: 'business.synced', entityType: 'Business', entityId: business.id });
    return { companyId: company.id, personId: personId ?? null };
  } catch (err) {
    await prisma.business
      .update({
        where: { id: business.id },
        data: {
          twentySyncError: String(err?.message ?? err).slice(0, 1000),
          // The company may be saved even when its contact fails, so keep the link to it.
          ...(company && { twentyCompanyId: company.id }),
        },
      })
      .catch((updateErr) => logger.error({ businessId, err: updateErr.message }, 'could not record twenty-sync error'));
    // Retries are normal, so only the last failed attempt is worth showing.
    if ((job.attemptsMade ?? 0) + 1 >= (job.opts?.attempts ?? 1)) {
      await logActivity({
        actor: 'worker', action: 'business.sync_failed', entityType: 'Business', entityId: business.id, details: { error: String(err?.message ?? err).slice(0, 300) },
      });
    }
    throw err;
  }
}

// Proposal creation / regeneration (Phase 6).
import fs from 'node:fs/promises';
import { DEFAULT_PACKAGE_CODE, getPackage, isPackageCode } from '../../config/packages.js';
import { prisma } from '../../lib/prisma.js';
import { logger } from '../../lib/logger.js';
import { logActivity } from '../../lib/activity.js';
import { resolveStoragePath, writeStorageFile } from '../../lib/storage.js';
import { advanceStatus } from '../../lib/status.js';
import { QUEUES, enqueue } from '../../lib/queues.js';
import { notFound, unprocessable } from '../../lib/http-errors.js';
import { buildProposalContent } from './builder.js';
import { renderProposalPdf } from './pdf.js';
import { loadHealthReport } from '../report/health.js';

/**
 * Package choice: operator's code, else the AI recommendation (if it is a configured
 * code), else the default. Price and scope always come from config/packages.js.
 */
export function choosePackage(requestedCode, aiAnalysis) {
  if (requestedCode && isPackageCode(requestedCode)) return { pkg: getPackage(requestedCode), source: 'operator' };
  const aiCode = aiAnalysis?.recommendedPackage;
  if (isPackageCode(aiCode)) return { pkg: getPackage(aiCode), source: 'ai' };
  return { pkg: getPackage(DEFAULT_PACKAGE_CODE), source: 'default' };
}

async function loadCompletedAudit(auditId) {
  const audit = await prisma.websiteAudit.findUnique({
    where: { id: auditId },
    include: { findings: true, business: true },
  });
  if (!audit) throw notFound('Audit not found');
  if (audit.status !== 'COMPLETED') throw unprocessable('Audit is not completed yet', [{ status: audit.status }]);
  return audit;
}

/** The stored phone screenshot, or null (the report works without it). */
async function readPhoneScreenshot(audit) {
  if (!audit.screenshotMobilePath) return null;
  return fs.readFile(resolveStoragePath(audit.screenshotMobilePath)).catch((err) => {
    logger.warn({ auditId: audit.id, err: err.message }, 'phone screenshot could not be read');
    return null;
  });
}

/** Builds content + PDF for an existing proposal row and marks it READY (or FAILED). */
async function generate(proposalId, audit, requestedCode, actor, action, sourceOverride) {
  const chosen = choosePackage(requestedCode, audit.aiAnalysis);
  const { pkg } = chosen;
  const source = sourceOverride ?? chosen.source;
  try {
    const content = buildProposalContent({
      business: audit.business,
      audit,
      findings: audit.findings,
      report: await loadHealthReport(audit),
      pkg,
      packageSource: source,
    });
    const pdf = await renderProposalPdf(content, { phoneScreenshot: await readPhoneScreenshot(audit) });
    const pdfPath = await writeStorageFile('proposals', `${proposalId}.pdf`, pdf);
    const proposal = await prisma.proposal.update({
      where: { id: proposalId },
      data: {
        packageCode: pkg.code,
        monthlyPriceCents: pkg.monthlyPriceCents,
        currency: pkg.currency,
        scope: pkg.scope,
        summary: content.report.headline,
        content,
        status: 'READY',
        pdfPath,
        aiModel: content.whatThisMeans.source === 'ai' ? audit.aiModel : null,
        error: null,
      },
    });

    await advanceStatus(audit.businessId, 'PROPOSAL_READY');
    try {
      await enqueue(QUEUES.TWENTY_SYNC, { businessId: audit.businessId });
    } catch (err) {
      logger.warn({ err: err.message, businessId: audit.businessId }, 'could not enqueue Twenty sync after proposal');
    }
    await logActivity({
      actor,
      action,
      entityType: 'Proposal',
      entityId: proposalId,
      details: {
        auditId: audit.id,
        businessId: audit.businessId,
        packageCode: pkg.code,
        packageSource: source,
        interpretation: content.whatThisMeans.source,
      },
    });
    return proposal;
  } catch (err) {
    logger.error({ err, proposalId }, 'proposal generation failed');
    await prisma.proposal
      .update({ where: { id: proposalId }, data: { status: 'FAILED', error: String(err.message).slice(0, 500) } })
      .catch(() => {});
    await logActivity({ actor, action: 'proposal.failed', entityType: 'Proposal', entityId: proposalId, details: { message: err.message } });
    throw err;
  }
}

export async function createProposal({ auditId, packageCode }, { actor = 'api' } = {}) {
  const audit = await loadCompletedAudit(auditId);
  const { pkg } = choosePackage(packageCode, audit.aiAnalysis);
  const draft = await prisma.proposal.create({
    data: {
      businessId: audit.businessId,
      auditId: audit.id,
      packageCode: pkg.code,
      monthlyPriceCents: pkg.monthlyPriceCents,
      currency: pkg.currency,
      scope: pkg.scope,
      status: 'DRAFT',
    },
  });
  return generate(draft.id, audit, packageCode, actor, 'proposal.created');
}

/** Rebuilds a proposal from its audit's current data and the current package config. */
export async function regenerateProposal(proposalId, { packageCode } = {}, { actor = 'api' } = {}) {
  const existing = await prisma.proposal.findUnique({ where: { id: proposalId } });
  if (!existing) throw notFound('Proposal not found');
  if (!existing.auditId) throw unprocessable('Proposal has no audit to regenerate from');
  const audit = await loadCompletedAudit(existing.auditId);
  // Keep the original package (and who chose it) unless a new code is given.
  const keep = !packageCode && isPackageCode(existing.packageCode);
  const previousSource = existing.content?.recommendedPlan?.selectedBy;
  return generate(
    existing.id,
    audit,
    packageCode ?? existing.packageCode,
    actor,
    'proposal.regenerated',
    keep ? previousSource : undefined,
  );
}

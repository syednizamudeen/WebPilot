// Draft outreach messages. Drafts are plain text written from a fixed template
// using facts from the database (no AI). The operator edits and approves them.
import crypto from 'node:crypto';
import { config } from '../../config/index.js';
import { prisma } from '../../lib/prisma.js';
import { logger } from '../../lib/logger.js';
import { loadHealthReport } from '../report/health.js';
import { normaliseEmail } from './suppression.js';

export function idempotencyKeyFor(proposalId, recipientEmail) {
  return crypto.createHash('sha256').update(`${proposalId}|${normaliseEmail(recipientEmail)}`).digest('hex');
}

/** Package display name from config/packages.js (Phase 6); falls back to the code. */
export async function packageNameFor(code) {
  try {
    const mod = await import('../../config/packages.js');
    const candidates = [mod.PACKAGES, mod.packages, mod.default].filter(Boolean);
    for (const c of candidates) {
      const list = Array.isArray(c) ? c : Object.values(c);
      const hit = list.find((p) => p && p.code === code);
      if (hit?.name) return hit.name;
    }
    if (typeof mod.getPackage === 'function') {
      const p = mod.getPackage(code);
      if (p?.name) return p.name;
    }
  } catch (err) {
    logger.debug({ err: err.message }, 'packages config unavailable; using package code');
  }
  return code;
}

function formatPrice(cents, currency) {
  if (typeof cents !== 'number') return null;
  const amount = (cents / 100).toFixed(cents % 100 === 0 ? 0 : 2);
  return currency === 'SGD' ? `S$${amount}` : `${currency} ${amount}`;
}

/** The first things to fix, in the same plain words as the client report. */
async function topFixes(auditId) {
  if (!auditId) return [];
  const audit = await prisma.websiteAudit.findUnique({ where: { id: auditId }, include: { findings: true } });
  return audit ? (await loadHealthReport(audit)).topFixes : [];
}

/** Default subject and plain-text body for a proposal. */
export async function buildDefaultContent({ business, proposal, recipientName }) {
  const fixes = await topFixes(proposal.auditId);
  const packageName = await packageNameFor(proposal.packageCode);
  const price = formatPrice(proposal.monthlyPriceCents, proposal.currency);
  const site = business.domain ?? business.websiteUrl ?? 'your website';

  const lines = [
    `Hi ${recipientName?.trim() || 'there'},`,
    '',
    `I recently reviewed the public website of ${business.name} (${site}) and noticed a few things that may be affecting how visitors find and use it:`,
    '',
  ];
  if (fixes.length) {
    for (const f of fixes) lines.push(`- ${f.title}`);
  } else {
    lines.push('- A few technical, SEO and accessibility improvements');
  }
  lines.push(
    '',
    `We offer a "${packageName}" website care plan${price ? ` (${price}/month)` : ''} to work through improvements like these and keep the site maintained. Larger jobs are quoted separately.`,
    '',
    'If it would be useful, I am happy to share the full report. Just reply to this email.',
    '',
    'Kind regards,',
    config.MAIL_FROM_NAME,
    config.MAIL_FROM_ADDRESS,
  );
  return {
    subject: `A few website improvements for ${business.name}`,
    bodyText: lines.join('\n'),
  };
}

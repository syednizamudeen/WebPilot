// Store a browser-worker result: files in controlled local storage, scores and findings
// in the database. Everything from the worker is treated as untrusted data and clipped.
import { Prisma, Severity } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { writeStorageFile } from '../../lib/storage.js';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_PNG_BYTES = 10 * 1024 * 1024;
const SEVERITIES = new Set(Object.values(Severity));

function decodePng(base64) {
  if (typeof base64 !== 'string' || !base64) return null;
  const buf = Buffer.from(base64, 'base64');
  if (buf.length > MAX_PNG_BYTES || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  return buf;
}

/** 0–100 integer, or null. */
export function toScore(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  return Math.min(100, Math.max(0, Math.round(v)));
}

/** Average of the available category scores (null when none). */
export function overallScore(scores) {
  const vals = [scores.performance, scores.accessibility, scores.seo, scores.bestPractices].filter((v) => v !== null);
  return vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
}

const str = (v, max) => (v === null || v === undefined ? null : String(v).slice(0, max));

export function normaliseFinding(f) {
  const evidence = f?.evidence === undefined ? null : f.evidence;
  return {
    category: str(f?.category, 50) || 'other',
    code: str(f?.code, 120) || 'unknown',
    severity: SEVERITIES.has(f?.severity) ? f.severity : 'INFO',
    title: str(f?.title, 300) || 'Untitled finding',
    // Keep evidence bounded so one noisy page cannot bloat the database.
    evidence: evidence !== null && JSON.stringify(evidence).length <= 20000 ? evidence : Prisma.DbNull,
    recommendation: str(f?.recommendation, 1000),
    source: f?.source === 'lighthouse' ? 'lighthouse' : 'rule',
  };
}

/**
 * Persist `result` (browser-worker payload) for audit `auditId` and mark it COMPLETED.
 * Re-running replaces earlier findings, so a retried job never duplicates rows.
 */
export async function persistAuditResult(auditId, result, db = prisma) {
  const desktop = decodePng(result.screenshots?.desktop);
  const mobile = decodePng(result.screenshots?.mobile);
  const screenshotDesktopPath = desktop ? await writeStorageFile('screenshots', `${auditId}-desktop.png`, desktop) : null;
  const screenshotMobilePath = mobile ? await writeStorageFile('screenshots', `${auditId}-mobile.png`, mobile) : null;
  const lighthouseReportPath = result.lighthouseReport
    ? await writeStorageFile('reports', `${auditId}-lighthouse.json`, JSON.stringify(result.lighthouseReport))
    : null;

  const scores = {
    performance: toScore(result.scores?.performance),
    accessibility: toScore(result.scores?.accessibility),
    seo: toScore(result.scores?.seo),
    bestPractices: toScore(result.scores?.bestPractices),
  };
  const findings = (Array.isArray(result.findings) ? result.findings : []).slice(0, 200).map(normaliseFinding);

  const [, , audit] = await db.$transaction([
    db.auditFinding.deleteMany({ where: { auditId } }),
    db.auditFinding.createMany({ data: findings.map((f) => ({ ...f, auditId })) }),
    db.websiteAudit.update({
      where: { id: auditId },
      data: {
        status: 'COMPLETED',
        finalUrl: str(result.finalUrl, 2048),
        technicalResults: result.technical ?? Prisma.DbNull,
        performanceScore: scores.performance,
        accessibilityScore: scores.accessibility,
        seoScore: scores.seo,
        bestPracticesScore: scores.bestPractices,
        overallScore: overallScore(scores),
        screenshotDesktopPath,
        screenshotMobilePath,
        lighthouseReportPath,
        error: null,
        completedAt: new Date(),
        idempotencyKey: null, // frees the "one active audit per business" slot
      },
    }),
  ]);
  return audit;
}

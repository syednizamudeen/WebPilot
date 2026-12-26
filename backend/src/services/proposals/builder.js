// Builds the proposal content (Phase 6). Factual evidence, AI interpretation and
// the configured package are kept in separate sections. Prices and scope always
// come from config/packages.js.
import { config } from '../../config/index.js';
import { formatPrice } from '../../config/packages.js';
import { sortFindings, summarizeEvidence, auditScores, countBySeverity } from './findings.js';

export const CONTENT_VERSION = 2;

const IMPACT_BY_CATEGORY = Object.freeze({
  performance: 'Slow pages may cause visitors to leave before the page finishes loading.',
  mobile: 'Many visitors use phones; layout problems on small screens may make the site harder to use.',
  accessibility: 'Some visitors, including people using screen readers or keyboards, may find the site harder to use.',
  seo: 'Search engines may find it harder to understand and show these pages.',
  links: 'Broken links may frustrate visitors and make the site look less maintained.',
  content: 'Missing or unclear content may make it harder for visitors to understand the business.',
  security: 'Visitors and browsers may trust the site less.',
  'best-practices': 'Following web best practices helps the site work reliably across browsers.',
});
const DEFAULT_IMPACT = 'This may affect how visitors experience the website.';

const SCORE_LABELS = Object.freeze({
  overall: 'Overall',
  performance: 'Performance',
  accessibility: 'Accessibility',
  seo: 'SEO',
  bestPractices: 'Best practices',
});

/** Deterministic interpretation used when no (valid) AI analysis exists. */
export function fallbackInterpretation({ business, audit, findings }) {
  const sorted = sortFindings(findings);
  const counts = countBySeverity(findings);
  const urgent = counts.CRITICAL + counts.HIGH;
  const site = business?.domain ?? audit.finalUrl ?? audit.targetUrl;
  const scoreText = audit.overallScore != null ? ` The overall automated score was ${audit.overallScore}/100.` : '';
  const summary = findings.length
    ? `The automated check of ${site} recorded ${findings.length} finding${findings.length === 1 ? '' : 's'}` +
      `, of which ${urgent} ${urgent === 1 ? 'is' : 'are'} high priority and ${counts.MEDIUM} medium priority.${scoreText}`
    : `The automated check of ${site} did not record any specific issues.${scoreText}`;

  const keyIssues = sorted
    .filter((f) => f.severity !== 'INFO')
    .slice(0, 5)
    .map((f) => ({
      findingCode: f.code,
      findingTitle: f.title,
      explanation: f.recommendation ? `${f.title}. Suggested fix: ${f.recommendation}` : f.title,
      businessImpact: IMPACT_BY_CATEGORY[f.category] ?? DEFAULT_IMPACT,
    }));

  const quickWins = sorted
    .filter((f) => f.recommendation)
    .slice(0, 3)
    .map((f) => f.recommendation);

  return { summary, keyIssues, quickWins };
}

function hasUsableAi(aiAnalysis) {
  return Boolean(aiAnalysis && typeof aiAnalysis.summary === 'string' && aiAnalysis.summary.trim());
}

/**
 * @param {{business, audit, findings, report, pkg, packageSource: 'operator'|'ai'|'default'}} input
 *   `report` is the client-facing health report (services/report/health.js).
 * @returns proposal content JSON (stored on Proposal.content and rendered to PDF)
 */
export function buildProposalContent({ business, audit, findings, report, pkg, packageSource, now = new Date() }) {
  const sorted = sortFindings(findings);
  const titleByCode = new Map(sorted.map((f) => [f.code, f.title]));
  const scores = auditScores(audit);

  const ai = hasUsableAi(audit.aiAnalysis) ? audit.aiAnalysis : null;
  const interpretation = ai
    ? {
        source: 'ai',
        label: `AI-assisted interpretation, generated locally (${audit.aiModel ?? 'local model'}) from the findings above. It explains the evidence; it does not add new findings.`,
        summary: ai.summary,
        keyIssues: (ai.keyIssues ?? [])
          .filter((k) => titleByCode.has(k.findingCode))
          .map((k) => ({ ...k, findingTitle: titleByCode.get(k.findingCode) })),
        quickWins: ai.quickWins ?? [],
      }
    : {
        source: 'fallback',
        label: 'Summary generated automatically from the findings above (no AI interpretation was available).',
        ...fallbackInterpretation({ business, audit, findings }),
      };

  return {
    version: CONTENT_VERSION,
    generatedAt: now.toISOString(),
    preparedBy: config.MAIL_SENDER_IDENTITY,
    brand: config.MAIL_FROM_NAME,
    business: {
      id: business.id,
      name: business.name,
      domain: business.domain ?? null,
      websiteUrl: business.websiteUrl ?? null,
    },
    audit: {
      id: audit.id,
      url: audit.finalUrl ?? audit.targetUrl,
      completedAt: audit.completedAt ? new Date(audit.completedAt).toISOString() : null,
    },
    report,
    whatWeFound: {
      scores,
      scoreLabels: SCORE_LABELS,
      severityCounts: countBySeverity(findings),
      findings: sorted.map((f) => ({
        code: f.code,
        category: f.category,
        severity: f.severity,
        title: f.title,
        evidence: summarizeEvidence(f.evidence),
        recommendation: f.recommendation ?? null,
        source: f.source,
      })),
    },
    whatThisMeans: interpretation,
    recommendedPlan: {
      code: pkg.code,
      name: pkg.name,
      monthlyPriceCents: pkg.monthlyPriceCents,
      currency: pkg.currency,
      priceDisplay: `${formatPrice(pkg.monthlyPriceCents, pkg.currency)} per month`,
      scope: pkg.scope,
      selectedBy: packageSource,
    },
    nextSteps: [
      'Reply to our email with any questions.',
      'We agree in writing what will be fixed first, before any work starts.',
      'We fix it, then run this check again so you can compare.',
    ],
    notes: [
      'Scores and findings are point-in-time automated measurements taken on the date shown. Results can vary between runs, devices and network conditions.',
      'This report does not certify compliance with any law or standard (for example accessibility or PDPA).',
      'No specific ranking, traffic, speed or sales outcome is guaranteed.',
      'Prices and scope are as stated in the recommended plan and are confirmed in a written agreement.',
    ],
  };
}

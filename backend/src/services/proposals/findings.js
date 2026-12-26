// Helpers that turn stored audit findings into short, factual, display-safe data.
// Used by the AI prompt (structured input only) and by the proposal builder.

export const SEVERITY_ORDER = Object.freeze(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO']);

export function sortFindings(findings) {
  return [...findings].sort(
    (a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || a.code.localeCompare(b.code),
  );
}

function clip(text, max) {
  const s = String(text).replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function valueToText(value, max) {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) {
    const shown = value.slice(0, 3).map((v) => valueToText(v, 80)).filter(Boolean);
    const more = value.length > 3 ? ` (+${value.length - 3} more)` : '';
    return clip(`${shown.join(', ')}${more}`, max);
  }
  if (typeof value === 'object') return clip(JSON.stringify(value), max);
  return clip(value, max);
}

/**
 * One-line summary of a finding's evidence (arbitrary JSON from the audit).
 * Evidence can contain text copied from the audited website, so it is always
 * clipped and treated as data, never as instructions.
 */
export function summarizeEvidence(evidence, max = 300) {
  if (evidence === null || evidence === undefined) return '';
  if (typeof evidence !== 'object' || Array.isArray(evidence)) return valueToText(evidence, max);
  const parts = Object.entries(evidence)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => `${k}: ${valueToText(v, 120)}`);
  return clip(parts.join('; '), max);
}

export function auditScores(audit) {
  return {
    overall: audit.overallScore ?? null,
    performance: audit.performanceScore ?? null,
    accessibility: audit.accessibilityScore ?? null,
    seo: audit.seoScore ?? null,
    bestPractices: audit.bestPracticesScore ?? null,
  };
}

export function countBySeverity(findings) {
  const counts = Object.fromEntries(SEVERITY_ORDER.map((s) => [s, 0]));
  for (const f of findings) counts[f.severity] = (counts[f.severity] ?? 0) + 1;
  return counts;
}

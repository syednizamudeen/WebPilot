// Queue "analysis" — job data { auditId } (Phase 6).
// Runs local AI analysis for a completed audit. Invalid model output never fails
// the job (the audit keeps working without AI text); Ollama being down or timing
// out is retried by BullMQ until the last attempt, then recorded in audit.aiError.
import { runAnalysis } from '../services/proposals/analysis.js';

export const concurrency = 1; // one local model call at a time

export default async function processAnalysisJob(job) {
  const { auditId } = job.data ?? {};
  if (!auditId) return { status: 'skipped', reason: 'missing auditId' };
  const attempts = job.opts?.attempts ?? 1;
  const canRetry = job.attemptsMade + 1 < attempts;
  return runAnalysis(auditId, { canRetry, actor: 'ai' });
}

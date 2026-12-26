// Phase 7 — classifies one inbound reply. Data: { replyId }.
// Opt-out rules run first and are final; AI (Ollama) only labels non-opt-out replies,
// falling back to UNKNOWN if the model is unavailable.
import { classifyReply } from '../services/outreach/replies.js';

export const concurrency = 2;

export default async function process(job) {
  return classifyReply(job.data.replyId);
}

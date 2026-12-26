// Phase 7 — sends one APPROVED outreach message. Data: { outreachMessageId }.
// Safe to run twice: the APPROVED → SENDING claim is atomic, so only one run sends.
// Failures are recorded on the message (FAILED/BLOCKED) instead of throwing, so
// BullMQ never retries a send.
import { sendApprovedMessage } from '../services/outreach/send.js';

export const concurrency = 1;

export default async function process(job) {
  return sendApprovedMessage(job.data.outreachMessageId);
}

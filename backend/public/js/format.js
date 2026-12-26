// Pure helpers: labels and formatting. No DOM access, so they can be unit-tested in Node.

export const LEAD_STATUSES = [
  'DISCOVERED', 'NEEDS_REVIEW', 'QUALIFIED', 'AUDIT_PENDING', 'AUDITED', 'PROPOSAL_READY',
  'APPROVED_FOR_OUTREACH', 'CONTACTED', 'INTERESTED', 'NEGOTIATING', 'CUSTOMER', 'LOST', 'DO_NOT_CONTACT',
];

// [label, tone, plain-language meaning]
const STATUS_INFO = {
  // Business (lead) statuses
  DISCOVERED: ['Discovered', 'neutral', 'Added to WebPilot, not checked yet.'],
  NEEDS_REVIEW: ['Needs review', 'warn', 'Something about this record needs your attention (for example a missing website or a possible duplicate).'],
  QUALIFIED: ['Qualified', 'info', 'Looks like a good fit. Ready for a website audit.'],
  AUDIT_PENDING: ['Audit pending', 'info', 'A website audit has been requested.'],
  AUDITED: ['Audited', 'info', 'Website audit finished.'],
  PROPOSAL_READY: ['Proposal ready', 'info', 'A proposal has been prepared.'],
  APPROVED_FOR_OUTREACH: ['Approved for outreach', 'info', 'You approved an email to this business.'],
  CONTACTED: ['Contacted', 'info', 'An email has been sent.'],
  INTERESTED: ['Interested', 'good', 'They replied with interest.'],
  NEGOTIATING: ['Negotiating', 'good', 'You are discussing terms.'],
  CUSTOMER: ['Customer', 'good', 'They signed up.'],
  LOST: ['Lost', 'neutral', 'Not going ahead.'],
  DO_NOT_CONTACT: ['Do not contact', 'bad', 'Never email this business again.'],
  // Audit statuses
  QUEUED: ['Waiting to start', 'neutral', 'The audit is in the queue.'],
  RUNNING: ['Running', 'info', 'The website is being checked now.'],
  COMPLETED: ['Completed', 'good', 'The audit finished.'],
  // Proposal statuses
  DRAFT: ['Draft', 'neutral', 'Being prepared.'],
  READY: ['Ready', 'good', 'Ready to review and send.'],
  ARCHIVED: ['Archived', 'neutral', 'No longer in use.'],
  // Outreach statuses
  PENDING_APPROVAL: ['Waiting for your approval', 'warn', 'Nothing is sent until you approve it.'],
  APPROVED: ['Approved — queued', 'info', 'Approved and waiting to be sent.'],
  SENDING: ['Sending', 'info', 'Being sent now.'],
  SENT: ['Sent', 'good', 'The email was sent.'],
  REJECTED: ['Rejected', 'neutral', 'You decided not to send this email.'],
  BLOCKED: ['Blocked', 'bad', 'A safety check stopped this email.'],
  FAILED: ['Failed', 'bad', 'Something went wrong.'],
};

export function statusInfo(code) {
  const info = STATUS_INFO[code];
  if (info) return { label: info[0], tone: info[1], meaning: info[2] };
  return { label: humanize(code ?? 'Unknown'), tone: 'neutral', meaning: '' };
}

export const REPLY_CLASSES = {
  INTERESTED: 'Interested',
  QUESTION: 'Has a question',
  NOT_INTERESTED: 'Not interested',
  OPT_OUT: 'Opt-out (stop emailing)',
  UNKNOWN: 'Unclear',
};

export const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];
export const SEVERITY_LABELS = {
  CRITICAL: 'Critical — fix first',
  HIGH: 'High',
  MEDIUM: 'Medium',
  LOW: 'Low',
  INFO: 'For information',
};

export function humanize(value) {
  const s = String(value ?? '').replace(/[._-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim().toLowerCase();
  return s ? s[0].toUpperCase() + s.slice(1) : '';
}

const dateTimeFmt = new Intl.DateTimeFormat('en-SG', { dateStyle: 'medium', timeStyle: 'short' });
const dateFmt = new Intl.DateTimeFormat('en-SG', { dateStyle: 'medium' });

export function formatDateTime(value) {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : dateTimeFmt.format(d);
}

export function formatDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : dateFmt.format(d);
}

const numberFmt = new Intl.NumberFormat('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// 7900, 'SGD' → "S$79.00". Other currencies keep their ISO code.
export function formatMoney(cents, currency = 'SGD') {
  if (cents == null || Number.isNaN(Number(cents))) return '—';
  const amount = numberFmt.format(Number(cents) / 100);
  return (currency || 'SGD').toUpperCase() === 'SGD' ? `S$${amount}` : `${currency} ${amount}`;
}

// Score 0–100 → tone used by the score cards.
export function scoreTone(score) {
  if (score == null) return 'none';
  if (score >= 90) return 'good';
  if (score >= 50) return 'ok';
  return 'poor';
}

// Percentage → nearest width class (w0…w100) so bars need no inline styles.
export function widthClass(part, whole) {
  if (!whole || !part) return 'w0';
  const pct = Math.max(5, Math.min(100, Math.round((part / whole) * 20) * 5));
  return `w${pct}`;
}

export function formatConfidence(value) {
  if (value == null) return '';
  const n = Number(value);
  if (Number.isNaN(n)) return '';
  return `${Math.round(n <= 1 ? n * 100 : n)}% sure`;
}

// Parse "#/businesses/abc?status=X" → { path: '/businesses/abc', query: URLSearchParams }
export function parseHash(hash) {
  const raw = String(hash || '').replace(/^#/, '') || '/overview';
  const [path, qs = ''] = raw.split('?');
  return { path: path || '/overview', query: new URLSearchParams(qs) };
}

// Match '/businesses/:id' against '/businesses/123' → { id: '123' } or null.
export function matchRoute(pattern, path) {
  const p = pattern.split('/').filter(Boolean);
  const a = path.split('/').filter(Boolean);
  if (p.length !== a.length) return null;
  const params = {};
  for (let i = 0; i < p.length; i += 1) {
    if (p[i].startsWith(':')) params[p[i].slice(1)] = decodeURIComponent(a[i]);
    else if (p[i] !== a[i]) return null;
  }
  return params;
}

// Turn the 422 "details" array from the approve endpoint into readable strings.
export function detailMessages(details) {
  if (!Array.isArray(details)) return [];
  return details.map((d) => {
    if (typeof d === 'string') return d;
    if (d && typeof d === 'object') {
      const where = Array.isArray(d.path) && d.path.length ? `${d.path.join('.')}: ` : '';
      return where + (d.message ?? d.reason ?? JSON.stringify(d));
    }
    return String(d);
  });
}

/** Plain-English version of a Twenty sync error, with what to do next. */
export function syncErrorText(error) {
  const e = String(error ?? '');
  if (/person .* belongs to another company/.test(e)) {
    return 'Another company’s contact in Twenty already uses this business email. Change the email here, save, then sync again.';
  }
  if (/company .* already linked to another WebPilot business/.test(e)) {
    return 'A company in Twenty with this website is already linked to a different WebPilot business.';
  }
  if (/fetch failed|timed? ?out|aborted/i.test(e)) return 'WebPilot could not reach Twenty. Check that Twenty is running, then sync again.';
  if (/→ 401/.test(e)) return 'Twenty rejected the API key. Create a new key in Twenty and update TWENTY_API_KEY.';
  if (/→ 403/.test(e)) return 'The Twenty API key does not have enough permission. Use a key with the Admin role.';
  return e;
}

// ---------- Activity log ----------

export const ACTIVITY_WHO = { you: 'You', ai: 'AI', system: 'System', api: 'API' };
export const activityWho = (who) => ACTIVITY_WHO[who] ?? 'Unknown';

const ACTIVITY_LABELS = {
  'auth.login': 'Signed in',
  'auth.login_failed': 'Failed sign-in (wrong password)',
  'business.create': 'Added a business',
  'business.import': 'Imported businesses from a file',
  'business.update': 'Edited a business',
  'business.sync_requested': 'Asked for a CRM sync',
  'business.synced': 'Updated the CRM',
  'business.sync_failed': 'Could not update the CRM',
  'business.status_changed': 'Changed the stage of a business',
  'audit.queued': 'Started a website audit',
  'audit.completed': 'Finished a website audit',
  'audit.failed': 'Website audit failed',
  'audit.analysis_requested': 'Asked the AI to explain an audit',
  'audit.analyzed': 'Explained an audit',
  'audit.analysis_failed': 'Could not explain an audit',
  'proposal.created': 'Created a proposal',
  'proposal.regenerated': 'Regenerated a proposal',
  'proposal.failed': 'Could not create a proposal',
  'outreach.drafted': 'Drafted an email',
  'outreach.edited': 'Edited an email draft',
  'outreach.approved': 'Approved an email',
  'outreach.rejected': 'Rejected an email',
  'outreach.sent': 'Sent an email',
  'outreach.blocked': 'Blocked an email by a safety check',
  'outreach.send_failed': 'Could not send an email',
  'outreach.queue_failed': 'Could not queue an email',
  'reply.received': 'Received a reply',
  'reply.classified': 'Suggested what a reply means',
  'reply.reviewed': 'Reviewed a reply',
  'suppression.added': 'Added to the do-not-email list',
  'suppression.removed': 'Removed from the do-not-email list',
  'suppression.opt_out': 'Recorded an opt-out',
};

export const activityLabel = (action) => ACTIVITY_LABELS[action] ?? humanize(action);

/** One short line about an entry, or null. */
export function activityDetail({ action, details }) {
  const d = details ?? {};
  if (action === 'audit.analyzed') return [d.model && `Model: ${d.model}`, d.durationMs && `${Math.round(d.durationMs / 1000)} seconds`].filter(Boolean).join(', ') || null;
  if (action === 'audit.completed') return d.overallScore != null ? `Score ${d.overallScore}, ${d.findings} findings` : null;
  if (action === 'reply.classified' || action === 'reply.reviewed') return REPLY_CLASSES[d.classification ?? d.to] ?? null;
  if (Array.isArray(d.reasons)) return d.reasons.join('; ');
  if (Array.isArray(d.fields)) return `Changed: ${d.fields.map(humanize).join(', ')}`;
  return d.error ?? d.message ?? null;
}

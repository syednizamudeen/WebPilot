// Outreach review queue — the human-approval safety gate.
// Nothing is sent unless the operator reads the exact preview and confirms in a dialog.
import { get, post, patch, qs, asList } from '../api.js';
import { setQuery } from '../router.js';
import {
  h, append, clear, pageHeader, badge, emptyState, loading, errorBox, alertBox, dl, time,
  field, formValues, busy, toast, confirmDialog, pager, refreshCounts,
} from '../ui.js';
import { statusInfo, detailMessages, formatDateTime, REPLY_CLASSES } from '../format.js';

const POLL_MS = 5000;
// Matches services/outreach/messages.js: blocked drafts can be edited and approved again.
const EDITABLE = ['PENDING_APPROVAL', 'BLOCKED'];
const REJECTABLE = ['PENDING_APPROVAL', 'BLOCKED', 'APPROVED'];
const TABS = [
  ['PENDING_APPROVAL', 'Waiting for approval'],
  ['BLOCKED', 'Blocked'],
  ['APPROVED', 'Approved (queued)'],
  ['SENT', 'Sent'],
  ['FAILED', 'Failed'],
  ['REJECTED', 'Rejected'],
  ['ALL', 'All'],
];

// ---------------------------------------------------------------- List

export async function outreachListView(root, { query }) {
  const tab = query.get('status') ?? 'PENDING_APPROVAL';
  const page = Number(query.get('page') ?? 1) || 1;

  root.append(pageHeader({
    title: 'Emails to approve',
    help: 'Every email WebPilot drafts waits here. Open each one, read exactly what will be sent, then approve or reject it. Nothing is sent without your approval.',
  }));
  root.append(h('nav', { class: 'tabs', 'aria-label': 'Filter emails by status' }, TABS.map(([code, label]) => h('a', {
    href: code === 'PENDING_APPROVAL' ? '#/outreach' : `#/outreach?status=${code}`,
    'aria-current': code === tab ? 'page' : null,
  }, label))));

  const results = h('div', {}, loading());
  root.append(results);
  try {
    const status = tab === 'ALL' ? '' : tab;
    const list = asList(await get(`/api/outreach${qs({ status, page, pageSize: 25 })}`));
    clear(results);
    if (!list.items.length) {
      results.append(tab === 'PENDING_APPROVAL'
        ? emptyState('Nothing waiting for approval', 'To create an email, open a proposal that is “Ready” and choose “Draft outreach email”.',
          h('a', { class: 'btn', href: '#/proposals?status=READY' }, 'Ready proposals'))
        : emptyState('No emails here', 'Emails with this status will appear here.'));
      return;
    }
    results.append(
      h('div', { class: 'table-wrap' }, h('table', {},
        h('caption', { class: 'sr-only' }, 'Emails'),
        h('thead', {}, h('tr', {}, ['Business', 'To', 'Subject', 'Status', 'Created'].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, list.items.map((m) => h('tr', {},
          h('td', {}, h('a', { href: `#/outreach/${m.id}` }, m.business?.name ?? 'Open email')),
          h('td', {}, m.recipientEmail, m.recipientName ? h('span', { class: 'sub' }, m.recipientName) : null),
          h('td', {}, m.subject),
          h('td', {}, badge(m.status), m.status === 'BLOCKED' && m.blockedReason ? h('span', { class: 'sub' }, m.blockedReason) : null),
          h('td', {}, time(m.createdAt))))))),
      pager(list, (n) => setQuery({ page: n })),
    );
  } catch (err) {
    clear(results).append(errorBox(err, { title: 'Could not load emails.' }));
  }
}

// ---------------------------------------------------------------- Detail

export async function outreachDetailView(root, { params }) {
  const id = encodeURIComponent(params.id);
  let timer = null;
  let stopped = false;

  async function load(flash) {
    clearTimeout(timer);
    const [message, preview] = await Promise.all([
      get(`/api/outreach/${id}`),
      get(`/api/outreach/${id}/preview`).catch((err) => ({ error: err })),
    ]);
    if (stopped) return;
    const hadFocus = root.contains(document.activeElement);
    clear(root);
    render(root, message, preview, { reload: load, flash });
    if (flash !== undefined || message.status !== 'PENDING_APPROVAL') refreshCounts();
    if (hadFocus || flash) root.querySelector('h1')?.focus({ preventScroll: !flash });
    if (message.status === 'APPROVED' || message.status === 'SENDING') {
      timer = setTimeout(() => load().catch(() => {}), POLL_MS);
    }
  }

  root.append(loading());
  await load();
  return () => { stopped = true; clearTimeout(timer); };
}

function render(root, m, preview, { reload, flash }) {
  const editable = EDITABLE.includes(m.status);
  const business = m.business ?? {};
  const note = m.permissibilityNote ?? null;

  root.append(pageHeader({
    title: `Email to ${business.name ?? m.recipientEmail}`,
    crumbs: h('a', { href: '#/outreach' }, '← Emails to approve'),
    help: [badge(m.status), ' ', statusInfo(m.status).meaning],
  }));

  if (flash) root.append(flash);
  append(root, [statusNotice(m)]);

  const form = editable ? editForm(m, reload) : null;
  root.append(h('div', { class: 'grid-2' },
    previewCard(preview),
    h('div', { class: 'stack' }, checksCard(m, business, note), actionsCard(m, form, reload))));
  if (form) root.append(form);
  root.append(h('div', { class: 'grid-2' }, historyCard(m), repliesCard(m)));
}

function statusNotice(m) {
  if (m.status === 'BLOCKED') {
    return alertBox('bad', h('p', {}, h('strong', {}, 'A safety check stopped this email. '), m.blockedReason ?? ''),
      h('p', {}, 'Fix the problem below (for example, add the permissibility note or change the recipient), save, then approve again. Approving re-runs every check.'));
  }
  if (m.status === 'FAILED') return alertBox('bad', h('strong', {}, 'Sending failed. '), m.error ?? 'No reason was recorded.');
  if (m.status === 'SENT') return alertBox('good', h('strong', {}, 'Sent '), formatDateTime(m.sentAt), '. In test mode you can see it in Mailpit.');
  if (m.status === 'APPROVED' || m.status === 'SENDING') {
    return alertBox('info', h('p', { role: 'status' }, h('strong', {}, 'Approved and queued. '), 'This page checks every 5 seconds and will show when it has been sent.'));
  }
  if (m.status === 'REJECTED') return alertBox('info', 'You rejected this email. It will not be sent.');
  return null;
}

// The email in its own frame, so its styles and the dashboard's cannot mix. Scripts stay blocked;
// allow-same-origin only lets us read the height so the whole email shows without inner scrolling.
function emailFrame(html) {
  const frame = h('iframe', { class: 'email-frame', title: 'Email preview', sandbox: 'allow-same-origin', srcdoc: html });
  const fit = () => {
    const doc = frame.contentDocument;
    if (doc?.body) frame.style.height = `${doc.body.scrollHeight}px`;
  };
  frame.addEventListener('load', () => {
    fit();
    new ResizeObserver(fit).observe(frame);
  });
  return frame;
}

function previewCard(preview) {
  if (preview?.error) {
    return h('section', { class: 'card' }, h('h2', {}, 'Exactly what will be sent'), errorBox(preview.error, { title: 'Could not load the preview.' }));
  }
  return h('section', { class: 'card', 'aria-labelledby': 'preview-title' },
    h('h2', { id: 'preview-title' }, 'Exactly what will be sent'),
    h('p', { class: 'help' }, 'This is the final email, including the footer with your sender details and the unsubscribe link.'),
    h('div', { class: 'email' },
      h('div', { class: 'email-head' }, dl([['From', preview.from], ['To', h('strong', {}, preview.to)], ['Subject', h('strong', {}, preview.subject)]])),
      emailFrame(preview.html)),
    h('details', { class: 'email-text' },
      h('summary', {}, 'Plain-text version (for email apps that do not show designs)'),
      h('div', { class: 'email-body', tabindex: '0', 'aria-label': 'Plain-text version' }, preview.text ?? '')));
}

function checksCard(m, business, note) {
  return h('section', { class: 'card', 'aria-labelledby': 'checks-title' },
    h('h2', { id: 'checks-title' }, 'Before you approve, check'),
    dl([
      ['Recipient', [h('strong', {}, m.recipientEmail), m.recipientName ? ` (${m.recipientName})` : '']],
      ['Business', business.id ? h('a', { href: `#/businesses/${business.id}` }, business.name ?? 'Open business') : '—'],
      ['Where the address came from', m.contactSource],
      ['Why contact is OK', note],
      m.proposal?.id ? ['Proposal', h('a', { href: `#/proposals/${m.proposal.id}` }, 'Open proposal')] : null,
    ]),
    note ? null : alertBox('warn', h('strong', {}, 'No permissibility note. '),
      'You have not recorded why it is acceptable to email this person. Add one in “Edit this email” below before approving.'),
    h('p', { class: 'help' }, 'A publicly listed email address does not automatically mean consent. If you are unsure whether this email is allowed, do not approve it.'));
}

function actionsCard(m, form, reload) {
  const result = h('div', {});
  const buttons = [];

  if (EDITABLE.includes(m.status)) {
    const approve = h('button', { type: 'button', class: 'btn btn-primary' }, m.status === 'BLOCKED' ? 'Check again and send…' : 'Approve and send…');
    approve.addEventListener('click', () => approveFlow(m, form, approve, result, reload));
    buttons.push(approve);
  }
  if (REJECTABLE.includes(m.status)) {
    const reject = h('button', { type: 'button', class: 'btn' }, m.status === 'APPROVED' ? 'Stop this email (reject)' : 'Reject');
    reject.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Reject this email?',
        body: [h('p', {}, `The email to ${m.recipientEmail} will not be sent. It stays in the list marked “Rejected”.`),
          h('p', {}, 'To contact them later you would need to draft a new email.')],
        confirmLabel: 'Reject email',
        danger: true,
      });
      if (!ok) return;
      await busy(reject, 'Rejecting…', async () => {
        try {
          await post(`/api/outreach/${m.id}/reject`);
          toast('Email rejected. It will not be sent.');
          await reload();
        } catch (err) { clear(result).append(errorBox(err, { title: 'Could not reject.' })); }
      });
    });
    buttons.push(reject);
  }
  if (!buttons.length) return h('div', {});
  return h('section', { class: 'card', 'aria-labelledby': 'decide-title' },
    h('h2', { id: 'decide-title' }, 'Your decision'),
    h('p', { class: 'help' }, 'Approving runs final safety checks (do-not-email list, earlier sends, opt-outs) and then sends the email.'),
    result,
    h('div', { class: 'actions' }, buttons));
}

async function approveFlow(m, form, button, result, reload) {
  clear(result);
  if (form?.dataset.dirty === 'true') {
    result.append(alertBox('warn', h('strong', {}, 'You have unsaved edits. '), 'Save them first, so you approve exactly what is shown in the preview.'));
    form.querySelector('button[type="submit"]')?.focus();
    return;
  }
  // Re-read the preview so the dialog restates what will really be sent right now.
  let preview;
  try {
    preview = await get(`/api/outreach/${m.id}/preview`);
  } catch (err) {
    result.append(errorBox(err, { title: 'Could not load the final preview, so nothing was sent.' }));
    return;
  }
  const ok = await confirmDialog({
    title: 'Send this email now?',
    body: [
      dl([['To', h('strong', {}, preview.to)], ['Subject', h('strong', {}, preview.subject)], ['From', preview.from]]),
      h('p', {}, 'Once sent, an email cannot be taken back.'),
      h('p', { class: 'help' }, 'Test mode reminder: if WebPilot is in test mode the email goes to Mailpit (http://localhost:8025), not the real inbox.'),
    ],
    confirmLabel: 'Approve and send',
    acknowledge: 'I have read the whole email, the recipient is correct, and I am satisfied it is permitted to send it.',
  });
  if (!ok) return;

  await busy(button, 'Sending…', async () => {
    try {
      await post(`/api/outreach/${m.id}/approve`, { confirm: true });
      toast('Approved. The email is queued and will be sent shortly.');
      await reload(alertBox('good', h('strong', {}, 'Approved. '), `The email to ${preview.to} is queued for sending.`));
    } catch (err) {
      if (err.status === 422) {
        const reasons = detailMessages(err.details);
        const box = alertBox('bad',
          h('p', {}, h('strong', {}, 'Not sent — WebPilot’s safety checks stopped this email.')),
          reasons.length ? h('ul', {}, reasons.map((r) => h('li', {}, r))) : h('p', {}, err.message),
          h('p', {}, 'Nothing was sent. Fix the problem and try again, or reject the email.'));
        await reload(box).catch(() => clear(result).append(box));
      } else {
        result.append(errorBox(err, { title: 'The email was not approved.' }));
      }
    }
  });
}

function editForm(m, reload) {
  const status = h('div', {});
  const textInput = (name, label, value, attrs = {}, hint) => field(label, h('input', { type: 'text', name, value: value ?? '', ...attrs }), hint);
  const form = h('form', { class: 'card', novalidate: true, 'aria-labelledby': 'edit-title' },
    h('h2', { id: 'edit-title' }, 'Edit this email'),
    h('p', { class: 'help' }, 'Write plain text; the branded design is added for you. Start a line with “- ” to list a finding. Changes are saved to the draft and the preview above updates. The footer (sender details and unsubscribe link) is added automatically.'),
    h('div', { class: 'field-row' },
      textInput('recipientEmail', 'Recipient email', m.recipientEmail, { type: 'email', required: true }),
      textInput('recipientName', 'Recipient name', m.recipientName)),
    textInput('subject', 'Subject', m.subject, { required: true, maxlength: 200 }),
    field('Message', h('textarea', { name: 'bodyText', class: 'tall', value: m.bodyText ?? '', required: true })),
    textInput('contactSource', 'Where the address came from', m.contactSource, {}, 'For example: “Contact page of their website”.'),
    field('Why contact is OK (permissibility note)', h('textarea', { name: 'permissibilityNote', value: m.permissibilityNote ?? '' }),
      'Your record of why emailing this person is acceptable. Shown above every time you review this email.'),
    status,
    h('button', { type: 'submit', class: 'btn' }, 'Save changes'));

  form.addEventListener('input', () => { form.dataset.dirty = 'true'; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clear(status);
    const values = formValues(form);
    if (!values.recipientEmail || !values.subject || !values.bodyText) {
      status.append(alertBox('bad', 'Recipient email, subject and message cannot be empty.'));
      return;
    }
    const changes = {};
    for (const [k, v] of Object.entries(values)) {
      if ((m[k] ?? '') !== v) changes[k] = v === '' && !['recipientEmail', 'subject', 'bodyText'].includes(k) ? null : v;
    }
    if (!Object.keys(changes).length) { form.dataset.dirty = 'false'; status.append(alertBox('info', 'Nothing has changed.')); return; }
    await busy(e.submitter, 'Saving…', async () => {
      try {
        await patch(`/api/outreach/${m.id}`, changes);
        toast('Saved. Check the preview again before approving.');
        await reload(alertBox('good', 'Your changes are saved. Read the preview again before approving.'));
      } catch (err) { status.append(errorBox(err, { title: 'Could not save.' })); }
    });
  });
  return form;
}

function historyCard(m) {
  const events = [
    ['Draft created', m.createdAt, 'info'],
    m.approvedAt ? [`Approved${m.approvedBy ? ` by ${m.approvedBy}` : ''}`, m.approvedAt, 'info'] : null,
    m.status === 'BLOCKED' ? [`Blocked: ${m.blockedReason ?? 'safety check'}`, m.updatedAt, 'bad'] : null,
    m.rejectedAt ? ['Rejected', m.rejectedAt, 'neutral'] : null,
    m.sentAt ? ['Sent', m.sentAt, 'good'] : null,
    m.status === 'FAILED' ? [`Failed: ${m.error ?? 'unknown error'}`, m.updatedAt, 'bad'] : null,
  ].filter(Boolean).sort((a, b) => new Date(a[1]) - new Date(b[1]));
  return h('section', { class: 'card' },
    h('h2', {}, 'History'),
    h('ol', { class: 'timeline' }, events.map(([label, when, tone]) => h('li', { class: tone }, label, h('span', { class: 'when' }, formatDateTime(when))))),
    m.providerMessageId ? h('p', { class: 'help' }, `Message ID: ${m.providerMessageId}`) : null);
}

function repliesCard(m) {
  const replies = m.replies ?? [];
  return h('section', { class: 'card' },
    h('h2', {}, 'Replies to this email'),
    replies.length
      ? h('ul', { class: 'activity' }, replies.map((r) => h('li', {},
        h('span', {}, r.subject ?? '(no subject)', ' ', r.classification ? h('span', { class: 'badge' }, REPLY_CLASSES[r.classification] ?? r.classification) : null),
        time(r.receivedAt))))
      : h('p', { class: 'help' }, 'No replies yet.'),
    replies.length ? h('p', {}, h('a', { href: '#/replies' }, 'Review replies')) : null);
}

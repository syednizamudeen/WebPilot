// Replies: review incoming replies, confirm/override their classification, record one by hand.
import { get, post, qs, asList } from '../api.js';
import { setQuery } from '../router.js';
import {
  h, append, clear, pageHeader, emptyState, loading, errorBox, alertBox, time,
  field, select, formValues, busy, toast, confirmDialog, pager, refreshCounts,
} from '../ui.js';
import { REPLY_CLASSES, formatConfidence } from '../format.js';

const CLASSIFIED_BY = { ai: 'AI suggestion', rules: 'Keyword rules', fallback: 'Automatic (AI unavailable)', human: 'You' };
const CLASS_TONE = { INTERESTED: 'good', QUESTION: 'info', NOT_INTERESTED: 'neutral', OPT_OUT: 'bad', UNKNOWN: 'warn' };

export async function repliesView(root, { query }) {
  const show = query.get('show') ?? 'unreviewed';
  const page = Number(query.get('page') ?? 1) || 1;

  root.append(pageHeader({
    title: 'Replies',
    help: 'Replies from businesses you emailed. WebPilot suggests what each one means; you confirm or correct it. Opt-outs are added to the do-not-email list straight away.',
  }));
  root.append(h('nav', { class: 'tabs', 'aria-label': 'Filter replies' },
    [['unreviewed', 'To review'], ['reviewed', 'Reviewed'], ['all', 'All']].map(([code, label]) => h('a', {
      href: code === 'unreviewed' ? '#/replies' : `#/replies?show=${code}`,
      'aria-current': code === show ? 'page' : null,
    }, label))));

  const results = h('div', { class: 'card' }, loading());
  root.append(results, addReplyCard());
  try {
    const unreviewed = show === 'unreviewed' ? 'true' : show === 'reviewed' ? 'false' : '';
    const list = asList(await get(`/api/replies${qs({ unreviewed, page, pageSize: 25 })}`));
    clear(results);
    if (!list.items.length) {
      results.append(emptyState(show === 'unreviewed' ? 'All caught up' : 'No replies here',
        show === 'unreviewed'
          ? 'There are no replies waiting for review. Replies arrive automatically, or you can record one by hand below.'
          : 'Replies will appear here once they arrive.'));
      return;
    }
    results.append(h('div', {}, list.items.map((r) => replyItem(r))), pager(list, (n) => setQuery({ page: n })));
  } catch (err) {
    clear(results).append(errorBox(err, { title: 'Could not load replies.' }));
  }
}

function classBadge(code) {
  if (!code) return h('span', { class: 'badge badge-warn' }, 'Not classified yet');
  return h('span', { class: `badge badge-${CLASS_TONE[code] ?? 'neutral'}` }, REPLY_CLASSES[code] ?? code);
}

function replyItem(r) {
  const msg = r.outreachMessage;
  const article = h('article', { class: 'reply', 'aria-label': `Reply from ${r.fromEmail}` });
  const render = (reply) => {
    clear(article);
    const sel = select('classification', Object.entries(REPLY_CLASSES), reply.classification ?? 'UNKNOWN');
    sel.setAttribute('aria-label', `What does the reply from ${reply.fromEmail} mean?`);
    const btn = h('button', { type: 'submit', class: 'btn btn-sm btn-primary' }, reply.reviewedAt ? 'Change' : 'Confirm');
    const form = h('form', { class: 'reply-review' }, h('span', {}, 'This reply means:'), sel, btn);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const classification = sel.value;
      if (classification === 'OPT_OUT' && reply.classification !== 'OPT_OUT') {
        const ok = await confirmDialog({
          title: 'Mark as opt-out?',
          body: [h('p', {}, `${reply.fromEmail} will be added to the do-not-email list and their business marked “Do not contact”.`),
            h('p', {}, 'Any emails to them still waiting for approval will be blocked. Only do this if they asked not to be contacted.')],
          confirmLabel: 'Yes, they opted out',
          danger: true,
        });
        if (!ok) return;
      }
      await busy(btn, 'Saving…', async () => {
        try {
          const updated = await post(`/api/replies/${reply.id}/review`, { classification });
          toast(classification === 'OPT_OUT' ? 'Saved. They will not be emailed again.' : 'Reply reviewed.');
          render({ ...reply, ...updated, outreachMessage: reply.outreachMessage });
          refreshCounts();
        } catch (err) { article.append(errorBox(err, { title: 'Could not save.' })); }
      });
    });

    append(article, [
      h('div', { class: 'card-head' },
        h('h3', {}, reply.subject || '(no subject)'),
        time(reply.receivedAt)),
      h('p', { class: 'help' }, 'From ', h('strong', {}, reply.fromEmail),
        msg?.business ? [' · ', h('a', { href: `#/businesses/${msg.business.id}` }, msg.business.name)] : null,
        msg ? [' · in reply to ', h('a', { href: `#/outreach/${msg.id}` }, msg.subject ?? 'your email')] : ' · not matched to an email you sent'),
      h('div', { class: 'reply-body', tabindex: '0', 'aria-label': 'Reply text' }, reply.bodyText ?? ''),
      h('p', {}, classBadge(reply.classification), ' ',
        h('span', { class: 'help' }, [CLASSIFIED_BY[reply.classifiedBy] ?? reply.classifiedBy, formatConfidence(reply.classificationConfidence)].filter(Boolean).join(' · ')),
        reply.reviewedAt ? h('span', { class: 'help' }, ' · reviewed ', time(reply.reviewedAt)) : null),
      reply.classification === 'OPT_OUT' ? alertBox('warn', 'This person asked not to be contacted. They are on the do-not-email list.') : null,
      form]);
  };
  render(r);
  return article;
}

function addReplyCard() {
  const status = h('div', {});
  const form = h('form', { novalidate: true },
    h('div', { class: 'field-row' },
      field('From (email address)', h('input', { type: 'email', name: 'fromEmail', required: true })),
      field('Subject', h('input', { type: 'text', name: 'subject' }))),
    field('Reply text', h('textarea', { name: 'bodyText', required: true }), 'Paste the text of their reply.'),
    status,
    h('button', { type: 'submit', class: 'btn' }, 'Add reply'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clear(status);
    const v = formValues(form);
    if (!v.fromEmail || !v.bodyText) { status.append(alertBox('bad', 'The email address and reply text are required.')); return; }
    const body = { fromEmail: v.fromEmail, bodyText: v.bodyText, ...(v.subject ? { subject: v.subject } : {}) };
    await busy(e.submitter, 'Adding…', async () => {
      try {
        await post('/api/replies', body);
        form.reset();
        toast('Reply added. WebPilot will suggest a classification shortly.');
        setQuery({ show: '', page: '' });
      } catch (err) { status.append(errorBox(err, { title: 'Could not add the reply.' })); }
    });
  });
  return h('details', { class: 'card' },
    h('summary', {}, h('strong', {}, 'Record a reply by hand')),
    h('p', { class: 'help' }, 'Use this if a business replied by phone, or the reply did not arrive automatically. WebPilot matches it to your earlier email using the address.'),
    form);
}

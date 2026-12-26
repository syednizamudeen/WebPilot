// Proposals: list and detail (package, price, scope, content, PDF, regenerate, draft email).
import { get, post, qs, asList } from '../api.js';
import { navigate, setQuery } from '../router.js';
import {
  h, append, clear, pageHeader, badge, emptyState, loading, errorBox, alertBox, dl, time,
  field, select, formValues, busy, toast, pager, renderJson,
} from '../ui.js';
import { healthCard } from './health.js';
import { formatMoney, statusInfo } from '../format.js';

const STATUSES = ['DRAFT', 'READY', 'FAILED', 'ARCHIVED'];

export async function proposalListView(root, { query }) {
  const status = query.get('status') ?? '';
  const page = Number(query.get('page') ?? 1) || 1;
  root.append(pageHeader({
    title: 'Proposals',
    help: 'Proposals are created from a completed website audit. Open one to download the PDF or draft an email to the business.',
  }));

  const statusSel = select('status', [['', 'All'], ...STATUSES.map((s) => [s, statusInfo(s).label])], status);
  statusSel.addEventListener('change', () => setQuery({ status: statusSel.value, page: '' }));
  root.append(h('div', { class: 'filters' }, field('Status', statusSel)));

  const results = h('div', {}, loading());
  root.append(results);
  try {
    const list = asList(await get(`/api/proposals${qs({ status, page, pageSize: 25 })}`));
    clear(results);
    if (!list.items.length) {
      results.append(emptyState(status ? 'No proposals with this status' : 'No proposals yet',
        'Open a business, run a website audit, then choose “Create proposal” on the audit page.',
        h('a', { class: 'btn', href: '#/businesses' }, 'Go to businesses')));
      return;
    }
    results.append(
      h('div', { class: 'table-wrap' }, h('table', {},
        h('caption', { class: 'sr-only' }, 'Proposals'),
        h('thead', {}, h('tr', {}, ['Business', 'Package', 'Price', 'Status', 'Created'].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, list.items.map((p) => h('tr', {},
          h('td', {}, h('a', { href: `#/proposals/${p.id}` }, p.business?.name ?? 'Open proposal')),
          h('td', {}, p.packageCode),
          h('td', {}, `${formatMoney(p.monthlyPriceCents, p.currency)}/month`),
          h('td', {}, badge(p.status)),
          h('td', {}, time(p.createdAt))))))),
      pager(list, (n) => setQuery({ page: n })),
    );
  } catch (err) {
    clear(results).append(errorBox(err, { title: 'Could not load proposals.' }));
  }
}

export async function proposalDetailView(root, { params }) {
  root.append(loading());
  const [p, packages] = await Promise.all([
    get(`/api/proposals/${encodeURIComponent(params.id)}`),
    get('/api/proposals/packages').catch(() => []),
  ]);
  const pkg = (Array.isArray(packages) ? packages : []).find((x) => x.code === p.packageCode);
  if (pkg) p.packageName = pkg.name;
  clear(root);
  renderProposal(root, p);
}

function renderProposal(root, p) {
  const business = p.business ?? { id: p.businessId };
  const regenerate = h('button', { type: 'button', class: 'btn' }, 'Regenerate');
  regenerate.addEventListener('click', () => busy(regenerate, 'Regenerating… (this can take a minute)', async () => {
    try {
      const updated = await post(`/api/proposals/${p.id}/regenerate`);
      toast('Proposal regenerated.');
      clear(root);
      renderProposal(root, updated?.id ? { packageName: p.packageName, ...updated } : p);
      root.querySelector('h1')?.focus();
    } catch (err) { toast(err.message, { tone: 'bad' }); }
  }));

  const pdfLink = p.pdfPath || p.status === 'READY'
    ? h('a', { class: 'btn', href: `/api/proposals/${p.id}/pdf`, target: '_blank', rel: 'noopener' }, 'Download PDF')
    : null;

  root.append(pageHeader({
    title: `Proposal${business.name ? ` for ${business.name}` : ''}`,
    crumbs: business.id ? h('a', { href: `#/businesses/${business.id}` }, `← ${business.name ?? 'Business'}`) : h('a', { href: '#/proposals' }, '← Proposals'),
    help: [badge(p.status), ' ', 'Read it through before sending. Wording that came from the AI should be checked against the audit.'],
    actions: [regenerate, pdfLink],
  }));

  if (p.status === 'FAILED') root.append(alertBox('bad', h('strong', {}, 'This proposal could not be completed. '), p.error ?? '', ' Try “Regenerate”.'));

  root.append(h('div', { class: 'grid-2' },
    h('section', { class: 'card' }, h('h2', {}, 'Package'), dl([
      ['Package', p.packageName ?? p.packageCode],
      ['Price', h('strong', {}, `${formatMoney(p.monthlyPriceCents, p.currency)} per month`)],
      ['Created', time(p.createdAt)],
      ['Last updated', time(p.updatedAt)],
      p.auditId ? ['Based on audit', h('a', { href: `#/audits/${p.auditId}` }, 'View the audit')] : null,
      p.aiModel ? ['AI model used', p.aiModel] : null,
    ])),
    h('section', { class: 'card' }, h('h2', {}, 'What is included (scope)'),
      h('p', { class: 'help' }, 'Fixed by your package settings — not written by the AI.'),
      renderJson(p.scope))));

  if (p.content?.report) root.append(healthCard(p.content.report));
  else if (p.summary) root.append(h('section', { class: 'card' }, h('h2', {}, 'Summary'), h('p', {}, p.summary)));
  root.append(h('section', { class: 'card' }, h('h2', {}, 'Proposal content'),
    p.content
      ? h('details', {}, h('summary', {}, 'Show everything stored for this proposal (technical)'), renderJson(p.content))
      : h('p', { class: 'help' }, 'No content yet.')));

  root.append(draftOutreachCard(p, business));
}

function draftOutreachCard(p, business) {
  const result = h('div', {});
  const form = h('form', { novalidate: true },
    h('div', { class: 'field-row' },
      field('Recipient email', h('input', { type: 'email', name: 'recipientEmail', value: business.contactEmail ?? '' }),
        'Leave blank to use the business email on file.'),
      field('Recipient name', h('input', { type: 'text', name: 'recipientName', value: business.contactName ?? '' }))),
    result,
    h('button', { type: 'submit', class: 'btn btn-primary', disabled: p.status !== 'READY' }, 'Draft outreach email'));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clear(result);
    const body = { proposalId: p.id };
    for (const [k, v] of Object.entries(formValues(form))) if (v) body[k] = v;
    await busy(e.submitter, 'Drafting…', async () => {
      try {
        const message = await post('/api/outreach', body);
        toast('Draft created. Review it carefully before approving.');
        navigate(`#/outreach/${message.id}`);
      } catch (err) {
        const existing = err.status === 409 ? err.details?.[0]?.id : null;
        append(result, [errorBox(err, { title: 'Could not draft the email.' }),
          existing ? h('p', {}, h('a', { href: `#/outreach/${existing}` }, 'Open the existing email')) : null]);
      }
    });
  });

  return h('section', { class: 'card' },
    h('h2', {}, 'Draft an email to this business'),
    h('p', { class: 'help' }, 'Creates a draft in “Emails to approve”. Nothing is sent until you review it and press “Approve and send”.'),
    p.status !== 'READY' ? alertBox('info', 'An email can only be drafted when the proposal status is “Ready”.') : null,
    form);
}

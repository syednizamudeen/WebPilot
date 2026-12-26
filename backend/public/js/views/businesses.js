// Businesses: list, add, CSV import, detail (edit, audits, proposals, emails, Twenty sync).
import { get, post, patch, api, qs, asList } from '../api.js';
import { navigate, setQuery } from '../router.js';
import {
  h, append, clear, pageHeader, badge, emptyState, loading, errorBox, alertBox, dl, time, externalLink,
  field, select, formValues, busy, toast, confirmDialog, pager,
} from '../ui.js';
import { LEAD_STATUSES, statusInfo, formatDate, formatMoney, syncErrorText } from '../format.js';

const CSV_HEADER = 'business_name,website_url,industry,contact_name,business_email,phone,source_name,source_url,date_collected,notes';

const PERMISSIBILITY_HELP = 'Write down why it is acceptable to email this business, and where the address came from — '
  + 'for example: “Email listed on their website’s Contact page for business enquiries, collected 1 Dec 2026.” '
  + 'Singapore’s Spam Control Act and PDPA apply to marketing emails, and a public email address does not automatically mean consent. '
  + 'This note is shown to you on every email before you approve it, so you keep a record of the decision.';

const statusOptions = (withAll) => [
  ...(withAll ? [['', 'All stages']] : []),
  ...LEAD_STATUSES.map((s) => [s, statusInfo(s).label]),
];

// ---------------------------------------------------------------- List

export async function businessListView(root, { query }) {
  const status = query.get('status') ?? '';
  const q = query.get('q') ?? '';
  const page = Number(query.get('page') ?? 1) || 1;

  root.append(pageHeader({
    title: 'Businesses',
    help: 'Every business you are considering. Open one to run a website audit, create a proposal or draft an email.',
    actions: [
      h('a', { class: 'btn', href: '#/businesses/import' }, 'Import CSV'),
      h('a', { class: 'btn btn-primary', href: '#/businesses/add' }, 'Add business'),
    ],
  }));

  const statusSel = select('status', statusOptions(true), status);
  const search = h('input', { type: 'search', name: 'q', value: q, placeholder: 'Business name or website' });
  const filters = h('form', { class: 'filters', role: 'search', on: {
    submit: (e) => { e.preventDefault(); setQuery({ q: search.value.trim(), status: statusSel.value, page: '' }); },
  } },
  field('Stage', statusSel),
  h('div', { class: 'field grow' }, field('Search', search)),
  h('button', { type: 'submit', class: 'btn' }, 'Search'),
  (q || status) ? h('a', { class: 'btn btn-ghost', href: '#/businesses' }, 'Clear filters') : null);
  statusSel.addEventListener('change', () => filters.requestSubmit());
  root.append(filters);

  const results = h('div', {}, loading());
  root.append(results);
  try {
    const list = asList(await get(`/api/businesses${qs({ status, q, page, pageSize: 25 })}`));
    clear(results);
    if (!list.items.length) {
      results.append(q || status
        ? emptyState('No businesses match', 'Try a different search or stage, or clear the filters.')
        : emptyState('No businesses yet', 'Start by importing a CSV of businesses you have researched, or add one by hand.',
          h('div', { class: 'actions' }, h('a', { class: 'btn btn-primary', href: '#/businesses/import' }, 'Import CSV'),
            h('a', { class: 'btn', href: '#/businesses/add' }, 'Add business'))));
      return;
    }
    results.append(
      h('div', { class: 'table-wrap' }, h('table', {},
        h('caption', { class: 'sr-only' }, 'Businesses'),
        h('thead', {}, h('tr', {}, ['Business', 'Industry', 'Contact', 'Stage', 'Added'].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, list.items.map((b) => h('tr', {},
          h('td', {}, h('a', { href: `#/businesses/${b.id}` }, b.name), h('span', { class: 'sub' }, b.domain ?? 'No website')),
          h('td', {}, b.industry ?? '—'),
          h('td', {}, b.contactEmail ?? '—', b.contactName ? h('span', { class: 'sub' }, b.contactName) : null),
          h('td', {}, badge(b.status)),
          h('td', {}, formatDate(b.createdAt))))))),
      pager(list, (p) => setQuery({ page: p })),
    );
  } catch (err) {
    clear(results).append(errorBox(err, { title: 'Could not load businesses.' }));
  }
}

// ---------------------------------------------------------------- Add

const input = (name, type = 'text', attrs = {}) => h('input', { name, type, ...attrs });

export async function businessAddView(root) {
  const status = h('div', {});
  const form = h('form', { class: 'card', novalidate: true },
    field('Business name (required)', input('name', 'text', { required: true, maxlength: 200 })),
    h('div', { class: 'field-row' },
      field('Website address', input('websiteUrl', 'text', { placeholder: 'example.com.sg' }), 'Needed before you can run an audit.'),
      field('Industry', input('industry'))),
    h('div', { class: 'field-row' },
      field('Contact name', input('contactName')),
      field('Business email', input('contactEmail', 'email'))),
    h('div', { class: 'field-row' },
      field('Phone', input('phone', 'tel')),
      field('Date collected', input('collectedAt', 'date'))),
    h('div', { class: 'field-row' },
      field('Where you found it', input('sourceName', 'text', { placeholder: 'e.g. Business directory' }), 'Leave blank for “Manual entry”.'),
      field('Source link', input('sourceUrl', 'url', { placeholder: 'https://…' }), 'The page where you found the contact details.')),
    field('Notes', h('textarea', { name: 'notes' })),
    status,
    h('div', { class: 'actions' },
      h('button', { type: 'submit', class: 'btn btn-primary' }, 'Add business'),
      h('a', { class: 'btn btn-ghost', href: '#/businesses' }, 'Cancel')));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const values = formValues(form);
    clear(status);
    if (!values.name) {
      status.append(alertBox('bad', 'Please enter the business name.'));
      form.elements.name.setAttribute('aria-invalid', 'true');
      form.elements.name.focus();
      return;
    }
    const body = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== ''));
    await busy(e.submitter, 'Adding…', async () => {
      try {
        const created = await post('/api/businesses', body);
        toast(`Added ${created.name}. Next: add a note explaining why it is OK to contact them.`);
        navigate(`#/businesses/${created.id}`);
      } catch (err) {
        const dup = err.status === 409 && err.details?.[0]?.businessId;
        append(status, [errorBox(err, { title: 'Could not add the business.' }),
          dup ? h('p', {}, h('a', { href: `#/businesses/${dup}` }, 'Open the existing business')) : null]);
      }
    });
  });

  root.append(pageHeader({
    title: 'Add a business',
    crumbs: h('a', { href: '#/businesses' }, '← Businesses'),
    help: 'Add a single business by hand. To add many at once, use Import CSV instead.',
  }), form);
}

// ---------------------------------------------------------------- Import

export async function businessImportView(root) {
  const fileInput = h('input', { type: 'file', name: 'file', accept: '.csv,text/csv', required: true });
  const result = h('div', { 'aria-live': 'polite' });
  const copyBtn = h('button', { type: 'button', class: 'btn btn-sm', on: {
    click: async () => {
      try { await navigator.clipboard.writeText(CSV_HEADER); toast('Header line copied.'); }
      catch { toast('Copy failed — select the text and copy it manually.', { tone: 'bad' }); }
    },
  } }, 'Copy header line');

  const form = h('form', { class: 'card', novalidate: true },
    h('h2', {}, '1. Prepare your spreadsheet'),
    h('p', {}, 'Your CSV file needs this first line (column names). Extra columns are ignored; the order does not matter.'),
    h('pre', { class: 'copy', tabindex: '0', 'aria-label': 'CSV header line' }, CSV_HEADER),
    h('div', { class: 'actions' }, copyBtn,
      h('a', { class: 'btn btn-sm', href: 'templates/leads-template.csv', download: 'webpilot-leads-template.csv' }, 'Download a template file')),
    h('p', { class: 'help' }, 'Only business_name is required. Add website_url to be able to run audits. Save the file as “CSV (comma separated)”. Maximum size 1 MB.'),
    h('h2', {}, '2. Upload it'),
    field('CSV file', fileInput, 'Businesses with a website already in WebPilot are updated, not duplicated.'),
    h('button', { type: 'submit', class: 'btn btn-primary' }, 'Import businesses'));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clear(result);
    const file = fileInput.files?.[0];
    if (!file) {
      result.append(alertBox('bad', 'Choose a CSV file first.'));
      fileInput.focus();
      return;
    }
    if (file.size > 1024 * 1024) {
      result.append(alertBox('bad', 'That file is larger than 1 MB. Split it into smaller files and import them one at a time.'));
      return;
    }
    const data = new FormData();
    data.append('file', file);
    await busy(e.submitter, 'Importing…', async () => {
      try {
        const r = await api('/api/businesses/import', { method: 'POST', form: data });
        result.append(importSummary(r));
        form.reset();
      } catch (err) {
        result.append(errorBox(err, { title: 'The import did not work.' }));
      }
    });
  });

  root.append(pageHeader({
    title: 'Import businesses from a CSV file',
    crumbs: h('a', { href: '#/businesses' }, '← Businesses'),
    help: 'Use this to add many businesses at once from a spreadsheet you have prepared.',
  }), form, result);
}

function importSummary(r) {
  const errors = Array.isArray(r.errors) ? r.errors : [];
  return h('section', { class: 'card', 'aria-labelledby': 'import-result' },
    h('h2', { id: 'import-result' }, 'Import finished'),
    h('div', { class: 'tiles' },
      [['Rows read', r.totalRows], ['Added', r.created], ['Updated', r.updated], ['Need review', r.needsReview], ['Could not import', r.failed]]
        .map(([label, n]) => h('div', { class: `tile${label === 'Could not import' && n ? ' tile-attn' : ''}` },
          h('div', { class: 'tile-value' }, String(n ?? 0)), h('div', { class: 'tile-label' }, label)))),
    r.needsReview ? h('p', {}, 'Some businesses were marked “Needs review” (for example, a missing or unusual website). ',
      h('a', { href: '#/businesses?status=NEEDS_REVIEW' }, 'See them.')) : null,
    errors.length ? [
      h('h3', {}, 'Rows that need fixing'),
      h('p', { class: 'help' }, 'Row numbers match your spreadsheet. Fix these rows and import the file again — rows that already imported will just be updated.'),
      h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Row'), h('th', { scope: 'col' }, 'Problem'))),
        h('tbody', {}, errors.map((er) => h('tr', {}, h('td', {}, String(er.row ?? '—')), h('td', {}, er.message ?? '')))))),
    ] : null,
    h('p', {}, h('a', { class: 'btn', href: '#/businesses' }, 'View businesses')));
}

// ---------------------------------------------------------------- Detail

export async function businessDetailView(root, { params }) {
  root.append(loading());
  const [b, settings] = await Promise.all([
    get(`/api/businesses/${encodeURIComponent(params.id)}`),
    get('/api/settings').catch(() => ({})), // only needed for the CRM link
  ]);
  clear(root);

  const runAuditBtn = h('button', { type: 'button', class: 'btn btn-primary', disabled: !b.websiteUrl }, 'Run audit');
  runAuditBtn.addEventListener('click', () => busy(runAuditBtn, 'Starting…', async () => {
    try {
      const res = await post('/api/audits', { businessId: b.id });
      const audit = res?.audit ?? res;
      toast('Audit started. This page updates by itself while it runs.');
      navigate(`#/audits/${audit.id}`);
    } catch (err) { toast(err.message, { tone: 'bad' }); }
  }));

  let facts = factsCard(b, settings.crmUrl);
  const syncBtn = h('button', { type: 'button', class: 'btn' }, 'Sync to Twenty');
  syncBtn.addEventListener('click', () => busy(syncBtn, 'Sending…', async () => {
    try {
      const { twentyConnected } = await get('/api/settings');
      if (!twentyConnected) {
        toast('Twenty CRM is not connected, so nothing was synced. Add TWENTY_API_KEY to connect it.', { tone: 'bad' });
        return;
      }
      const latest = await syncAndWait(b.id);
      if (!latest) {
        toast('The sync is taking longer than usual and continues in the background. Refresh this page in a minute.');
        return;
      }
      Object.assign(b, { twentyCompanyId: latest.twentyCompanyId, twentySyncedAt: latest.twentySyncedAt, twentySyncError: latest.twentySyncError });
      const updated = factsCard(b, settings.crmUrl);
      facts.replaceWith(updated);
      facts = updated;
      if (b.twentySyncError) toast(`Sync to Twenty failed. ${syncErrorText(b.twentySyncError)}`, { tone: 'bad' });
      else toast('Synced to Twenty CRM.');
    } catch (err) { toast(err.message, { tone: 'bad' }); }
  }));

  root.append(pageHeader({
    title: b.name,
    crumbs: h('a', { href: '#/businesses' }, '← Businesses'),
    help: [badge(b.status), ' ', statusInfo(b.status).meaning],
    actions: [syncBtn, runAuditBtn],
  }));
  if (!b.websiteUrl) root.append(alertBox('info', 'Add a website address below to be able to run an audit.'));
  if (b.status === 'NEEDS_REVIEW' && b.reviewReason) root.append(alertBox('warn', h('strong', {}, 'Needs review: '), b.reviewReason));
  if (b.status === 'DO_NOT_CONTACT') root.append(alertBox('bad', h('strong', {}, 'Do not contact. '), 'WebPilot will block any email to this business.'));

  root.append(h('div', { class: 'grid-2' }, editCard(b), facts));
  root.append(auditsCard(b), proposalsCard(b), outreachCard(b));
}

// Starts a sync and waits for its result. Every attempt, good or bad, updates the business
// record. Returns null if there is no result after about 15 seconds.
async function syncAndWait(id) {
  const path = `/api/businesses/${encodeURIComponent(id)}`;
  const before = await get(path);
  await post(`${path}/sync`);
  for (let i = 0; i < 15; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const now = await get(path);
    if (now.updatedAt !== before.updatedAt) return now;
  }
  return null;
}

function editCard(b) {
  const status = h('div', { 'aria-live': 'polite' });
  const note = h('textarea', { name: 'permissibilityNote', value: b.permissibilityNote ?? '' });
  const form = h('form', { class: 'card', novalidate: true },
    h('h2', {}, 'Details you can change'),
    field('Stage', select('status', statusOptions(false), b.status), 'WebPilot moves this forward automatically as you work; change it here if you need to.'),
    field('Website address', input('websiteUrl', 'text', { value: b.websiteUrl ?? '' })),
    h('div', { class: 'field-row' },
      field('Contact name', input('contactName', 'text', { value: b.contactName ?? '' })),
      field('Business email', input('contactEmail', 'email', { value: b.contactEmail ?? '' }))),
    h('div', { class: 'field-row' },
      field('Phone', input('phone', 'tel', { value: b.phone ?? '' })),
      field('Industry', input('industry', 'text', { value: b.industry ?? '' }))),
    field('Why is it OK to contact them? (permissibility note)', note, PERMISSIBILITY_HELP),
    field('Notes', h('textarea', { name: 'notes', value: b.notes ?? '' })),
    status,
    h('button', { type: 'submit', class: 'btn btn-primary' }, 'Save changes'));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clear(status);
    const values = formValues(form);
    const changes = {};
    for (const [k, v] of Object.entries(values)) if ((b[k] ?? '') !== v) changes[k] = v === '' ? null : v;
    if (!Object.keys(changes).length) { status.append(alertBox('info', 'Nothing has changed.')); return; }
    if (changes.status === 'DO_NOT_CONTACT') {
      const ok = await confirmDialog({
        title: 'Mark as “Do not contact”?',
        body: h('p', {}, 'WebPilot will refuse to send any email to this business. Use this if they asked not to be contacted.'),
        confirmLabel: 'Mark as do not contact',
        danger: true,
      });
      if (!ok) return;
    }
    await busy(e.submitter, 'Saving…', async () => {
      try {
        const updated = await patch(`/api/businesses/${b.id}`, changes);
        Object.assign(b, updated);
        status.append(alertBox('good', 'Saved.'));
        toast('Changes saved.');
      } catch (err) {
        status.append(errorBox(err, { title: 'Could not save.' }));
      }
    });
  });
  return form;
}

function factsCard(b, crmUrl) {
  return h('section', { class: 'card' },
    h('h2', {}, 'Where this lead came from'),
    dl([
      ['Website', externalLink(b.websiteUrl)],
      ['Domain', b.domain],
      ['Source', b.sourceName],
      ['Source link', externalLink(b.sourceUrl)],
      ['Date collected', formatDate(b.collectedAt)],
      ['Added to WebPilot', time(b.createdAt)],
      ['Twenty CRM', [
        b.twentySyncError
          ? h('span', { class: 'badge badge-bad', title: b.twentySyncError }, 'Last sync failed')
          : (b.twentySyncedAt ? ['Synced ', time(b.twentySyncedAt)] : 'Not synced yet'),
        crmUrl && b.twentyCompanyId
          ? [' · ', externalLink(`${crmUrl}/object/company/${encodeURIComponent(b.twentyCompanyId)}`, 'View in CRM ↗')] : null,
      ]],
    ]),
    b.twentySyncError ? h('p', { class: 'help' }, `Sync error: ${syncErrorText(b.twentySyncError)}`) : null,
    !b.permissibilityNote ? alertBox('warn', h('strong', {}, 'No permissibility note yet. '),
      'Add one before drafting an email, so you have a record of why contacting them is acceptable.') : null);
}

function auditsCard(b) {
  const audits = b.audits ?? [];
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, 'Website audits'), h('span', { class: 'help' }, 'Latest 5')),
    audits.length ? h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Started', 'Status', 'Overall score', ''].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, audits.map((a) => h('tr', {},
        h('td', {}, time(a.createdAt)),
        h('td', {}, badge(a.status)),
        h('td', {}, a.overallScore ?? '—'),
        h('td', {}, h('a', { href: `#/audits/${a.id}` }, 'View audit')))))))
      : emptyState('No audits yet', b.websiteUrl ? 'Press “Run audit” at the top of the page to check this website.' : 'Add a website address first, then run an audit.'));
}

function proposalsCard(b) {
  const proposals = b.proposals ?? [];
  return h('section', { class: 'card' },
    h('h2', {}, 'Proposals'),
    proposals.length ? h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Created', 'Package', 'Price', 'Status', ''].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, proposals.map((p) => h('tr', {},
        h('td', {}, time(p.createdAt)),
        h('td', {}, p.packageCode),
        h('td', {}, `${formatMoney(p.monthlyPriceCents, p.currency)}/month`),
        h('td', {}, badge(p.status)),
        h('td', {}, h('a', { href: `#/proposals/${p.id}` }, 'Open')))))))
      : emptyState('No proposals yet', 'Open a completed audit and choose “Create proposal”.'));
}

function outreachCard(b) {
  const messages = b.outreachMessages ?? [];
  return h('section', { class: 'card' },
    h('h2', {}, 'Emails'),
    messages.length ? h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Created', 'To', 'Subject', 'Status', ''].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, messages.map((m) => h('tr', {},
        h('td', {}, time(m.createdAt)),
        h('td', {}, m.recipientEmail),
        h('td', {}, m.subject),
        h('td', {}, badge(m.status)),
        h('td', {}, h('a', { href: `#/outreach/${m.id}` }, m.status === 'PENDING_APPROVAL' ? 'Review' : 'Open')))))))
      : emptyState('No emails yet', 'Emails are drafted from a proposal. Nothing is sent until you approve it.'));
}

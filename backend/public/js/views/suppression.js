// Suppression ("do-not-email") list: view, add, remove.
import { get, post, del, qs, asList } from '../api.js';
import { setQuery } from '../router.js';
import {
  h, clear, pageHeader, emptyState, loading, errorBox, alertBox, time,
  field, formValues, busy, toast, confirmDialog, pager,
} from '../ui.js';
import { humanize } from '../format.js';

export async function suppressionView(root, { query }) {
  const q = query.get('q') ?? '';
  const page = Number(query.get('page') ?? 1) || 1;

  root.append(pageHeader({
    title: 'Do-not-email list',
    help: 'WebPilot never sends to an email address or website domain on this list. People who opt out are added automatically. This is also called the suppression list.',
  }));
  root.append(addCard());

  const search = h('input', { type: 'search', name: 'q', value: q, placeholder: 'Email or domain' });
  const filters = h('form', { class: 'filters', role: 'search', on: {
    submit: (e) => { e.preventDefault(); setQuery({ q: search.value.trim(), page: '' }); },
  } }, h('div', { class: 'field grow' }, field('Search the list', search)), h('button', { type: 'submit', class: 'btn' }, 'Search'),
  q ? h('a', { class: 'btn btn-ghost', href: '#/suppression' }, 'Clear') : null);
  const results = h('div', {}, loading());
  root.append(filters, results);

  try {
    const list = asList(await get(`/api/suppression${qs({ q, page, pageSize: 25 })}`));
    clear(results);
    if (!list.items.length) {
      results.append(emptyState(q ? 'Nothing matches' : 'The list is empty',
        q ? 'No entry matches that search.' : 'Nobody has opted out yet. You can add an address or domain above at any time.'));
      return;
    }
    results.append(
      h('div', { class: 'table-wrap' }, h('table', {},
        h('caption', { class: 'sr-only' }, 'Do-not-email list'),
        h('thead', {}, h('tr', {}, ['Email or domain', 'Reason', 'Added by', 'Added', ''].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, list.items.map((entry) => row(entry))))),
      pager(list, (n) => setQuery({ page: n })),
    );
  } catch (err) {
    clear(results).append(errorBox(err, { title: 'Could not load the list.' }));
  }
}

function row(entry) {
  const target = entry.email ?? entry.domain;
  const remove = h('button', { type: 'button', class: 'btn btn-sm', 'aria-label': `Remove ${target}` }, 'Remove');
  const tr = h('tr', {},
    h('td', {}, h('strong', {}, target), h('span', { class: 'sub' }, entry.email ? 'Email address' : 'Whole domain')),
    h('td', {}, entry.reason),
    h('td', {}, humanize(entry.source)),
    h('td', {}, time(entry.createdAt)),
    h('td', {}, remove));
  remove.addEventListener('click', async () => {
    const optOut = /opt|unsub/i.test(`${entry.source} ${entry.reason}`);
    const ok = await confirmDialog({
      title: `Remove ${target} from the list?`,
      body: [
        h('p', {}, `WebPilot will allow emails to ${target} again.`),
        optOut ? alertBox('warn', h('strong', {}, 'This looks like an opt-out. '), 'People who asked not to be contacted must stay on the list. Removing them could break anti-spam rules.') : null,
        h('p', {}, 'Only remove an entry if it was added by mistake, or the person has clearly asked to hear from you again.'),
      ],
      confirmLabel: 'Remove from list',
      danger: true,
      acknowledge: optOut ? 'I understand, and this person has asked to be contacted again (or was added by mistake).' : undefined,
    });
    if (!ok) return;
    await busy(remove, 'Removing…', async () => {
      try {
        await del(`/api/suppression/${entry.id}`);
        tr.remove();
        toast(`${target} removed from the do-not-email list.`);
      } catch (err) { toast(err.message, { tone: 'bad' }); }
    });
  });
  return tr;
}

function addCard() {
  const status = h('div', {});
  const kindName = 'kind';
  const form = h('form', { novalidate: true },
    h('fieldset', { class: 'field' },
      h('legend', {}, 'What do you want to block?'),
      h('div', { class: 'radio-row' },
        h('label', {}, h('input', { type: 'radio', name: kindName, value: 'email', checked: true }), 'One email address'),
        h('label', {}, h('input', { type: 'radio', name: kindName, value: 'domain' }), 'A whole domain (everyone at a company)'))),
    h('div', { class: 'field-row' },
      field('Email address or domain', h('input', { type: 'text', name: 'value', required: true, placeholder: 'name@company.sg or company.sg' })),
      field('Reason', h('input', { type: 'text', name: 'reason', required: true, placeholder: 'e.g. Asked by phone not to be emailed' }))),
    status,
    h('button', { type: 'submit', class: 'btn btn-primary' }, 'Add to list'));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clear(status);
    const v = formValues(form);
    if (!v.value || !v.reason) { status.append(alertBox('bad', 'Enter the email address or domain, and a reason.')); return; }
    if (v.kind === 'email' && !v.value.includes('@')) {
      status.append(alertBox('bad', 'That does not look like an email address. To block a whole company, choose “A whole domain”.'));
      return;
    }
    const body = { [v.kind === 'domain' ? 'domain' : 'email']: v.value, reason: v.reason };
    await busy(e.submitter, 'Adding…', async () => {
      try {
        await post('/api/suppression', body);
        form.reset();
        toast(`${v.value} added. WebPilot will not email it.`);
        setQuery({ q: '', page: '' });
      } catch (err) {
        status.append(err.status === 409 ? alertBox('info', `${v.value} is already on the list.`) : errorBox(err, { title: 'Could not add it.' }));
      }
    });
  });

  return h('section', { class: 'card', 'aria-labelledby': 'add-sup' },
    h('h2', { id: 'add-sup' }, 'Add to the list'),
    h('p', { class: 'help' }, 'Any email waiting for approval to this address or domain will be blocked when you try to send it.'),
    form);
}

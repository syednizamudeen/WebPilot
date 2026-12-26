// Activity: everything you, the AI and the system have done, newest first.
import { get, qs, asList } from '../api.js';
import { setQuery } from '../router.js';
import { h, clear, pageHeader, emptyState, loading, errorBox, time, field, select, pager } from '../ui.js';
import { ACTIVITY_WHO, activityWho, activityLabel, activityDetail } from '../format.js';

const TOPICS = [['', 'Everything'], ['businesses', 'Businesses and CRM'], ['audits', 'Website audits'], ['proposals', 'Proposals'], ['emails', 'Emails and replies'], ['signins', 'Sign-ins']];
const TONES = { you: 'info', ai: 'good', system: 'neutral', api: 'neutral', unknown: 'warn' };
const ROUTES = { Business: 'businesses', WebsiteAudit: 'audits', Proposal: 'proposals', OutreachMessage: 'outreach' };

/** The action in plain words, linked to its page while that item still exists. */
export function activityTitle(a) {
  const route = ROUTES[a.entityType];
  return route && a.business ? h('a', { href: `#/${route}/${encodeURIComponent(a.entityId)}` }, activityLabel(a.action)) : activityLabel(a.action);
}

export async function activityView(root, { query }) {
  const who = query.get('who') ?? '';
  const topic = query.get('topic') ?? '';
  const page = Number(query.get('page') ?? 1) || 1;

  root.append(pageHeader({ title: 'Activity', help: 'Everything you, the AI and the system have done, newest first. Entries cannot be edited here.' }));
  root.append(h('nav', { class: 'tabs', 'aria-label': 'Filter by who did it' },
    [['', 'All'], ...Object.entries(ACTIVITY_WHO)].map(([code, label]) => h('a', {
      href: `#/activity${qs({ who: code, topic })}`, 'aria-current': code === who ? 'page' : null,
    }, label))));
  const topicSelect = select('topic', TOPICS, topic);
  topicSelect.addEventListener('change', () => setQuery({ topic: topicSelect.value, page: '' }));
  const results = h('div', {}, loading());
  root.append(h('div', { class: 'filters' }, field('Show', topicSelect)), results);

  try {
    const list = asList(await get(`/api/activity${qs({ who, topic, page, pageSize: 25 })}`));
    clear(results);
    if (!list.items.length) {
      results.append(emptyState('Nothing here yet', who || topic ? 'No activity matches these filters.' : 'Actions will appear here as they happen.'));
      return;
    }
    results.append(
      h('div', { class: 'table-wrap' }, h('table', {},
        h('caption', { class: 'sr-only' }, 'Activity log'),
        h('thead', {}, h('tr', {}, ['When', 'Who', 'What happened', 'Business'].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, list.items.map((a) => {
          const detail = activityDetail(a);
          return h('tr', {},
            h('td', {}, time(a.createdAt)),
            h('td', {}, h('span', { class: `badge badge-${TONES[a.who] ?? 'neutral'}` }, activityWho(a.who))),
            h('td', {}, activityTitle(a), detail ? h('span', { class: 'sub' }, detail) : null),
            h('td', {}, a.business ? h('a', { href: `#/businesses/${a.business.id}` }, a.business.name) : '—'));
        })))),
      pager(list, (n) => setQuery({ page: n })));
  } catch (err) {
    clear(results).append(errorBox(err, { title: 'Could not load the activity log.' }));
  }
}

// Overview: pipeline counts, what needs attention, recent activity.
import { get } from '../api.js';
import { h, pageHeader, errorBox, emptyState, loading, time } from '../ui.js';
import { LEAD_STATUSES, statusInfo, widthClass, activityWho } from '../format.js';
import { activityTitle } from './activity.js';

function nextStep(c) {
  if (c.outreachPendingApproval > 0) {
    return ['Review the emails waiting for your approval',
      `${c.outreachPendingApproval} email(s) are drafted. Nothing is sent until you read and approve each one.`,
      '#/outreach', 'Review emails'];
  }
  if (c.repliesUnreviewed > 0) {
    return ['Read new replies', `${c.repliesUnreviewed} reply(ies) need a quick check, especially opt-out requests.`, '#/replies', 'Open replies'];
  }
  if (!c.businesses) {
    return ['Add your first businesses', 'Import a CSV list of businesses you have researched, or add one by hand.', '#/businesses/import', 'Import CSV'];
  }
  if (c.proposalsReady > 0) {
    return ['Turn a ready proposal into an email draft', `${c.proposalsReady} proposal(s) are ready. Open one and choose “Draft outreach email”.`, '#/proposals', 'Open proposals'];
  }
  const audited = c.audits?.COMPLETED ?? 0;
  if (audited > 0) {
    return ['Create a proposal from a finished audit', 'Open a business with a completed audit and choose “Create proposal”.', '#/businesses?status=AUDITED', 'Audited businesses'];
  }
  return ['Run a website audit', 'Open a business and press “Run audit” to check its website.', '#/businesses', 'Open businesses'];
}

function activityItem(a) {
  return h('li', {},
    h('span', {}, activityTitle(a), h('span', { class: 'help' }, ` · ${activityWho(a.who)}${a.business ? ` · ${a.business.name}` : ''}`)),
    time(a.createdAt));
}

export async function overviewView(root) {
  root.append(pageHeader({ title: 'Overview', help: 'Where everything stands today, and what to do next.' }), loading());
  let data;
  try {
    data = await get('/api/dashboard');
  } catch (err) {
    root.lastChild.replaceWith(errorBox(err, { title: 'Could not load the overview.' }));
    return;
  }
  root.lastChild.remove();
  const c = data?.counts ?? {};
  const [title, text, href, cta] = nextStep(c);

  const tile = (value, label, href2, attn) => h(href2 ? 'a' : 'div', { class: `tile${attn ? ' tile-attn' : ''}`, href: href2 },
    h('div', { class: 'tile-value' }, String(value ?? 0)), h('div', { class: 'tile-label' }, label));

  const byStatus = c.byStatus ?? {};
  const maxStatus = Math.max(1, ...Object.values(byStatus).map(Number).filter((n) => !Number.isNaN(n)));
  const audits = c.audits ?? {};
  const activity = data?.recentActivity ?? [];

  root.append(
    h('section', { class: 'next-step', 'aria-labelledby': 'next-title' },
      h('div', {}, h('strong', { id: 'next-title' }, `Next step: ${title}`), h('p', {}, text)),
      h('a', { class: 'btn btn-primary', href }, cta)),

    h('div', { class: 'tiles' },
      tile(c.outreachPendingApproval, 'Emails waiting for approval', '#/outreach', c.outreachPendingApproval > 0),
      tile(c.repliesUnreviewed, 'Replies to review', '#/replies', c.repliesUnreviewed > 0),
      tile(c.proposalsReady, 'Proposals ready', '#/proposals?status=READY'),
      tile(c.businesses, 'Businesses in total', '#/businesses'),
      tile(c.suppressed, 'On the do-not-email list', '#/suppression'),
    ),

    h('div', { class: 'grid-2' },
      h('section', { class: 'card', 'aria-labelledby': 'pipe-title' },
        h('h2', { id: 'pipe-title' }, 'Pipeline'),
        h('p', { class: 'help' }, 'How many businesses are at each stage. Click a stage to see them.'),
        c.businesses
          ? h('ul', { class: 'bars' }, LEAD_STATUSES.map((s) => {
            const n = Number(byStatus[s] ?? 0);
            return h('li', {},
              h('a', { href: `#/businesses?status=${s}` }, statusInfo(s).label),
              h('span', { class: 'bar', 'aria-hidden': 'true' }, h('span', { class: widthClass(n, maxStatus) })),
              h('span', { class: 'num' }, String(n)));
          }))
          : emptyState('No businesses yet', 'Import a CSV to start your pipeline.', h('a', { class: 'btn', href: '#/businesses/import' }, 'Import CSV'))),

      h('div', { class: 'stack' },
        h('section', { class: 'card', 'aria-labelledby': 'audit-title' },
          h('h2', { id: 'audit-title' }, 'Website audits'),
          h('div', { class: 'tiles' },
            tile(audits.QUEUED, 'Waiting to start'),
            tile(audits.RUNNING, 'Running now'),
            tile(audits.COMPLETED, 'Completed'),
            tile(audits.FAILED, 'Failed', null, audits.FAILED > 0)),
          audits.FAILED > 0 ? h('p', { class: 'help' }, 'Failed audits can be re-run from the business page.') : null),

        h('section', { class: 'card', 'aria-labelledby': 'act-title' },
          h('div', { class: 'card-head' }, h('h2', { id: 'act-title' }, 'Recent activity'), h('a', { href: '#/activity' }, 'See all activity')),
          activity.length
            ? h('ul', { class: 'activity' }, activity.map(activityItem))
            : h('p', { class: 'help' }, 'Nothing has happened yet.')),
      ),
    ),
  );
}

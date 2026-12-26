// Entry point: sign-in, sign-out, navigation badges and route table.
import { getSession, login, logout, setUnauthorizedHandler, get } from './api.js';
import { addRoute, startRouter, stopRouter } from './router.js';
import { toast } from './ui.js';

import { overviewView } from './views/overview.js';
import { businessListView, businessAddView, businessImportView, businessDetailView } from './views/businesses.js';
import { auditView } from './views/audit.js';
import { proposalListView, proposalDetailView } from './views/proposals.js';
import { outreachListView, outreachDetailView } from './views/outreach.js';
import { repliesView } from './views/replies.js';
import { activityView } from './views/activity.js';
import { suppressionView } from './views/suppression.js';

addRoute('/overview', overviewView, { nav: 'overview', title: 'Overview' });
addRoute('/businesses', businessListView, { nav: 'businesses', title: 'Businesses' });
addRoute('/businesses/add', businessAddView, { nav: 'businesses', title: 'Add a business' });
addRoute('/businesses/import', businessImportView, { nav: 'businesses', title: 'Import CSV' });
addRoute('/businesses/:id', businessDetailView, { nav: 'businesses', title: 'Business' });
addRoute('/audits/:id', auditView, { nav: 'businesses', title: 'Website audit' });
addRoute('/proposals', proposalListView, { nav: 'proposals', title: 'Proposals' });
addRoute('/proposals/:id', proposalDetailView, { nav: 'proposals', title: 'Proposal' });
addRoute('/outreach', outreachListView, { nav: 'outreach', title: 'Emails to approve' });
addRoute('/outreach/:id', outreachDetailView, { nav: 'outreach', title: 'Review email' });
addRoute('/replies', repliesView, { nav: 'replies', title: 'Replies' });
addRoute('/suppression', suppressionView, { nav: 'suppression', title: 'Do-not-email list' });
addRoute('/activity', activityView, { nav: 'activity', title: 'Activity' });

const $ = (id) => document.getElementById(id);

function showLogin(message) {
  stopRouter();
  $('boot').hidden = true;
  $('app-shell').hidden = true;
  $('login-screen').hidden = false;
  const errorEl = $('login-error');
  errorEl.hidden = !message;
  errorEl.textContent = message ?? '';
  $('login-password').value = '';
  $('login-password').focus();
}

function showApp() {
  $('boot').hidden = true;
  $('login-screen').hidden = true;
  $('app-shell').hidden = false;
  startRouter($('main'), { onAfterRender: refreshNavCounts });
  applySettings();
}

// Show the CRM link, and replace the default test-mode notice with the server's real sending mode.
async function applySettings() {
  try {
    const s = await get('/api/settings');
    const crm = $('nav-crm');
    crm.hidden = !s.crmUrl;
    if (s.crmUrl) crm.firstElementChild.href = s.crmUrl;
    const el = $('test-notice');
    const limit = s.dailySendLimit > 0 ? ` Daily limit: ${s.dailySendLimit} emails.` : ' No daily limit.';
    el.classList.toggle('live-notice', Boolean(s.realEmailSending));
    el.replaceChildren();
    const label = document.createElement('strong');
    if (s.realEmailSending) {
      label.textContent = 'Live sending: ';
      el.append(label, `approved emails go to REAL inboxes.${limit}`);
    } else {
      label.textContent = 'Test mode: ';
      const link = document.createElement('a');
      link.href = 'http://localhost:8025';
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'Mailpit (http://localhost:8025)';
      el.append(label, 'approved emails go to the test inbox ', link, `, not to real inboxes.${limit}`);
    }
  } catch { /* keep the default notice */ }
}

// Small counters in the sidebar so waiting emails/replies are never missed.
async function refreshNavCounts() {
  try {
    const data = await get('/api/dashboard');
    setCount('nav-outreach-count', data?.counts?.outreachPendingApproval, 'waiting for approval');
    setCount('nav-replies-count', data?.counts?.repliesUnreviewed, 'not reviewed');
  } catch { /* the overview shows errors; the badges are optional */ }
}

function setCount(id, n, what) {
  const el = $(id);
  el.hidden = !n;
  el.textContent = n ? String(n) : '';
  el.setAttribute('aria-label', n ? `${n} ${what}` : '');
}

window.addEventListener('webpilot:counts', refreshNavCounts);

setUnauthorizedHandler(() => showLogin('Your session has ended. Please sign in again.'));

$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = $('login-password');
  const button = event.submitter ?? event.target.querySelector('button[type="submit"]');
  const errorEl = $('login-error');
  if (!input.value) {
    errorEl.textContent = 'Please enter the password.';
    errorEl.hidden = false;
    input.setAttribute('aria-invalid', 'true');
    input.focus();
    return;
  }
  button.disabled = true;
  try {
    await login(input.value);
    input.value = '';
    input.removeAttribute('aria-invalid');
    errorEl.hidden = true;
    showApp();
  } catch (err) {
    input.value = '';
    input.setAttribute('aria-invalid', 'true');
    errorEl.textContent = err.status === 401 ? 'That password is not correct. Please try again.' : err.message;
    errorEl.hidden = false;
    input.focus();
  } finally {
    button.disabled = false;
  }
});

$('logout-btn').addEventListener('click', async () => {
  await logout().catch(() => {});
  showLogin();
  toast('You have signed out.');
});

$('skip-link').addEventListener('click', (event) => {
  event.preventDefault();
  $('main').focus();
});

(async function boot() {
  try {
    const me = await getSession();
    if (me?.authenticated) showApp();
    else showLogin();
  } catch (err) {
    showLogin(err.message);
  }
})();

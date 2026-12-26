// Audit detail: live status, scores, findings by severity, screenshots, AI interpretation,
// re-run analysis and create a proposal.
import { get, post } from '../api.js';
import { navigate } from '../router.js';
import {
  h, clear, pageHeader, badge, emptyState, loading, errorBox, alertBox, dl, time, externalLink,
  field, select, busy, toast, renderJson,
} from '../ui.js';
import { healthCard } from './health.js';
import { SEVERITIES, SEVERITY_LABELS, scoreTone, formatMoney } from '../format.js';

const POLL_MS = 5000;
const SEVERITY_TONES = { CRITICAL: 'bad', HIGH: 'bad', MEDIUM: 'warn', LOW: 'info', INFO: 'neutral' };
const SCORES = [
  ['overallScore', 'Overall'],
  ['performanceScore', 'Speed (performance)'],
  ['accessibilityScore', 'Accessibility'],
  ['seoScore', 'Search (SEO)'],
  ['bestPracticesScore', 'Best practices'],
];

export async function auditView(root, { params }) {
  const id = encodeURIComponent(params.id);
  let timer = null;
  let stopped = false;

  async function load() {
    let audit;
    try {
      audit = await get(`/api/audits/${id}`);
    } catch (err) {
      if (!root.firstChild || root.firstChild.matches?.('.loading')) throw err;
      toast(`Could not refresh the audit: ${err.message}`, { tone: 'bad' });
      return;
    }
    if (stopped) return;
    const hadFocus = root.contains(document.activeElement);
    clear(root);
    renderAudit(root, audit, load);
    if (hadFocus) root.querySelector('h1')?.focus({ preventScroll: true });
    if (audit.status === 'QUEUED' || audit.status === 'RUNNING') timer = setTimeout(load, POLL_MS);
  }

  root.append(loading());
  await load();
  return () => { stopped = true; clearTimeout(timer); };
}

function renderAudit(root, a, reload) {
  const inProgress = a.status === 'QUEUED' || a.status === 'RUNNING';
  const business = a.business ?? {};
  root.append(pageHeader({
    title: `Website audit${business.name ? `: ${business.name}` : ''}`,
    crumbs: business.id ? h('a', { href: `#/businesses/${business.id}` }, `← ${business.name ?? 'Business'}`) : null,
    help: [badge(a.status), ' ', 'Checks speed, mobile layout, accessibility and search basics, and keeps evidence for every finding.'],
  }));

  if (inProgress) {
    root.append(alertBox('info', h('p', { role: 'status' },
      h('strong', {}, a.status === 'QUEUED' ? 'Waiting to start. ' : 'Checking the website now. '),
      'This usually takes one to three minutes. This page refreshes every 5 seconds — you can leave it and come back.')));
  }
  if (a.status === 'FAILED') {
    root.append(alertBox('bad', h('p', {}, h('strong', {}, 'The audit failed. '), a.error ?? 'No reason was recorded.'),
      h('p', {}, 'Check the website address on the business page, then run the audit again.')));
  }

  root.append(h('section', { class: 'card' }, h('h2', {}, 'About this audit'), dl([
    ['Website checked', externalLink(a.targetUrl)],
    a.finalUrl && a.finalUrl !== a.targetUrl ? ['Ended up at', externalLink(a.finalUrl)] : null,
    ['Requested', time(a.createdAt)],
    ['Finished', a.completedAt ? time(a.completedAt) : '—'],
    a.status === 'COMPLETED' ? ['Full technical report', h('a', { href: `/api/audits/${a.id}/lighthouse`, target: '_blank', rel: 'noopener' }, 'Lighthouse report (JSON, for technical users)')] : null,
  ])));

  if (a.status !== 'COMPLETED') return;
  if (a.report) root.append(healthCard(a.report));

  root.append(h('section', { 'aria-labelledby': 'scores-title' },
    h('h2', { id: 'scores-title' }, 'Technical scores'),
    h('p', { class: 'help' }, 'Out of 100. 90 or more is good, 50–89 needs work, under 50 is poor. The overall score is a plain average, so it can look better than the grade above.'),
    h('div', { class: 'scores' }, SCORES.map(([key, label]) => {
      const value = a[key];
      return h('div', { class: `score score-${scoreTone(value)}${key === 'overallScore' ? ' score-overall' : ''}` },
        h('div', { class: 'score-value' }, value == null ? '—' : String(value)),
        h('div', { class: 'score-label' }, label));
    }))));

  root.append(findingsCard(a.findings ?? []), screenshotsCard(a), aiCard(a, reload), proposalCard(a));
}

function evidenceBlock(evidence) {
  if (evidence == null || evidence === '') return null;
  const text = typeof evidence === 'string' ? evidence : JSON.stringify(evidence, null, 2);
  return h('pre', { class: 'evidence', tabindex: '0', 'aria-label': 'Evidence' }, text.length > 4000 ? `${text.slice(0, 4000)}\n…` : text);
}

function findingsCard(findings) {
  const bySeverity = Object.fromEntries(SEVERITIES.map((s) => [s, []]));
  for (const f of findings) (bySeverity[f.severity] ?? bySeverity.INFO).push(f);
  return h('section', { class: 'card' },
    h('h2', {}, `Findings (${findings.length})`),
    h('p', { class: 'help' }, 'Facts measured on the website, with the evidence behind each one. Most important first.'),
    findings.length ? SEVERITIES.filter((s) => bySeverity[s].length).map((s) => h('details', { class: 'severity-group', open: s !== 'INFO' },
      h('summary', {}, h('span', { class: `badge badge-${SEVERITY_TONES[s]}` }, `${SEVERITY_LABELS[s]} (${bySeverity[s].length})`)),
      bySeverity[s].map((f) => h('article', { class: 'finding' },
        h('h4', {}, f.title),
        h('p', { class: 'meta' }, [f.category, f.source === 'lighthouse' ? 'measured by Lighthouse' : 'automated check'].filter(Boolean).join(' · ')),
        evidenceBlock(f.evidence),
        f.recommendation ? h('p', {}, h('strong', {}, 'Recommendation: '), f.recommendation) : null))))
      : emptyState('No issues found', 'The automated checks did not find any problems.'));
}

function screenshotsCard(a) {
  const shot = (kind, label, path) => (path
    ? h('figure', {},
      h('img', { src: `/api/audits/${a.id}/screenshots/${kind}`, alt: `${label} screenshot of the website`, loading: 'lazy', width: kind === 'desktop' ? 1280 : 390 }),
      h('figcaption', {}, label))
    : h('figure', {}, h('p', { class: 'empty' }, `No ${label.toLowerCase()} screenshot.`)));
  return h('section', { class: 'card' },
    h('h2', {}, 'Screenshots'),
    h('p', { class: 'help' }, 'How the site looked to WebPilot on a laptop and on a phone.'),
    h('div', { class: 'shots' }, shot('desktop', 'Desktop', a.screenshotDesktopPath), shot('mobile', 'Mobile', a.screenshotMobilePath)));
}

function aiCard(a, reload) {
  const rerun = h('button', { type: 'button', class: 'btn btn-sm' }, 'Re-run analysis');
  rerun.addEventListener('click', () => busy(rerun, 'Requesting…', async () => {
    try {
      await post(`/api/audits/${a.id}/analyze`);
      toast('AI analysis requested. It runs in the background — refresh in a minute to see it.');
      setTimeout(reload, POLL_MS);
    } catch (err) { toast(err.message, { tone: 'bad' }); }
  }));
  return h('section', { class: 'card ai-box', 'aria-labelledby': 'ai-title' },
    h('div', { class: 'card-head' }, h('h2', { id: 'ai-title' }, 'What it means for the business'), rerun),
    h('span', { class: 'ai-label' }, 'AI interpretation — review before using'),
    h('p', { class: 'help' }, 'Written by the local AI model from the findings above. It can be wrong or overstate things. Check it against the evidence before using any of it with a client.'),
    a.aiError ? alertBox('warn', h('strong', {}, 'The AI analysis did not complete: '), a.aiError) : null,
    a.aiAnalysis ? renderJson(a.aiAnalysis) : (!a.aiError ? h('p', {}, 'No AI analysis yet. It is created automatically after the audit; if Ollama is not running, press “Re-run analysis” once it is.') : null),
    a.aiModel ? h('p', { class: 'help' }, `Model: ${a.aiModel}`) : null);
}

function proposalCard(a) {
  const container = h('div', {}, loading('Loading packages…'));
  const card = h('section', { class: 'card' },
    h('h2', {}, 'Create a proposal'),
    h('p', { class: 'help' }, 'Turns this audit into a proposal document (with a PDF) for the package you choose. Prices come from your package settings, never from the AI.'),
    container);

  get('/api/proposals/packages').then((packages) => {
    const list = Array.isArray(packages) ? packages : (packages?.items ?? []);
    clear(container);
    if (!list.length) { container.append(alertBox('warn', 'No packages are set up yet, so a proposal cannot be created.')); return; }
    const pkg = select('packageCode', list.map((p) => [p.code, `${p.name} — ${formatMoney(p.monthlyPriceCents, p.currency)}/month`]), list[0].code);
    const result = h('div', {});
    const btn = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Create proposal');
    const form = h('form', { class: 'filters' }, field('Package', pkg), btn);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      clear(result);
      busy(btn, 'Creating… (this can take a minute)', async () => {
        try {
          const proposal = await post('/api/proposals', { auditId: a.id, packageCode: pkg.value });
          toast('Proposal created.');
          navigate(`#/proposals/${proposal.id}`);
        } catch (err) { result.append(errorBox(err, { title: 'Could not create the proposal.' })); }
      });
    });
    container.append(form, result);
  }).catch((err) => clear(container).append(errorBox(err, { title: 'Could not load packages.' })));
  return card;
}

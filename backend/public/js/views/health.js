// Client report summary (grade, clear answers, first fixes), shown on audits and proposals.
import { h } from '../ui.js';

const STATUS = {
  yes: ['Yes', 'good'], mostly: ['Mostly', 'warn'], partly: ['Partly', 'warn'], no: ['No', 'bad'], unknown: ['Not checked', 'neutral'],
};
const ROW_STATUS = { good: ['Good', 'good'], check: ['Check', 'warn'], missing: ['Missing', 'bad'], problem: ['Problem', 'bad'], unknown: ['Not checked', 'neutral'] };
const GRADE_TONES = { A: 'good', B: 'good', C: 'warn', D: 'bad', F: 'bad' };

function rowsTable(title, rows) {
  if (!rows?.length) return null;
  return [h('h3', {}, title), h('dl', { class: 'dl' }, rows.map((r) => {
    const [label, tone] = ROW_STATUS[r.status] ?? [r.status, 'neutral'];
    return [h('dt', {}, r.label), h('dd', {}, h('span', { class: `badge badge-${tone}` }, label), ' ', r.text, r.term ? h('span', { class: 'help' }, ` (${r.term})`) : null)];
  }))];
}

export function healthCard(report, { title = 'Report summary' } = {}) {
  return h('section', { class: 'card', 'aria-labelledby': 'health-title' },
    h('h2', { id: 'health-title' }, title),
    h('p', { class: 'help' }, 'What the business owner sees first. Decided by fixed rules from the measurements, not by the AI.'),
    h('div', { class: 'health-head' },
      report.grade ? h('div', { class: `health-grade health-${GRADE_TONES[report.grade]}`, role: 'img', 'aria-label': `Grade ${report.grade}` }, report.grade) : null,
      h('div', {}, h('p', { class: 'health-headline' }, report.headline), h('p', { class: 'help' }, report.gradeNote))),
    h('dl', { class: 'dl' }, report.answers.map((a) => {
      const [label, tone] = STATUS[a.status] ?? STATUS.unknown;
      return [h('dt', {}, a.question), h('dd', {}, h('span', { class: `badge badge-${tone}` }, label), ' ', a.text)];
    })),
    report.topFixes.length ? [h('h3', {}, 'Fix first'), h('ol', {}, report.topFixes.map((f) => h('li', {},
      h('strong', {}, f.title), h('br'), [f.found, f.why].filter(Boolean).join(' '))))] : null,
    h('details', {}, h('summary', {}, 'All checks in the report'),
      rowsTable('Other important pages', report.pageRows),
      rowsTable('Visitor protection', report.securityRows),
      rowsTable('Website and email safety', report.safetyRows),
      rowsTable('Google', report.searchRows),
      rowsTable('AI answers', report.aiRows)));
}

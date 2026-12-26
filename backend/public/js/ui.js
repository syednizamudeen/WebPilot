// DOM helpers shared by all views. Everything is built with createElement/textContent,
// so data from the server is never interpreted as HTML.
import { statusInfo, formatDateTime, detailMessages } from './format.js';

let idSeq = 0;
export const uid = (prefix = 'f') => `${prefix}-${++idSeq}`;

/**
 * h('button', { class: 'btn', on: { click: fn } }, 'Label')
 * attrs: class, text, on:{event:fn}, dataset:{}, any other attribute (false/null skipped, true → "").
 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key === 'on') for (const [ev, fn] of Object.entries(value)) el.addEventListener(ev, fn);
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key === 'value' && 'value' in el) el.value = value;
    else if (key === 'checked' || key === 'selected' || key === 'disabled') el[key] = Boolean(value);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  append(el, children);
  return el;
}

export function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

export function clear(el) { while (el.firstChild) el.firstChild.remove(); return el; }

// ---------- Page building blocks ----------

export function pageHeader({ title, help, crumbs, actions }) {
  return h('div', { class: 'page-head' },
    h('div', {},
      crumbs ? h('p', { class: 'crumbs' }, crumbs) : null,
      h('h1', { tabindex: '-1' }, title),
      help ? h('p', { class: 'help' }, help) : null,
    ),
    actions ? h('div', { class: 'actions' }, actions) : null,
  );
}

export function badge(code, { title } = {}) {
  const info = statusInfo(code);
  return h('span', { class: `badge badge-${info.tone}`, title: title ?? (info.meaning || null) }, info.label);
}

export function emptyState(title, text, action) {
  return h('div', { class: 'empty' }, h('h3', {}, title), text ? h('p', {}, text) : null, action ?? null);
}

export function loading(text = 'Loading…') {
  return h('p', { class: 'loading', role: 'status' }, text);
}

export function errorBox(err, { title } = {}) {
  // Only show details that read as sentences (validation messages), not raw ids.
  const details = detailMessages(err?.details).filter((d) => !d.startsWith('{'));
  return h('div', { class: 'alert alert-bad', role: 'alert' },
    h('p', {}, h('strong', {}, title ?? 'Something went wrong.'), ' ', err?.message ?? String(err)),
    details.length ? h('ul', {}, details.map((d) => h('li', {}, d))) : null,
  );
}

export function alertBox(tone, ...children) {
  return h('div', { class: `alert alert-${tone}`, role: tone === 'bad' ? 'alert' : null }, children);
}

export function dl(pairs) {
  return h('dl', { class: 'dl' },
    pairs.filter(Boolean).map(([k, v]) => [h('dt', {}, k), h('dd', {}, v === null || v === undefined || v === '' ? '—' : v)]));
}

export function time(value) {
  return h('time', { datetime: value ?? '' }, formatDateTime(value));
}

export function externalLink(url, text) {
  if (!url) return '—';
  let safe = null;
  try {
    const u = new URL(url);
    if (u.protocol === 'http:' || u.protocol === 'https:') safe = u.href;
  } catch { /* not a URL */ }
  if (!safe) return String(url);
  return h('a', { href: safe, target: '_blank', rel: 'noopener noreferrer' }, text ?? url);
}

// ---------- Forms ----------

/** Labelled form field. input: an element (input/select/textarea). */
export function field(label, input, hint) {
  if (!input.id) input.id = uid();
  const hintEl = hint ? h('p', { class: 'hint', id: `${input.id}-hint` }, hint) : null;
  if (hintEl) input.setAttribute('aria-describedby', hintEl.id);
  return h('div', { class: 'field' }, h('label', { for: input.id }, label), hintEl, input);
}

export function select(name, options, value) {
  return h('select', { name },
    options.map(([v, label]) => h('option', { value: v, selected: String(v) === String(value ?? '') }, label)));
}

/** Read a form into a plain object of trimmed strings. */
export function formValues(form) {
  const out = {};
  for (const [k, v] of new FormData(form).entries()) {
    if (typeof v === 'string') out[k] = v.trim();
  }
  return out;
}

/** Disable a button while an async action runs. Returns the action's result. */
export async function busy(button, label, fn) {
  const old = button.textContent;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  if (label) button.textContent = label;
  try { return await fn(); }
  finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
    button.textContent = old;
  }
}

// ---------- Feedback ----------

/** Ask the sidebar to re-read its counters after an action changed them. */
export function refreshCounts() { window.dispatchEvent(new Event('webpilot:counts')); }


export function toast(message, { tone = 'info' } = {}) {
  const region = document.getElementById('toasts');
  const el = h('div', { class: `toast${tone === 'bad' ? ' toast-bad' : ''}` }, message);
  region.append(el);
  setTimeout(() => el.remove(), tone === 'bad' ? 9000 : 5000);
}

/**
 * Accessible confirmation dialog (native <dialog>, keyboard + focus handled by the browser).
 * Resolves true when confirmed. `acknowledge` adds a checkbox that must be ticked first.
 */
export function confirmDialog({ title, body, confirmLabel = 'Confirm', danger = false, acknowledge }) {
  return new Promise((resolve) => {
    const titleId = uid('dlg');
    const confirmBtn = h('button', { type: 'submit', class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, value: 'yes' }, confirmLabel);
    const cancelBtn = h('button', { type: 'button', class: 'btn', on: { click: () => dialog.close('no') } }, 'Cancel');
    let ack = null;
    if (acknowledge) {
      ack = h('input', { type: 'checkbox', required: true });
      confirmBtn.disabled = true;
      ack.addEventListener('change', () => { confirmBtn.disabled = !ack.checked; });
    }
    const form = h('form', { method: 'dialog' },
      h('div', { class: 'dialog-body' },
        h('h2', { id: titleId }, title),
        body,
        ack ? h('label', { class: 'check' }, ack, h('span', {}, acknowledge)) : null,
      ),
      h('div', { class: 'dialog-actions' }, cancelBtn, confirmBtn),
    );
    const dialog = h('dialog', { 'aria-labelledby': titleId }, form);
    dialog.addEventListener('close', () => {
      resolve(dialog.returnValue === 'yes');
      dialog.remove();
    });
    document.body.append(dialog);
    dialog.showModal();
    cancelBtn.focus(); // Safe default: Enter does not confirm by accident.
  });
}

// ---------- Pagination ----------

export function pager({ page, pageSize, total }, onPage) {
  const pages = Math.max(1, Math.ceil(total / (pageSize || 25)));
  if (total <= pageSize) return h('p', { class: 'pager' }, `${total} ${total === 1 ? 'item' : 'items'}`);
  return h('nav', { class: 'pager', 'aria-label': 'Pagination' },
    h('span', {}, `Page ${page} of ${pages} · ${total} items`),
    h('span', { class: 'actions' },
      h('button', { type: 'button', class: 'btn btn-sm', disabled: page <= 1, on: { click: () => onPage(page - 1) } }, '← Previous'),
      h('button', { type: 'button', class: 'btn btn-sm', disabled: page >= pages, on: { click: () => onPage(page + 1) } }, 'Next →'),
    ),
  );
}

// ---------- Generic JSON rendering (AI analysis, proposal content, scope) ----------

const TITLE_KEYS = ['title', 'heading', 'name'];
const BODY_KEYS = ['body', 'text', 'content', 'description', 'summary'];

function labelFor(key) {
  return String(key).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

/** Render unknown JSON as readable headings, paragraphs and lists. */
export function renderJson(value, depth = 0) {
  if (value === null || value === undefined || value === '') return h('p', { class: 'help' }, '—');
  if (typeof value !== 'object') return h('p', {}, String(value));
  if (Array.isArray(value)) {
    if (!value.length) return h('p', { class: 'help' }, 'None');
    if (value.every((v) => typeof v !== 'object' || v === null)) return h('ul', {}, value.map((v) => h('li', {}, String(v))));
    return h('div', {}, value.map((v) => renderJson(v, depth + 1)));
  }
  const titleKey = TITLE_KEYS.find((k) => typeof value[k] === 'string');
  const bodyKey = BODY_KEYS.find((k) => k in value);
  const heading = depth < 2 ? 'h3' : 'h4';
  if (titleKey && bodyKey) {
    const rest = Object.entries(value).filter(([k]) => k !== titleKey && k !== bodyKey);
    return h('div', { class: 'json-section' },
      h(heading, {}, value[titleKey]),
      renderJson(value[bodyKey], depth + 1),
      rest.map(([k, v]) => [h('p', {}, h('strong', {}, `${labelFor(k)}: `)), renderJson(v, depth + 1)]));
  }
  return h('div', { class: 'json-section' },
    Object.entries(value).map(([k, v]) => [h(heading, {}, labelFor(k)), renderJson(v, depth + 1)]));
}

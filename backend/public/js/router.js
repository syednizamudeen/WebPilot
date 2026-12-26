// Hash router: "#/path?query". Each route's view is
//   async render(container, { params, query }) → optional cleanup function
// The cleanup runs when the user navigates away (used to stop polling).
import { parseHash, matchRoute } from './format.js';
import { h, clear, errorBox } from './ui.js';

const routes = [];
let mainEl = null;
let cleanup = null;
let renderSeq = 0;
let afterRender = () => {};
let listening = false;

export function addRoute(pattern, view, { nav, title } = {}) {
  routes.push({ pattern, view, nav, title });
}

export function navigate(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

export function currentQuery() { return parseHash(location.hash).query; }

/** Change query params without adding a history entry for every keystroke/page change. */
export function setQuery(params) {
  const { path, query } = parseHash(location.hash);
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') query.delete(k);
    else query.set(k, String(v));
  }
  const q = query.toString();
  navigate(`#${path}${q ? `?${q}` : ''}`);
}

export async function render() {
  if (!mainEl) return;
  const { path, query } = parseHash(location.hash);
  let match = null;
  for (const route of routes) {
    const params = matchRoute(route.pattern, path);
    if (params) { match = { route, params }; break; }
  }

  if (cleanup) { try { cleanup(); } catch { /* ignore */ } cleanup = null; }
  const seq = ++renderSeq;
  const container = h('div', {});
  clear(mainEl).append(container);

  document.querySelectorAll('[data-nav]').forEach((a) => {
    if (match && a.dataset.nav === match.route.nav) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });

  if (!match) {
    container.append(h('h1', { tabindex: '-1' }, 'Page not found'),
      h('p', {}, 'That address does not match any screen. ', h('a', { href: '#/overview' }, 'Go to the overview.')));
    focusHeading(container);
    return;
  }

  document.title = `${match.route.title ?? 'WebPilot'} · WebPilot SG`;
  try {
    const result = await match.route.view(container, { params: match.params, query });
    if (seq !== renderSeq) { if (typeof result === 'function') result(); return; }
    if (typeof result === 'function') cleanup = result;
  } catch (err) {
    if (seq !== renderSeq) return;
    clear(container).append(errorBox(err, { title: 'This page could not be loaded.' }));
  }
  focusHeading(container);
  afterRender(match.route);
}

function focusHeading(container) {
  const heading = container.querySelector('h1');
  if (heading && !document.querySelector('dialog[open]')) heading.focus({ preventScroll: false });
}

export function startRouter(main, { onAfterRender } = {}) {
  mainEl = main;
  if (onAfterRender) afterRender = onAfterRender;
  if (!listening) {
    listening = true;
    window.addEventListener('hashchange', () => {
      if (location.hash.startsWith('#/') || location.hash === '') render();
    });
  }
  if (!location.hash.startsWith('#/')) history.replaceState(null, '', '#/overview');
  render();
}

export function stopRouter() {
  if (cleanup) { try { cleanup(); } catch { /* ignore */ } cleanup = null; }
  renderSeq += 1;
  if (mainEl) clear(mainEl);
  mainEl = null;
}

// Pulls the few facts the client report needs out of a saved Lighthouse report.
// The report contains text from the audited website: treat every string as untrusted data.

const clip = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** 'missing' | 'weak' | 'ok' | null (not measured). Lighthouse lists one item per problem. */
function headerState(audit, missingPattern) {
  if (!audit || audit.scoreDisplayMode === 'error') return null;
  const items = audit.details?.items ?? [];
  if (items.some((i) => missingPattern.test(String(i?.description ?? '')))) return 'missing';
  return items.length ? 'weak' : 'ok';
}

const passState = (audit) => (typeof audit?.score === 'number' ? audit.score >= 0.9 : null);

// Text this close to its background was almost certainly measured while fading in or
// hidden, so it is not credible enough to show to a client.
const MIN_CREDIBLE_CONTRAST = 1.3;

function contrastExample(audit) {
  for (const item of audit?.details?.items ?? []) {
    const m = /contrast of ([\d.]+) \(foreground color: (#[0-9a-f]{6}), background color: (#[0-9a-f]{6})/i.exec(item?.node?.explanation ?? '');
    if (m && Number(m[1]) >= MIN_CREDIBLE_CONTRAST) return { ratio: Number(m[1]), color: m[2], background: m[3], text: clip(item.node.nodeLabel, 40) };
  }
  return null;
}

/** Returns null when there is no usable report. */
export function lighthouseFacts(lhr) {
  const a = lhr?.audits;
  if (!a) return null;
  return {
    mainContentMs: num(a['largest-contentful-paint']?.numericValue),
    serverResponseMs: num(a['server-response-time']?.numericValue),
    blockingFiles: a['render-blocking-insight']?.details?.items?.length ?? 0,
    tapTargetsOk: passState(a['target-size']),
    searchAllowed: passState(a['is-crawlable']),
    linkNamesOk: passState(a['link-name']),
    contrast: contrastExample(a['color-contrast']),
    headers: {
      hsts: headerState(a['has-hsts'], /^No HSTS header found/i),
      csp: headerState(a['csp-xss'], /^No CSP found/i),
      frame: headerState(a['clickjacking-mitigation'], /^No frame control policy found/i),
      coop: headerState(a['origin-isolation'], /^No COOP header found/i),
    },
    outsideCompanies: Array.isArray(lhr.entities)
      ? [...new Set(lhr.entities.filter((e) => e && !e.isFirstParty)
        // Lighthouse lists each Google product separately; owners know one company.
        .map((e) => (/\bGoogle\b/.test(e.name) ? 'Google' : clip(e.name, 40))).filter(Boolean))]
      : null,
  };
}

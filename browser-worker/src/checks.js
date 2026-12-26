// Rule-based checks. Input is data collected from the page (untrusted); output is findings.
// Page text is only ever copied into `evidence` (truncated) — never interpreted.

/** Strip control characters and cap length. */
export function clean(value, max = 300) {
  if (value === null || value === undefined) return null;
  // eslint-disable-next-line no-control-regex
  return String(value).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Runs inside the page (Playwright evaluate). Must be self-contained. */
export function collectPageData() {
  const text = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  const meta = (name) => document.querySelector(`meta[name="${name}" i]`)?.getAttribute('content') ?? null;
  const headings = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')]
    .slice(0, 200)
    // A heading that is only a logo counts by its image description.
    .map((h) => ({ level: Number(h.tagName[1]), text: text(h) || (h.querySelector('img[alt]')?.alt ?? '').trim().slice(0, 300) }));
  const images = [...document.images];
  const missingAlt = images.filter((img) => !img.hasAttribute('alt'));
  const links = [...document.querySelectorAll('a[href]')].slice(0, 1000).map((a) => a.href);
  return {
    title: document.title ?? '',
    metaDescription: meta('description'),
    viewport: meta('viewport'),
    lang: document.documentElement.getAttribute('lang'),
    headings,
    imagesTotal: images.length,
    imagesMissingAlt: missingAlt.length,
    imagesMissingAltSamples: missingAlt.slice(0, 5).map((img) => img.currentSrc || img.src || ''),
    links,
  };
}

const f = (category, code, severity, title, evidence, recommendation) => ({
  category,
  code,
  severity,
  title,
  evidence,
  recommendation,
  source: 'rule',
});

export function pageFindings(data) {
  const out = [];
  const title = clean(data.title, 200) ?? '';
  if (!title) {
    out.push(f('seo', 'missing-title', 'HIGH', 'Page has no title', { title: null },
      'Add a descriptive <title> (about 30–60 characters) naming the business and what it offers.'));
  } else if (title.length < 10 || title.length > 70) {
    out.push(f('seo', 'title-length', 'LOW', `Page title is ${title.length < 10 ? 'very short' : 'long'} (${title.length} characters)`,
      { title, length: title.length }, 'Keep the title between roughly 30 and 60 characters so search results show it in full.'));
  }

  const desc = clean(data.metaDescription, 400);
  if (!desc) {
    out.push(f('seo', 'missing-meta-description', 'MEDIUM', 'Page has no meta description', { metaDescription: null },
      'Add a meta description (about 70–160 characters) summarising the page; search engines often show it under the title.'));
  } else if (desc.length < 50 || desc.length > 170) {
    out.push(f('seo', 'meta-description-length', 'LOW', `Meta description is ${desc.length < 50 ? 'short' : 'long'} (${desc.length} characters)`,
      { metaDescription: desc, length: desc.length }, 'Aim for roughly 70–160 characters.'));
  }

  const headings = (data.headings ?? []).map((h) => ({ level: h.level, text: clean(h.text, 150) }));
  const h1s = headings.filter((h) => h.level === 1);
  if (h1s.length === 0) {
    out.push(f('content', 'missing-h1', 'MEDIUM', 'Page has no main heading (H1)', { headingCount: headings.length },
      'Add one H1 that states what the page is about.'));
  } else if (!h1s.some((h) => h.text)) {
    out.push(f('content', 'empty-h1', 'MEDIUM', 'Main heading (H1) contains no text', { h1Count: h1s.length },
      'Put text in the H1 that states what the page is about.'));
  } else if (h1s.length > 1) {
    out.push(f('content', 'multiple-h1', 'LOW', `Page has ${h1s.length} H1 headings`, { h1: h1s.slice(0, 5).map((h) => h.text) },
      'Use a single H1 and structure the rest with H2/H3.'));
  }
  const skips = [];
  for (let i = 1; i < headings.length; i += 1) {
    if (headings[i].level > headings[i - 1].level + 1) skips.push(`H${headings[i - 1].level} → H${headings[i].level}`);
  }
  if (skips.length) {
    out.push(f('accessibility', 'heading-levels-skipped', 'LOW', 'Heading levels are skipped', { examples: skips.slice(0, 5) },
      'Do not jump heading levels (e.g. H2 straight to H4); screen-reader users navigate by headings.'));
  }

  const viewport = clean(data.viewport, 200);
  if (!viewport) {
    out.push(f('mobile', 'missing-viewport', 'HIGH', 'No mobile viewport meta tag', { viewport: null },
      'Add <meta name="viewport" content="width=device-width, initial-scale=1"> so the page scales on phones.'));
  } else if (!/width\s*=\s*device-width/i.test(viewport)) {
    out.push(f('mobile', 'viewport-not-responsive', 'MEDIUM', 'Viewport is not set to the device width', { viewport },
      'Use width=device-width in the viewport meta tag.'));
  }
  if (data.mobileHorizontalOverflow) {
    out.push(f('mobile', 'mobile-horizontal-scroll', 'MEDIUM', 'Page is wider than a phone screen',
      { scrollWidth: data.mobileHorizontalOverflow.scrollWidth, viewportWidth: data.mobileHorizontalOverflow.viewportWidth },
      'Make the layout responsive so visitors do not need to scroll sideways on mobile.'));
  }

  if (data.imagesMissingAlt > 0) {
    out.push(f('accessibility', 'images-missing-alt', data.imagesMissingAlt >= 5 ? 'MEDIUM' : 'LOW',
      `${data.imagesMissingAlt} of ${data.imagesTotal} images have no alt text`,
      { missing: data.imagesMissingAlt, total: data.imagesTotal, examples: (data.imagesMissingAltSamples ?? []).map((s) => clean(s, 200)) },
      'Add short alt text describing each meaningful image (use alt="" for purely decorative ones).'));
  }

  if (!data.lang) {
    out.push(f('accessibility', 'missing-lang', 'LOW', 'Page language is not declared', { lang: null },
      'Add lang="en" (or the right language) to the <html> element.'));
  }
  return out;
}

export function transportFindings({ requestedUrl, finalUrl, httpStatus, mixedContent }) {
  const out = [];
  const final = new URL(finalUrl);
  if (final.protocol !== 'https:') {
    out.push(f('security', 'no-https', 'HIGH', 'Site is not served over HTTPS', { requestedUrl, finalUrl },
      'Install a TLS certificate (free via most hosts / Let’s Encrypt) and redirect all HTTP traffic to HTTPS.'));
  } else if (new URL(requestedUrl).protocol === 'http:') {
    out.push(f('security', 'https-redirect', 'INFO', 'HTTP redirects to HTTPS', { requestedUrl, finalUrl }, null));
  }
  if (mixedContent?.length) {
    out.push(f('security', 'mixed-content', 'MEDIUM', `${mixedContent.length} resources load over insecure HTTP on an HTTPS page`,
      { examples: mixedContent.slice(0, 5).map((u) => clean(u, 200)) }, 'Load every image, script and stylesheet over HTTPS.'));
  }
  if (httpStatus >= 400) {
    out.push(f('content', 'page-error-status', 'HIGH', `Homepage returned HTTP ${httpStatus}`, { httpStatus, finalUrl },
      'Fix the server error so visitors and search engines can load the page.'));
  }
  return out;
}

export function linkFindings(results) {
  const broken = results.filter((r) => r.broken);
  if (!results.length) return [];
  if (!broken.length) {
    return [f('links', 'links-ok', 'INFO', `Checked ${results.length} internal links: none broken`, { checked: results.length }, null)];
  }
  return [
    f('links', 'broken-links', broken.length >= 3 ? 'HIGH' : 'MEDIUM', `${broken.length} of ${results.length} checked internal links are broken`,
      { checked: results.length, broken: broken.slice(0, 10).map((r) => ({ url: clean(r.url, 300), status: r.status ?? null, error: r.error ?? null })) },
      'Fix or remove links that return errors; broken links frustrate visitors and hurt SEO.'),
  ];
}

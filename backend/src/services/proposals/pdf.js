// Renders proposal content (from builder.js) to a PDF Buffer with PDFKit.
// Uses only the built-in Helvetica fonts; PDFKit wraps text and adds pages
// automatically, and headings move to a new page when there is little room left.
import PDFDocument from 'pdfkit';

// Same palette as the dashboard and the outreach email (services/email/template.js).
const COLORS = Object.freeze({
  text: '#1b2230', muted: '#5f6676', accent: '#0d5c58', accentSoft: '#e4efee', rule: '#d5dbe0', soft: '#f3f5f8',
  good: '#17693b', warn: '#80500a', bad: '#a3281f',
});
const GRADE_COLORS = Object.freeze({ A: COLORS.good, B: COLORS.good, C: COLORS.warn, D: COLORS.bad, F: COLORS.bad });
const STATUS = Object.freeze({
  yes: { label: 'Yes', color: COLORS.good, mark: 'tick' },
  good: { label: 'Good', color: COLORS.good, mark: 'tick' },
  mostly: { label: 'Mostly', color: COLORS.warn, mark: 'dash' },
  partly: { label: 'Partly', color: COLORS.warn, mark: 'dash' },
  check: { label: 'Check', color: COLORS.warn, mark: 'dash' },
  no: { label: 'No', color: COLORS.bad, mark: 'cross' },
  missing: { label: 'Missing', color: COLORS.bad, mark: 'cross' },
  problem: { label: 'Problem', color: COLORS.bad, mark: 'cross' },
  unknown: { label: 'Not checked', color: COLORS.muted, mark: null },
});
const SEVERITY_COLORS = Object.freeze({
  CRITICAL: '#b42318',
  HIGH: '#c4320a',
  MEDIUM: '#b54708',
  LOW: '#475467',
  INFO: '#667085',
});

// Built-in PDF fonts only cover WinAnsi (Latin-1 plus a few symbols).
const WIN_ANSI_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');
export function pdfSafe(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .normalize('NFC')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
    .replace(/[^\n\u0020-\u007E\u00A0-\u00FF]/g, (ch) => (WIN_ANSI_EXTRA.has(ch) ? ch : '?'));
}

function formatDate(iso) {
  if (!iso) return 'not recorded';
  return new Date(iso).toLocaleDateString('en-SG', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Singapore' });
}

// WCAG relative luminance and contrast ratio, for the readable-text example.
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const luminance = (c) => {
  const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrastRatio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
/** Same colour, darkened (or lightened) until it is comfortably readable on the background. */
export function readableColor(color, background) {
  const bg = rgb(background);
  const target = contrastRatio([0, 0, 0], bg) >= contrastRatio([255, 255, 255], bg) ? 0 : 255;
  let c = rgb(color);
  for (let i = 0; i < 40 && contrastRatio(c, bg) < 6; i += 1) c = c.map((v) => Math.round(v + (target - v) * 0.12));
  return `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/** `phoneScreenshot` is an optional PNG buffer shown on the first page. */
export function renderProposalPdf(content, { phoneScreenshot = null } = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 51, bottom: 60, left: 51, right: 51 },
      bufferPages: true,
      info: {
        Title: pdfSafe(`Website health report for ${content.business.name}`),
        Author: pdfSafe(content.preparedBy),
        Subject: 'Website health check and care plan proposal',
      },
    });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const left = doc.page.margins.left;
    const bottomLimit = () => doc.page.height - doc.page.margins.bottom;
    const ensureSpace = (needed) => {
      if (doc.y + needed > bottomLimit()) doc.addPage();
    };
    const text = (str, opts = {}) => {
      // `inset` shifts the whole block right (PDFKit's `indent` only affects the first line).
      const { font = 'Helvetica', size = 10, color = COLORS.text, gap = 4, inset = 0, ...rest } = opts;
      doc.font(font).fontSize(size).fillColor(color).text(pdfSafe(str), left + inset, doc.y, { width: width - inset, ...rest });
      if (gap) doc.moveDown(gap / 10);
    };
    const heading = (str) => {
      ensureSpace(80);
      doc.moveDown(0.6);
      text(str, { font: 'Helvetica-Bold', size: 15, color: COLORS.accent, gap: 2 });
      const y = doc.y;
      doc.moveTo(left, y).lineTo(left + width, y).lineWidth(0.7).strokeColor(COLORS.rule).stroke();
      doc.moveDown(0.5);
    };
    const subheading = (str) => {
      ensureSpace(50);
      text(str, { font: 'Helvetica-Bold', size: 11.5, gap: 2 });
    };
    const bullets = (items, opts = {}) => {
      for (const item of items) {
        ensureSpace(24);
        text(`•  ${item}`, { ...opts, gap: 2 });
      }
    };

    const newPage = (title) => {
      doc.addPage();
      text(title, { font: 'Helvetica-Bold', size: 22, color: COLORS.accent, gap: 5 });
    };
    // The built-in fonts have no tick or cross, so the marks are drawn.
    const statusMark = (key, x, y) => {
      const s = STATUS[key] ?? STATUS.unknown;
      doc.lineWidth(1.4).strokeColor(s.color);
      if (s.mark === 'tick') doc.moveTo(x, y + 5).lineTo(x + 2.8, y + 8).lineTo(x + 8, y + 1.5).stroke();
      if (s.mark === 'cross') doc.moveTo(x + 1, y + 1.5).lineTo(x + 7.5, y + 8).moveTo(x + 7.5, y + 1.5).lineTo(x + 1, y + 8).stroke();
      if (s.mark === 'dash') doc.moveTo(x + 1, y + 5).lineTo(x + 7.5, y + 5).stroke();
      doc.font('Helvetica-Bold').fontSize(10).fillColor(s.color).text(s.label, x + (s.mark ? 12 : 0), y, { lineBreak: false });
    };
    /** Rows of [label, status, explanation, optional technical term]. */
    const statusTable = (rows, pad = 7) => {
      const labelWidth = width * 0.38;
      const textLeft = left + labelWidth + 82;
      const textWidth = width - labelWidth - 82;
      for (const [label, status, explanation, term] of rows) {
        const body = pdfSafe(explanation);
        doc.font('Helvetica-Bold').fontSize(10);
        const labelHeight = doc.heightOfString(pdfSafe(label), { width: labelWidth - 10 });
        doc.font('Helvetica').fontSize(10);
        const bodyHeight = doc.heightOfString(body, { width: textWidth });
        const height = Math.max(labelHeight, bodyHeight + (term ? 11 : 0)) + pad * 2;
        ensureSpace(height);
        const top = doc.y;
        doc.moveTo(left, top).lineTo(left + width, top).lineWidth(0.7).strokeColor(COLORS.rule).stroke();
        const y = top + pad;
        doc.font('Helvetica-Bold').fontSize(10).fillColor(COLORS.text).text(pdfSafe(label), left, y, { width: labelWidth - 10 });
        statusMark(status, left + labelWidth, y);
        doc.font('Helvetica').fontSize(10).fillColor(COLORS.text).text(body, textLeft, y, { width: textWidth });
        if (term) doc.fontSize(8).fillColor(COLORS.muted).text(pdfSafe(term), textLeft, y + bodyHeight + 1, { width: textWidth });
        doc.x = left;
        doc.y = top + height;
      }
    };
    const note = (strong, rest, { size = 9.5, fill = COLORS.soft } = {}) => {
      doc.font('Helvetica-Bold').fontSize(size); // bold is wider, so mixed text always fits
      const height = doc.heightOfString(pdfSafe(`${strong} ${rest}`), { width: width - 32 }) + 23;
      ensureSpace(height + 10);
      const y = doc.y + 6;
      doc.roundedRect(left, y, width, height, 5).fill(fill);
      doc.font('Helvetica-Bold').fontSize(size).fillColor(COLORS.text).text(pdfSafe(strong), left + 16, y + 13, { width: width - 32, continued: true });
      doc.font('Helvetica').text(` ${pdfSafe(rest)}`);
      doc.x = left;
      doc.y = y + height + 6;
    };

    // ---- 1. Summary ------------------------------------------------------
    const { report } = content;
    const site = String(content.business.domain ?? content.audit.url).replace(/^https?:\/\//, '').replace(/\/$/, '');
    doc.font('Helvetica-Bold').fontSize(15).fillColor(COLORS.accent).text(pdfSafe(content.brand), left, 51, { width: width / 2 });
    doc.font('Helvetica').fontSize(9).fillColor(COLORS.muted)
      .text(pdfSafe(`Website health report for ${content.business.name}\n${site}, checked ${formatDate(content.audit.completedAt)}`), left + width / 2, 51, { width: width / 2, align: 'right' });

    const heroTop = Math.max(doc.y, 80) + 24;
    let shotBottom = heroTop;
    let heroWidth = width;
    if (phoneScreenshot) {
      const w = 132;
      const x = left + width - w;
      try {
        const image = doc.openImage(phoneScreenshot);
        const height = Math.min((w * image.height) / image.width, 290);
        doc.save().roundedRect(x, heroTop, w, height, 9).clip().image(image, x, heroTop, { width: w }).restore();
        doc.roundedRect(x, heroTop, w, height, 9).lineWidth(3).strokeColor(COLORS.text).stroke();
        doc.font('Helvetica').fontSize(8.5).fillColor(COLORS.muted).text('Your home page on a phone', x, heroTop + height + 7, { width: w });
        shotBottom = doc.y;
        heroWidth = width - w - 30;
      } catch {
        // An unreadable screenshot must not stop the proposal.
      }
    }
    doc.font('Helvetica-Bold').fontSize(23).fillColor(COLORS.accent).text(pdfSafe(report.headline), left, heroTop, { width: heroWidth, lineGap: 1 });
    const gradeTop = doc.y + 22;
    const gradeSize = 74;
    if (report.grade) {
      doc.roundedRect(left, gradeTop, gradeSize, gradeSize, 8).fill(GRADE_COLORS[report.grade]);
      doc.font('Helvetica-Bold').fontSize(48).fillColor('#ffffff').text(report.grade, left, gradeTop + 15, { width: gradeSize, align: 'center', lineBreak: false });
    }
    const noteLeft = report.grade ? left + gradeSize + 17 : left;
    const noteWidth = heroWidth - (noteLeft - left);
    doc.font('Helvetica-Bold').fontSize(11).fillColor(COLORS.text).text('Overall grade', noteLeft, gradeTop + (report.grade ? 18 : 0), { width: noteWidth });
    doc.font('Helvetica').fontSize(10.5).text(pdfSafe(report.gradeNote), noteLeft, doc.y + 2, { width: noteWidth });
    doc.x = left;
    doc.y = Math.max(doc.y, shotBottom, gradeTop + (report.grade ? gradeSize : 0)) + 26;

    subheading(`${report.answers.length === 5 ? 'Five' : 'Four'} questions every owner asks`);
    doc.moveDown(0.2);
    statusTable(report.answers.map((a) => [a.question, a.status, a.text]), 10);

    // ---- 2. Fix first ------------------------------------------------------
    const bar = (label, ms, scale, color) => {
      const y = doc.y;
      const barLeft = left + 62;
      const full = width - 62 - 50;
      doc.font('Helvetica').fontSize(10).fillColor(COLORS.text).text(label, left, y + 4, { lineBreak: false });
      doc.roundedRect(barLeft, y, Math.max(4, (full * ms) / scale), 17, 2).fill(color);
      doc.font('Helvetica-Bold').fillColor(COLORS.text).text(`${(ms / 1000).toFixed(1)} s`, barLeft + full + 10, y + 4, { lineBreak: false });
      doc.x = left;
      doc.y = y + 22;
    };
    const contrastSample = ({ color, background, ratio, text: sample }) => {
      const words = pdfSafe(sample).trim();
      const shown = words && !words.includes('?') ? words : 'Sample text';
      const y = doc.y;
      const w = (width - 14) / 2;
      [[color, `Now: contrast ${ratio.toFixed(1)} to 1`], [readableColor(color, background), 'Stronger: easier to read']].forEach(([fill, caption], i) => {
        const x = left + i * (w + 14);
        doc.roundedRect(x, y, w, 30, 4).lineWidth(0.7).fillAndStroke(background, COLORS.rule);
        doc.font('Helvetica').fontSize(9).fillColor(fill).text(shown, x + 8, y + 11, { width: w - 16, height: 11, align: 'center', ellipsis: true });
        doc.fontSize(8.5).fillColor(COLORS.muted).text(caption, x, y + 35, { width: w, align: 'center' });
      });
      doc.x = left;
      doc.y = y + 54;
    };
    const fact = (label, value) => {
      if (!value) return;
      const inset = 96;
      doc.font('Helvetica').fontSize(10);
      ensureSpace(doc.heightOfString(pdfSafe(value), { width: width - inset }) + 5);
      const y = doc.y;
      doc.font('Helvetica-Bold').fillColor(COLORS.text).text(label, left, y, { width: inset - 8 });
      doc.font('Helvetica').text(pdfSafe(value), left + inset, y, { width: width - inset });
      doc.x = left;
      doc.y += 5;
    };
    const fixes = report.topFixes;
    if (fixes.length) {
      newPage(fixes.length === 1 ? 'Fix this first' : `Fix these ${fixes.length === 2 ? 'two' : 'three'} first`);
      fixes.forEach((f, i) => {
        ensureSpace(150);
        if (i) {
          doc.moveTo(left, doc.y + 8).lineTo(left + width, doc.y + 8).lineWidth(0.7).strokeColor(COLORS.rule).stroke();
          doc.y += 26;
        }
        text(`${i + 1}. ${f.title}`, { font: 'Helvetica-Bold', size: 14, gap: 5 });
        if ((f.id === 'very-slow' || f.id === 'slow') && report.speed) {
          bar('Your site', report.speed.mainContentMs, report.speed.mainContentMs, f.id === 'slow' ? COLORS.warn : COLORS.bad);
          bar('Good', report.speed.goodMs, report.speed.mainContentMs, COLORS.good);
          text('Time until the main content appears, in a simulated test of a phone on a slow mobile connection.', { size: 8.5, color: COLORS.muted, gap: 6 });
        }
        if (f.id === 'low-contrast' && report.contrast) contrastSample(report.contrast);
        fact('Why it matters', f.why);
        fact('What we found', f.found);
        fact('How to fix it', f.fix);
      });
    }

    // ---- Other pages (same page as the fixes when there is room) ----------------
    const rowsOf = (rows) => rows.map((r) => [r.label, r.status, r.text, r.term]);
    const checkedText = report.pagesChecked > 1 ? `${report.pagesChecked} pages` : 'your home page';
    if (report.pageRows.length) {
      if (fixes.length) {
        ensureSpace(190);
        doc.moveDown(1);
        heading('Your other important pages');
      } else newPage('Your other important pages');
      text('Each page was opened once, as on a phone. The speed test covers only your home page.', { color: COLORS.muted, gap: 6 });
      statusTable(rowsOf(report.pageRows));
    }

    // ---- 3. Security ---------------------------------------------------------
    const securityAnswer = report.answers.find((a) => a.question.includes('security'));
    newPage('How well protected is your website?');
    note(`${(STATUS[securityAnswer.status] ?? STATUS.unknown).label}.`, securityAnswer.text, { size: 12, fill: COLORS.accentSoft });
    doc.moveDown(0.8);
    statusTable(rowsOf(report.securityRows));
    if (report.safetyRows.length) {
      doc.moveDown(1);
      subheading('Website and email safety');
      statusTable(rowsOf(report.safetyRows));
    }
    doc.moveDown(0.6);
    note('What this check covers.', `We only looked at ${checkedText} and public records, as any visitor can. We did not try to break in, so this is not a guarantee that the site is secure. A full security test needs your written permission and a qualified specialist.`);

    // ---- 4. Google and next steps ----------------------------------------------
    const hasAi = report.aiRows.length > 0;
    newPage(hasAi ? 'Can customers find you?' : 'Can customers find you on Google?');
    if (hasAi) subheading('On Google');
    statusTable(rowsOf(report.searchRows));
    if (hasAi) {
      doc.moveDown(1);
      subheading('In AI answers, such as ChatGPT and Google AI');
      statusTable(rowsOf(report.aiRows));
    }
    doc.moveDown(0.6);
    if (hasAi) note('No one can promise a position on Google or in AI answers.', 'There is no official standard for AI search, so this shows how ready your site is.');
    else note('No one can promise a position on Google.', 'These are the basics that help Google understand and show your site.');
    heading('What happens next');
    content.nextSteps.forEach((step, i) => {
      ensureSpace(24);
      text(`${i + 1}. ${step}`, { gap: 3 });
    });

    // ---- 5. Recommended plan (configured package) ----------------------
    const plan = content.recommendedPlan;
    newPage('Recommended care plan');
    text(`${plan.name} — ${plan.priceDisplay}`, { font: 'Helvetica-Bold', size: 13, gap: 2 });
    text(plan.scope.summary, { gap: 4 });
    const s = plan.scope;
    bullets([
      `Pages covered: up to ${s.pagesCovered}`,
      `Content changes: up to ${s.contentChanges.perMonth} per month, up to ${s.contentChanges.maxMinutesEach} minutes each${s.contentChanges.rollsOver ? '' : ' (unused changes do not roll over)'}`,
      `Health checks: ${s.healthChecks}`,
      `Response window: ${s.responseWindow}`,
      `Backups: ${s.backups}`,
      `Hosting: ${s.hostingResponsibility}`,
      `Minimum term: ${s.minimumTermMonths} months`,
    ]);
    subheading('Included');
    bullets(s.includes);
    subheading('Not included');
    bullets(s.exclusions, { color: COLORS.muted });
    subheading('Urgent or extra work');
    text(s.emergencyWork.note, { gap: 4 });
    text('Larger jobs, such as rebuilding slow pages, are not part of the plan and are quoted separately.', { gap: 4 });

    // ---- Notes ---------------------------------------------------------
    heading('Important notes');
    bullets(content.notes, { size: 8.5, color: COLORS.muted });

    // ---- 6. Technical details (for whoever fixes the site) ---------------
    const found = content.whatWeFound;
    newPage('Technical details');
    text('For your web developer: every result recorded by the check, with its evidence.', { color: COLORS.muted });
    text(
      Object.entries(found.scoreLabels)
        .filter(([key]) => key !== 'overall')
        .map(([key, label]) => `${label}: ${found.scores[key] ?? 'not measured'}${found.scores[key] != null ? '/100' : ''}`)
        .join('     '),
      { font: 'Helvetica-Bold', gap: 8 },
    );
    if (!found.findings.length) text('No specific issues were recorded.');
    // The category scores are already listed in the line above.
    for (const f of found.findings.filter(({ code }) => !/^lighthouse-.+-score$/.test(code))) {
      ensureSpace(60);
      const y = doc.y;
      doc.font('Helvetica-Bold').fontSize(8).fillColor(SEVERITY_COLORS[f.severity] ?? COLORS.muted).text(f.severity, left, y, { width: 60 });
      doc.font('Helvetica-Bold').fontSize(10).fillColor(COLORS.text).text(pdfSafe(f.title), left + 62, y, { width: width - 62 });
      const sub = { inset: 62, size: 9, gap: 1 };
      if (f.evidence) text(`Evidence: ${f.evidence}`, { ...sub, color: COLORS.muted });
      if (f.recommendation) text(`Suggested fix: ${f.recommendation}`, sub);
      text(`Category: ${f.category} · Source: ${f.source} · Code: ${f.code}`, { ...sub, size: 7.5, color: COLORS.muted, gap: 4 });
    }

    // ---- Footer on every page -----------------------------------------
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i += 1) {
      doc.switchToPage(i);
      const savedBottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0; // writing inside the margin must not add a page
      doc
        .font('Helvetica')
        .fontSize(7.5)
        .fillColor(COLORS.muted)
        .text(
          pdfSafe(`${content.preparedBy} — Website health report for ${content.business.name} — Page ${i + 1} of ${range.count}`),
          left,
          doc.page.height - 40,
          { width, align: 'center', lineBreak: false },
        );
      doc.page.margins.bottom = savedBottom;
    }

    doc.end();
  });
}

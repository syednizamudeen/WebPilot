// Branded, mobile-friendly HTML version of an outreach email.
// Built from the same plain text the operator approves, so the wording always matches.
// Email rules: tables + inline styles (Outlook, Gmail), no images, no tracking, no web fonts.
import { config } from '../../config/index.js';

const TAGLINE = 'Website health checks and care plans';
const FONT = 'font-family:Arial,Helvetica,sans-serif;';
// Same palette as the dashboard (public/css/app.css) and the proposal PDF.
const C = { ink: '#1b2230', muted: '#5f6676', line: '#dde2e8', bg: '#f3f5f8', primary: '#0d5c58', soft: '#e3f0ee', softInk: '#094744' };
const SIGN_OFF = /^(kind |best |warm )?(regards|wishes)|^(yours )?sincerely|^thank(s| you)\b/i;

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Splits text into paragraphs and "- " lists. */
export function parseBody(text) {
  const blocks = [];
  let current = null;
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) { current = null; continue; }
    const item = /^[-•*]\s+(.+)/.exec(line);
    const type = item ? 'list' : 'text';
    if (current?.type !== type) { current = { type, lines: [] }; blocks.push(current); }
    current.lines.push(item ? item[1] : line);
  }
  return blocks;
}

const paragraph = (lines) => `<p style="margin:0 0 16px;${FONT}font-size:16px;line-height:1.6;color:${C.ink};">${lines.map(escapeHtml).join('<br>')}</p>`;

function listCard(items, heading) {
  const head = heading
    ? `<tr><td style="padding:10px 16px;background:${C.soft};${FONT}font-size:14px;font-weight:bold;color:${C.softInk};">${escapeHtml(heading)}</td></tr>`
    : '';
  const rows = items.map((item, i) => `<tr><td style="padding:12px 16px;${i || heading ? `border-top:1px solid ${C.line};` : ''}${FONT}font-size:15px;line-height:1.5;color:${C.ink};">${escapeHtml(item)}</td></tr>`);
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;border:1px solid ${C.line};border-collapse:separate;border-radius:8px;">${head}${rows.join('')}</table>`;
}

function replyButton(subject) {
  const href = `mailto:${config.MAIL_FROM_ADDRESS}?subject=${encodeURIComponent(`Re: ${subject}`)}`;
  return `<table role="presentation" class="btn" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 24px;"><tr><td align="center" bgcolor="${C.primary}" style="border-radius:6px;background:${C.primary};"><a href="${escapeHtml(href)}" style="display:block;padding:13px 24px;${FONT}font-size:16px;font-weight:bold;color:#ffffff;text-decoration:none;">Reply for the full report</a></td></tr></table>`;
}

/** @param {{subject: string, bodyText: string, footerLines: string[], unsubscribeUrl: string}} email */
export function renderEmailHtml({ subject, bodyText, footerLines, unsubscribeUrl }) {
  const blocks = parseBody(bodyText);
  const firstList = blocks.findIndex((b) => b.type === 'list');
  // The button goes above the sign-off, or at the end if there is none.
  const signOff = blocks.findLastIndex((b) => b.type === 'text' && SIGN_OFF.test(b.lines[0]));
  const buttonAt = signOff === -1 ? blocks.length : signOff;
  const parts = blocks.map((b, i) => (b.type === 'list' ? listCard(b.lines, i === firstList ? 'What we noticed' : null) : paragraph(b.lines)));
  parts.splice(buttonAt, 0, replyButton(subject));

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(subject)}</title>
<style>
:root { color-scheme: light; }
@media only screen and (max-width: 600px) {
  .outer { padding: 0 !important; }
  .card { border-radius: 0 !important; border-left: 0 !important; border-right: 0 !important; }
  .pad { padding-left: 20px !important; padding-right: 20px !important; }
  .btn { width: 100% !important; }
}
</style>
</head>
<body style="margin:0;padding:0;background:${C.bg};-webkit-text-size-adjust:100%;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.bg}"><tr><td class="outer" align="center" style="padding:24px 12px;">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" class="card" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="max-width:600px;background:#ffffff;border:1px solid ${C.line};border-top:4px solid ${C.primary};border-collapse:separate;border-radius:0 0 8px 8px;text-align:left;">
<tr><td class="pad" style="padding:20px 32px;border-bottom:1px solid ${C.line};${FONT}">
<div style="font-size:20px;line-height:1.3;font-weight:bold;color:${C.primary};">${escapeHtml(config.MAIL_FROM_NAME)}</div>
<div style="font-size:13px;line-height:1.5;color:${C.muted};">${escapeHtml(TAGLINE)}</div>
</td></tr>
<tr><td class="pad" style="padding:28px 32px 12px;overflow-wrap:anywhere;word-break:break-word;">
${parts.join('\n')}
</td></tr>
<tr><td class="pad" bgcolor="${C.bg}" style="padding:20px 32px;background:${C.bg};border-top:1px solid ${C.line};border-radius:0 0 8px 8px;${FONT}font-size:12px;line-height:1.6;color:${C.muted};overflow-wrap:anywhere;word-break:break-word;">
${footerLines.map(escapeHtml).join('<br>')}<br><br>
<a href="${escapeHtml(unsubscribeUrl)}" style="color:${C.primary};text-decoration:underline;">Unsubscribe</a> or reply STOP to stop all further emails from us.
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body>
</html>
`;
}

// Phase 7 — public (no auth) routes: unsubscribe pages and the inbound-email webhook.
// Mounted at "/" before /api, so rate limiters are attached per route, never router-wide.
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { config } from '../config/index.js';
import { HttpError } from '../lib/http-errors.js';
import { safeEqual } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { verifyUnsubscribeToken } from '../services/email/unsubscribe-token.js';
import { applyOptOut } from '../services/outreach/suppression.js';
import { parseAddress, recordReply } from '../services/outreach/replies.js';

const router = Router();

const unsubscribeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
});
const webhookLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
});

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// No inline script (helmet CSP). Inline style attributes are allowed by helmet's default CSP.
function page(title, bodyHtml) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${escapeHtml(title)}</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#222;line-height:1.5}
button{font-size:1rem;padding:.6rem 1.2rem;border:0;border-radius:6px;background:#1f5fbf;color:#fff;cursor:pointer}</style>
</head><body>${bodyHtml}</body></html>`;
}

function invalidTokenPage(res) {
  res
    .status(400)
    .type('html')
    .send(
      page(
        'Invalid unsubscribe link',
        `<h1>This unsubscribe link is not valid</h1><p>The link may have been copied incompletely. You can also reply <strong>STOP</strong> to our email, or write to ${escapeHtml(config.MAIL_FROM_ADDRESS)}, and we will remove you.</p>`,
      ),
    );
}

router.get('/unsubscribe/:token', unsubscribeLimiter, (req, res) => {
  const email = verifyUnsubscribeToken(req.params.token);
  if (!email) return invalidTokenPage(res);
  res.type('html').send(
    page(
      'Unsubscribe',
      `<h1>Unsubscribe</h1>
<p>Stop all further emails from ${escapeHtml(config.MAIL_SENDER_IDENTITY)} to <strong>${escapeHtml(email)}</strong>?</p>
<form method="post" action="/unsubscribe/${encodeURIComponent(req.params.token)}"><button type="submit">Unsubscribe me</button></form>`,
    ),
  );
});

// Also serves RFC 8058 one-click unsubscribe (List-Unsubscribe-Post).
router.post('/unsubscribe/:token', unsubscribeLimiter, async (req, res) => {
  const email = verifyUnsubscribeToken(req.params.token);
  if (!email) return invalidTokenPage(res);
  await applyOptOut(email, { reason: 'Unsubscribed via email link', source: 'unsubscribe-link', actor: 'recipient' });
  res
    .type('html')
    .send(
      page(
        'You have been unsubscribed',
        `<h1>You have been unsubscribed</h1><p><strong>${escapeHtml(email)}</strong> will not receive any further emails from ${escapeHtml(config.MAIL_SENDER_IDENTITY)}.</p>`,
      ),
    );
});

function requireWebhookToken(req, _res, next) {
  if (!safeEqual(req.get('x-webhook-token') ?? '', config.INBOUND_WEBHOOK_TOKEN)) {
    return next(new HttpError(401, 'Invalid webhook token'));
  }
  next();
}

const inboundSchema = z.object({
  from: z
    .string()
    .max(500)
    .transform(parseAddress)
    .pipe(z.string().email('from must contain a valid email address')),
  subject: z.string().max(1000).optional(),
  text: z.string().max(100000).default(''),
  inReplyTo: z.string().max(1000).optional(),
  messageId: z.string().max(1000).optional(),
});

router.post('/webhooks/inbound-email', webhookLimiter, requireWebhookToken, validate(inboundSchema), async (req, res) => {
  const { from, subject, text, inReplyTo, messageId } = req.valid.body;
  const { reply, duplicate } = await recordReply(
    { fromEmail: from, subject, bodyText: text, inReplyTo, providerMessageId: messageId },
    'webhook',
  );
  res.status(duplicate ? 200 : 202).json({ id: reply.id, duplicate });
});

export default router;

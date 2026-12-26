// Nodemailer transport. In development SMTP_* points at Mailpit (localhost:1025),
// which never delivers to the internet. Sending to any other SMTP host requires
// OUTREACH_LIVE_SENDING=true (checked here AND in the pre-send checks).
import nodemailer from 'nodemailer';
import { config } from '../../config/index.js';

const LOCAL_SMTP_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'mailpit']);

export function isLocalSmtpHost(host) {
  return LOCAL_SMTP_HOSTS.has(String(host ?? '').trim().toLowerCase());
}

/** True when sending is allowed with these settings. */
export function liveSendingAllowed({ host = config.SMTP_HOST, live = config.OUTREACH_LIVE_SENDING } = {}) {
  return isLocalSmtpHost(host) || live === true;
}

let transport;

export function getTransport() {
  transport ??= nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_SECURE,
    ...(config.SMTP_USER ? { auth: { user: config.SMTP_USER, pass: config.SMTP_PASS } } : {}),
    // Mailpit has no TLS; real providers should use SMTP_SECURE or STARTTLS.
    ignoreTLS: isLocalSmtpHost(config.SMTP_HOST),
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
  });
  return transport;
}

/** Send one composed email (see compose.js). Returns { messageId }. */
export async function sendEmail(composed) {
  if (!liveSendingAllowed()) {
    throw new Error('Live sending is disabled: SMTP_HOST is not local and OUTREACH_LIVE_SENDING is false');
  }
  const info = await getTransport().sendMail({
    to: composed.to,
    from: composed.from,
    subject: composed.subject,
    text: composed.text,
    html: composed.html,
    headers: composed.headers,
  });
  return { messageId: info.messageId };
}

export function closeTransport() {
  transport?.close();
  transport = undefined;
}

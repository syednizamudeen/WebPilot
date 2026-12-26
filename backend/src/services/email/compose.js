// Builds the exact email that will be sent: operator-approved body + compliance footer.
// The same function powers GET /api/outreach/:id/preview and the send job, so the
// preview is always what goes out.
import { config } from '../../config/index.js';
import { renderEmailHtml } from './template.js';
import { signUnsubscribeToken } from './unsubscribe-token.js';

export function unsubscribeUrl(email) {
  return `${config.APP_BASE_URL.replace(/\/+$/, '')}/unsubscribe/${signUnsubscribeToken(email)}`;
}

// Who sent this and why: shared by the plain-text and HTML versions.
function identityLines({ contactSource }) {
  return [
    `Sent by ${config.MAIL_SENDER_IDENTITY} (${config.MAIL_FROM_ADDRESS}).`,
    'You are receiving this one-off business email because your business contact details are publicly listed' +
      (contactSource ? ` (we found them at: ${contactSource})` : '') +
      ' and we reviewed your public website.',
  ];
}

export function buildFooter({ recipientEmail, contactSource }) {
  const lines = [
    '--',
    ...identityLines({ contactSource }),
    `To stop all further emails from us, open this link: ${unsubscribeUrl(recipientEmail)}`,
    'or reply STOP to this email.',
  ];
  return lines.join('\n');
}

export function fromHeader() {
  return { name: config.MAIL_FROM_NAME, address: config.MAIL_FROM_ADDRESS };
}

/** @param {{recipientEmail: string, recipientName?: string|null, subject: string, bodyText: string, contactSource?: string|null}} message */
export function composeEmail(message) {
  const url = unsubscribeUrl(message.recipientEmail);
  const from = fromHeader();
  return {
    to: message.recipientName ? `${message.recipientName} <${message.recipientEmail}>` : message.recipientEmail,
    from: `${from.name} <${from.address}>`,
    subject: message.subject,
    text: `${message.bodyText.trimEnd()}\n\n${buildFooter(message)}\n`,
    html: renderEmailHtml({
      subject: message.subject,
      bodyText: message.bodyText,
      footerLines: identityLines(message),
      unsubscribeUrl: url,
    }),
    headers: {
      'List-Unsubscribe': `<${url}>, <mailto:${config.MAIL_FROM_ADDRESS}?subject=unsubscribe>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  };
}

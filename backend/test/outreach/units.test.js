import { describe, it, expect } from 'vitest';
import { signUnsubscribeToken, verifyUnsubscribeToken } from '../../src/services/email/unsubscribe-token.js';
import { detectOptOut, parseAddress } from '../../src/services/outreach/replies.js';
import { composeEmail } from '../../src/services/email/compose.js';
import { liveSendingAllowed, isLocalSmtpHost } from '../../src/services/email/transport.js';

const SECRET = 'x'.repeat(40);

describe('unsubscribe token', () => {
  it('round-trips and lower-cases', () => {
    const t = signUnsubscribeToken('Someone@Example.TEST', SECRET);
    expect(verifyUnsubscribeToken(t, SECRET)).toBe('someone@example.test');
  });
  it('rejects tampering, wrong secret and junk', () => {
    const t = signUnsubscribeToken('a@b.test', SECRET);
    const [, sig] = t.split('.');
    expect(verifyUnsubscribeToken(`${Buffer.from('c@b.test').toString('base64url')}.${sig}`, SECRET)).toBeNull();
    expect(verifyUnsubscribeToken(t, 'y'.repeat(40))).toBeNull();
    expect(verifyUnsubscribeToken(`${t}A`, SECRET)).toBeNull();
    expect(verifyUnsubscribeToken('', SECRET)).toBeNull();
    expect(verifyUnsubscribeToken('.', SECRET)).toBeNull();
    expect(verifyUnsubscribeToken(undefined, SECRET)).toBeNull();
  });
});

describe('detectOptOut', () => {
  it.each([
    ['', 'STOP'],
    ['', 'stop.\n\nsent from my phone'],
    ['STOP', ''],
    ['Re: STOP', 'thanks'],
    ['', 'Please unsubscribe me'],
    ['', 'please remove me from your list'],
    ['', 'Do not contact us again'],
    ['', "don't email me"],
    ['', 'I want to opt out'],
    ['', 'Stop emailing us.'],
    ['Unsubscribe', 'hi'],
  ])('opt-out: subject=%j body=%j', (s, b) => expect(detectOptOut(s, b)).toBe(true));

  it.each([
    ['Re: website', 'Yes, interested. Can you stop by on Monday?'],
    ['Re: website', 'How much is it?'],
    ['Re: website', 'Sounds good\n\n> To stop all further emails, open this link: https://x/unsubscribe/abc\n> or reply STOP to this email.'],
    ['Re: website', 'Sounds good\n\nOn Mon, 1 Jan 2027, WebPilot wrote:\nunsubscribe link here'],
  ])('not opt-out: subject=%j body=%j', (s, b) => expect(detectOptOut(s, b)).toBe(false));
});

describe('helpers', () => {
  it('parseAddress', () => {
    expect(parseAddress('Pat <Pat@X.test>')).toBe('pat@x.test');
    expect(parseAddress(' pat@x.test ')).toBe('pat@x.test');
  });
  it('live sending guard', () => {
    expect(isLocalSmtpHost('Mailpit')).toBe(true);
    expect(liveSendingAllowed({ host: 'localhost', live: false })).toBe(true);
    expect(liveSendingAllowed({ host: 'smtp.provider.test', live: false })).toBe(false);
    expect(liveSendingAllowed({ host: 'smtp.provider.test', live: true })).toBe(true);
  });
});

describe('branded HTML email', () => {
  const compose = (bodyText) => composeEmail({ recipientEmail: 'pat@x.test', subject: 'Ideas & "fixes"', bodyText, contactSource: 'Directory' });

  it('keeps the approved wording, lists findings and puts the reply button above the sign-off', () => {
    const { html, text } = compose('Hi Pat,\n\nWe found:\n\n- Slow page\n- Low contrast\n\nHappy to help.\n\nKind regards,\nWebPilot SG');
    for (const part of ['Hi Pat,', 'Slow page', 'Low contrast', 'Happy to help.']) {
      expect(html).toContain(part);
      expect(text).toContain(part);
    }
    expect(html).toContain('What we noticed');
    expect(html).not.toContain('- Slow page');
    const at = ['Happy to help.', 'Reply for the full report', 'Kind regards,'].map((t) => html.indexOf(t));
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it('escapes text, and has no scripts, images or tracking', () => {
    const { html } = compose('<script>alert(1)</script> <img src=x onerror=alert(1)> Tom & Co');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('Tom &amp; Co');
    expect(html).not.toMatch(/<script|<img/i);
    expect(html).toContain('<title>Ideas &amp; &quot;fixes&quot;</title>');
  });

  it('adapts to phones', () => {
    const { html } = compose('Hello');
    expect(html).toContain('width=device-width');
    expect(html).toContain('@media only screen and (max-width: 600px)');
  });
});

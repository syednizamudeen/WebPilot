// Unsubscribe tokens: base64url(email) + "." + base64url(HMAC-SHA256(email, UNSUBSCRIBE_SECRET)).
// Tokens never expire: an unsubscribe link must keep working for as long as the email exists.
import crypto from 'node:crypto';
import { config } from '../../config/index.js';

function hmac(email, secret) {
  return crypto.createHmac('sha256', secret).update(email).digest('base64url');
}

export function normaliseEmail(email) {
  return String(email ?? '').trim().toLowerCase();
}

export function signUnsubscribeToken(email, secret = config.UNSUBSCRIBE_SECRET) {
  const normalised = normaliseEmail(email);
  return `${Buffer.from(normalised, 'utf8').toString('base64url')}.${hmac(normalised, secret)}`;
}

/** Returns the (lower-case) email the token was issued for, or null if the token is invalid. */
export function verifyUnsubscribeToken(token, secret = config.UNSUBSCRIBE_SECRET) {
  if (typeof token !== 'string' || token.length > 1000) return null;
  const dot = token.lastIndexOf('.');
  if (dot <= 0 || dot === token.length - 1) return null;
  const encodedEmail = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  if (!/^[A-Za-z0-9_-]+$/.test(encodedEmail) || !/^[A-Za-z0-9_-]+$/.test(signature)) return null;

  const email = Buffer.from(encodedEmail, 'base64url').toString('utf8');
  // Reject non-canonical encodings so one email has exactly one valid token.
  if (Buffer.from(email, 'utf8').toString('base64url') !== encodedEmail) return null;
  if (email !== normaliseEmail(email) || !email.includes('@')) return null;

  const expected = Buffer.from(hmac(email, secret));
  const given = Buffer.from(signature);
  if (expected.length !== given.length) return null;
  return crypto.timingSafeEqual(expected, given) ? email : null;
}

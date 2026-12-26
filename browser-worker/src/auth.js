import crypto from 'node:crypto';

/** Constant-time check of "Authorization: Bearer <token>". */
export function tokenMatches(header, token) {
  if (typeof header !== 'string' || !header.startsWith('Bearer ') || !token) return false;
  const a = crypto.createHash('sha256').update(header.slice(7).trim()).digest();
  const b = crypto.createHash('sha256').update(token).digest();
  return crypto.timingSafeEqual(a, b);
}

// Two ways to authenticate:
//  1. API clients:  "Authorization: Bearer <WEBPILOT_API_KEY>"   (no cookies → no CSRF risk)
//  2. Dashboard:    signed session cookie set by POST /auth/login. Every
//     state-changing request must also send header "X-CSRF-Token: <token>"
//     (the token is returned by /auth/login and /auth/me).
import crypto from 'node:crypto';
import { config } from '../config/index.js';
import { HttpError } from '../lib/http-errors.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function requireAuth(req, _res, next) {
  const header = req.get('authorization') ?? '';
  if (header.startsWith('Bearer ')) {
    if (safeEqual(header.slice(7).trim(), config.WEBPILOT_API_KEY)) {
      req.auth = { kind: 'apiKey' };
      return next();
    }
    return next(new HttpError(401, 'Invalid API key'));
  }

  if (req.session?.operator === true) {
    if (!SAFE_METHODS.has(req.method) && !safeEqual(req.get('x-csrf-token') ?? '', req.session.csrf ?? '')) {
      return next(new HttpError(403, 'Missing or invalid CSRF token'));
    }
    req.auth = { kind: 'session' };
    return next();
  }

  return next(new HttpError(401, 'Authentication required'));
}

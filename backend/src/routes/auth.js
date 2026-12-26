// Dashboard login. Single operator; password comes from OPERATOR_PASSWORD in .env.
import crypto from 'node:crypto';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { config } from '../config/index.js';
import { safeEqual } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { HttpError } from '../lib/http-errors.js';
import { logActivity } from '../lib/activity.js';

const router = Router();

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false });

router.post('/login', loginLimiter, validate(z.object({ password: z.string().min(1).max(512) })), async (req, res, next) => {
  if (!safeEqual(req.valid.body.password, config.OPERATOR_PASSWORD)) {
    await logActivity({ actor: 'operator', action: 'auth.login_failed' });
    return next(new HttpError(401, 'Incorrect password'));
  }
  req.session.operator = true;
  req.session.csrf = crypto.randomBytes(32).toString('hex');
  await logActivity({ actor: 'operator', action: 'auth.login' });
  res.json({ authenticated: true, csrfToken: req.session.csrf });
});

router.post('/logout', (req, res) => {
  req.session = null;
  res.json({ authenticated: false });
});

router.get('/me', (req, res) => {
  if (req.session?.operator === true) return res.json({ authenticated: true, csrfToken: req.session.csrf });
  res.json({ authenticated: false });
});

export default router;

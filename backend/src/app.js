// Express application. Each phase owns its router file; this file only wires them.
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import cookieSession from 'cookie-session';
import { pinoHttp } from 'pino-http';
import { config } from './config/index.js';
import { logger } from './lib/logger.js';
import { requireAuth } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/error.js';

import healthRouter from './routes/health.js';
import authRouter from './routes/auth.js';
import activityRouter from './routes/activity.js';
import dashboardRouter from './routes/dashboard.js'; // Phase 3
import businessesRouter from './routes/businesses.js'; // Phase 3/4
import auditsRouter from './routes/audits.js'; // Phase 5
import proposalsRouter from './routes/proposals.js'; // Phase 6
import outreachRouter from './routes/outreach.js'; // Phase 7
import repliesRouter from './routes/replies.js'; // Phase 7
import suppressionRouter from './routes/suppression.js'; // Phase 7
import publicRouter from './routes/public.js'; // Phase 7 (unsubscribe, inbound webhook)
import settingsRouter from './routes/settings.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // Behind an HTTPS reverse proxy (production) this must be set so secure cookies,
  // rate limits and client IPs work. Never trust proxies that are not yours.
  app.set('trust proxy', config.TRUST_PROXY || false);

  // Safari applies upgrade-insecure-requests to http://localhost too, which blocks the
  // dashboard's CSS/JS. Keep it in production (HTTPS) only.
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: { upgradeInsecureRequests: config.isProduction ? [] : null },
      },
    }),
  );
  app.use(pinoHttp({ logger, autoLogging: !config.isTest }));
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));
  app.use(
    cookieSession({
      name: 'webpilot_session',
      keys: [config.SESSION_SECRET],
      httpOnly: true,
      sameSite: 'strict',
      secure: config.isProduction,
      maxAge: 12 * 60 * 60 * 1000,
    }),
  );

  app.use('/health', healthRouter);
  app.use('/auth', authRouter);
  app.use('/', publicRouter);

  // Operator dashboard (static files, Phase 7 UI).
  app.use('/app', express.static(path.join(config.backendRoot, 'public'), { index: 'index.html' }));
  app.get('/', (_req, res) => res.redirect('/app/'));

  const api = express.Router();
  api.use(rateLimit({ windowMs: 60 * 1000, limit: 300, standardHeaders: 'draft-8', legacyHeaders: false }));
  api.use(requireAuth);
  api.use('/dashboard', dashboardRouter);
  api.use('/activity', activityRouter);
  api.use('/businesses', businessesRouter);
  api.use('/audits', auditsRouter);
  api.use('/proposals', proposalsRouter);
  api.use('/outreach', outreachRouter);
  api.use('/replies', repliesRouter);
  api.use('/suppression', suppressionRouter);
  api.use('/settings', settingsRouter);
  app.use('/api', api);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

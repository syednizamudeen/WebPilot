// Read-only, non-secret settings the dashboard shows (test mode, daily limit, connections).
import { Router } from 'express';
import { config } from '../config/index.js';
import { isLocalSmtpHost, liveSendingAllowed } from '../services/email/transport.js';

const router = Router();

router.get('/', (_req, res) => {
  const localSmtp = isLocalSmtpHost(config.SMTP_HOST);
  res.json({
    // True only when emails can actually reach real inboxes.
    realEmailSending: !localSmtp && liveSendingAllowed(),
    localTestInbox: localSmtp,
    dailySendLimit: config.OUTREACH_DAILY_SEND_LIMIT,
    twentyConnected: config.twentyEnabled,
    crmUrl: config.crmUrl,
    ollamaModel: config.OLLAMA_MODEL,
  });
});

export default router;

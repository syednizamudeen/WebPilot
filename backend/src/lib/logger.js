import pino from 'pino';
import { config } from '../config/index.js';

export const logger = pino({
  level: config.isTest ? 'silent' : config.LOG_LEVEL,
  // Never log secrets or message bodies.
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["x-csrf-token"]',
      'req.headers["x-webhook-token"]',
      '*.password',
      '*.apiKey',
      '*.token',
    ],
    censor: '[redacted]',
  },
});

import { createApp } from './app.js';
import { config } from './config/index.js';
import { logger } from './lib/logger.js';
import { prisma } from './lib/prisma.js';
import { closeQueues } from './lib/queues.js';

const app = createApp();
const server = app.listen(config.PORT, () => {
  logger.info(`WebPilot API listening on ${config.APP_BASE_URL} (port ${config.PORT})`);
});

async function shutdown(signal) {
  logger.info({ signal }, 'shutting down');
  server.close();
  await closeQueues();
  await prisma.$disconnect();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

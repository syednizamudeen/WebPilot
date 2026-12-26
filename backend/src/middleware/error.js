import { HttpError } from '../lib/http-errors.js';
import { logger } from '../lib/logger.js';

export function notFoundHandler(_req, _res, next) {
  next(new HttpError(404, 'Route not found'));
}

// Uniform error body: { error: { message, details? } }
export function errorHandler(err, req, res, _next) {
  let status = err instanceof HttpError ? err.status : err.status ?? err.statusCode ?? 500;
  // Prisma "record not found" → 404, unique violation → 409
  if (err?.code === 'P2025') status = 404;
  if (err?.code === 'P2002') status = 409;
  if (status >= 500) logger.error({ err, path: req.path }, 'unhandled error');
  const message = status >= 500 ? 'Internal server error' : err.message;
  res.status(status).json({ error: { message, ...(err.details ? { details: err.details } : {}) } });
}

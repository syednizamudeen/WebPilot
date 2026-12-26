import { badRequest } from '../lib/http-errors.js';

/**
 * Validate req[part] with a zod schema; replaces it with the parsed value
 * (stored on req.valid[part], since Express 5 makes req.query read-only).
 */
export const validate = (schema, part = 'body') => (req, _res, next) => {
  const result = schema.safeParse(req[part]);
  if (!result.success) {
    return next(
      badRequest(
        'Validation failed',
        result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      ),
    );
  }
  req.valid ??= {};
  req.valid[part] = result.data;
  next();
};

// GET /api/activity?who=&topic=&page=&pageSize= — the full activity log, newest first.
import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { pageQuery, paging } from '../services/outreach/pagination.js';
import { listActivity, WHO, TOPICS } from '../services/activity.js';

const router = Router();
const listQuery = z.object({ who: z.enum(Object.keys(WHO)).optional(), topic: z.enum(Object.keys(TOPICS)).optional(), ...pageQuery });

router.get('/', validate(listQuery, 'query'), async (req, res) => {
  const { who, topic, page, pageSize } = req.valid.query;
  res.json({ ...(await listActivity({ who, topic, ...paging({ page, pageSize }) })), page, pageSize });
});

export default router;

import { z } from 'zod';

export const pageQuery = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
};

export const paging = ({ page, pageSize }) => ({ skip: (page - 1) * pageSize, take: pageSize });

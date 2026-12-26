// Controlled local storage for screenshots, Lighthouse reports and proposal PDFs.
// All paths stored in the database are RELATIVE to config.storageDir.
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config/index.js';

export const STORAGE_AREAS = Object.freeze(['screenshots', 'reports', 'proposals']);

/** Resolve a relative storage path safely (no traversal outside storageDir). */
export function resolveStoragePath(relativePath) {
  const full = path.resolve(config.storageDir, relativePath);
  if (!full.startsWith(config.storageDir + path.sep)) {
    throw new Error('Storage path escapes storage directory');
  }
  return full;
}

/** Write a file into an area; returns the relative path to store in the DB. */
export async function writeStorageFile(area, fileName, data) {
  if (!STORAGE_AREAS.includes(area)) throw new Error(`Unknown storage area: ${area}`);
  if (!/^[A-Za-z0-9._-]+$/.test(fileName)) throw new Error('Unsafe file name');
  const relative = `${area}/${fileName}`;
  const full = resolveStoragePath(relative);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, data);
  return relative;
}

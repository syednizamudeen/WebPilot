// The dashboard is served as static files and must work under Helmet's default CSP
// (no inline scripts, inline event handlers or external resources).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';

const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public');
const app = createApp();

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

describe('dashboard static files', () => {
  it('serves the shell and its module entry point', async () => {
    const html = await request(app).get('/app/');
    expect(html.status).toBe(200);
    expect(html.text).toContain('js/main.js');
    const js = await request(app).get('/app/js/main.js');
    expect(js.status).toBe(200);
    expect(js.headers['content-type']).toMatch(/javascript/);
  });

  it('contains no inline scripts, inline handlers, inline styles or external URLs in markup', () => {
    const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
    expect(html).not.toMatch(/\son[a-z]+=/i);
    expect(html).not.toMatch(/\sstyle=/i);
    expect(html).not.toMatch(/(src|href)="https?:\/\/(?!localhost)/i);
  });

  it('never uses innerHTML or eval in dashboard scripts', () => {
    for (const file of walk(path.join(publicDir, 'js'))) {
      const src = fs.readFileSync(file, 'utf8');
      expect(src, file).not.toMatch(/\.innerHTML\s*=|\binsertAdjacentHTML\b|\beval\(|new Function\(/);
    }
  });
});

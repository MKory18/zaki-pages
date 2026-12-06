// The admin as an installable app (PWA): its manifest, icons and service worker, all under /admin/ on the deployment's own host.
// Nothing here touches the landing pages: a custom page domain answers 404 for all of it, and the worker's scope is /admin/.
import { Hono } from 'hono';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { onPrimaryHost } from './oauth.ts';

export const pwaApp = new Hono();
// Per path, not `*`: this app is mounted at '/', and a catch-all guard would also answer 404 for the custom domains' pages.
for (const p of ['/admin/manifest.webmanifest', '/admin/icons/*', '/admin/sw.js']) pwaApp.use(p, async (c, next) => (onPrimaryHost(c) ? next() : c.notFound()));

const ADMIN = 'dist/admin';
const ICON = /^(any|maskable)-(192|512)\.png$/;

pwaApp.get('/admin/manifest.webmanifest', (c) => {
  const f = `${ADMIN}/manifest.webmanifest`;
  if (!existsSync(f)) return c.notFound();
  c.header('Content-Type', 'application/manifest+json; charset=utf-8');
  c.header('Cache-Control', 'public, max-age=3600');
  return c.body(readFileSync(f));
});

pwaApp.get('/admin/icons/:file', (c) => {
  const name = c.req.param('file');
  const f = `${ADMIN}/icons/${name}`;
  if (!ICON.test(name) || !existsSync(f)) return c.notFound();
  c.header('Content-Type', 'image/png');
  c.header('Cache-Control', 'public, max-age=86400');
  return c.body(readFileSync(f));
});

// The worker's source carries a build stamp: the hash of the built admin page, which names every hashed file. A deploy that
// changes any admin file changes the stamp, so browsers fetch a "different" worker and swap it in. Never cached by the browser.
pwaApp.get('/admin/sw.js', (c) => {
  const index = `${ADMIN}/index.html`;
  if (!existsSync(index) || !existsSync('src/pwa/sw.js')) return c.notFound();
  const build = createHash('sha256').update(readFileSync(index)).digest('hex').slice(0, 12);
  c.header('Content-Type', 'text/javascript; charset=utf-8');
  c.header('Cache-Control', 'no-cache');
  return c.body(readFileSync('src/pwa/sw.js', 'utf8').replace('__BUILD__', build));
});

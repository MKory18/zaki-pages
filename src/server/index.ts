import { Hono, type Context, type Next } from 'hono';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { compress } from 'hono/compress';
import { existsSync, readFileSync } from 'node:fs';
import { config } from './config.ts';
import { get, run, uid } from './db.ts';
import { hashPassword } from './secrets.ts';
import { publicApp } from './public.ts';
import { adminApp } from './admin.ts';
import { pwaApp } from './pwa.ts';
import './admin-home.ts';
import './admin-capi.ts';
import './admin-conversions.ts';
import './admin-analytics.ts';
import './admin-telegram.ts';
import './import-youcan.ts';
import './chat-routes.ts';
import { attachCalls } from './chat-call.ts';
import './admin-assistant.ts';
import './admin-products.ts';
import './admin-store.ts';
import './admin-apps.ts';
import './admin-system-tokens.ts';
import './admin-radd.ts';
import { oauthApp } from './oauth.ts';
import { apiV1 } from './api-v1.ts';
import { startJobs } from './services.ts';

function bootstrap() {
  if (get('SELECT 1 x FROM users LIMIT 1')) return;
  if (!config.bootstrapEmail || config.bootstrapPassword.length < 10) {
    console.error('[boot] No users yet. Set ADMIN_EMAIL and ADMIN_PASSWORD (10+ chars) in .env');
    process.exit(1);
  }
  const ws = uid();
  run('INSERT INTO workspaces(id,name,created_at) VALUES(?,?,?)', ws, 'زكي', Date.now());
  run(`INSERT INTO users(id,workspace_id,email,pass,role,created_at) VALUES(?,?,?,?,'owner',?)`, uid(), ws, config.bootstrapEmail.toLowerCase(), hashPassword(config.bootstrapPassword), Date.now());
  console.log(`[boot] owner created: ${config.bootstrapEmail}`);
}
bootstrap();

const app = new Hono();
app.use('*', compress());

const adminHeaders = { 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff' };

// Named by their content, so a found file never changes. A missing one must not be remembered:
// during a deploy the old and new servers answer side by side for a few seconds.
const forever = async (c: Context, next: Next) => { await next(); c.header('Cache-Control', c.res.status === 200 ? 'public, max-age=31536000, immutable' : 'no-store'); };
app.use('/a/*', forever);
app.use('/a/*', serveStatic({ root: 'dist/public', rewriteRequestPath: (p) => p.replace(/^\/a/, '') }));
app.use('/m/*', async (c, next) => { await forever(c, next); c.header('X-Content-Type-Options', 'nosniff'); });
app.use('/m/*', serveStatic({ root: `${config.dataDir}/media`, rewriteRequestPath: (p) => p.replace(/^\/m/, '') }));

// Fonts cut down to one page's letters: named by their content, so they never change.
app.use('/a/fs/*', serveStatic({ root: `${config.dataDir}/fonts`, rewriteRequestPath: (p) => p.replace(/^\/a\/fs/, '') }));

app.route('/admin-api', adminApp);

app.use('/admin/assets/*', serveStatic({ root: 'dist/admin', rewriteRequestPath: (p) => p.replace(/^\/admin/, '') }));
app.route('/', pwaApp); // manifest, icons and service worker: before the catch-all below
app.get('/admin', (c) => c.redirect('/admin/'));
app.get('/admin/*', (c) => {
  if (!existsSync('dist/admin/index.html')) return c.text('Admin UI not built. Run: npm run build', 503);
  Object.entries(adminHeaders).forEach(([k, v]) => c.header(k, v));
  c.header('Content-Security-Policy', `default-src 'self'; img-src 'self' data: https:${config.production ? '' : ' http:'}; style-src 'self' 'unsafe-inline'; frame-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`);
  return c.html(readFileSync('dist/admin/index.html', 'utf8'));
});

// Read-only API for other Zaki systems, and the OAuth that hands out its tokens: before the public pages.
app.route('/api/v1', apiV1);
app.route('/', oauthApp);
app.route('/', publicApp);
app.get('/', (c) => c.redirect('/admin/'));

startJobs();
const server = serve({ fetch: app.fetch, port: config.port }, (i) => console.log(`[zaki-pages] http://localhost:${i.port}/admin/`));
// «مكالمة سارة»: the chat's voice calls ride the same port (a WebSocket upgrade).
attachCalls(server as import('node:http').Server);

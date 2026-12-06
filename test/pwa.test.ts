// The admin as an installable app: the manifest is served with its fields, its icons exist at the sizes it claims,
// and the service worker answers nothing but the admin shell: never /api, /admin-api, /lp, /a or /m, and never stores them.
// Part 1 runs the real worker source in a sandbox with a fake Cache API; part 2 asks a real server process.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';

const ORIGIN = 'https://pages.test';
const swSource = readFileSync('src/pwa/sw.js', 'utf8');

// ── part 1: the worker, with a fake Cache API ──
type Req = { url: string; method: string; mode: string };
const html = (body = '<html></html>', extra: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, ...extra });
const js = (body = 'console.log(1)') => new Response(body, { status: 200, headers: { 'content-type': 'text/javascript' } });
const INDEX = '<link href="/admin/assets/index-abc.css" rel="stylesheet"><script src="/admin/assets/index-abc.js"></script><link rel="modulepreload" href="/admin/assets/chunk-1.js">';

function worker(net: (url: string) => Response | Promise<Response>, build = 'b1', shared?: Map<string, Map<string, Response>>) {
  const listeners: Record<string, (e: any) => void> = {};
  const store = shared ?? new Map<string, Map<string, Response>>();
  const asked: string[] = [];
  const key = (k: string) => new URL(k, ORIGIN).href;
  const caches = {
    async open(name: string) {
      if (!store.has(name)) store.set(name, new Map());
      const m = store.get(name)!;
      return { async put(k: string, r: Response) { m.set(key(k), r); }, async match(k: string) { return m.get(key(k))?.clone(); } };
    },
    async keys() { return [...store.keys()]; },
    async delete(name: string) { return store.delete(name); },
  };
  const fetch = async (r: string | Req) => { const url = key(typeof r === 'string' ? r : r.url); asked.push(url); return (await net(url)).clone(); };
  const self = { location: { origin: ORIGIN }, addEventListener: (t: string, f: (e: any) => void) => { listeners[t] = f; }, skipWaiting: async () => {}, clients: { claim: async () => {} } };
  vm.runInNewContext(swSource.replace('__BUILD__', build), { self, caches, fetch, URL, Response, Promise, Set, Map, RegExp, Array });
  const run = async (type: string) => { let p: Promise<unknown> = Promise.resolve(); await listeners[type]({ waitUntil: (x: Promise<unknown>) => { p = x; } }); await p; };
  /** What the worker does with a request: `handled` is false when it did not call respondWith, so the browser goes to the network by itself. */
  const fire = async (path: string, o: Partial<Req> = {}) => {
    const req: Req = { url: path.startsWith('http') ? path : ORIGIN + path, method: 'GET', mode: 'cors', ...o };
    let answer: Promise<Response> | undefined;
    listeners.fetch({ request: req, respondWith: (p: Promise<Response>) => { answer = p; } });
    return { handled: !!answer, response: answer ? await answer : undefined };
  };
  const cacheKeys = () => [...store.values()].flatMap((m) => [...m.keys()]);
  return { run, fire, store, asked, cacheKeys };
}

const UNTOUCHED: [string, Partial<Req>][] = [
  ['/admin-api/pages', {}], ['/admin-api/me', {}], ['/admin-api/analytics?days=7', {}], ['/admin-api/system-tokens', {}],
  ['/api/v1/command/snapshot?from=2026-01-01&to=2026-01-02', {}], ['/api/v1/orders', {}], ['/api/v1/leads/count', {}],
  ['/lp/honey-sidr', {}], ['/lp/honey-sidr', { mode: 'navigate' }], ['/lp-api/track', {}],
  ['/a/lp.123.js', {}], ['/a/f/cairo.woff2', {}], ['/m/photo.webp', {}], ['/health', {}], ['/robots.txt', {}], ['/sitemap.xml', {}],
  ['/oauth/authorize', { mode: 'navigate' }], ['/', { mode: 'navigate' }], ['/admin', { mode: 'navigate' }], ['/admin-api/login', { mode: 'navigate' }],
  ['/admin/sw.js', {}], ['/admin/manifest.webmanifest', {}], ['/admin/icons/any-192.png', {}],
  ['/admin/assets/index-abc.js', { method: 'POST' }], ['/admin/', { method: 'POST', mode: 'navigate' }],
  ['https://other.example/admin/assets/index-abc.js', {}], ['https://other.example/admin/', { mode: 'navigate' }], ['https://api.example/admin-api/pages', {}],
];

test('worker: /api, /admin-api, /lp, /a, /m and every non-GET or cross-origin request reach the network untouched and are never stored', async () => {
  const w = worker(() => js());
  for (const [path, o] of UNTOUCHED) {
    const r = await w.fire(path, o);
    assert.equal(r.handled, false, `${o.method ?? 'GET'} ${path} (${o.mode ?? 'cors'}) must not be answered by the worker`);
  }
  assert.deepEqual(w.asked, [], 'the worker fetched something for a request it must leave alone');
  assert.deepEqual(w.cacheKeys(), [], 'the worker stored something');
});

test('worker: the admin shell and its hashed files are the only things it answers, and the only things it stores', async () => {
  const net = (u: string) => (u.endsWith('/admin/') || u.includes('/admin/pages') ? html(INDEX) : js());
  const w = worker(net);
  await w.run('install');
  assert.deepEqual([...new Set(w.asked)].sort(), [`${ORIGIN}/admin/`, `${ORIGIN}/admin/assets/chunk-1.js`, `${ORIGIN}/admin/assets/index-abc.css`, `${ORIGIN}/admin/assets/index-abc.js`], 'the install fetches the page and the files it names, nothing else');
  // a long run over everything the app does
  for (const [path, o] of UNTOUCHED) await w.fire(path, o);
  await w.fire('/admin/pages', { mode: 'navigate' });
  await w.fire('/admin/assets/index-abc.js');
  await w.fire('/admin/assets/font-1.woff2');
  const keys = w.cacheKeys();
  assert.ok(keys.length >= 4);
  for (const k of keys) assert.ok(new URL(k).pathname.startsWith('/admin/') && !new URL(k).pathname.startsWith('/admin-api'), `stored ${k}`);
  assert.ok(!keys.some((k) => /\/(api|admin-api|lp|lp-api|a|m)\//.test(new URL(k).pathname)), 'something outside the shell was stored');
});

test('worker: hashed files come from the cache after the first load; a missing file (answered with the admin page) is never kept under its name', async () => {
  let hits = 0;
  const w = worker((u) => { hits++; return u.includes('missing') ? html(INDEX) : js(); });
  const a = await w.fire('/admin/assets/index-abc.js');
  assert.equal(a.handled, true); assert.equal(await a.response!.text(), 'console.log(1)');
  const b = await w.fire('/admin/assets/index-abc.js');
  assert.equal(await b.response!.text(), 'console.log(1)'); assert.equal(hits, 1, 'second load must not touch the network');
  const m = await w.fire('/admin/assets/missing-1.js');
  assert.match(m.response!.headers.get('content-type')!, /html/);
  await w.fire('/admin/assets/missing-1.js');
  assert.equal(hits, 3, 'the HTML answer for a missing file must be asked for again, not served from the cache');
  assert.ok(!w.cacheKeys().some((k) => k.includes('missing')));
});

test('worker: navigation is network first; the saved page is used only when the network is down; errors are not saved', async () => {
  let online = true; let body = '<p>v1</p>'; let status = 200;
  const w = worker(() => { if (!online) throw new TypeError('offline'); return html(body, { status }); });
  const nav = (p: string) => w.fire(p, { mode: 'navigate' });
  assert.equal(await (await nav('/admin/pages')).response!.text(), '<p>v1</p>');
  body = '<p>v2</p>';
  assert.equal(await (await nav('/admin/pages')).response!.text(), '<p>v2</p>', 'online: the fresh page, not the saved one');
  online = false;
  assert.equal(await (await nav('/admin/orders')).response!.text(), '<p>v2</p>', 'offline: the saved page, for any admin route');
  online = true; status = 500; body = 'boom';
  await nav('/admin/pages');
  online = false;
  assert.equal(await (await nav('/admin/pages')).response!.text(), '<p>v2</p>', 'a 500 must not replace the saved page');
  const empty = worker(() => { throw new TypeError('offline'); });
  const r = await empty.fire('/admin/pages', { mode: 'navigate' }).then((x) => x.response, (e) => e);
  assert.ok(r instanceof TypeError, 'nothing saved and offline: the network error stays an error');
});

test('worker: a new build takes over at once and removes the older shell caches, and only those', async () => {
  assert.ok(/skipWaiting\(\)/.test(swSource) && /clients\.claim\(\)/.test(swSource));
  const shared = new Map<string, Map<string, Response>>();
  const w1 = worker(() => html(INDEX), 'old1', shared);
  await w1.run('install'); await w1.run('activate');
  assert.ok(shared.has('zp-shell-old1'));
  shared.set('something-else', new Map());
  const w2 = worker(() => html(INDEX), 'new2', shared);
  await w2.run('install'); await w2.run('activate');
  assert.deepEqual([...shared.keys()].sort(), ['something-else', 'zp-shell-new2'], 'the old shell cache is gone, an unrelated cache is untouched');
});

// ── part 2: a real server ──
const PORT = 4983;
const BASE = `http://localhost:${PORT}`;
const dir = mkdtempSync(join(tmpdir(), 'zp-pwa-'));
let server: ChildProcess;
const env = {
  ...process.env, ZP_NO_DOTENV: '1', PORT: String(PORT), PUBLIC_BASE_URL: BASE, DATA_DIR: dir, APP_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  OMS_BASE_URL: 'http://localhost:1', OMS_API_KEY: 'k'.repeat(32), OMS_API_SECRET: 's'.repeat(32), OMS_WEBHOOK_SECRET: randomBytes(24).toString('hex'),
  ADMIN_EMAIL: 'o@x.co', ADMIN_PASSWORD: 'password-1234', TRUST_PROXY: 'true', AI_API_KEY: '', META_GRAPH_BASE: 'http://localhost:1', TELEGRAM_API_BASE: 'http://localhost:1',
};
before(async () => {
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server/index.ts'], { env, stdio: 'inherit' });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`${BASE}/health`)).ok) return; } catch { /* not up yet */ } await new Promise((r) => setTimeout(r, 150)); }
  throw new Error('server did not start');
});
after(() => { server?.kill(); try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ } });

const withHost = (path: string, host: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
  const r = request({ host: 'localhost', port: PORT, path, headers: { host } }, (res) => { let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve({ status: res.statusCode!, body: b })); });
  r.on('error', reject); r.end();
});
const png = (b: Buffer) => ({ sig: b.subarray(0, 8).toString('hex'), w: b.readUInt32BE(16), h: b.readUInt32BE(20) });

test('manifest: served as a web manifest with the fields Android needs', async () => {
  const r = await fetch(`${BASE}/admin/manifest.webmanifest`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type')!, /^application\/manifest\+json/);
  const m = await r.json() as any;
  assert.equal(m.name, 'Zaki Pages');
  assert.ok(m.short_name && m.short_name.length <= 12);
  assert.equal(m.display, 'standalone');
  assert.equal(m.dir, 'rtl');
  assert.equal(m.lang, 'ar');
  assert.ok(m.start_url.startsWith(m.scope), 'start_url must be inside scope');
  assert.equal(m.scope, '/admin/', 'the app is the admin only: the landing pages are outside its scope');
  assert.equal(m.id, m.start_url);
  assert.match(m.theme_color, /^#[0-9a-f]{6}$/i); assert.match(m.background_color, /^#[0-9a-f]{6}$/i);
  // the colours are the system's own, not new ones
  const page = readFileSync('admin/index.html', 'utf8');
  assert.equal(m.theme_color.toLowerCase(), /<meta name="theme-color" content="(#[0-9a-f]{6})"/i.exec(page)![1].toLowerCase());
  assert.equal(m.background_color.toLowerCase(), /--bg:(#[0-9a-f]{6})/i.exec(readFileSync('admin/src/styles.css', 'utf8'))![1].toLowerCase());
  // 192 and 512, each as «any» and «maskable»
  const have = new Set(m.icons.map((i: any) => `${i.purpose}:${i.sizes}`));
  for (const k of ['any:192x192', 'any:512x512', 'maskable:192x192', 'maskable:512x512']) assert.ok(have.has(k), `missing icon ${k}`);
});

test('manifest: every icon it names is served as a PNG of exactly the size it claims', async () => {
  const m = await (await fetch(`${BASE}/admin/manifest.webmanifest`)).json() as any;
  for (const i of m.icons) {
    const r = await fetch(new URL(i.src, BASE));
    assert.equal(r.status, 200, i.src);
    assert.equal(r.headers.get('content-type'), 'image/png');
    const p = png(Buffer.from(await r.arrayBuffer()));
    assert.equal(p.sig, '89504e470d0a1a0a');
    assert.equal(`${p.w}x${p.h}`, i.sizes, i.src);
  }
  assert.equal((await fetch(`${BASE}/admin/icons/nope.png`)).status, 404);
});

test('the admin page links the manifest and registers the worker; no landing-page code does', async () => {
  const page = await (await fetch(`${BASE}/admin/`)).text();
  assert.match(page, /<link rel="manifest" href="\/admin\/manifest\.webmanifest"/);
  const bundle = readdirSync('dist/admin/assets').filter((f) => /^index-.*\.js$/.test(f)).map((f) => readFileSync(join('dist/admin/assets', f), 'utf8')).join('');
  assert.match(bundle, /serviceWorker\.register\(\s*["']\/admin\/sw\.js["']\s*,\s*\{\s*scope:\s*["']\/admin\/["']/);
  // the visitor-facing code never mentions a worker or a manifest
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
  for (const f of [...walk('src/island'), ...walk('src/server/render'), ...readdirSync('dist/public').filter((x) => x.endsWith('.js')).map((x) => join('dist/public', x))]) {
    const s = readFileSync(f, 'utf8');
    assert.ok(!/serviceWorker|webmanifest/.test(s), `${f} must not touch the service worker or the manifest`);
  }
});

test('worker file: served from /admin/ (so its reach is /admin/), never cached by the browser, stamped with the build, scope cannot be widened', async () => {
  const r = await fetch(`${BASE}/admin/sw.js`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type')!, /javascript/);
  assert.equal(r.headers.get('cache-control'), 'no-cache');
  assert.equal(r.headers.get('service-worker-allowed'), null);
  const src = await r.text();
  assert.ok(!src.includes('__BUILD__'));
  assert.match(src, /const BUILD = '[0-9a-f]{12}';/);
  assert.ok(/addEventListener\('fetch'/.test(src), 'a worker without a fetch handler does not count as installable on every Android Chrome');
});

test('custom page domains: the manifest, icons and worker are not theirs (404), and their health still answers', async () => {
  for (const p of ['/admin/manifest.webmanifest', '/admin/sw.js', '/admin/icons/any-192.png']) assert.equal((await withHost(p, 'shop.custom.example')).status, 404, p);
  assert.equal((await withHost('/health', 'shop.custom.example')).status, 200);
  assert.equal((await withHost('/', 'shop.custom.example')).status, 404, 'an unverified domain is still unknown');
});

test('landing pages are untouched: no worker header, no manifest link', async () => {
  const r = await fetch(`${BASE}/lp/does-not-exist`);
  assert.equal(r.status, 404);
  assert.equal(r.headers.get('service-worker-allowed'), null);
  assert.ok(!/manifest|serviceWorker/.test(await r.text()));
});

// ── the brand logo ──
test('brand logo: one 512×512 full-bleed WebP is the logo everywhere in the admin, and the maskable icons keep its drawing inside the safe zone', async () => {
  const { default: sharp } = await import('sharp');
  const SRC = 'admin/src/brand/zaki-pages-logo.webp';
  const meta = await sharp(SRC).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ['webp', 512, 512]);
  // full-bleed gradient (mint to turquoise): every pixel on the border is opaque and coloured (not white, not transparent, no frame);
  // the four corners need not match, and the picture's own light glints along the edge are fine (it is never recoloured)
  assert.ok(!meta.hasAlpha || (await sharp(SRC).stats()).isOpaque, 'the logo must be opaque');
  const { data, info } = await sharp(SRC).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const rgb = (x: number, y: number) => [0, 1, 2].map((c) => data[(y * info.width + x) * 3 + c]);
  const border: number[][] = [];
  for (let i = 0; i < 512; i++) border.push(rgb(i, 0));
  for (let i = 1; i < 512; i++) border.push(rgb(511, i));
  for (let i = 510; i >= 0; i--) border.push(rgb(i, 511));
  for (let i = 510; i > 0; i--) border.push(rgb(0, i));
  for (const [r, g, b] of border) assert.ok(Math.min(r, g, b) < 200 && Math.max(r, g, b) - Math.min(r, g, b) > 40, 'the border must be the coloured gradient');
  const ringMax = Math.max(...border.map(([r, g, b]) => Math.min(r, g, b)));
  // the app is called Zaki Pages everywhere in the admin (title attributes included)
  for (const f of ['admin/src/main.tsx', 'admin/index.html', 'admin/public/manifest.webmanifest']) assert.ok(!/Zaki pages/.test(readFileSync(f, 'utf8')), `${f}: Zaki pages`);
  // the old dolphin is gone and nothing imports it
  assert.ok(!readdirSync('admin/src/brand').includes('logo.webp'));
  assert.match(readFileSync('admin/src/main.tsx', 'utf8'), /from '\.\/brand\/zaki-pages-logo\.webp'/);
  assert.ok(!/brand\/logo\.webp/.test(readFileSync('admin/src/main.tsx', 'utf8')));
  // a maskable icon may be cropped to a circle of 80% of its width: nothing but the gradient outside it (the white drawing is lighter than any edge pixel)
  for (const size of [192, 512]) {
    const m = await sharp(`admin/public/icons/maskable-${size}.png`).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    let outside = 0;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      if (Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) <= size * 0.4) continue;
      const i = (y * size + x) * 3;
      if (Math.min(m.data[i], m.data[i + 1], m.data[i + 2]) > ringMax + 12) outside++;
    }
    assert.equal(outside, 0, `maskable-${size}: the drawing leaves the safe zone`);
  }
});

// ── the brand constant ──
test('brand: the name and the one-line description live in admin/src/brand.ts only, and the installed app uses the same name', () => {
  const src = readFileSync('admin/src/brand.ts', 'utf8');
  const name = /name: '([^']+)'/.exec(src)![1], tagline = /tagline: '([^']+)'/.exec(src)![1];
  assert.equal(name, 'Zaki Pages');
  assert.equal(tagline, 'مدير صفحات الهبوط');
  // nothing else in the admin's code spells them out
  for (const f of readdirSync('admin/src').filter((n) => /\.(tsx?|css)$/.test(n) && n !== 'brand.ts')) {
    const t = readFileSync(`admin/src/${f}`, 'utf8');
    assert.ok(!t.includes(name) && !t.includes(tagline), `${f} repeats the brand text instead of importing BRAND`);
  }
  assert.match(readFileSync('admin/src/main.tsx', 'utf8'), /import \{ BRAND \} from '\.\/brand\.ts'/);
  // files that cannot import it carry the name and must agree
  const m = JSON.parse(readFileSync('admin/public/manifest.webmanifest', 'utf8'));
  assert.equal(m.name, name); assert.equal(m.short_name, name);
  assert.ok(readFileSync('admin/index.html', 'utf8').includes(`<title>${name}</title>`));
});

// Sharp pictures on phones without a heavier first screen: the original kept on upload; AVIF + WebP at 480 / 720 / 1080
// (never wider than the original) in a <picture>; the first picture eager, every other lazy; the first load budget
// (page + script + hero at 720) of 110KB; «صور بحاجة لأصل»; and the share picture of another product flagged.
// End to end against a real server process and the mock OMS.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';

const PORT = 4951, OMS = 4952;
const BASE = `http://localhost:${PORT}`;
const dir = mkdtempSync(join(tmpdir(), 'zpi-'));
const env = {
  ...process.env, ZP_NO_DOTENV: '1', PORT: String(PORT), PUBLIC_BASE_URL: BASE, DATA_DIR: dir, APP_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  OMS_BASE_URL: `http://localhost:${OMS}`, OMS_API_KEY: 'k'.repeat(32), OMS_WEBHOOK_SECRET: randomBytes(24).toString('hex'), MOCK_OMS_PORT: String(OMS),
  MOCK_WEBHOOK_URL: `${BASE}/webhooks/oms`, ADMIN_EMAIL: 'o@x.co', ADMIN_PASSWORD: 'password-1234', ZP_JOB_MS: '300', TRUST_PROXY: 'true',
};
const procs: ChildProcess[] = [];
let cookie = '';
const j = async (r: Response) => r.json() as Promise<any>;
const admin = (path: string, init: RequestInit = {}) => fetch(`${BASE}/admin-api${path}`, { ...init, headers: { ...(init.body instanceof FormData ? {} : { 'content-type': 'application/json' }), cookie, ...(init.headers ?? {}) } });
async function waitFor(fn: () => Promise<boolean>, ms = 15000) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (await fn().catch(() => false)) return; await new Promise((r) => setTimeout(r, 150)); }
  throw new Error('timeout');
}
const db = () => { const d = new DatabaseSync(join(dir, 'zaki-pages.db')); d.exec('PRAGMA busy_timeout=5000'); return d; };
/** A photo with detail (noise), as a phone takes it: big enough for every width. */
const photo = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: { r: 200, g: 150, b: 90 }, noise: { type: 'gaussian', mean: 128, sigma: 12 } } }).jpeg({ quality: 90 }).toBuffer();
async function uploadPhoto(w = 1600, h = 1200): Promise<{ url: string }> {
  const fd = new FormData();
  fd.append('file', new Blob([await photo(w, h)], { type: 'image/jpeg' }), 'photo.jpg');
  const r = await admin('/media', { method: 'POST', body: fd });
  assert.equal(r.status, 200, await r.clone().text());
  return j(r);
}

before(async () => {
  for (const f of ['src/mock-oms/server.ts', 'src/server/index.ts']) procs.push(spawn(process.execPath, ['--disable-warning=ExperimentalWarning', f], { env, stdio: 'inherit' }));
  await waitFor(async () => (await fetch(`${BASE}/health`)).ok);
  cookie = (await fetch(`${BASE}/admin-api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'o@x.co', password: 'password-1234' }) })).headers.get('set-cookie')!.split(';')[0];
});
after(() => { procs.forEach((p) => p.kill()); try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ } });

let page = { id: '', slug: '' };
let heroUrl = '', galleryUrl = '';

test('an upload keeps its original beside the light copy', async () => {
  const up = await uploadPhoto();
  heroUrl = up.url;
  const stem = heroUrl.slice(3).replace(/\.webp$/, '');
  const originals = readdirSync(join(dir, 'media', 'originals'));
  assert.ok(originals.includes(`${stem}.jpg`), originals.join());
  galleryUrl = (await uploadPhoto(900, 700)).url;
});

test('a published page serves every picture as AVIF + WebP at 480/720/1080 (never wider than the original), the first eager', async () => {
  const c = await j(await admin('/pages', { method: 'POST', body: JSON.stringify({ name: 'عسل', productId: 'prod-honey', structure: 'offer-first', design: 'cod-clean' }) }));
  page = { id: c.id, slug: c.slug };
  const d = await j(await admin(`/pages/${page.id}`));
  const content = d.content;
  // The first section shows the uploaded photo; a gallery further down the 900px one.
  const hero = content.sections.find((s: any) => s.type === 'hero');
  hero.image = heroUrl;
  content.sections.push({ id: 'gal1', type: 'gallery', enabled: true, title: '', images: [galleryUrl], layout: 'grid' });
  const saved = await admin(`/pages/${page.id}/draft`, { method: 'PUT', body: JSON.stringify({ content, baseRev: d.rev }) });
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.equal((await admin(`/pages/${page.id}/publish`, { method: 'POST' })).status, 200);
  await waitFor(async () => (await (await fetch(`${BASE}/lp/${page.slug}?r=${Date.now()}`)).text()).includes('image/avif'));
  const html = await (await fetch(`${BASE}/lp/${page.slug}?r=${Date.now()}`)).text();
  const pictures = [...html.matchAll(/<picture>([\s\S]*?)<\/picture>/g)].map((m) => m[1]);
  assert.ok(pictures.length >= 2, html.slice(0, 400));
  const [first, ...rest] = pictures;
  // The hero: every width of a 1600px original, AVIF first, the page column's sizes, its size stated, loaded first.
  assert.match(first, /<source type="image\/avif" srcset="[^"]+ 480w, [^"]+ 720w, [^"]+ 1080w" sizes="\(max-width: 520px\) 100vw, 520px">/);
  assert.match(first, /<source type="image\/webp" srcset="[^"]+ 480w, [^"]+ 720w, [^"]+ 1080w"/);
  assert.match(first, /<img fetchpriority="high"[^>]* width="720" height="540"/);
  assert.ok(!/loading="lazy"/.test(first), 'the hero is not lazy');
  // A 900px original: 480, 720 and itself — never upscaled to 1080.
  const gal = rest.find((p) => /900w/.test(p))!;
  assert.ok(gal, rest.join('\n'));
  assert.ok(!/1080w/.test(gal));
  assert.match(gal, /loading="lazy" decoding="async"/);
  assert.equal((html.match(/fetchpriority="high"/g) ?? []).length, 1, 'one picture loads first');
  // Each served file exists and is the format it says.
  const avif = /image\/avif" srcset="([^ ]+) 480w/.exec(first)![1];
  const r = await fetch(`${BASE}${avif}`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') ?? '', /avif/);
});

test('the first-load budget: page + script + the hero at 720 (AVIF), ≤ 110KB; the lazy pictures and the fonts told apart', async () => {
  const w = await j(await admin(`/pages/${page.id}/weight`));
  assert.equal(w.budget, 110 * 1024);
  assert.ok(w.parts.hero > 0 && w.parts.hero < 110 * 1024, JSON.stringify(w));
  const d = db();
  const row = d.prepare('SELECT variants FROM image_cache WHERE src=?').get(heroUrl) as { variants: string };
  d.close();
  const v720 = (JSON.parse(row.variants) as any[]).find((x) => x.w === 720);
  assert.equal(w.parts.hero, v720.avifBytes ?? v720.webpBytes, 'the hero counts at its 720 AVIF (WebP when AVIF was not lighter)');
  assert.ok(v720.webpBytes <= 48 * 1024 && (v720.avifBytes ?? 0) <= 48 * 1024, 'held under the 720 ceiling');
  assert.equal(w.total, w.parts.html + w.parts.js + w.parts.hero, 'fonts and lazy pictures are not in the total');
  assert.ok(w.later.count >= 1 && w.later.bytes > 0);
  assert.equal(typeof w.fonts.bytes, 'number');
});

test('«صور بحاجة لأصل»: a picture with no kept original is listed with its pages; its original makes it again, sharper', async () => {
  // A picture from before originals were kept: a light file only.
  const name = `${randomBytes(8).toString('hex')}.webp`;
  writeFileSync(join(dir, 'media', name), await sharp(await photo(640, 480)).webp().toBuffer());
  const old = `/m/${name}`;
  const d = await j(await admin(`/pages/${page.id}`));
  d.content.sections.push({ id: 'gal2', type: 'gallery', enabled: true, title: '', images: [old], layout: 'grid' });
  assert.equal((await admin(`/pages/${page.id}/draft`, { method: 'PUT', body: JSON.stringify({ content: d.content, baseRev: d.rev }) })).status, 200);
  assert.equal((await admin(`/pages/${page.id}/publish`, { method: 'POST' })).status, 200);
  await waitFor(async () => (await j(await admin('/media/needs-original'))).images.some((x: any) => x.src === old));
  const listed = (await j(await admin('/media/needs-original'))).images.find((x: any) => x.src === old);
  assert.equal(listed.width, 640);
  assert.deepEqual(listed.pages.map((p: any) => p.id), [page.id]);
  assert.ok(!(await j(await admin('/media/needs-original'))).images.some((x: any) => x.src === heroUrl), 'an upload with its original is not listed');
  // The owner uploads the original.
  const fd = new FormData();
  fd.append('file', new Blob([await photo(2000, 1500)], { type: 'image/jpeg' }), 'original.jpg');
  fd.append('src', old);
  const r = await admin('/media/original', { method: 'POST', body: fd });
  assert.equal(r.status, 200, await r.clone().text());
  assert.ok(!(await j(await admin('/media/needs-original'))).images.some((x: any) => x.src === old));
  const db2 = db();
  const v = JSON.parse((db2.prepare('SELECT variants FROM image_cache WHERE src=?').get(old) as { variants: string }).variants) as any[];
  db2.close();
  assert.deepEqual(v.map((x) => x.w), [480, 720, 1080], 'made again from the original: every width');
  assert.equal((await admin('/media/original', { method: 'POST', body: (() => { const f = new FormData(); f.append('file', new Blob([Buffer.from('nope')]), 'x.jpg'); f.append('src', old); return f; })() })).status, 400);
});

test('«صورة المشاركة»: a picture of another product is flagged; the page\'s own product picture is not', async () => {
  assert.deepEqual(await j(await admin(`/pages/${page.id}/og-check`)), { warning: null }, 'no share picture: the product\'s own');
  // A library picture tied to the shirt, on the honey page.
  const media = (await j(await admin('/media'))).media.find((m: any) => m.url === galleryUrl);
  assert.equal((await admin(`/media/${media.id}`, { method: 'PATCH', body: JSON.stringify({ productId: 'prod-shirt', kind: 'product' }) })).status, 200);
  const w = await j(await admin(`/pages/${page.id}/og-check?image=${encodeURIComponent(galleryUrl)}`));
  assert.match(w.warning, /منتج تاني/);
  assert.equal(w.otherProductId, 'prod-shirt');
  // Tied to the page's own product: fine.
  await admin(`/media/${media.id}`, { method: 'PATCH', body: JSON.stringify({ productId: 'prod-honey', kind: 'product' }) });
  assert.equal((await j(await admin(`/pages/${page.id}/og-check?image=${encodeURIComponent(galleryUrl)}`))).warning, null);
  assert.ok(existsSync(join(dir, 'media')));
});

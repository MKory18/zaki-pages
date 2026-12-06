// «القالب الافتراضي»: a new page starts from the owner's default template, which is Vara until the owner picks another.
// Only the arrangement and look are Vara's; words, pictures, price and currency come from the product. Pages that already
// exist never change, and every other template stays available. Real server + mock OMS, as the other end-to-end tests.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildContent, INITIAL_DEFAULT_TEMPLATE, STRUCTURES, validTemplate } from '../src/shared/structures.ts';
import { DESIGNS } from '../src/shared/designs.ts';
import { contentSchema } from '../src/shared/sections.ts';

const PORT = 4985, OMS = 4986;
const BASE = `http://localhost:${PORT}`;
const dir = mkdtempSync(join(tmpdir(), 'zp-tpl-'));
const env = {
  ...process.env, ZP_NO_DOTENV: '1', PORT: String(PORT), PUBLIC_BASE_URL: BASE, DATA_DIR: dir, APP_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  OMS_BASE_URL: `http://localhost:${OMS}`, OMS_API_KEY: 'k'.repeat(32), OMS_API_SECRET: 's'.repeat(32), OMS_WEBHOOK_SECRET: randomBytes(24).toString('hex'), MOCK_OMS_PORT: String(OMS),
  MOCK_WEBHOOK_URL: `${BASE}/webhooks/oms`, ADMIN_EMAIL: 'o@x.co', ADMIN_PASSWORD: 'password-1234', ZP_LEAD_QUIET_MS: '600000', TRUST_PROXY: 'true',
  AI_API_KEY: '', META_GRAPH_BASE: 'http://localhost:1', TELEGRAM_API_BASE: 'http://localhost:1',
};
const procs: ChildProcess[] = [];
let cookie = '';
const j = async (r: Response) => r.json() as Promise<any>;
const admin = (path: string, init: RequestInit = {}) => fetch(`${BASE}/admin-api${path}`, { ...init, headers: { 'content-type': 'application/json', cookie, ...(init.headers ?? {}) } });
const create = async (body: Record<string, unknown>) => j(await admin('/pages', { method: 'POST', body: JSON.stringify(body) }));
const draftOf = async (id: string) => (await j(await admin(`/pages/${id}`))).content;
const types = (c: any) => c.sections.map((s: any) => s.type);

async function waitFor(fn: () => Promise<boolean>, ms = 15000) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (await fn().catch(() => false)) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('timeout');
}
before(async () => {
  for (const f of ['src/mock-oms/server.ts', 'src/server/index.ts']) procs.push(spawn(process.execPath, ['--disable-warning=ExperimentalWarning', f], { env, stdio: 'inherit' }));
  await waitFor(async () => (await fetch(`${BASE}/health`)).ok);
  await waitFor(async () => (await fetch(`http://localhost:${OMS}/__mock/orders`)).ok);
  const r = await fetch(`${BASE}/admin-api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'o@x.co', password: 'password-1234' }) });
  cookie = r.headers.get('set-cookie')!.split(';')[0];
});
after(() => { procs.forEach((p) => p.kill()); try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ } });

// What the live Vara page (hareer-vara) shows, top to bottom: its title, its designed pictures stacked, an order bar, the
// product's words, the order form, how the order arrives, questions, a closing line, a second order bar; the small order card floats.
const VARA_ORDER = ['text', 'gallery', 'button', 'text', 'form', 'mechanism', 'faq', 'text', 'button'];
const PRODUCT = { name: 'عسل السدر الجبلي', images: ['/m/a.webp', '/m/b.webp', '/m/c.webp'], description: '<p>عسل سدر من مناحل جبلية.</p>' };

test('Vara is a structure with its own design, built only from the product', () => {
  assert.deepEqual(INITIAL_DEFAULT_TEMPLATE, { structure: 'vara', design: 'vara' });
  const st = STRUCTURES.find((s) => s.id === 'vara')!;
  assert.equal(st.design, 'vara');
  const design = DESIGNS.find((d) => d.id === 'vara')!;
  assert.deepEqual([design.theme.accent, design.theme.font, design.theme.corners, design.theme.mood, design.theme.pulse], ['#2e7d32', 'tajawal', 'soft', 'clean', true]);

  const c = buildContent('vara', 'vara', PRODUCT);
  assert.ok(contentSchema.safeParse(c).success);
  assert.deepEqual(types(c).filter((t: string) => !['footer', 'sticky', 'thankyou'].includes(t)), VARA_ORDER);
  assert.equal(types(c).at(-3), 'footer');
  const [title, gallery, bar, words, form, , , , bar2] = c.sections as any[];
  assert.equal(title.title, PRODUCT.name);
  assert.deepEqual([title.look.text.scale, title.look.space], ['l', 'tight']);
  assert.deepEqual(gallery.images, PRODUCT.images, "the product's own pictures, in the product's order");
  assert.deepEqual([gallery.layout, gallery.look.space], ['stack', 'none']);
  assert.deepEqual([bar.target, bar2.target], ['form', 'form']);
  assert.equal(words.body, 'عسل سدر من مناحل جبلية.', 'the product description, as plain words');
  assert.deepEqual([form.formStyle, form.offerStyle, form.cityField, form.altPhone, form.notes], ['compact', 'select', 'address', 'hidden', 'hidden']);
  const sticky = c.sections.find((s: any) => s.type === 'sticky') as any;
  assert.deepEqual([sticky.style, sticky.motion, sticky.text, sticky.showPrice], ['mini', 'bounce', '🛒 اضغط هنا للطلب', false]);

  // nothing of Vara's own cream, its claims, its price or its currency
  const all = JSON.stringify(c);
  for (const w of ['VARA', 'حرير', 'ليزر', 'الشمع', 'توصيل مجاني', 'مجاني', '40', 'دولار', '$']) assert.ok(!all.includes(w), `Vara's own "${w}" leaked into the template`);
  // no product at all: still a valid page that can take an order
  assert.ok(contentSchema.safeParse(buildContent('vara', 'vara')).success);
  // a long name (the search title is cut to its limit) and a markup description cannot break it
  assert.ok(contentSchema.safeParse(buildContent('vara', 'vara', { name: 'ن'.repeat(110), images: [], description: '<script>x</script>' + 'ب'.repeat(9000) })).success);
  assert.equal(buildContent('vara', 'vara', { name: 'ن'.repeat(110) }).seo.title.length, 70);
});

test('a choice is valid only if it names a real structure and design', () => {
  assert.deepEqual(validTemplate({ structure: 'fashion', design: 'studio-cream' }), { structure: 'fashion', design: 'studio-cream' });
  for (const bad of [null, {}, { structure: 'nope', design: 'vara' }, { structure: 'vara', design: 'nope' }, { structure: 'vara' }, 'vara', { structure: 1, design: 2 }]) assert.equal(validTemplate(bad), null);
});

test('nothing chosen yet: a new page starts as Vara, and every other template is still there', async () => {
  assert.deepEqual(await j(await admin('/default-template')), { structure: 'vara', design: 'vara' });
  const st = await j(await admin('/settings'));
  assert.deepEqual(st.defaultTemplate, { structure: 'vara', design: 'vara' });
  for (const id of ['offer-first', 'problem-solution', 'mechanism', 'the-hack', 'ugc', 'us-vs-them', 'origin', 'quiz', 'transformation', 'objections', 'fashion']) assert.ok(STRUCTURES.some((s) => s.id === id), `${id} is gone`);

  const p = await create({ name: 'عسل', productId: 'prod-honey' });
  const c = await draftOf(p.id);
  assert.deepEqual(types(c).filter((t: string) => !['footer', 'sticky', 'thankyou'].includes(t)), VARA_ORDER);
  assert.equal(c.theme.design, 'vara');
  assert.equal(c.theme.accent, '#2e7d32');
  assert.equal(c.sections[0].title, 'عسل السدر الجبلي', "the product's name, from the product");
  assert.ok(c.sections[1].images.length >= 1 && c.sections[1].images.every((u: string) => typeof u === 'string' && u), "the product's pictures");
  assert.equal(c.seo.title, 'عسل السدر الجبلي');
});

test('the page that comes out is a working Vara page: arrangement, the offers\' prices and currency from the product, the order card', async () => {
  const p = await create({ name: 'عسل فارا', slug: 'honey-vara', productId: 'prod-honey' });
  assert.equal((await admin(`/pages/${p.id}/publish`, { method: 'POST' })).status, 200);
  const html = await (await fetch(`${BASE}/lp/honey-vara`)).text();
  const order = [...html.matchAll(/<section class="s[^"]*" data-sid="([a-z]+)-/g)].map((m) => m[1]);
  assert.deepEqual(order.filter((t) => t !== 'footer'), VARA_ORDER);
  assert.match(html, /class="gal" data-l="stack"/);
  assert.match(html, /<a class="btn" href="#lp-form" data-go>اطلب الآن<\/a>/);
  assert.match(html, /class="fld ofs" data-f="offer"><label[^>]*>[^<]*<\/label><div class="osel"><select/);
  assert.match(html, /<option[^>]*>[^<]*عبوة واحدة[^<]*15[^<]*<\/option>/, "the offers' own names and prices");
  assert.match(html, /data-addr-only/);
  assert.match(html, /id="lp-sticky" data-k="mini" data-m="bounce"/);
  assert.match(html, /🛒 اضغط هنا للطلب/);
  assert.ok(!/توصيل مجاني<|VARA|ليزر/.test(html.replace(/<option[\s\S]*?<\/option>/g, '')), "Vara's own claims are not on a new page");
});

test('the owner picks another default: new pages follow it, existing pages do not move, and other templates stay available', async () => {
  const before = await create({ name: 'قبل', productId: 'prod-honey' }); // vara
  const explicit = await create({ name: 'صريح', productId: 'prod-honey', structure: 'fashion', design: 'studio-cream' });
  const snap = async (id: string) => JSON.stringify(await draftOf(id));
  const [b0, e0] = [await snap(before.id), await snap(explicit.id)];

  const put = (body: Record<string, unknown>) => admin('/settings', { method: 'PUT', body: JSON.stringify(body) });
  const cur = await j(await admin('/settings'));
  const r = await put({ ...cur, defaultTemplate: { structure: 'offer-first', design: 'cod-clean' } });
  assert.equal(r.status, 200);
  assert.deepEqual((await j(r)).defaultTemplate, { structure: 'offer-first', design: 'cod-clean' });
  assert.deepEqual(await j(await admin('/default-template')), { structure: 'offer-first', design: 'cod-clean' });

  const after = await create({ name: 'بعد', productId: 'prod-honey' });
  const c = await draftOf(after.id);
  assert.deepEqual(types(c), buildContent('offer-first', 'cod-clean', PRODUCT).sections.map((s) => s.type));
  assert.equal(c.theme.design, 'cod-clean');
  assert.deepEqual([await snap(before.id), await snap(explicit.id)], [b0, e0], 'a page that already exists is byte-for-byte what it was');

  // asking for a template by name still works, whatever the default is
  const v = await create({ name: 'فارا صريح', productId: 'prod-honey', structure: 'vara', design: 'vara' });
  assert.deepEqual(types(await draftOf(v.id)).filter((t: string) => !['footer', 'sticky', 'thankyou'].includes(t)), VARA_ORDER);
});

test('a wrong default is refused and changes nothing; an older screen that does not send one keeps the choice', async () => {
  const put = (body: Record<string, unknown>) => admin('/settings', { method: 'PUT', body: JSON.stringify(body) });
  const cur = await j(await admin('/settings'));
  const keep = cur.defaultTemplate;
  for (const bad of [{ structure: 'nope', design: 'vara' }, { structure: 'vara', design: 'nope' }, 'vara', null, {}]) {
    const r = await put({ ...cur, defaultTemplate: bad });
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.match((await j(r)).error, /القالب الافتراضي/);
  }
  assert.deepEqual((await j(await admin('/default-template'))), keep);
  const { defaultTemplate: _omit, ...older } = cur;
  assert.equal((await put({ ...older, phone: '0791234567' })).status, 200);
  assert.deepEqual((await j(await admin('/default-template'))), keep, 'saving other settings must not reset the template');
  // and back to Vara
  assert.equal((await put({ ...cur, defaultTemplate: { structure: 'vara', design: 'vara' } })).status, 200);
  const again = await create({ name: 'رجعنا', productId: 'prod-honey' });
  assert.equal((await draftOf(again.id)).theme.design, 'vara');
});

test('only the owner can change the default', async () => {
  const anon = await fetch(`${BASE}/admin-api/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ defaultTemplate: { structure: 'vara', design: 'vara' } }) });
  assert.equal(anon.status, 401);
  assert.equal((await fetch(`${BASE}/admin-api/default-template`)).status, 401);
});

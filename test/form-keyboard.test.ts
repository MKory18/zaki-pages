// The order form while the customer types (the owner, 3/12): the example inside the box, where the hint goes, how the
// form moves when a box is tapped on a phone, and the bar and the chat bubble stepping aside — each a setting of the
// page's own form, new pages on the owner's choices, every saved page exactly as it was.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const dir = mkdtempSync(join(tmpdir(), 'zp-kb-'));
Object.assign(process.env, { ZP_NO_DOTENV: '1', DATA_DIR: dir, APP_ENCRYPTION_KEY: randomBytes(32).toString('hex'), PUBLIC_BASE_URL: 'https://pages.test', OMS_BASE_URL: 'http://127.0.0.1:9', OMS_API_KEY: 'k'.repeat(32), OMS_WEBHOOK_SECRET: randomBytes(24).toString('hex'),
  ADMIN_EMAIL: 'o@x.co', ADMIN_PASSWORD: 'password-1234' });
const { renderPage } = await import('../src/server/render/page.ts');
const { buildContent } = await import('../src/shared/structures.ts');
const { DESIGNS } = await import('../src/shared/designs.ts');
const { contentSchema, newSection, starterSections } = await import('../src/shared/sections.ts');
const { formBoxes, hintPlaceOf } = await import('../src/shared/form-hints.ts');
import type { OmsProduct } from '../src/shared/oms-types.ts';
import type { RenderInput } from '../src/server/render/page.ts';
import type { Section, SectionOf } from '../src/shared/sections.ts';
after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows keeps the db open */ } });

const productOf = (country: string): OmsProduct => ({
  id: 'p', sku: 's', name: 'منتج', description: '', images: [], basePrice: 10, currency: country === 'JO' ? 'JOD' : 'USD', minorUnit: 2, country,
  storeName: 'متجر', status: 'ACTIVE', storeActive: true, availableStock: 5,
  offers: [{ id: 'a', name: 'عبوة', quantity: 1, freeQuantity: 0, price: 10, listPrice: null, compareAtPrice: null, isDefault: true, deliveryIncluded: false, endsAt: null, sortOrder: 0 }],
});
const contentFor = (p: OmsProduct, patch: Record<string, unknown> = {}) => {
  const c = buildContent('offer-first', DESIGNS[0].id, p);
  return { ...c, sections: c.sections.map((s) => (s.type === 'form' ? ({ ...s, cityField: 'address', ...patch } as Section) : s)) };
};
const input = (p: OmsProduct, content: RenderInput['content'], kind?: 'store'): RenderInput => ({
  mode: 'public', page: { id: 'pg', slug: 'x', name: 'n', ...(kind ? { kind } : {}) }, variant: 'a', content, product: p, geo: { country: p.country, regions: [] },
  brand: { name: '', logo: '', phone: '', whatsapp: '' }, catalog: [], pixels: [], canonical: 'https://pages.test/lp/x', islandSrc: '/a/lp.js',
});
const cfgOf = (html: string) => JSON.parse(/id="lp-cfg">([^<]*)</.exec(html)![1].replace(/\\u003c/g, '<'));
const ph = (html: string, id: string) => new RegExp(`id="f-${id}"[^>]*?placeholder="([^"]*)"`).exec(html)?.[1];
const SY = productOf('SY'), JO = productOf('JO');
// A page saved before 3/12, read back from the database: its form has none of the new fields.
const savedForm = () => {
  const fresh = buildContent('offer-first', DESIGNS[0].id, SY);
  const raw = JSON.parse(JSON.stringify(fresh));
  for (const s of raw.sections) if (s.type === 'form') { delete s.hintPlace; delete s.examples; delete s.motion; delete s.typingHide; s.cityField = 'address'; }
  return contentSchema.parse(raw);
};

test('أ — a new page starts on the owner’s choices: example shown, hint inside, the form goes up, bar and bubble step aside', () => {
  for (const f of [newSection('form'), starterSections().find((s) => s.type === 'form')!, buildContent('offer-first', DESIGNS[0].id, SY).sections.find((s) => s.type === 'form')!] as SectionOf<'form'>[]) {
    assert.equal(f.examples, true);
    assert.equal(f.hintPlace, 'inside');
    assert.equal(f.motion, 'up');
    assert.equal(f.typingHide, true);
  }
});

test('ب — a page saved before keeps exactly what it showed and did', () => {
  const content = savedForm();
  const f = content.sections.find((s) => s.type === 'form') as SectionOf<'form'>;
  assert.equal(f.hintPlace, undefined);
  assert.equal(f.motion, 'center');
  assert.equal(f.typingHide, false);
  assert.equal(hintPlaceOf(f), 'below');
  const html = renderPage(input(SY, content));
  assert.ok(html.includes('>اكتب اسمك هون ☝️</small>'), 'the hint under the box, as before');
  assert.equal(ph(html, 'full_name'), 'مثال: محمد أحمد');
  assert.equal(ph(html, 'address'), 'مثال: دمشق، المزة، جانب جامع الأكرم', 'the old example, word for word');
  assert.ok(!html.includes(' data-hin'));
  assert.deepEqual(cfgOf(html).kb, { m: 'center', h: 0 }, 'the box goes to the middle, the bar and bubble stay');
});

test('ج — «جوّا الخانة»: the hint and the example share the box, the finger goes, nothing under it', () => {
  const html = renderPage(input(SY, contentFor(SY)));
  assert.equal(ph(html, 'full_name'), 'اكتب اسمك هون — مثال: محمد أحمد');
  assert.equal(ph(html, 'phone'), 'اكتب رقمك هون — مثال: 0933123456');
  assert.equal(ph(html, 'address'), 'اكتب عنوانك هون — مثال: دمشق، المزة');
  assert.ok(!html.includes('class="zk-hint"'));
  assert.match(html, /<form id="lp-form"[^>]* data-hin/);
  assert.match(html, /\[data-hin\] \.fld input\[dir=ltr\]:placeholder-shown\{direction:rtl\}/, 'the number box reads the Arabic sentence right to left');
  const jo = renderPage(input(JO, contentFor(JO)));
  assert.equal(ph(jo, 'phone'), 'اكتب رقمك هون — مثال: 0791234567');
  assert.equal(ph(jo, 'address'), 'اكتب عنوانك هون — مثال: عمّان، طبربور');
});

test('د — «تحت الخانة» and «مخفي», with and without the example', () => {
  const below = renderPage(input(SY, contentFor(SY, { hintPlace: 'below' })));
  assert.ok(below.includes('>اكتب اسمك هون ☝️</small>'));
  assert.equal(ph(below, 'full_name'), 'مثال: محمد أحمد');
  const hidden = renderPage(input(SY, contentFor(SY, { hintPlace: 'hidden' })));
  assert.ok(!hidden.includes('class="zk-hint"'));
  assert.equal(ph(hidden, 'phone'), 'مثال: 0933123456', 'the example stays without the hint');
  const insideNoEx = renderPage(input(SY, contentFor(SY, { examples: false })));
  assert.equal(ph(insideNoEx, 'full_name'), 'اكتب اسمك هون');
  const bare = renderPage(input(SY, contentFor(SY, { hintPlace: 'hidden', examples: false })));
  for (const id of ['full_name', 'phone', 'address']) assert.equal(ph(bare, id), undefined, `${id}: nothing inside`);
  assert.ok(!bare.includes('class="zk-hint"'));
});

test('هـ — every text is the page’s own once edited, and a cleared one is gone', () => {
  const html = renderPage(input(JO, contentFor(JO, { hintName: 'اسمك الثلاثي ☝️', exName: 'مثال: أحمد علي', hintPhone: '' })));
  assert.equal(ph(html, 'full_name'), 'اسمك الثلاثي — مثال: أحمد علي');
  assert.equal(ph(html, 'phone'), 'مثال: 0791234567');
  const f = formBoxes({ hintPlace: 'inside' }, 'IQ');
  assert.equal(f.name.ph, undefined, 'a country with no texts keeps its boxes as before');
});

test('و — the motion and the bar reach the page as chosen; a store page has no form to move', () => {
  for (const m of ['up', 'button', 'none', 'center'] as const) {
    for (const h of [true, false]) assert.deepEqual(cfgOf(renderPage(input(SY, contentFor(SY, { motion: m, typingHide: h })))).kb, { m, h: h ? 1 : 0 });
  }
  assert.equal(cfgOf(renderPage(input(SY, contentFor(SY), 'store'))).kb, undefined);
  const css = renderPage(input(SY, contentFor(SY)));
  assert.match(css, /html\[data-typing\] #lp-sticky,html\[data-typing\] \.zc-open\{/);
  assert.match(css, /\.kbsub\{position:fixed/);
});

test('ز — the order carries the same fields whatever is chosen', () => {
  const names = (html: string) => [...html.matchAll(/<(?:input|textarea|select)[^>]* name="([^"]+)"/g)].map((x) => x[1]).sort();
  const before = names(renderPage(input(SY, savedForm())));
  for (const patch of [{}, { hintPlace: 'below' }, { hintPlace: 'hidden', examples: false }, { motion: 'none', typingHide: false }]) {
    assert.deepEqual(names(renderPage(input(SY, contentFor(SY, patch)))), before);
  }
});

test('ح — the editor offers the four choices in Arabic, in the form’s section', () => {
  const meta = readFileSync(new URL('../admin/src/meta.ts', import.meta.url), 'utf8');
  for (const w of ['المثال جوّا الخانة', 'جوّا الخانة مع المثال', 'تحت الخانة', 'يطلع لفوق', 'ينزل لحد زر «تأكيد الطلب»', 'ما يتحرّك', 'إخفاء شريط «اطلب الآن» وفقاعة المحادثة وقت الكتابة']) assert.ok(meta.includes(w), w);
  for (const k of ["k: 'examples'", "k: 'hintPlace'", "k: 'motion'", "k: 'typingHide'"]) assert.ok(meta.includes(k), k);
});

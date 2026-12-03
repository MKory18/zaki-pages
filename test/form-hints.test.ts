// «إرشادات الخانات» as a form setting, the sticky card's own picture, and the hand-written hints taken out of page code.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const dir = mkdtempSync(join(tmpdir(), 'zp-hints-'));
Object.assign(process.env, { ZP_NO_DOTENV: '1', DATA_DIR: dir, APP_ENCRYPTION_KEY: randomBytes(32).toString('hex'), PUBLIC_BASE_URL: 'https://pages.test', OMS_BASE_URL: 'http://127.0.0.1:9', OMS_API_KEY: 'k'.repeat(32), OMS_WEBHOOK_SECRET: randomBytes(24).toString('hex'),
  ADMIN_EMAIL: 'o@x.co', ADMIN_PASSWORD: 'password-1234' });
const { renderPage } = await import('../src/server/render/page.ts');
const { buildContent } = await import('../src/shared/structures.ts');
const { DESIGNS } = await import('../src/shared/designs.ts');
const { formHints, hintDefault } = await import('../src/shared/form-hints.ts');
const db = await import('../src/server/db.ts');
const { localizeImages } = await import('../src/server/images.ts');
import type { OmsProduct } from '../src/shared/oms-types.ts';
import type { RenderInput } from '../src/server/render/page.ts';
import type { Section } from '../src/shared/sections.ts';
after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows keeps the db open */ } });

const productOf = (country: string, images = ['https://crm.example/api/public/media/p1.webp']): OmsProduct => ({
  id: 'p', sku: 's', name: 'منتج', description: '', images, basePrice: 10, currency: country === 'JO' ? 'JOD' : 'USD', minorUnit: 2, country,
  storeName: 'متجر', status: 'ACTIVE', storeActive: true, availableStock: 5,
  offers: [{ id: 'a', name: 'عبوة', quantity: 1, freeQuantity: 0, price: 10, listPrice: null, compareAtPrice: null, isDefault: true, deliveryIncluded: false, endsAt: null, sortOrder: 0 }],
});
// These pages were saved before «وين التلميح» existed (3/12): no `hintPlace`, the old motion — what every page on the
// server is. A page made now starts on the owner's new choices (test/form-keyboard.test.ts).
const saved = (s: Section): Section => (s.type === 'form' ? { ...s, hintPlace: undefined, motion: 'center', typingHide: false } : s);
const contentFor = (p: OmsProduct, edit: (s: Section) => Section = (s) => s) => {
  const c = buildContent('offer-first', DESIGNS[0].id, p);
  return { ...c, sections: c.sections.map(saved).map(edit) };
};
const input = (p: OmsProduct, content: RenderInput['content'], mode: RenderInput['mode'] = 'public'): RenderInput => ({
  mode, page: { id: 'pg', slug: 'x', name: 'n' }, variant: 'a', content, product: p, geo: { country: p.country, regions: [] },
  brand: { name: '', logo: '', phone: '', whatsapp: '' }, catalog: [], pixels: [], canonical: 'https://pages.test/lp/x', islandSrc: '/a/lp.js',
});
const addressOnly = (s: Section) => (s.type === 'form' ? { ...s, cityField: 'address' as const } : s);
const form = (patch: Record<string, unknown>) => (s: Section) => (s.type === 'form' ? ({ ...s, cityField: 'address', ...patch } as Section) : s);

test('أ — a Syrian page shows the Syrian hints and examples without being saved again', () => {
  const html = renderPage(input(productOf('SY'), contentFor(productOf('SY'), addressOnly)));
  for (const t of ['اكتب اسمك هون ☝️', 'اكتب رقمك هون ☝️', 'اكتب محافظتك ومنطقتك هون ☝️']) assert.ok(html.includes(`>${t}</small>`), t);
  assert.ok(html.includes('placeholder="مثال: محمد أحمد"'));
  assert.ok(html.includes('placeholder="مثال: 0933123456"'));
  assert.ok(html.includes('placeholder="مثال: دمشق، المزة، جانب جامع الأكرم"'));
  assert.ok(html.includes('aria-describedby="h-phone"'), 'the hint is read with its box');
  assert.match(html, /\.zk-hint\{/);
});

test('ب — a Jordanian page: Jordanian examples, a city-and-area line (no governorate box)', () => {
  const html = renderPage(input(productOf('JO'), contentFor(productOf('JO'), addressOnly)));
  assert.ok(html.includes('placeholder="مثال: 0791234567"'));
  assert.ok(html.includes('>اكتب مدينتك ومنطقتك هون ☝️</small>'));
  assert.ok(html.includes('placeholder="مثال: عمّان، طبربور، قرب الدوار"'));
  assert.ok(!html.includes('0933123456') && !html.includes('دمشق'));
});

test('ج — an edited line shows, a cleared one is gone, and the switch hides them all', () => {
  const p = productOf('JO');
  const edited = renderPage(input(p, contentFor(p, form({ hintPhone: 'رقم موبايلك يا غالي', exAddress: '' }))));
  assert.ok(edited.includes('>رقم موبايلك يا غالي</small>'));
  assert.ok(!edited.includes('اكتب رقمك هون'));
  assert.ok(!/id="f-address"[^>]*placeholder=/.test(edited), 'cleared example: no placeholder at all');
  assert.ok(edited.includes('>اكتب مدينتك ومنطقتك هون ☝️</small>'), 'the others keep the default');
  const off = renderPage(input(p, contentFor(p, form({ hints: false }))));
  assert.ok(!off.includes('class="zk-hint"'));
  assert.ok(off.includes('placeholder="07xxxxxxxx"') || /id="f-phone"[^>]*placeholder="/.test(off), 'off: the box keeps its own example');
  assert.ok(off.includes('placeholder="المدينة، المنطقة، الشارع، أقرب معلم"'));
});

test('د — a country with no defaults keeps its boxes exactly as before', () => {
  const p = productOf('IQ');
  const html = renderPage(input(p, contentFor(p, addressOnly)));
  assert.ok(!html.includes('class="zk-hint"'));
  assert.ok(html.includes('placeholder="المدينة، المنطقة، الشارع، أقرب معلم"'));
  assert.equal(formHints({}, 'IQ'), null);
  assert.equal(hintDefault('exPhone', 'SY'), 'مثال: 0933123456');
});

test('هـ — the editor preview shows the same lines', () => {
  const p = productOf('SY');
  const html = renderPage(input(p, contentFor(p, addressOnly), 'preview'));
  assert.ok(html.includes('>اكتب اسمك هون ☝️</small>'));
});

test('و — the sticky card: the chosen picture, else the product, else the gallery; the same one first for search engines', () => {
  const p = productOf('JO');
  const chosen = renderPage(input(p, contentFor(p, (s) => (s.type === 'sticky' ? { ...s, style: 'mini' as const, image: '/m/own.webp' } : s))));
  assert.match(chosen, /<div class="st" id="lp-sticky"[^]*?<img src="\/m\/own\.webp"[^>]*class="sti"/);
  assert.match(chosen, /"image":\["\/m\/own\.webp","https:\/\/crm\.example/);
  const product = renderPage(input(p, contentFor(p, (s) => (s.type === 'sticky' ? { ...s, style: 'mini' as const } : s))));
  assert.match(product, /<img src="https:\/\/crm\.example\/api\/public\/media\/p1\.webp"[^>]*class="sti"/);
  const bare = productOf('JO', []);
  const gallery = renderPage(input(bare, { ...contentFor(bare), sections: [...contentFor(bare).sections.map((s) => (s.type === 'sticky' ? { ...s, style: 'mini' as const } : s)), { id: 'g', type: 'gallery', enabled: true, title: '', images: ['/m/g1.webp'], layout: 'grid', look: contentFor(bare).sections[0].look } as Section] }));
  assert.match(gallery, /<img src="\/m\/g1\.webp"[^>]*class="sti"/);
});

test('ز — the offer after the order speaks the page\'s dialect', () => {
  const cfgOf = (html: string) => JSON.parse(/id="lp-cfg">([^<]*)</.exec(html)![1].replace(/\\u003c/g, '<'));
  assert.equal(cfgOf(renderPage(input(productOf('JO'), contentFor(productOf('JO'))))).up.r, 'بدل طلبك، مش فوقه');
  assert.equal(cfgOf(renderPage(input(productOf('SY'), contentFor(productOf('SY'))))).up.r, 'بدل طلبك الحالي، مو فوقه');
});

test('ح — search engines get our own copy of the picture as a full address, not the OMS one', () => {
  const src = 'https://crm.example/api/public/media/p1.webp';
  db.run(`INSERT INTO image_cache(src,url,url480,status,attempts,next_at,width,height) VALUES(?,?,?,'done',0,0,800,800)`, src, '/m/p1.webp', '/m/p1-480.webp');
  const p = productOf('JO');
  const out = localizeImages(renderPage(input(p, contentFor(p))));
  const ld = /application\/ld\+json">([^<]*)</.exec(out)![1];
  assert.ok(ld.includes('"https://pages.test/m/p1.webp"'), ld);
  assert.ok(!ld.includes('crm.example'));
});

// The block written by hand into kamaa-water and albetchu-scars (shortened: its styles, the hints, the digits).
const HAND = `<style id="zk-ph-small">.zk-hint{font-size:11.5px!important}</style>
<style>.zk-hint{display:block;font-size:12px;color:#2e7d32;margin:4px 2px 0;line-height:1.5}</style>
<script>(function(){function run(){var f=document.querySelector('form');if(!f||f.dataset.zk)return;f.dataset.zk=1;
function hint(n,ph,tx){var e=f.querySelector('[name="'+n+'"]');if(!e)return;if(ph)e.setAttribute('placeholder',ph);if(tx){var s=document.createElement('small');s.className='zk-hint';s.textContent=tx;e.insertAdjacentElement('afterend',s);}}
hint('full_name','مثال: محمد أحمد','اكتب اسمك هون ☝️');
hint('phone','مثال: 0933123456','اكتب رقمك هون ☝️');
hint('city','','📍 اكبس على محافظتك');
hint('address','مثال: دمشق، المزة، جانب جامع الأكرم','اكتب محافظتك ومنطقتك هون ☝️');}
if(document.readyState!=='loading')run();else document.addEventListener('DOMContentLoaded',run);})();</script>
<script>(function(){var A='٠١٢٣٤٥٦٧٨٩';function run(){var p=document.querySelector('input[name="phone"]');if(!p||p.dataset.zkn)return;p.dataset.zkn=1;}run();})();</script>`;

test('ط — the hand-written hints leave the page code (nothing twice); its other snippets and an undo stay', () => {
  db.run(`INSERT INTO workspaces(id,name,created_at) VALUES('w','w',0)`);
  db.run(`INSERT INTO pages(id,workspace_id,slug,name,draft,created_at,updated_at,custom_code) VALUES('k','w','kamaa-water','k','{}',0,0,?)`, HAND);
  db.run(`INSERT INTO pages(id,workspace_id,slug,name,draft,created_at,updated_at,custom_code) VALUES('o','w','other','o','{}',0,0,?)`, '<script>console.log(1)</script>');
  assert.equal(db.dropHandHints(), 1);
  const code = db.get(`SELECT custom_code FROM pages WHERE id='k'`)!.custom_code as string;
  assert.ok(!code.includes('function hint('), 'the hints script is gone');
  assert.ok(code.includes('zk-ph-small') && code.includes("dataset.zkn"), 'the styles and the digits script stay');
  assert.equal(db.get(`SELECT custom_code FROM pages WHERE id='o'`)!.custom_code, '<script>console.log(1)</script>');
  const versions = db.all(`SELECT foot FROM code_versions WHERE scope='k' ORDER BY created_at`);
  assert.deepEqual(versions.map((v) => v.foot), [HAND, code], 'before and after are kept');
  assert.equal(db.dropHandHints(), 0, 'once only');
});

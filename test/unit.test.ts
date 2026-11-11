import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeRich } from '../src/shared/rich-text.ts';
import { contentRefusal, contentSchema, ensureSellingCore, landingSectionSchema, newSection, parseSections, SECTION_TYPES } from '../src/shared/sections.ts';
import { isValidPhone, phoneForMatching } from '../src/shared/phone-rules.ts';
import { buildContent, STRUCTURES } from '../src/shared/structures.ts';
import { DESIGNS } from '../src/shared/designs.ts';
import { slugProblem, normalizeHost } from '../src/shared/slug.ts';
import { renderFragment, renderPage, type RenderInput } from '../src/server/render/page.ts';
import { contrast } from '../src/server/render/theme.ts';
import type { OmsProduct } from '../src/shared/oms-types.ts';
import { stripEmoji } from '../src/shared/pixel-events.ts';

const product: OmsProduct = {
  id: 'p', sku: 's', name: 'منتج', description: '', images: ['/x.png'], basePrice: 15, currency: 'JOD', minorUnit: 3, country: 'JO', storeName: 'متجر', status: 'ACTIVE', storeActive: true, availableStock: 5,
  offers: [
    { id: 'a', name: 'عبوة', quantity: 1, freeQuantity: 0, price: 15, listPrice: null, compareAtPrice: null, isDefault: false, deliveryIncluded: false, endsAt: null, sortOrder: 0 },
    { id: 'b', name: 'عبوتان', quantity: 2, freeQuantity: 1, price: 22, listPrice: 25, compareAtPrice: null, isDefault: true, deliveryIncluded: true, endsAt: null, sortOrder: 1 },
  ],
};
const input = (content: RenderInput['content'], mode: RenderInput['mode'] = 'public'): RenderInput => ({
  mode, page: { id: 'pg', slug: 'x-page', name: 'n' }, variant: 'a', content, product, geo: { country: 'JO', regions: [{ id: 'r', name: 'عمّان' }] },
  brand: { name: '', logo: '', phone: '', whatsapp: '962790000000' }, catalog: [], pixels: [], canonical: 'http://x/lp/x-page', islandSrc: '/a/lp.js',
});

test('rich text: what the browser would run cannot pass', () => {
  for (const evil of ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '<svg/onload=alert(1)>', '<b onclick="x()">a</b>', '<span style="x" data-c="9">a</span>', '</b><iframe src=x>']) {
    const out = sanitizeRich(evil);
    assert.ok(!/<(script|img|svg|iframe)/i.test(out), out);
    assert.ok(!/on\w+=/i.test(out.replace(/&lt;[^]*?/g, '')) || out.includes('&lt;'), out);
    assert.ok(!/style=/.test(out), out);
  }
});

test('rich text: allowed formatting survives and open tags close', () => {
  assert.equal(sanitizeRich('<b>a<span data-c="3">b'), '<b>a<span data-c="3">b</span></b>');
  assert.equal(sanitizeRich('a &amp; b & c'), 'a &amp; b &amp; c');
  assert.equal(sanitizeRich('1 < 2'), '1 &lt; 2');
  assert.equal(sanitizeRich('x<span>y</span>'), 'xy');
});

test('schema: links cannot execute code', () => {
  const bad = landingSectionSchema.safeParse({ id: 'f', type: 'footer', columns: [{ title: 'x', links: [{ label: 'a', url: 'javascript:alert(1)' }] }] });
  assert.equal(bad.success, false);
  const img = landingSectionSchema.safeParse({ id: 'h', type: 'hero', image: 'data:text/html,x' });
  assert.equal(img.success, false);
});

test('schema: refusal names the section, position, field and limit', () => {
  const raw = { theme: { accent: '#16a34a' }, sections: [{ id: 'a', type: 'announcement' }, { id: 'h', type: 'hero', headline: 'x'.repeat(130) }], seo: {} };
  const r = contentSchema.safeParse(raw);
  assert.equal(r.success, false);
  const msg = contentRefusal(r.error!, raw);
  assert.match(msg, /الواجهة/); assert.match(msg, /القسم 2/); assert.match(msg, /العنوان/); assert.match(msg, /120/);
});

test('schema: a stored block that no longer validates drops alone', () => {
  const out = parseSections([{ id: 'a', type: 'nope' }, { id: 'b', type: 'faq' }, { id: 'b', type: 'faq' }]);
  assert.deepEqual(out.map((s) => s.id), ['b']);
});

test('honesty: reviews have no field for an order id or verified badge', () => {
  const s = newSection('reviews', { items: [{ name: 'a', text: 'b', orderId: 'x', source: 'order' }].map(({ source: _s, ...x }) => x) });
  assert.ok(!('orderId' in s.items[0]));
  assert.equal(landingSectionSchema.safeParse({ id: 'r', type: 'reviews', items: [{ source: 'order' }] }).success, false);
});

test('honesty: seeds carry no invented numbers', () => {
  for (const t of SECTION_TYPES) assert.ok(!/\d/.test(JSON.stringify({ ...newSection(t), id: '', look: {} }).replace(/"(angle|overlay|stars|seconds|minutes|limit|columns|v)":\d+(\.\d+)?/g, '')), t);
});

test('selling core: form and sticky always come back', () => {
  const out = ensureSellingCore([newSection('hero'), { ...newSection('form'), enabled: false }]);
  assert.ok(out.find((s) => s.type === 'form')!.enabled);
  assert.ok(out.some((s) => s.type === 'sticky'));
});

test('phones per country', () => {
  assert.ok(isValidPhone('0790123456', 'JO'));
  assert.ok(isValidPhone('٠٧٩ ٠١٢ ٣٤٥٦', 'JO'));
  assert.ok(isValidPhone('+962790123456', 'JO'));
  assert.ok(!isValidPhone('0932545678', 'JO'));
  assert.ok(isValidPhone('0932545678', 'SY'));
  assert.ok(!isValidPhone('09912345678', 'SY'));
  assert.ok(isValidPhone('+905321234567', 'SY'));
  assert.ok(!isValidPhone('abc', 'JO'));
});

test('phone hashed with the order country dial code', () => {
  assert.equal(phoneForMatching('0944123456', 'SY'), '963944123456');
  assert.equal(phoneForMatching('0790123456', 'JO'), '962790123456');
});

test('slug and host rules', () => {
  assert.ok(slugProblem('a')); assert.ok(slugProblem('admin')); assert.ok(slugProblem('Bad Slug'));
  assert.equal(slugProblem('good-1'), null);
  assert.equal(normalizeHost('HTTPS://Shop.Example.com/x'), 'shop.example.com');
  assert.equal(normalizeHost('nope'), null);
});

test('every structure × design builds a valid page that can take an order', () => {
  assert.equal(STRUCTURES.length, 10);
  assert.equal(new Set(STRUCTURES.map((s) => s.id)).size, 10);
  for (const st of STRUCTURES) {
    assert.equal(st.sequence[0] === 'hero' || st.sequence[1] === 'hero', true, st.id);
    for (const t of ['form', 'sticky', 'footer'] as const) assert.ok(st.sequence.includes(t), `${st.id} lacks ${t}`);
    for (const d of DESIGNS) {
      const c = buildContent(st.id, d.id, product);
      assert.ok(contentSchema.safeParse(c).success, `${st.id}/${d.id}`);
      const html = renderPage(input(c));
      assert.match(html, /id="lp-form"/, `${st.id}/${d.id}`);
    }
  }
});

test('design ids are unique and accent stays legible as ink', () => {
  assert.equal(new Set(DESIGNS.map((d) => d.id)).size, DESIGNS.length);
  for (const d of DESIGNS) {
    const vars = renderFragment(input(buildContent('offer-first', d.id, product))).vars;
    const ink = /--accent-ink:(#\w+)/.exec(vars)![1], surface = /--surface:(#\w+)/.exec(vars)![1];
    assert.ok(contrast(ink, surface) >= 3, `${d.id} ${ink} on ${surface}`);
  }
});

test('all 21 section types render in public and preview without throwing', () => {
  assert.equal(SECTION_TYPES.length, 21);
  const c = buildContent('offer-first', DESIGNS[0].id, product);
  c.sections = SECTION_TYPES.map((t) => newSection(t));
  renderPage(input(c)); renderPage(input(c, 'preview'));
});

test('prices on the page are the server offer numbers, default offer first', () => {
  const html = renderPage(input(buildContent('offer-first', DESIGNS[0].id, product)));
  assert.match(html, /<b>22 د\.أ<\/b><s>25 د\.أ<\/s>/);
});

test('empty sections stay invisible to the visitor, framed for the seller', () => {
  const c = buildContent('offer-first', DESIGNS[0].id, product);
  c.sections = [newSection('reviews'), newSection('form'), newSection('sticky')];
  assert.ok(!renderPage(input(c)).includes('class="ph"'));
  assert.ok(renderPage(input(c, 'preview')).includes('class="ph"'));
});

test('urgency: real stock only between 1 and 20, nothing the seller can type', () => {
  const c = buildContent('offer-first', DESIGNS[0].id, product);
  c.sections = [newSection('urgency', { showRealStock: true }), newSection('form'), newSection('sticky')];
  assert.match(renderPage(input(c)), /بقي 5 فقط/);
  const inp = input(c); inp.product = { ...product, availableStock: 500 };
  assert.ok(!renderPage(inp).includes('فقط في المخزون'));
});

test('config JSON cannot break out of its script tag', () => {
  const c = buildContent('offer-first', DESIGNS[0].id, { ...product, name: '</script><script>alert(1)</script>' });
  const inp = input(c); inp.product = { ...product, name: '</script><script>alert(1)</script>' };
  assert.ok(!renderPage(inp).includes('</script><script>alert(1)'));
});

test('the prefilled Messenger message carries no emoji', () => {
  assert.equal(stripEmoji('مرحبا 👋🏽 طلبي ❤️ رقم {رقم_الطلب} 🇯🇴'), 'مرحبا طلبي رقم {رقم_الطلب}');
  const c = buildContent('offer-first', DESIGNS[0].id, product);
  c.sections = c.sections.map((s) => (s.type === 'form' ? { ...s, messengerMessage: 'أهلا 😀 {رقم_الطلب}' } : s));
  const html = renderPage({ ...input(c), brand: { name: '', logo: '', phone: '', whatsapp: '', messenger: 'mypage' } });
  assert.ok(html.includes('"m":"أهلا {رقم_الطلب}"'));
});

test('custom code reaches the live page only', () => {
  const c = buildContent('offer-first', DESIGNS[0].id, product);
  const customCode = { head: '<meta name="x-head">', foot: '<i id="x-foot"></i>' };
  const live = renderPage({ ...input(c), customCode });
  assert.ok(live.indexOf('x-head') < live.indexOf('</head>'));
  assert.ok(live.indexOf('x-foot') > live.indexOf('lp-cfg'));
  assert.ok(!renderPage({ ...input(c, 'preview'), customCode }).includes('x-head'));
});

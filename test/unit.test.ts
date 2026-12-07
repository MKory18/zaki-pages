import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeRich } from '../src/shared/rich-text.ts';
import { contentRefusal, contentSchema, ensureSellingCore, landingSectionSchema, newSection, parseSections, SECTION_TYPES } from '../src/shared/sections.ts';
import { isValidPhone, phoneForMatching } from '../src/shared/phone-rules.ts';
import { buildContent, FIRST_SCREEN, STRUCTURES } from '../src/shared/structures.ts';
import { DESIGNS } from '../src/shared/designs.ts';
import { slugProblem, normalizeHost } from '../src/shared/slug.ts';
import { renderFragment, renderPage, type RenderInput } from '../src/server/render/page.ts';
import { contrast } from '../src/server/render/theme.ts';
import type { OmsProduct, OmsVariants } from '../src/shared/oms-types.ts';
import { canPick, chooseMessage, piecesHtml, piecesOf, resizePieces, settle, unitOf, unitsCountError, variantsOf } from '../src/shared/variants.ts';
import { stripEmoji } from '../src/shared/pixel-events.ts';
import { FONTS, FONT_BUDGET_KB, fontPairKb } from '../src/shared/fonts.ts';
import { fontFaces, themeVars as vars } from '../src/server/render/theme.ts';
import { themeSchema, type PageContent, type SectionOf } from '../src/shared/sections.ts';
import { railSizes } from '../src/server/render/blocks.ts';
import { existsSync, readFileSync } from 'node:fs';
import { attrCookie, captureAttribution, cleanAttr, contractView, LEGACY_KEYS, omsAttribution, readAttrCookie } from '../src/shared/attribution.ts';
import { isPrivateAddress } from '../src/server/net-guard.ts';
import { INTAKE_PROMPT, LANDING_INTAKE_NOTE, SYSTEM_PROMPT, TOPIC_PROMPT } from '../src/server/chat-prompt.ts';
import { relayBody } from '../src/shared/chat-relay.ts';
import { CHAT_CSS } from '../src/shared/chat-css.ts';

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
  for (const t of SECTION_TYPES) assert.ok(!/\d/.test(JSON.stringify({ ...newSection(t), id: '', look: {} }).replace(/"(angle|overlay|stars|seconds|minutes|limit|columns|v|aiAvatarY)":\d+(\.\d+)?/g, '').replace(/"color":"#[0-9a-fA-F]{6}"/g, '')), t);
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
  assert.equal(STRUCTURES.length, 12);
  assert.equal(new Set(STRUCTURES.map((s) => s.id)).size, 12);
  for (const st of STRUCTURES) {
    assert.equal(FIRST_SCREEN.includes(st.sequence[0]) || FIRST_SCREEN.includes(st.sequence[1]), true, st.id);
    if (st.design) assert.ok(DESIGNS.some((d) => d.id === st.design), `${st.id} suggests an unknown design`);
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

test('all 30 section types render in public and preview without throwing', () => {
  assert.equal(SECTION_TYPES.length, 30);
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

test('every registered font ships both weights, Arabic and Latin', () => {
  assert.ok(FONTS.length >= 20);
  for (const f of FONTS.filter((x) => x.pkg)) for (const w of new Set(f.weights)) for (const part of ['arabic', 'latin']) {
    assert.ok(existsSync(`node_modules/@fontsource/${f.pkg}/files/${f.pkg}-${part}-${w}-normal.woff2`), `${f.key} ${part} ${w}`);
  }
  assert.equal(fontFaces(['system']).css, '');
  assert.match(fontFaces(['lalezar']).css, /font-weight:100 900/);
});

test('custom colours: the text stays readable whatever the seller picks', () => {
  const t = themeSchema.parse({ accent: '#16a34a', bg: '#000000', surface: '#111111', text: '#151515' });
  const v = vars(t);
  const text = /--text:(#\w+)/.exec(v)![1], surface = /--surface:(#\w+)/.exec(v)![1];
  assert.equal(surface, '#111111');
  assert.ok(contrast(text, surface) >= 4.5, text);
});

test('the page carries the finish the seller chose', () => {
  const c = buildContent('offer-first', 'fire-deal', product);
  const html = renderPage(input(c));
  assert.match(html, /data-btn="raised"/); assert.match(html, /data-pattern="glow"/); assert.match(html, /data-pulse/);
  assert.match(html, /font-family:'Changa'/.source ? /@font-face\{font-family:'Changa'/ : /x/);
});

test('pictures are never fetched from inside the server network', () => {
  for (const ip of ['127.0.0.1', '10.2.3.4', '172.20.0.5', '192.168.1.9', '169.254.169.254', '100.64.1.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) assert.ok(isPrivateAddress(ip), ip);
  for (const ip of ['65.109.139.95', '8.8.8.8', '2a01:4f8::1']) assert.ok(!isPrivateAddress(ip), ip);
});

test('every ready-made design keeps its fonts inside the first-screen budget', () => {
  assert.ok(DESIGNS.length >= 38);
  for (const d of DESIGNS) assert.ok(fontPairKb(d.theme.font, d.theme.headingFont) <= FONT_BUDGET_KB, `${d.id}: ${fontPairKb(d.theme.font, d.theme.headingFont)}KB`);
});

test('visitor: country from the address, device, system and in-app browser from the user-agent', async () => {
  const { countryOf, parseUa } = await import('../src/server/visitor.ts');
  assert.equal(countryOf('82.212.64.1'), 'JO');
  assert.equal(countryOf('8.8.8.8'), 'US');
  assert.equal(countryOf('2001:4860:4860:0'), 'US', 'the /64 clientIp keeps still maps');
  assert.equal(countryOf('local'), '');
  assert.equal(countryOf('10.0.0.1'), '');
  const ig = parseUa('Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Instagram 309.0.0.0 (iPhone14,2; iOS 17_1)');
  assert.deepEqual(ig, { device: 'mobile', os: 'ios', app: 'instagram' });
  assert.equal(parseUa('Mozilla/5.0 (Linux; Android 13; SM-A515F) AppleWebKit/537.36 Chrome/119 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/440.0]').app, 'facebook');
  assert.equal(parseUa('Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 Chrome/118 Mobile Safari/537.36 trill_310405 BytedanceWebview/d8a21c6').app, 'tiktok');
  assert.deepEqual(parseUa('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36 Edg/120'), { device: 'desktop', os: 'windows', app: 'edge' });
  assert.deepEqual(parseUa('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1'), { device: 'tablet', os: 'ios', app: 'safari' });
  assert.equal(parseUa('Mozilla/5.0 (Linux; Android 13; SM-X200) AppleWebKit/537.36 Chrome/119 Safari/537.36').device, 'tablet');
});

test('a section can carry its own fonts and button size, and the page loads those fonts', () => {
  const c = buildContent('offer-first', 'cod-clean', product);
  c.sections = c.sections.map((s) => (s.type === 'hero'
    ? { ...s, look: { ...s.look, text: { ...s.look.text, headingFont: 'lalezar', font: 'tajawal' }, button: { ...s.look.button, size: 'l' as const, wide: true } } }
    : s.type === 'benefits' ? { ...s, look: { ...s.look, text: { ...s.look.text, headingFont: 'no-such-font' } } } : s));
  const html = renderPage(input(c));
  assert.match(html, /class="s hero"[^>]*data-hf="lalezar"/);
  assert.match(html, /class="s hero"[^>]*data-f="tajawal"/);
  assert.match(html, /class="s hero"[^>]*data-bs="l"[^>]*data-bw/);
  assert.ok(!html.includes('no-such-font'), 'an unknown font is dropped');
  assert.match(html, /@font-face\{font-family:'Lalezar'/);
  assert.match(html, /@font-face\{font-family:'Tajawal'/);
  assert.match(html, /\[data-hf=lalezar\]\{--hfont:'Lalezar'/);
});

test('the floating order bar is a small card with the product and its price, or the wide button if chosen', () => {
  const c = buildContent('offer-first', 'cod-clean', product);
  const mini = renderPage(input(c));
  assert.match(mini, /id="lp-sticky" data-k="mini"/);
  assert.match(mini, /class="stm" href="#lp-form" data-go/);
  assert.ok(mini.includes(`<b>${product.name}</b>`), 'the product name is on the card');
  assert.match(mini, /id="lp-sp"/);
  c.sections = c.sections.map((s) => (s.type === 'sticky' ? { ...s, style: 'bar' as const } : s));
  const bar = renderPage(input(c));
  assert.ok(!bar.includes('data-k="mini"'));
  assert.match(bar, /id="lp-sticky"[^>]*><a class="btn"/);
});

test('a section the reveal animation brings in becomes visible', () => {
  const html = renderPage(input(buildContent('offer-first', 'cod-clean', product)));
  // The shown rule must outrank the hidden one, which carries :not(.hero):not(.fs).
  assert.ok(html.includes('.js [data-anim] .s.in:not(.hero):not(.fs){opacity:1;transform:none}'));
});

test('a YouCan builder page becomes the same strip of pictures, its form and its floating button', async () => {
  const { parseYouCan, sectionsFrom } = await import('../src/server/youcan-parse.ts');
  const html = `<title>طنين الأذن</title><style>#PBS-f { background: url(https://cdn.example.com/bg.png), transparent; }</style>
<section id="PBS-t" class="section page-section title-section PBS-t"><style>#PBS-t{}</style><div class="fr-view"><p>قطر طنين الأذن</p></div></div></section>
<section id="PBS-a" class="section page-section image-section"><img src="https://cdn.example.com/1.png"></section>
<section class="section page-section link-button-section sticky-mobile" id="PBS-s"><a><span class="inner-text">اطلب الان</span></a></section>
<section id="PBS-b" class="section page-section image-section"><img src="https://cdn.example.com/2.png"></section>
<section id="PBS-f" class="section page-section express-checkout-form-section"><express-checkout-form form-header="&lt;p&gt;&lt;strong&gt;عرض لمدة محدودة!!&lt;/strong&gt;&lt;/p&gt;" :product="{&quot;name&quot;:&quot;قطرة طنين الأذن&quot;}" button-text="اضغط هنا لإتمام الطلب"></express-checkout-form></section>
<section id="PBS-c" class="section page-section image-section"><img src="https://cdn.example.com/3.png"><img src="http://insecure.example.com/x.png"></section>`;
  const r = parseYouCan(html);
  assert.equal(r.title, 'طنين الأذن');
  const form = r.blocks.find((b) => b.kind === 'form')!;
  assert.equal(form.product, 'قطرة طنين الأذن');
  assert.equal(form.heading, 'عرض لمدة محدودة!!');
  assert.equal(form.background, 'https://cdn.example.com/bg.png');
  const s = sectionsFrom(r.blocks);
  assert.deepEqual(s.map((x) => x.type), ['text', 'gallery', 'form', 'gallery', 'sticky', 'thankyou']);
  assert.deepEqual((s[1] as any).images, ['https://cdn.example.com/1.png', 'https://cdn.example.com/2.png'], 'pictures before the form run as one strip');
  assert.deepEqual((s[3] as any).images, ['https://cdn.example.com/3.png'], 'only https pictures');
  assert.equal((s[2] as any).submitLabel, 'اضغط هنا لإتمام الطلب');
  assert.equal((s[2] as any).look.background.image, 'https://cdn.example.com/bg.png');
  assert.equal((s[4] as any).text, 'اطلب الان');
  assert.equal((s[1] as any).layout, 'stack');
});

test('the sections YouCan had and we lacked render, and the video waits for a press', async () => {
  const { youtubeId } = await import('../src/server/render/blocks.ts');
  for (const u of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://youtu.be/dQw4w9WgXcQ?t=3', 'https://youtube.com/shorts/dQw4w9WgXcQ']) assert.equal(youtubeId(u), 'dQw4w9WgXcQ', u);
  const c = buildContent('offer-first', 'cod-clean', product);
  const at = c.sections.findIndex((s) => s.type === 'form');
  c.sections.splice(at, 0,
    newSection('video', { url: 'https://youtu.be/dQw4w9WgXcQ', title: 'شوف بعينك' }),
    newSection('compare', { before: 'https://cdn.example.com/b.jpg', after: 'https://cdn.example.com/a.jpg' }),
    newSection('marquee'),
    newSection('imagetext', { image: 'https://cdn.example.com/i.jpg', title: 'مصنوع بعناية', text: 'كلام', ctaText: 'اطلب' }),
    newSection('button', { text: 'اطلب هلأ' }),
    newSection('spacer', { line: true }),
    newSection('social', { whatsapp: 'https://wa.me/962790000000', instagram: 'https://instagram.com/x' }),
  );
  const html = renderPage(input(c));
  assert.match(html, /data-video="https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ\?autoplay=1/);
  assert.ok(!/<iframe[^>]*youtube/.test(html), 'no video player until the visitor presses play');
  assert.match(html, /i\.ytimg\.com\/vi\/dQw4w9WgXcQ\/hqdefault\.jpg/);
  assert.match(html, /class="ba" data-ba/);
  assert.match(html, /class="mq"[^>]*><div class="mq-t"/);
  assert.ok(html.includes('توصيل مجاني لكل المحافظات'));
  assert.match(html, /class="it" data-side="start"/);
  assert.match(html, /class="s cta"[\s\S]*?href="#lp-form" data-go>اطلب هلأ</);
  assert.match(html, /class="spx"[^>]*><hr>/);
  assert.match(html, /class="soc"><a href="https:\/\/wa\.me\/962790000000"/);
  const bad = renderPage(input({ ...c, sections: [newSection('video', { url: 'https://evil.example.com/x' }), ...c.sections.filter((s) => s.type === 'form')] }));
  assert.ok(!bad.includes('evil.example.com'), 'an unknown video address is not embedded');
});

test('confirmation needs a clear yes; hedges, buts and maybes never confirm', async () => {
  const { explicitYes, explicitCancel, said, splitQuick, mentionsAmount } = await import('../src/server/chat-words.ts');
  assert.ok(mentionsAmount('الإجمالي 24.5 دينار', 24.5));
  assert.ok(mentionsAmount('بتدفع ٤٥ دينار', 45));
  assert.ok(mentionsAmount('المجموع 185,000 ل.س', 185000));
  assert.ok(!mentionsAmount('عندك 3 عبوات', 45), 'a quantity is not the amount');
  for (const yes of ['إي، أكدولي الطلب.', 'تمام، ابعتوه', 'موافق، كل التفاصيل صحيحة', 'أكيد', 'ايوه ثبتوه', 'yes ok'])
    assert.ok(explicitYes(yes), yes);
  for (const no of ['يمكن.', 'خليني فكر', 'بعدين', 'إن شاء الله', 'تمام إن شاء الله', 'إي بس بدي غير العنوان', 'لا', 'مش متأكد', 'شو يعني؟', ''])
    assert.ok(!explicitYes(no), no);
  assert.ok(explicitCancel('بدي ألغي الطلب'));
  assert.ok(explicitCancel('ما بدي ياه، إلغاء'));
  assert.ok(!explicitCancel('يمكن ألغي بعدين'));
  assert.ok(!explicitCancel('بالغرام قديش؟'));
  assert.ok(said('إي، أكدولي الطلب!', 'إي أكدولي الطلب'), 'punctuation and hamza do not matter');
  assert.ok(!said('يمكن', 'إي أكدولي الطلب'), 'the model cannot put words in the customer\'s mouth');
  assert.deepEqual(splitQuick('هيك صحيح؟\n[[أزرار: إي صحيح | بدي غيّر العنوان]]'), { text: 'هيك صحيح؟', quick: ['إي صحيح', 'بدي غيّر العنوان'] });
  assert.deepEqual(splitQuick('تمام'), { text: 'تمام', quick: [] });
  assert.equal(splitQuick('نص مقطوع [[أزرار: إي').text, 'نص مقطوع', 'a half-written button line never shows');
});

test('the chat window styles travel with the script, not in every page', async () => {
  const c = buildContent('offer-first', 'cod-clean', product);
  const on = { ...c, sections: c.sections.map((s) => (s.type === 'form' ? { ...s, aiChat: true } : s)) };
  assert.ok(!renderPage(input(on)).includes('.zc{'), 'a page carries no chat styles of its own');
  const { CHAT_CSS } = await import('../src/shared/chat-css.ts');
  assert.ok(CHAT_CSS.includes('.zc{') && CHAT_CSS.includes('.zc-a img'));
  const { readFileSync } = await import('node:fs');
  assert.match(readFileSync('src/island/chat.ts', 'utf8'), /zc-css/, 'the chat injects them once when it opens');
  assert.equal((landingSectionSchema.parse({ id: 'f', type: 'form' }) as { aiChat?: boolean }).aiChat, false, 'off unless a page asks for it');
});

test('clothes rail: three hoodies by colour, hanger and copy by default, a colour must be a colour', () => {
  const r = newSection('rail');
  assert.equal(r.kind, 'hoodie'); assert.equal(r.hanger, 'wood'); assert.equal(r.autoplay, false); assert.equal(r.showPrice, true);
  assert.equal(r.style, 'studio', 'a new rail is the studio one');
  assert.equal(r.eyebrow, 'تشكيلة جديدة · هوديز');
  assert.equal(r.blurb, '', 'what the cloth is, the seller writes');
  assert.equal(r.orderText, 'اطلب هذا');
  assert.deepEqual(r.sizes, ['S', 'M', 'L', 'XL'].map((label) => ({ label, note: '' })), 'sizes by label; the seller writes the measurements');
  assert.equal(r.caption, 'اضغط على قطعة لتلفّها وتفتحها عن قرب');
  assert.equal((landingSectionSchema.parse({ id: 'r', type: 'rail' }) as SectionOf<'rail'>).caption, 'اضغط على القطعة لتلفّها، واضغط مرة ثانية لتشوفها عن قرب', 'a rail saved before keeps its words');
  assert.deepEqual(r.items.map((x) => x.name), ['هودي رمادي', 'هودي كحلي', 'هودي أخضر']);
  assert.ok(r.items.every((x) => /^#[0-9a-f]{6}$/i.test(x.color) && !x.image && !x.tag), 'colours only: no photo, no typed price');
  assert.equal(landingSectionSchema.safeParse({ id: 'r', type: 'rail', items: [{ name: 'x', color: 'red;background:url(x)' }] }).success, false);
  assert.equal(landingSectionSchema.safeParse({ id: 'r', type: 'rail', items: [{ name: 'x', image: 'javascript:alert(1)' }] }).success, false);
  assert.equal(landingSectionSchema.safeParse({ id: 'r', type: 'rail', hanger: 'gold' }).success, false);
  assert.equal(newSection('looks').title, 'جرّب اللوك');
});

test('clothes rail: one piece per item, drawn when there is no photo, tagged with the OMS price, with a close-up to order from', () => {
  const c = buildContent('fashion', 'street-pastel', product);
  // The pastel look, as a rail saved before the studio has it.
  c.sections = c.sections.map((s) => (s.type === 'rail' ? { ...s, style: 'pastel' as const, orderText: 'اطلب هذا اللون', sizes: [] } : s));
  const html = renderPage(input(c));
  assert.equal((html.match(/<li class="rl-i"/g) ?? []).length, 3);
  assert.equal((html.match(/<button type="button" class="rl-p" aria-pressed="false"/g) ?? []).length, 3);
  assert.equal((html.match(/<svg class="gm"/g) ?? []).length, 6, 'front and back drawn for each of three hoodies');
  assert.match(html, /style="--c:#1f2a44;--i:1"/);
  assert.equal((html.match(/<span class="rl-tag">22 د\.أ<\/span>/g) ?? []).length, 3, 'the default offer price, from the OMS');
  assert.match(html, /<h1 class="rl-h">منتج<\/h1>/, 'with no hero the rail carries the h1');
  assert.match(html, /class="rl-dlg" role="dialog" aria-modal="true"[^>]*hidden/);
  assert.match(html, /data-rl-order>اطلب هذا اللون</);
  assert.match(html, /class="rl-cta" href="#lp-form" data-go>تسوّق التشكيلة/);
  assert.match(html, /<div class="rl-x" hidden><h3>هودي كحلي<\/h3>/);
  assert.match(html, /<input type="radio" name="city"/, 'the order form keeps its city list');
  assert.match(html, /id="f-notes"/, 'and its notes box, where the chosen colour goes');
  assert.ok(html.includes('.s.rail:not(.hero):not(.fs){opacity:1;transform:none}'), 'the first screen never waits for the reveal');

  // A photo replaces the drawing; its back waits in the hidden box; a seller's own tag wins; price can be hidden.
  c.sections = c.sections.map((s) => (s.type === 'rail' ? { ...s, showPrice: false, items: [
    { ...s.items[0], image: 'https://cdn.example.com/front.png', backImage: 'https://cdn.example.com/back.png', tag: 'جديد', details: 'قطن ثقيل، قبعة مبطّنة' },
    s.items[1],
  ] } : s));
  const two = renderPage(input(c));
  assert.equal((two.match(/<li class="rl-i"/g) ?? []).length, 2);
  assert.match(two, /<span class="rl-f"><img src="https:\/\/cdn\.example\.com\/front\.png"[^>]*fetchpriority="high"/);
  assert.match(two, /<div class="rl-bk"><img src="https:\/\/cdn\.example\.com\/back\.png"[^>]*loading="lazy"/);
  assert.match(two, /<span class="rl-tag">جديد<\/span>/);
  assert.ok(!two.includes('<span class="rl-tag">22 د.أ</span>'), 'no offer price on the tags when switched off');
  assert.match(two, /<ul class="rl-ch"><li>قطن ثقيل<\/li><li>قبعة مبطّنة<\/li><\/ul>/);
  // Empty in public, framed in the editor, no dialog in the editor.
  const empty = { ...c, sections: [newSection('rail', { items: [] }), ...c.sections.filter((s) => s.type === 'form' || s.type === 'sticky')] };
  assert.ok(!renderPage(input(empty)).includes('class="s rail"'));
  assert.match(renderPage(input(empty, 'preview')), /رف الملابس — أضف قطعة/);
  assert.ok(!renderPage(input(c, 'preview')).includes('class="rl-dlg"'));
});

test('looks: a snap carousel of the product photos, the first one in focus', () => {
  const c = buildContent('fashion', 'street-pastel', { ...product, images: ['/a.jpg', '/b.jpg', '/c.jpg'] });
  const looks = c.sections.find((s) => s.type === 'looks')!;
  assert.equal(looks.type === 'looks' && looks.items.length, 3);
  const html = renderPage(input(c));
  assert.equal((html.match(/<figure class="lk-i"/g) ?? []).length, 3);
  assert.match(html, /<figure class="lk-i" data-on><img src="\/a\.jpg"/);
  assert.equal((html.match(/<div class="lk-d">/g) ?? []).length, 1);
  assert.match(html, /scroll-snap-type:x mandatory/);
  const none = buildContent('fashion', 'street-pastel', { ...product, images: [] });
  assert.ok(!renderPage(input(none)).includes('class="s looks"'), 'no photos, no empty carousel for the visitor');
});

test('the clothes structure: rail first, then looks, offers and the order form, in its own studio design', () => {
  const st = STRUCTURES.find((s) => s.id === 'fashion')!;
  assert.equal(st.name, 'ملابس — رف وأزياء');
  assert.deepEqual(st.sequence.slice(0, 3), ['rail', 'looks', 'offers']);
  const c = buildContent('fashion', st.design!, product);
  assert.ok(contentSchema.safeParse(c).success);
  assert.equal(c.theme.design, 'studio-cream');
  assert.equal(c.theme.mood, 'warm');
  assert.equal(c.theme.headingFont, 'markazi', 'a serif for the names, as in the studio');
  const rail = c.sections.find((s) => s.type === 'rail')!;
  assert.equal(rail.type === 'rail' && rail.title, 'منتج');
  assert.equal(rail.type === 'rail' && rail.style, 'studio');
  const ben = c.sections.find((s) => s.type === 'benefits')!;
  assert.deepEqual(ben.type === 'benefits' && ben.items.map((x) => x.title), ['القماش', 'القصّة والمقاس', 'الدفع عند الاستلام']);
  assert.ok(ben.type === 'benefits' && ben.items.every((x) => !x.text), 'headings only: the seller writes the claims');
  const d = DESIGNS.find((x) => x.id === 'street-pastel')!;
  assert.equal(d.name, 'نسيم'); assert.equal(d.category, 'أزياء'); assert.equal(d.theme.font, 'readex'); assert.equal(d.theme.corners, 'round');
  const vars = renderFragment(input(c)).vars;
  assert.match(vars, /--bg:#fbf6ee/);
  assert.match(vars, /--rb:999px/);
  // The pastel design stays for whoever picks it.
  assert.equal(renderFragment(input(buildContent('fashion', 'street-pastel', product))).vars.match(/--bg:#f5f3fb/)?.length, 1);
});

test('studio rail: a rope, the piece in front named under it, and a full-screen close-up with colours, sizes and one dark press', () => {
  const c = buildContent('fashion', 'studio-cream', product);
  const html = renderPage(input(c));
  assert.match(html, /<section class="s rail" data-sid="[^"]+" data-style="studio"/);
  assert.equal((html.match(/<li class="rl-i" style="--c:#[0-9a-f]{6};--i:\d" data-pr="22 د\.أ">/g) ?? []).length, 3, 'each piece carries its price for the caption');
  assert.ok(!html.includes('class="rl-dots"'), 'the studio shows how far along the rail it is instead of dots');
  // The top line: the page's name (the h1) and the bag that goes to the order; no big title over the rack.
  assert.match(html, /<div class="rl-hd"><h1 class="rl-h">منتج<\/h1><a class="rl-bag" href="#lp-form" data-go aria-label="تسوّق التشكيلة"><svg/);
  assert.equal((html.match(/class="rl-h"/g) ?? []).length, 1);
  // Under the rack: how to use it, the piece's name and price (shown once one is chosen), how far along, and the link.
  assert.match(html, /<div class="rl-ft"><div class="rl-l"><p class="rl-cap" id="rl-cap-[^"]+">اضغط على قطعة لتلفّها وتفتحها عن قرب<\/p><div class="rl-now"><b class="rl-nm">هودي كحلي<\/b><span class="rl-pr">22 د\.أ<\/span><\/div><span class="rl-pg"><i style="--p:0\.6+\d*"><\/i><small>3 قطع<\/small><\/span><\/div><div class="rl-sd"><a class="rl-cta" href="#lp-form" data-go>/);
  assert.ok(html.includes('.rl-ft .rl-now{display:none}.rl-ft[data-on] .rl-now{display:grid'), 'the name waits until a piece is chosen');
  const withBlurb = renderPage(input({ ...c, sections: c.sections.map((s) => (s.type === 'rail' ? { ...s, blurb: 'فليس ثقيل' } : s)) }));
  assert.match(withBlurb, /<div class="rl-sd"><p class="rl-bl">فليس ثقيل<\/p><a class="rl-cta"/);
  assert.match(html, /class="rl-dlg rl-full" data-h="wood" role="dialog" aria-modal="true"[^>]*hidden/);
  assert.match(html, /<p class="rl-no"><b class="rl-ix"><\/b> \/ 03<\/p>/);
  assert.equal((html.match(/<button type="button" role="radio" aria-checked="false" data-ci="\d" style="--c:#/g) ?? []).length, 3, 'one colour dot per piece');
  assert.deepEqual([...html.matchAll(/data-size="([^"]*)" data-note=""/g)].map((m) => m[1]), ['S', 'M', 'L', 'XL']);
  assert.match(html, /<button type="button" class="rl-add" data-rl-order><svg[^>]*>.*?<\/svg><span class="rl-al">اطلب هذا<\/span><\/button>/);
  assert.ok(html.includes('.rail[data-style=studio]{background:linear-gradient(180deg,#f7f4ef,#eee8df)'));
  assert.ok(!renderPage(input(c, 'preview')).includes('class="rl-dlg rl-full"'), 'no close-up in the editor');

  // The seller's measurements show under their size; a product with a size option in the OMS gives the sizes.
  const railOf = (x: PageContent) => x.sections.find((s) => s.type === 'rail') as SectionOf<'rail'>;
  const mine = { ...railOf(c), sizes: [{ label: 'M', note: 'الصدر 57 سم · الطول 70 سم' }, { label: '', note: 'x' }] };
  assert.deepEqual(railSizes(mine, product as never), [{ label: 'M', note: 'الصدر 57 سم · الطول 70 سم' }], 'an empty size is dropped');
  const withSizes = { ...product, variants: { options: [
    { id: 'o1', name: 'اللون', values: [{ id: 'v1', label: 'أسود', swatch: '#000000' }] },
    { id: 'o2', name: 'المقاس', values: [{ id: 's1', label: 'M', swatch: null }, { id: 's2', label: 'L', swatch: null }] },
  ], combinations: [] } };
  assert.deepEqual(railSizes(mine, withSizes as never), [{ label: 'M', note: 'الصدر 57 سم · الطول 70 سم' }, { label: 'L', note: '' }]);

  // The close-up's 3D parts: the depth layers, the turning piece in its sway, and the bag it drops into.
  assert.match(html, /<span class="rl-dbag" aria-hidden="true"><svg[^>]*>.*?<\/svg><b class="rl-cnt"><\/b><\/span>/);
  assert.ok(html.includes('<div class="rl-sway"><div class="rl-spin"><div class="rl-core" aria-hidden="true"></div><div class="rl-sf"></div><div class="rl-sb"></div></div></div>'));
  assert.ok(html.includes('rotateY(-62deg)'), 'at rest the pieces hang side-on');

  // Photos that bring their own hanger and price tag: the rail draws neither, and the price still goes under the rack.
  const photos = renderPage(input({ ...c, sections: c.sections.map((s) => (s.type === 'rail' ? { ...s, hanger: 'photo' as const, items: s.items.map((it) => ({ ...it, image: '/m/x.webp' })) } : s)) }));
  assert.ok(!photos.includes('class="rl-tag"') && !photos.includes('class="rl-hg"') && !photos.includes('class="rl-sh"'));
  assert.match(photos, /data-pr="22 د\.أ"/);
  assert.match(photos, /<div class="rl" data-rail data-h="photo"/);

  // A rail saved before the studio keeps its pastel look and its own close-up.
  const old = landingSectionSchema.parse({ id: 'r', type: 'rail', items: [{ name: 'هودي', color: '#111111' }] }) as SectionOf<'rail'>;
  assert.equal(old.style, 'pastel'); assert.deepEqual(old.sizes, []); assert.equal(old.orderText, 'اطلب هذا اللون');
});

test('the assistant talks as سارة and never says it is a bot on its own, yet never claims to be human when sincerely asked; and stays on topic', () => {
  for (const p of [SYSTEM_PROMPT, `${SYSTEM_PROMPT}\n\n${INTAKE_PROMPT}`]) {
    assert.match(p, /Never call yourself a bot, an AI, a program or a virtual assistant on your own/);
    assert.match(p, /sincerely asks whether they are talking to a real person or a bot, never claim to be human/);
    assert.ok(!p.includes('If asked, say plainly'), 'no longer announced');
    assert.match(p, /Stay on the order and the store's products/);
  }
  assert.match(TOPIC_PROMPT, /exactly one word: ON, OFF or TROLL/);
  assert.match(TOPIC_PROMPT, /TROLL: the customer is clearly fooling around or abusive/);
  assert.match(TOPIC_PROMPT, /asking whether the assistant is a bot, greetings, thanks/, 'greetings, thanks and asking about the bot are on topic');
  assert.match(TOPIC_PROMPT, /complaints about the order/);
  assert.match(TOPIC_PROMPT, /When unsure between ON and anything else, answer ON/);
});

test('governorates: one tap per region in a labelled group, a text box with no list, address-only untouched', () => {
  const c = buildContent('offer-first', DESIGNS[0].id, product);
  const regions = Array.from({ length: 14 }, (_, i) => ({ id: `r${i}`, name: `R${i} <b>` }));
  for (const mode of ['public', 'preview'] as const) {
    const html = renderPage({ ...input(c, mode), geo: { country: 'SY', regions } });
    assert.ok(!html.includes('<select id="f-city"') && !html.includes('select name="city"'), `${mode}: no select`);
    assert.equal((html.match(/<input type="radio" name="city" value="R\d+ &lt;b&gt;" required aria-describedby="e-city">/g) ?? []).length, 14, `${mode}: one escaped radio per region`);
    assert.match(html, /<fieldset class="fld cg" data-f="city"><legend>المدينة \/ المحافظة<\/legend><div class="cgg">/, `${mode}: a named group`);
    assert.match(html, /<div class="err" id="e-city"><\/div><\/fieldset>/, `${mode}: error slot the island fills`);
  }
  const none = renderPage({ ...input(c), geo: { country: 'SY', regions: [] } });
  assert.match(none, /<input id="f-city" name="city" maxlength="60"/, 'no regions: a text box');
  assert.ok(!none.includes('type="radio" name="city"'));
  const addr = { ...c, sections: c.sections.map((s) => (s.type === 'form' ? { ...s, cityField: 'address' as const } : s)) };
  const a = renderPage({ ...input(addr), geo: { country: 'SY', regions } });
  assert.ok(a.includes('data-addr-only') && !a.includes('name="city"') && a.includes('<textarea id="f-address"'), 'address-only: one box, no list');
});

// ── ad attribution (contracts/pages-mediabuyer.v1.json: the media buyer's proposal, iahmed30004000-wq/zaki-mediabuyer
//    PR #52, plus the earlier keys added as optional fields by the owner's decision of 17/11; Pages is the source of truth) ──

/** A small draft-07 checker: the keywords the contract's request schema uses, and nothing else. */
type Schema = { type?: string | string[]; required?: string[]; properties?: Record<string, Schema>; additionalProperties?: boolean; enum?: unknown[]; pattern?: string; maxLength?: number };
function check(s: Schema, v: unknown, path = '$'): string[] {
  const errs: string[] = [];
  const kind = Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v;
  const types = s.type === undefined ? [] : Array.isArray(s.type) ? s.type : [s.type];
  if (types.length && !types.includes(kind)) return [`${path}: ${kind} is not ${types.join('|')}`];
  if (s.enum && !s.enum.includes(v)) errs.push(`${path}: not one of ${s.enum.join(',')}`);
  if (typeof v === 'string') {
    if (s.maxLength !== undefined && [...v].length > s.maxLength) errs.push(`${path}: longer than ${s.maxLength}`);
    if (s.pattern && !new RegExp(s.pattern, 'u').test(v)) errs.push(`${path}: does not match ${s.pattern}`);
  }
  if (kind === 'object') {
    const o = v as Record<string, unknown>;
    for (const r of s.required ?? []) if (!(r in o)) errs.push(`${path}.${r}: required`);
    for (const [k, val] of Object.entries(o)) {
      if (s.properties?.[k]) errs.push(...check(s.properties[k], val, `${path}.${k}`));
      else if (s.additionalProperties === false) errs.push(`${path}.${k}: not allowed`);
    }
  }
  return errs;
}
const contract = JSON.parse(readFileSync('contracts/pages-mediabuyer.v1.json', 'utf8'));
const orderEndpoint = contract.endpoints.find((e: any) => e.id === 'pages.order-with-attribution');
const orderSchema: Schema = orderEndpoint.request_schema;

/** What the island sends after a click on an ad the media buyer made (its url_tags), plus Meta's cookies. */
const fromAd = {
  utm_source: 'fb', utm_medium: 'Facebook_Mobile_Feed', utm_campaign: '120210000000000009', utm_term: '120210000000000005', utm_content: '120211000000000001',
  ad_name: 'CR00147_TRF01_hook2', fbclid: 'IwAR0example', fbc: 'fb.1.1762200000000.IwAR0example', fbp: 'fb.1.1762200000000.1234567890',
  landing_url: 'https://pages.zakiai.io/lp/kamaa-eye-water', c: 'spring', landing_ref: 'https://m.facebook.com/',
};

test('attribution: the checker itself accepts the contract example and refuses what the contract refuses', () => {
  assert.deepEqual(check(orderSchema, orderEndpoint.example_request), []);
  assert.ok(check(orderSchema, { attribution: { ad_id: 'abc123' } }).some((e) => e.includes('ad_id')), 'an id that is not digits');
  assert.ok(check(orderSchema, { attribution: { utm_source: 'x'.repeat(41) } }).length, 'too long');
  assert.ok(check(orderSchema, { attribution: { method: 'naming' } }).length, 'unknown method');
  assert.ok(check(orderSchema, { attribution: { nope: '1' } }).some((e) => e.includes('not allowed')), 'an unknown field');
  assert.ok(check(orderSchema, {}).some((e) => e.includes('required')));
});

test('attribution: the whole order payload, earlier keys included, validates strictly against the contract schema', () => {
  const a = omsAttribution(fromAd);
  assert.deepEqual(check(orderSchema, { attribution: contractView(a) }), [], 'the contract keys alone validate strictly');
  assert.deepEqual(contractView(a), {
    method: 'url_tags', ad_id: '120211000000000001', adset_id: '120210000000000005', campaign_id: '120210000000000009', ad_name: 'CR00147_TRF01_hook2',
    utm_source: 'fb', utm_medium: 'Facebook_Mobile_Feed', fbclid: 'IwAR0example', fbc: 'fb.1.1762200000000.IwAR0example', fbp: 'fb.1.1762200000000.1234567890',
    landing_url: 'https://pages.zakiai.io/lp/kamaa-eye-water',
  });
  // The whole object, checked as sent: the earlier keys PR #1 sent (and the OMS branch reads) are optional fields of the contract now (owner, 17/11).
  assert.deepEqual(check(orderSchema, { attribution: a }), [], 'the whole object validates strictly');
  const props = Object.keys((orderSchema as any).properties.attribution.properties);
  for (const k of LEGACY_KEYS) assert.ok(props.includes(k), `${k} is an optional field of the contract`);
  for (const k of ['utm_content', 'utm_campaign', 'utm_term'] as const) assert.equal(a[k], fromAd[k], `${k} still goes, unchanged`);
  // A page with no tags at all: an object the contract accepts as is.
  const none = omsAttribution(undefined, 'https://pages.zakiai.io/lp/honey');
  assert.deepEqual(none, { landing_url: 'https://pages.zakiai.io/lp/honey' });
  assert.deepEqual(check(orderSchema, { attribution: none }), []);
});

test('attribution: a bad or oversized value is dropped, never cut, and nothing throws', () => {
  const a = omsAttribution({
    utm_source: 'f'.repeat(41), utm_medium: 'feed\u0000', utm_content: 'abc', utm_term: '1'.repeat(26), utm_campaign: '12345', ad_name: 'x'.repeat(121),
    fbclid: 'y'.repeat(201), fbc: 'not-a-cookie', fbp: 'fb.1.2.' + 'z'.repeat(300), landing_url: 'javascript:alert(1)', gclid: 7, ttclid: ['a'], c: { x: 1 },
  });
  // utm_content 'abc' and utm_campaign '12345' are still sent as the older keys (they fit), but are not ids.
  assert.deepEqual(a, { utm_content: 'abc', utm_campaign: '12345', utm_term: '1'.repeat(26) }, JSON.stringify(a));
  assert.deepEqual(check(orderSchema, { attribution: contractView(a) }), []);
  const named = omsAttribution({ utm_content: 'hook2_video', utm_source: 'fb' });
  assert.equal(named.ad_id, undefined); assert.equal(named.utm_content, 'hook2_video'); assert.equal(named.method, undefined);
  for (const junk of [null, 'x', 42, [], [{ utm_source: 'fb' }]]) assert.doesNotThrow(() => omsAttribution(junk));
  assert.equal(cleanAttr(JSON.parse('{"__proto__":{"utm_source":"fb"}}')).utm_source, undefined);
  // The page's own address goes without its query string or fragment (those can carry anything).
  assert.equal(omsAttribution({ utm_source: 'fb', landing_url: 'https://shop.example.com/?phone=0790000000#x' }).landing_url, 'https://shop.example.com/');
});

test('attribution: no customer name, phone or address can ride along, under any name', () => {
  const a = omsAttribution({ ...fromAd, full_name: 'أحمد', name: 'أحمد', phone: '0790000000', address: 'عمان', city: 'عمان', notes: 'x', email: 'a@b.c' });
  for (const k of ['full_name', 'name', 'phone', 'address', 'city', 'notes', 'email']) assert.ok(!(k in a), k);
  assert.ok(!JSON.stringify(a).includes('0790000000'));
});

test('attribution cookie: first touch for N days, a newer tagged click replaces it whole, an untagged visit keeps it', () => {
  const now = 1_763_000_000_000;
  const click = captureAttribution('?utm_source=fb&utm_medium=feed&utm_campaign=120210000000000009&utm_term=120210000000000005&utm_content=120211000000000001&ad_name=CR1&fbclid=IwAR1', {}, { url: 'https://shop.example.com/?utm_source=fb', referrer: 'https://m.facebook.com/', now });
  assert.equal(click.fresh, true);
  assert.equal(click.attr.fbc, `fb.1.${now}.IwAR1`);
  assert.equal(click.attr.landing_url, 'https://shop.example.com/');
  const line = attrCookie(click.attr, 7, true);
  assert.match(line, /^zp_attr=[^;\s]+; Max-Age=604800; Path=\/; SameSite=Lax; Secure$/);
  assert.match(attrCookie(click.attr, 3, false), /; Max-Age=259200; Path=\/; SameSite=Lax$/, 'no Secure on plain http');
  const jar = line.split(';')[0];
  assert.deepEqual(readAttrCookie(`_fbp=fb.1.2.3; ${jar}; other=1`), click.attr, 'read back exactly');

  // Days later, no tags in the link: the stored click stands, and the cookie is not rewritten (its expiry stays).
  const later = captureAttribution('', readAttrCookie(jar), { url: 'https://shop.example.com/', referrer: '', now: now + 3 * 864e5 });
  assert.equal(later.fresh, false);
  assert.deepEqual(later.attr, click.attr);

  // A newer ad click: its tags replace the stored set whole (no mixing two ads).
  const next = captureAttribution('?utm_source=ig&utm_content=120211000000000077', readAttrCookie(jar), { url: 'https://shop.example.com/', referrer: '', now });
  assert.equal(next.fresh, true);
  assert.equal(next.attr.utm_content, '120211000000000077');
  assert.equal(next.attr.utm_term, undefined, 'the old ad set does not stay with the new ad');
  assert.equal(next.attr.ad_name, undefined);

  // An untagged first visit: nothing worth a cookie.
  const organic = captureAttribution('', {}, { url: 'https://shop.example.com/', referrer: 'https://google.com/', now });
  assert.equal(organic.fresh, false);
  assert.equal(attrCookie(organic.attr, 7, true), '');
  // A broken or foreign cookie reads as nothing.
  assert.deepEqual(readAttrCookie('zp_attr=%7Bnot-json'), {});
  assert.deepEqual(readAttrCookie('zp_attr=%5B1%2C2%5D'), {});
});

test('attribution cookie: kept small, and the days come from the server', () => {
  const big = { utm_source: 'fb', ad_name: 'ع'.repeat(120), fbclid: 'f'.repeat(200), fbc: `fb.1.1.${'f'.repeat(190)}`, gclid: 'g'.repeat(200), ttclid: 't'.repeat(200), sccid: 's'.repeat(200), landing_ref: 'https://r.example/' + 'r'.repeat(150), landing_url: 'https://shop.example.com/' + 'p'.repeat(250), utm_campaign: '1'.repeat(25), utm_term: '2'.repeat(25), utm_content: '3'.repeat(25) };
  const line = attrCookie(big, 7, true);
  assert.ok(line && line.split(';')[0].length <= 3000 + 'zp_attr='.length, String(line.length));
  assert.equal(readAttrCookie(line.split(';')[0]).utm_content, '3'.repeat(25), 'the ad id survives the trimming');
  assert.match(attrCookie({ utm_source: 'fb' }, 0, true), /Max-Age=604800/, 'nonsense days fall back to 7');
  assert.match(attrCookie({ utm_source: 'fb' }, 500, true), /Max-Age=7776000/, 'at most 90 days');
  const html = renderPage({ ...input(buildContent('offer-first', DESIGNS[0].id)), attrDays: 5 });
  assert.match(html, /"ad":5/);
});

// ── sizes and colours (contract §1/§3/§4 variants) ──
const VR: OmsVariants = {
  options: [
    { id: 'o1', name: 'المقاس', values: [{ id: 's', label: 'S', swatch: null }, { id: 'm', label: 'M', swatch: null }, { id: 'xl', label: 'XL', swatch: null }] },
    { id: 'o2', name: 'اللون', values: [{ id: 'k', label: 'أسود', swatch: '#111111' }, { id: 'n', label: 'كحلي', swatch: '#1f2a44' }] },
  ],
  combinations: [
    { id: 'v-s-k', values: ['s', 'k'], label: 'S · أسود', priceDelta: 0, available: true, availableStock: null },
    { id: 'v-s-n', values: ['s', 'n'], label: 'S · كحلي', priceDelta: 0, available: true, availableStock: 2 },
    { id: 'v-m-k', values: ['m', 'k'], label: 'M · أسود', priceDelta: 0, available: false, availableStock: null },
    { id: 'v-m-n', values: ['m', 'n'], label: 'M · كحلي', priceDelta: 0, available: true, availableStock: null },
    { id: 'v-xl-k', values: ['xl', 'k'], label: 'XL · أسود', priceDelta: 2, available: true, availableStock: null },
  ],
};

test('variants: a value is pickable only with an in-stock combination that fits the earlier choices', () => {
  assert.equal(variantsOf({ variants: null }), null);
  assert.equal(variantsOf({}), null, 'an older OMS leaves the key out');
  assert.equal(variantsOf({ variants: VR }), VR);
  assert.ok(canPick(VR, [null, null], 1, 'n'));
  assert.ok(!canPick(VR, ['m', null], 1, 'k'), 'M · أسود is sold out');
  assert.ok(!canPick(VR, ['xl', null], 1, 'n'), 'XL · كحلي does not exist');
  assert.ok(canPick(VR, [null, 'n'], 0, 'xl'), 'the first option is never narrowed by a later one');
  // Picking XL after كحلي clears the colour instead of leaving an impossible piece.
  assert.deepEqual(settle(VR, ['xl', 'n']), ['xl', null]);
  assert.equal(unitOf(VR, ['m', 'k']), null);
  assert.equal(unitOf(VR, ['s', 'n'])?.id, 'v-s-n');
  assert.deepEqual(resizePieces(VR, [['s', 'k'], ['m', 'n']], 3), [['s', 'k'], ['m', 'n'], [null, null]], 'earlier pieces keep their choice');
  assert.deepEqual(resizePieces(VR, [['s', 'k'], ['m', 'n']], 1), [['s', 'k']]);
  assert.equal(piecesOf({ quantity: 2, freeQuantity: 1 }), 3);
  assert.equal(piecesOf({ quantity: 3, freeQuantity: 0 }), 3);
  assert.equal(piecesOf({ quantity: 3 }), 3, 'freeQuantity may be missing');
  assert.equal(piecesOf(null), 1);
  assert.equal(piecesOf(null), 1);
  assert.equal(chooseMessage(VR), 'يرجى اختيار المقاس واللون لكل قطعة.');
  assert.equal(chooseMessage({ ...VR, options: [VR.options[0]] }), 'يرجى اختيار المقاس لكل قطعة.');
  assert.equal(unitsCountError(VR, ['v-s-k', 'v-s-k'], 2), null);
  assert.deepEqual(unitsCountError(VR, ['v-s-k'], 2)?.fieldErrors, { units: 'يرجى اختيار المقاس واللون لكل قطعة.' });
  assert.ok(unitsCountError(VR, undefined, 1));
  assert.ok(unitsCountError(VR, [7], 1));
});

test('variants: one accessible picker per piece (none called free), swatches as dots, sold out disabled', () => {
  const html = piecesHtml(VR, 3, [['m', null]], (x) => `${x} د.أ`);
  assert.equal((html.match(/<fieldset class="fld unp"/g) ?? []).length, 3);
  assert.match(html, /<legend>القطعة 1<\/legend>/);
  assert.match(html, /<legend>القطعة 3<\/legend>/);
  assert.ok(!html.includes('مجان') && !html.includes('هدية'), 'no piece is a gift: each one asks its own choice');
  assert.match(html, /<input type="radio" name="u0-0" value="m" checked/);
  assert.match(html, /name="u0-1" value="k" disabled aria-label="أسود"/, 'M · أسود sold out: greyed for piece 1');
  assert.match(html, /name="u1-1" value="k" aria-label="أسود"/, 'still open on a piece without a size');
  assert.match(html, /style="--sw:#111111" title="أسود"/);
  assert.match(html, /id="e-units.2"/);
  assert.match(piecesHtml(VR, 1, [], String), /<legend>اختر المقاس واللون<\/legend>/);
  assert.match(piecesHtml(VR, 1, [['xl', 'k']], (x) => `${x} د.أ`), /\+2 د\.أ لهذا الخيار/);
  assert.match(piecesHtml(VR, 1, [['s', 'n']], String), /بقي 2 فقط/);
  // A swatch that is not a colour is shown as text, never written into a style.
  const odd = piecesHtml({ ...VR, options: [VR.options[0], { ...VR.options[1], values: [{ id: 'k', label: 'أسود', swatch: 'red;background:url(x)' }] }] }, 1, [], String);
  assert.ok(!odd.includes('url(x)'));
});

test('variants: a product without them renders byte for byte as before; one with them gets the pickers', () => {
  const c = buildContent('offer-first', DESIGNS[0].id, product);
  const plain = renderPage(input(c));
  assert.equal(renderPage({ ...input(c), product: { ...product, variants: null } }), plain);
  assert.ok(!plain.includes('lp-units') && !plain.includes('"vr"') && !plain.includes('.unp'));
  const html = renderPage({ ...input(c), product: { ...product, variants: VR } });
  assert.match(html, /<div class="un" id="lp-units" data-f="units">/);
  assert.match(html, /<legend>القطعة 3<\/legend>/, 'the default offer is 2 + 1 as an older OMS sends it: three pieces, each with its picker');
  assert.ok(!html.includes('(مجانًا)'));
  assert.match(html, /"vq":\{"a":1,"b":3\}/);
  assert.match(html, /\.unp\{/);
});

test('variants on the form: «يظهر للزبون» by default (a page saved before keeps its pickers), «مخفي» draws none', () => {
  const c = buildContent('offer-first', DESIGNS[0].id, product);
  const withVr = (sections: PageContent['sections']) => renderPage({ ...input({ ...c, sections }), product: { ...product, variants: VR } });
  // (ز) a form saved before the setting existed reads as «يظهر للزبون», and renders exactly as it did.
  const old = c.sections.map((s) => { if (s.type !== 'form') return s; const { variantPicker: _, ...rest } = s; return landingSectionSchema.parse(rest); });
  assert.equal((old.find((s) => s.type === 'form') as SectionOf<'form'>).variantPicker, 'customer');
  assert.equal(withVr(old), withVr(c.sections));
  assert.match(withVr(old), /<div class="un" id="lp-units" data-f="units">/);
  // (أ / هـ) hidden, with a product of two kinds (size + colour): no picker, no sizes in the script, no picker styles.
  const hidden = withVr(c.sections.map((s) => (s.type === 'form' ? { ...s, variantPicker: 'hidden' as const } : s)));
  assert.ok(!hidden.includes('lp-units') && !hidden.includes('"vr"') && !hidden.includes('.unp{') && !hidden.includes('<fieldset class="fld unp"'));
  assert.ok(hidden.length < withVr(c.sections).length, 'a lighter page');
});

test('variants: any number of kinds, each named as the OMS names it — four kinds give four choices per piece', () => {
  const kinds = [['ok1', 'القصّة', ['ض', 'و']], ['ok2', 'الخامة', ['ق', 'ص']], ['ok3', 'الموديل', ['أ', 'ب']], ['ok4', 'الطول', ['ق1', 'ط1']]] as const;
  const V4 = {
    options: kinds.map(([id, name, vals]) => ({ id, name, values: vals.map((label, i) => ({ id: `${id}-${i}`, label, swatch: null })) })),
    combinations: [
      { id: 'c-0000', values: ['ok1-0', 'ok2-0', 'ok3-0', 'ok4-0'], label: 'a', priceDelta: 0, available: true, availableStock: null },
      { id: 'c-1111', values: ['ok1-1', 'ok2-1', 'ok3-1', 'ok4-1'], label: 'b', priceDelta: 3, available: true, availableStock: null },
    ],
  };
  const html = piecesHtml(V4, 3, [], (x) => `${x} $`);
  assert.equal((html.match(/<fieldset class="fld unp"/g) ?? []).length, 3, 'one row per piece');
  assert.equal((html.match(/role="radiogroup"/g) ?? []).length, 12, 'four choices on each of the three pieces');
  for (const [, name] of kinds) assert.ok(html.includes(`>${name}<`), `«${name}» comes from the OMS`);
  assert.match(piecesHtml(V4, 1, [], String), /<legend>اختر القصّة والخامة والموديل والطول<\/legend>/);
  // Only a real combination: once «ض» is picked, «ص» (which only exists with «و») is closed for that piece.
  assert.ok(!canPick(V4, ['ok1-0', null, null, null], 1, 'ok2-1'));
  assert.equal(unitOf(V4, ['ok1-1', 'ok2-1', 'ok3-1', 'ok4-1'])?.id, 'c-1111', 'a complete piece is one combination id');
  assert.equal(unitOf(V4, ['ok1-1', 'ok2-1', 'ok3-1', null]), null, 'an unfinished piece is none');
  assert.match(piecesHtml(V4, 1, [['ok1-1', 'ok2-1', 'ok3-1', 'ok4-1']], (x) => `${x} $`), /\+3 \$ لهذا الخيار/);
});

test('chat inbox (§11): a relay names the page, the product, the order once placed and the customer, with words only', () => {
  const order = JSON.stringify({ orderNumber: 'JO-1', items: [{ productId: 'prod-honey', name: 'عسل سدر' }], customer: { name: '  أحمد علي ', phone: '0791234567' } });
  const page = { id: 'pg1', slug: 'honey-chat', name: 'عسل مع سارة', product_id: 'prod-honey' };
  const lines = [{ id: 7, role: 'assistant', shown: 'أهلين', at: Date.UTC(2026, 10, 18, 10) }, { id: 8, role: 'user', shown: 'x'.repeat(5000), at: Date.UTC(2026, 10, 18, 10, 1) }];
  const b = relayBody({ id: 's1', mode: 'confirm', order_number: 'JO-1', order_json: order }, page, lines, 'https://pages.test');
  assert.deepEqual(b.page, { id: 'pg1', slug: 'honey-chat', name: 'عسل مع سارة', url: 'https://pages.test/lp/honey-chat' });
  assert.equal(b.orderNumber, 'JO-1');
  assert.equal(b.customerName, 'أحمد علي');
  assert.equal(b.customerPhone, '0791234567');
  assert.equal(b.productName, 'عسل سدر');
  assert.deepEqual(b.messages.map((m) => [m.id, m.role]), [['7', 'bot'], ['8', 'customer']]);
  assert.equal(b.messages[1].text.length, 4000, 'a line is cut to what the OMS keeps');
  assert.equal(b.messages[0].at, '2026-11-18T10:00:00.000Z');
  // A store page still taking the order: its placeholder number is not an order, and nobody is named yet.
  const intake = relayBody({ id: 's2', mode: 'intake', order_number: 'draft-s2', order_json: JSON.stringify({ items: [{ name: 'عسل' }], customer: { name: '', phone: '' } }) }, page, [], 'https://pages.test');
  assert.equal(intake.mode, 'intake');
  assert.equal(intake.orderNumber, null);
  assert.equal(intake.customerName, null);
  assert.equal(intake.customerPhone, null);
  // A queued order (mode «placed») is still an intake thread with no number; an unreadable order sends no order facts.
  assert.equal(relayBody({ id: 's3', mode: 'placed', order_number: 'draft-s3', order_json: '{' }, null, [], 'https://pages.test').orderNumber, null);
  // The window draws the team's lines apart from the assistant's.
  assert.match(CHAT_CSS, /\.zc-b\.a\.zc-s\{/);
  assert.match(CHAT_CSS, /\.zc-by\{/);
});

test('«عندك سؤال؟»: on by default on every form, offered only where the server says so, never on a store page or a preview', () => {
  assert.equal((landingSectionSchema.parse({ id: 'f', type: 'form' }) as { preChat?: boolean }).preChat, true, 'on for every form page, old and new');
  assert.equal((landingSectionSchema.parse({ id: 'f', type: 'form', preChat: false }) as { preChat?: boolean }).preChat, false);
  const c = buildContent('offer-first', 'cod-clean', product);
  const cfg = (html: string) => JSON.parse(/<script type="application\/json" id="lp-cfg">(.*?)<\/script>/s.exec(html)![1]);
  assert.equal(cfg(renderPage({ ...input(c), preChat: true })).pc, true);
  assert.equal(cfg(renderPage(input(c))).pc, undefined, 'off unless the server offers it (the page setting and an AI key)');
  const i = input(c);
  assert.equal(cfg(renderPage({ ...i, page: { ...i.page, kind: 'store' }, preChat: true })).pc, undefined, 'a store page orders in the chat already');
  assert.ok(!renderPage({ ...input(c, 'preview'), preChat: true }).includes('lp-cfg'), 'a preview runs no script at all');
  // The button's words, and the chat button making room for the sticky order bar.
  assert.match(readFileSync('src/island/chat.ts', 'utf8'), /عندك سؤال؟ احكي معنا/);
  assert.match(CHAT_CSS, /body:has\(#lp-sticky:not\(\[data-away\]\)\) \.zc-open\{/);
  assert.ok(LANDING_INTAKE_NOTE.includes('عندك سؤال؟') && !INTAKE_PROMPT.includes(LANDING_INTAKE_NOTE), 'the landing note is added for landing pages only');
  // In the OMS inbox: the page and the product from the first line, the order number once the form or the chat placed one.
  const pg = { id: 'p1', slug: 'kamaa-water', name: 'كمأة', product_id: 'prod-honey' };
  const order = JSON.stringify({ items: [{ productId: 'prod-honey', name: 'عسل' }], customer: { name: '', phone: '' } });
  const before = relayBody({ id: 's9', mode: 'intake', order_number: 'draft-s9', order_json: order }, pg, [], 'https://pages.test');
  assert.equal(before.page?.url, 'https://pages.test/lp/kamaa-water');
  assert.equal(before.productId, 'prod-honey'); assert.equal(before.productName, 'عسل');
  assert.equal(before.orderNumber, null); assert.equal(before.mode, 'intake');
  const after = relayBody({ id: 's9', mode: 'confirm', order_number: 'JO-77', order_json: order }, pg, [], 'https://pages.test');
  assert.equal(after.sessionId, 's9', 'one thread'); assert.equal(after.orderNumber, 'JO-77'); assert.equal(after.mode, 'confirm');
});

test('«فتح الكيبورد عند الضغط على اطلب»: off by default, old pages run with it off, the page tells the island', () => {
  assert.equal((landingSectionSchema.parse({ id: 'f', type: 'form' }) as { autoFocus?: boolean }).autoFocus, false, 'missing = off, no migration');
  assert.equal((landingSectionSchema.parse({ id: 'f', type: 'form', autoFocus: true }) as { autoFocus?: boolean }).autoFocus, true);
  const cfg = (html: string) => JSON.parse(/<script type="application\/json" id="lp-cfg">(.*?)<\/script>/s.exec(html)![1]);
  const c = buildContent('offer-first', 'cod-clean', product);
  // A page saved before the setting existed: its form has no autoFocus key at all.
  const old = { ...c, sections: c.sections.map((s) => { if (s.type !== 'form') return s; const { autoFocus: _a, ...rest } = s as typeof s & { autoFocus?: boolean }; return rest as typeof s; }) };
  assert.equal(cfg(renderPage(input(old))).af, 0);
  assert.equal(cfg(renderPage(input(contentSchema.parse(JSON.parse(JSON.stringify(old)))))).af, 0);
  const on = { ...c, sections: c.sections.map((s) => (s.type === 'form' ? { ...s, autoFocus: true } : s)) };
  assert.equal(cfg(renderPage(input(on))).af, 1);
  const i = input(on);
  assert.equal(cfg(renderPage({ ...i, page: { ...i.page, kind: 'store' } })).af, undefined, 'a store page has no form to focus');
  // The island: focus only when on, keyboard-aware scroll with a 300ms fallback and cleanup, the flag on the visit and the order.
  const island = readFileSync('src/island/page.ts', 'utf8');
  assert.match(island, /if \(c\.af === 1\) \$<HTMLInputElement>\('\[data-first\]', f\)\?\.focus\(\{ preventScroll: true \}\)/);
  assert.match(island, /\$\('#lp-form-anchor'\)/);
  assert.match(island, /visualViewport/);
  assert.match(island, /setTimeout\(fire, 300\)/);
  assert.match(island, /removeEventListener\('resize', fire\)/);
  assert.match(island, /\{ f: c\.af \}/);
  assert.match(island, /\{ af: c\.af \}/);
});

test('form: the dropdown looks pressable, one chevron at the start side, the anchor sits above it, fields stack on phones', () => {
  const c = buildContent('offer-first', 'cod-clean', product);
  const sel = { ...c, sections: c.sections.map((s) => (s.type === 'form' ? { ...s, offerStyle: 'select' as const } : s)) };
  const html = renderPage(input(sel));
  assert.equal(html.match(/id="lp-form-anchor"/g)?.length, 1);
  assert.match(html, /<div class="fa" id="lp-form-anchor"><p class="fa-h">اختر الكمية<\/p><\/div><div class="fld ofs" data-f="offer"><label for="f-offer">👇 اضغط هنا لاختيار العرض<\/label><div class="osel"><select id="f-offer" name="offer">/);
  // 21/11 (T-2026-1120-05): the label says what the press does — choose the offer — not «اضغط هنا للطلب».
  assert.ok(!html.includes('اضغط هنا للطلب'), 'the old label is gone');
  // Offer text, price and the best value, from the OMS offer as it is (no gift mark).
  assert.match(html, /<option value="a">عبوة — 15[^<]*<\/option>/);
  assert.match(html, /<option value="b" selected>عبوتان — 22[^<]*\(الأوفر\)<\/option>/);
  const css = /<style id="lp-css">([^]*?)<\/style>/.exec(html)![1];
  assert.match(css, /\.fld \.osel select\{[^}]*border:2px solid var\(--accent\)[^}]*background-image:none[^}]*-webkit-appearance:none;-moz-appearance:none;appearance:none/);
  assert.match(css, /\.fld \.osel select\{[^}]*font-size:18px/);
  assert.match(css, /\.osel::after\{[^}]*inset-inline-end:16px[^}]*border-inline:10px solid transparent;border-top:12px solid var\(--accent\)[^}]*pointer-events:none/);
  // Name and phone side by side only on wide screens, never on a phone.
  assert.match(css, /@media\(min-width:641px\)\{\.compact \.row2\{grid-template-columns:1fr 1fr\}\}/);
  assert.ok(!/(^|\})\.compact \.row2\{grid-template-columns/.test(css));
  // Name, phone, then the address — in both city modes.
  for (const cityField of ['select', 'address'] as const) {
    const h = renderPage(input({ ...c, sections: c.sections.map((s) => (s.type === 'form' ? { ...s, cityField } : s)) }));
    const at = (id: string) => h.indexOf(`id="f-${id}"`);
    assert.ok(at('full_name') > 0 && at('full_name') < at('phone') && at('phone') < at('address'), cityField);
  }
  // Cards keep their legend as the heading, with the anchor on it.
  assert.match(renderPage(input(c)), /<fieldset class="opk" id="lp-form-anchor"><legend>اختر الكمية<\/legend>/);
});

// ── CAPI check and funnel events ──
import { FAILS_IN_A_ROW, failureText, pixelWarnings, type HealthSend } from '../src/shared/capi-health.ts';
import { cleanFunnelData, fired, FX_ID, isFunnelEvent, newFunnelId, shouldFire, type FunnelState } from '../src/shared/funnel.ts';
import { capiIp, metaOutcome, networkOutcome, scrub } from '../src/server/capi-outcome.ts';

const meta = { platform: 'META', enabled: true, hasToken: true, testCode: '' };
const okSend: HealthSend = { ok: true, httpStatus: 200, errorCode: null, test: false };
const bad = (httpStatus: number, errorCode: number | null = null): HealthSend => ({ ok: false, httpStatus, errorCode, test: false });

test('CAPI warnings: no token, one invalid-token answer, N failures in a row, a single passing failure, and a quiet pixel', () => {
  assert.deepEqual(pixelWarnings({ ...meta, hasToken: false }, []).map((w) => [w.level, w.code]), [['warn', 'no_token']]);
  assert.deepEqual(pixelWarnings(meta, []), []);
  assert.deepEqual(pixelWarnings(meta, [okSend, bad(500), bad(500)]), []);
  // Meta's code 190 is the token itself: flagged at once, with what to do.
  const tok = pixelWarnings(meta, [bad(400, 190), okSend]);
  assert.equal(tok[0].level, 'error'); assert.equal(tok[0].code, 'token_invalid'); assert.match(tok[0].text, /رمز/);
  assert.equal(pixelWarnings(meta, [bad(401)])[0].code, 'token_invalid');
  // Anything else: one failure is a warning (it is retried), N in a row is an error.
  assert.deepEqual(pixelWarnings(meta, [bad(500), okSend]).map((w) => [w.level, w.code]), [['warn', 'last_failed']]);
  const run = Array.from({ length: FAILS_IN_A_ROW }, () => bad(403, 200));
  assert.deepEqual(pixelWarnings(meta, run).map((w) => [w.level, w.code]), [['error', 'permission']]);
  assert.equal(failureText({ httpStatus: 0, errorCode: null }).code, 'network');
  assert.equal(failureText({ httpStatus: 400, errorCode: 100 }).code, 'rejected');
  // Only Meta and only an enabled pixel; a saved test code is a note, not an alarm.
  assert.deepEqual(pixelWarnings({ ...meta, platform: 'TIKTOK', hasToken: false }, []), []);
  assert.deepEqual(pixelWarnings({ ...meta, enabled: false, hasToken: false }, []), []);
  assert.deepEqual(pixelWarnings({ ...meta, testCode: 'TEST1' }, []).map((w) => w.level), ['info']);
});

test('CAPI outcome: Meta accepted only with events_received; errors read, tokens never kept', () => {
  const ok = metaOutcome(200, '{"events_received":1,"messages":[],"fbtrace_id":"AbC123"}');
  assert.deepEqual([ok.ok, ok.eventsReceived, ok.fbtraceId, ok.errorMessage], [true, 1, 'AbC123', null]);
  assert.equal(metaOutcome(200, '{"events_received":0,"fbtrace_id":"x"}').ok, false);
  const token = 'EAABsecretTOKENvalue1234567890abcdef';
  const e = metaOutcome(400, JSON.stringify({ error: { message: `Invalid OAuth access token - ${token}`, type: 'OAuthException', code: 190, error_subcode: 463, fbtrace_id: 'TR1' } }), token);
  assert.deepEqual([e.ok, e.errorCode, e.errorSubcode, e.fbtraceId], [false, 190, 463, 'TR1']);
  assert.ok(!e.errorMessage!.includes(token) && !e.errorMessage!.includes('EAAB'));
  assert.ok(!scrub('https://x/events?access_token=abc.def&y=1').includes('abc.def'));
  assert.ok(!scrub('failed for EAAGm0PX4ZCpsBAKZB2ZBTx9yLc4ZD long').includes('EAAG'));
  const n = networkOutcome(new Error(`connect ECONNREFUSED ${token}`), token);
  assert.equal(n.httpStatus, 0); assert.ok(!n.errorMessage!.includes(token));
});

test('CAPI IP: a /64-kept IPv6 goes as a real address; IPv4, full IPv6 and none are left as they are', () => {
  assert.equal(capiIp('2a01:9700:1a2b:3c4d'), '2a01:9700:1a2b:3c4d::');
  assert.equal(capiIp('2a01:9700::1'), '2a01:9700::1');
  assert.equal(capiIp('2a01:9700:1:2:3:4:5:6'), '2a01:9700:1:2:3:4:5:6');
  assert.equal(capiIp('94.249.1.2'), '94.249.1.2');
  assert.equal(capiIp('local'), undefined); assert.equal(capiIp(undefined), undefined);
});

test('funnel: each meaning fires once per session; OfferSelected again only when the offer changes', () => {
  let s: FunnelState = {};
  for (const name of ['FormStart', 'GovernorateSelected', 'AbandonedCart'] as const) {
    assert.equal(shouldFire(s, name), true);
    s = fired(s, name);
    assert.equal(shouldFire(s, name), false);
    assert.equal(shouldFire(s, name, 'anything'), false);
  }
  assert.equal(shouldFire(s, 'OfferSelected', 'of-1'), true);
  s = fired(s, 'OfferSelected', 'of-1');
  assert.equal(shouldFire(s, 'OfferSelected', 'of-1'), false);
  assert.equal(shouldFire(s, 'OfferSelected', 'of-2'), true);
  s = fired(s, 'OfferSelected', 'of-2');
  assert.equal(shouldFire(s, 'OfferSelected', 'of-2'), false);
  assert.equal(shouldFire(s, 'OfferSelected', 'of-1'), true); // back to the first is a change too
  assert.ok(isFunnelEvent('FormStart') && !isFunnelEvent('Purchase') && !isFunnelEvent('InitiateCheckout'));
  const ids = new Set(Array.from({ length: 50 }, newFunnelId));
  assert.equal(ids.size, 50);
  for (const id of ids) assert.match(id, FX_ID);
});

test('funnel data: only the listed keys, checked; a name, phone or address can never ride along', () => {
  const d = cleanFunnelData({ value: 22, currency: 'JOD', offer_id: 'of-h2', offer_name: 'عبوتان', qty: 3, governorate: 'عمّان', full_name: 'أحمد', phone: '0790000000', address: 'x', ph: 'y', em: 'z' });
  assert.deepEqual(d, { value: 22, currency: 'JOD', offer_id: 'of-h2', offer_name: 'عبوتان', qty: 3, governorate: 'عمّان' });
  assert.deepEqual(cleanFunnelData({ value: -1, currency: 'jod', qty: 1.5, offer_id: 'a b' }), {});
  assert.deepEqual(cleanFunnelData('x'), {}); assert.deepEqual(cleanFunnelData(null), {});
});

// ── «البكسل» like the OMS screen: scopes, the migration, custom-conversion moments ──
import { eventNameProblem, omsStatusMoment, pixelCovers, publicPixelOf, SCOPE_MIGRATION_SQL } from '../src/shared/pixel-scope.ts';

test('pixel migration: every page fires exactly the same browser pixels before and after (rendered #lp-cfg px)', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const d = new DatabaseSync(':memory:');
  // The table as an existing database has it (before scope/country existed).
  d.exec(`CREATE TABLE pixels (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, platform TEXT NOT NULL, pixel_id TEXT NOT NULL, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, page_ids TEXT, order_event TEXT NOT NULL DEFAULT 'Purchase', send_view INTEGER NOT NULL DEFAULT 1, send_ic INTEGER NOT NULL DEFAULT 1, capi_token TEXT, capi_test_code TEXT, capi_on TEXT NOT NULL DEFAULT 'created', created_at INTEGER NOT NULL, send_atc INTEGER NOT NULL DEFAULT 1)`);
  const rows: [string, string, string, number, string | null, string, number, number, number, string | null, string][] = [
    ['a', 'META', '111111111111111', 1, null, 'Purchase', 1, 1, 1, null, 'created'],
    ['b', 'META', '222222222222222', 1, JSON.stringify(['p1']), 'Lead', 0, 1, 0, 'tok', 'created'],
    ['c', 'TIKTOK', 'C4ABCD1234567890', 1, JSON.stringify(['p2', 'p3']), 'Purchase', 1, 0, 1, 'tok', 'confirmed'],
    ['d', 'SNAPCHAT', '1b2c3d4e-0000-4000-8000-000000000000', 0, null, 'Purchase', 1, 1, 1, null, 'created'],
    ['e', 'GOOGLE', 'G-ABC123', 1, JSON.stringify([]), 'Purchase', 1, 1, 1, null, 'created'],
    ['f', 'META', '333333333333333', 1, null, 'Purchase', 1, 1, 1, 'tok', 'delivered'],
  ];
  rows.forEach((r, i) => d.prepare(`INSERT INTO pixels(id,workspace_id,platform,pixel_id,name,enabled,page_ids,order_event,send_view,send_atc,send_ic,capi_token,capi_on,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(r[0], 'w', r[1], r[2], r[0], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[10], i));
  const pages = [{ id: 'p1', kind: 'landing', country: 'JO' }, { id: 'p2', kind: 'store', country: 'SY' }, { id: 'p3', kind: 'landing', country: null }, { id: 'p4', kind: 'landing', country: 'JO' }];
  const select = () => d.prepare('SELECT * FROM pixels WHERE workspace_id=? AND enabled=1 ORDER BY created_at').all('w') as any[];
  // services.ts pixelsForPage, verbatim, as it was before this change.
  const legacy = (pageId: string) => select().filter((p) => !p.page_ids || (JSON.parse(p.page_ids) as string[]).includes(pageId)).map((p) => ({
    platform: p.platform, pixelId: p.pixel_id, orderEvent: p.order_event, sendViewContent: !!p.send_view, sendAddToCart: !!p.send_atc, sendInitiateCheckout: !!p.send_ic,
    purchaseOnServer: !!p.capi_token && p.capi_on !== 'created',
  }));
  const before = Object.fromEntries(pages.map((p) => [p.id, legacy(p.id)]));
  d.exec(`ALTER TABLE pixels ADD COLUMN scope TEXT; ALTER TABLE pixels ADD COLUMN country TEXT; ALTER TABLE pixels ADD COLUMN capi_dataset TEXT;`);
  d.exec(SCOPE_MIGRATION_SQL);
  const now = (page: typeof pages[number]) => select().filter((p) => pixelCovers(p, page)).map((p) => publicPixelOf(p));
  const cfgPx = (html: string) => JSON.parse(/id="lp-cfg"[^>]*>([^<]*)</.exec(html)![1]).px;
  const c = buildContent('offer-first', DESIGNS[0].id, product);
  for (const pg of pages) {
    assert.deepEqual(now(pg), before[pg.id], `page ${pg.id}`);
    assert.equal(JSON.stringify(cfgPx(renderPage({ ...input(c), pixels: now(pg) as any }))), JSON.stringify(cfgPx(renderPage({ ...input(c), pixels: before[pg.id] as any }))));
  }
  // The rows keep their page lists; only a scope was written next to them.
  assert.deepEqual(d.prepare('SELECT id, scope, page_ids FROM pixels ORDER BY id').all().map((r: any) => [r.id, r.scope, r.page_ids]),
    rows.map((r) => [r[0], r[4] === null ? 'ALL' : 'PAGES', r[4]]));
});

test('pixel scopes: landing pages only, one page, a country', () => {
  const landing = { id: 'p1', kind: 'landing', country: 'JO' }, store = { id: 'p2', kind: 'store', country: 'JO' }, sy = { id: 'p3', kind: 'landing', country: 'SY' };
  assert.deepEqual([landing, store, sy].map((p) => pixelCovers({ scope: 'LANDING' }, p)), [true, false, true]);
  assert.deepEqual([landing, store, sy].map((p) => pixelCovers({ scope: 'COUNTRY', country: 'JO' }, p)), [true, true, false]);
  assert.equal(pixelCovers({ scope: 'COUNTRY', country: 'JO' }, { id: 'x', country: null }), false, 'an unknown country never loads a country pixel');
  assert.deepEqual([landing, store].map((p) => pixelCovers({ scope: 'PAGES', page_ids: '["p2"]' }, p)), [false, true]);
  assert.equal(pixelCovers({ scope: 'ALL', page_ids: '["p9"]' }, landing), true, 'ALL ignores a kept page list');
});

test('omsStatusMoment: the one mapping from an OMS status event to a custom-conversion moment', () => {
  const s = (status: string) => omsStatusMoment({ event: 'pages.order_status', data: { status, order_number: 'JO-1', page_id: 'p', idempotency_key: 'k', status_at: '2026-11-21T00:00:00Z' } });
  assert.deepEqual(['confirmed', 'delivered', 'cancelled', 'returned', 'shipped'].map(s), ['confirmed', 'delivered_paid', null, null, null]);
  assert.equal(omsStatusMoment({ event: 'order.confirmed', data: { orderNumber: 'JO-1' } }), 'confirmed');
  assert.equal(omsStatusMoment({ event: 'order.delivered', data: { orderNumber: 'JO-1', total: 22 } }), 'delivered_paid');
  assert.equal(omsStatusMoment({ event: 'order.cancelled', data: {} }), null);
  assert.equal(omsStatusMoment({ event: 'product.changed', data: {} }), null);
  assert.equal(omsStatusMoment({} as any), null);
});

test('custom conversion names: own names only, never a standard event the pixel already sends', () => {
  assert.equal(eventNameProblem('OrderDelivered'), '');
  assert.match(eventNameProblem('Purchase'), /قياسي/);
  assert.match(eventNameProblem('lead'), /قياسي/);
  assert.notEqual(eventNameProblem('طلب'), '');
  assert.notEqual(eventNameProblem('a b'), '');
  assert.notEqual(eventNameProblem('1Order'), '');
});

test('chat images: the relay line carries captions and public links in its text, and `images` for an OMS that draws them', async () => {
  const { imagesPlaceholder, parseImages, imagesText } = await import('../src/shared/chat-images.ts');
  const { TOOLS, INTAKE_TOOLS } = await import('../src/server/chat-prompt.ts');
  const stored = JSON.stringify([
    { id: 'm1', url: '/m/a.webp', caption: 'زبونة من عمّان', kind: 'review', w: 800, h: 600 },
    { id: 'm2', url: 'https://evil.example/x.png', caption: 'لا', kind: 'review', w: 1, h: 1 },
    { id: 'm3', url: '/m/../etc/passwd', caption: '', kind: 'review', w: 1, h: 1 },
  ]);
  assert.deepEqual(parseImages(stored).map((i) => i.id), ['m1'], 'only library paths survive');
  assert.deepEqual(parseImages('{'), []);
  assert.deepEqual(parseImages(null), []);
  assert.equal(imagesPlaceholder(2, 'review'), '[أرسلت 2 صور: رأي عميل]');
  assert.equal(imagesPlaceholder(1, 'product'), '[أرسلت 1 صورة: صورة المنتج]');
  const order = JSON.stringify({ items: [{ productId: 'p1', name: 'عسل' }], customer: { name: '', phone: '' } });
  const b = relayBody({ id: 's1', mode: 'confirm', order_number: 'JO-1', order_json: order }, null, [
    { id: 9, role: 'assistant', shown: '[أرسلت 1 صورة: رأي عميل]', at: 0, images: stored },
    { id: 10, role: 'assistant', shown: 'هي تجربة زبونة', at: 0, images: null },
  ], 'https://pages.test');
  const [pic, words] = b.messages as any[];
  assert.equal(pic.role, 'bot');
  assert.deepEqual(pic.images, ['https://pages.test/m/a.webp']);
  assert.equal(pic.text, imagesText(parseImages(stored), 'https://pages.test'));
  assert.ok(pic.text.includes('زبونة من عمّان') && pic.text.includes('https://pages.test/m/a.webp') && !pic.text.includes('أرسلت'), 'readable alone by an older OMS');
  assert.equal(words.text, 'هي تجربة زبونة');
  assert.ok(!('images' in words), 'a line of words has no images field');
  // The tool is offered in every kind of chat, and the prompt says when to use it.
  assert.ok(TOOLS.some((t) => t.function.name === 'send_images'));
  assert.ok(INTAKE_TOOLS.some((t) => t.function.name === 'send_images'), 'store intake and the landing «عندك سؤال؟» chat too');
  assert.match(SYSTEM_PROMPT, /send_images/);
  assert.match(SYSTEM_PROMPT, /never claim a review says something its caption doesn't/);
  assert.match(CHAT_CSS, /\.zc-gi\{/);
  assert.match(CHAT_CSS, /\.zc-lb\{/);
});

// ── offers have no gift: the owner's text, the total pieces, the price ──
const giftProduct = (offers: OmsProduct['offers'], variants: OmsVariants | null = null): OmsProduct => ({ ...product, offers, variants });
const offerOf = (id: string, name: string, quantity: number, freeQuantity: number, price: number, isDefault = false): OmsProduct['offers'][number] =>
  ({ id, name, quantity, freeQuantity, price, listPrice: null, compareAtPrice: null, isDefault, deliveryIncluded: false, endsAt: null, sortOrder: 0 });
const pageWith = (p: OmsProduct, style: 'cards' | 'select' = 'cards') => {
  const c = buildContent('offer-first', DESIGNS[0].id, p);
  return renderPage({ ...input({ ...c, sections: c.sections.map((s) => (s.type === 'form' ? { ...s, offerStyle: style } : s)) }), product: p });
};
const GIFT_MARKS = [' هدية</small>', ' + 1 هدية', ' + 1 مجانًا', '🎁', '(مجانًا)'];

test('offers: a 3-piece offer shows the owner\'s text and "3 قطعة", asks a choice for each of the 3 pieces, and says 3 to the pixel', () => {
  const p = giftProduct([offerOf('o1', 'قطعة', 1, 0, 10), offerOf('o3', 'قطعتين + قطعة هدية', 3, 0, 25, true)], VR);
  for (const style of ['cards', 'select'] as const) {
    const html = pageWith(p, style);
    assert.ok(html.includes('قطعتين + قطعة هدية'), `${style}: the owner's text is shown as it is`);
    for (const m of GIFT_MARKS) assert.ok(!html.includes(m), `${style}: no gift mark «${m}»`);
  }
  const cards = pageWith(p);
  assert.match(cards, /<b>قطعتين \+ قطعة هدية<\/b><small>3 قطعة<\/small>/, 'name as written, pieces from quantity');
  assert.equal((cards.match(/<fieldset class="fld unp"/g) ?? []).length, 3, 'a picker for each of the three pieces');
  assert.equal((cards.match(/<legend>القطعة \d<\/legend>/g) ?? []).length, 3, 'none of them called free');
  assert.match(cards, /"vq":\{"o1":1,"o3":3\}/, 'the page script knows how many pieces to ask for');
  assert.match(cards, /"q":3/, 'the pixel\'s offer event carries 3');
  assert.match(pageWith(p, 'select'), /<option value="o3" selected>قطعتين \+ قطعة هدية — 25[^<]*(\(الأوفر\))?<\/option>/);
});

test('offers: an old payload (quantity 2 + freeQuantity 1) still shows and counts 3, with no gift line', () => {
  const p = giftProduct([offerOf('o1', 'قطعة', 1, 0, 10), offerOf('old', 'قطعتين + قطعة هدية', 2, 1, 25, true)], VR);
  assert.equal(piecesOf(p.offers[1]), 3);
  for (const style of ['cards', 'select'] as const) {
    const html = pageWith(p, style);
    for (const m of GIFT_MARKS) assert.ok(!html.includes(m), `${style}: no gift mark «${m}» from the freeQuantity`);
    assert.ok(!html.includes('2 قطعة'), `${style}: never "2 قطعة" for a 3-piece offer`);
  }
  const html = pageWith(p);
  assert.match(html, /<b>قطعتين \+ قطعة هدية<\/b><small>3 قطعة<\/small>/);
  assert.equal((html.match(/<fieldset class="fld unp"/g) ?? []).length, 3, 'three pickers, as the OMS wants units for all three pieces');
  assert.match(html, /"vq":\{"o1":1,"old":3\}/);
  assert.match(html, /"q":3/);
  // no freeQuantity at all: the same as 0
  const bare = giftProduct([{ ...offerOf('x', 'ثلاث قطع', 3, 0, 20, true), freeQuantity: undefined }]);
  assert.match(pageWith(bare), /<small>3 قطعة<\/small>/);
  // the hero's offer line carries the owner's text only
  const hero = renderPage({ ...input(buildContent('offer-first', DESIGNS[0].id, p)), product: p });
  assert.ok(!/<a class="oline"[^>]*>[^<]*(مجانًا|\+ 1)/.test(hero));
});

test('offers: best value is the lowest price per piece over the total pieces', () => {
  const p = giftProduct([offerOf('a', 'قطعة', 1, 0, 10), offerOf('b', 'ثلاث قطع', 3, 0, 24), offerOf('c', 'قطعتين + قطعة', 2, 1, 27)]);
  assert.match(pageWith(p), /<span class="tag">الأوفر<\/span><b>ثلاث قطع<\/b>/);
});

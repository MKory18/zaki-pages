import { escapeHtml as e, sanitizeRich } from '../../shared/rich-text.ts';
import { COD_LINE, type Look, type Section, type SectionOf } from '../../shared/sections.ts';
import { moneyText } from '../../shared/money.ts';
import type { OmsGeo, OmsOffer, OmsProduct } from '../../shared/oms-types.ts';
import { PHONE_RULES } from '../../shared/phone-rules.ts';
import { fontByKey } from '../../shared/fonts.ts';
import { piecesHtml, piecesOf, variantsOf } from '../../shared/variants.ts';
import { formBoxes } from '../../shared/form-hints.ts';

export interface BlockCtx {
  mode: 'public' | 'preview';
  product: OmsProduct | null;
  geo: OmsGeo | null;
  whatsapp: string;
  brand: { name: string; logo: string; phone: string };
  catalog: { slug: string; name: string; image: string }[];
  pageHasOffers: boolean;
  guarantee: string;
  /** A store product page: no form; ordering happens in the assistant's chat. */
  store?: boolean;
  /** Hero image is the page's largest paint; everything after it may be lazy. */
  now: number;
  /** The page has a classic hero; without one the clothes rail carries the page's h1. */
  hasHero?: boolean;
  /** The sticky card's picture (render/page.ts `stickyImage`). */
  stickyImage?: string;
}

const HEX = /^#[0-9a-fA-F]{3,8}$/;
const SAFE_PATH = /^(https?:\/\/|\/(?!\/))[A-Za-z0-9/_.\-?=&%:~+]*$/;

const WIDTH: Record<Look['width'], string> = { narrow: '34rem', normal: '44rem', wide: '72rem', full: '100%' };
const PAD: Record<Look['space'], string | null> = { normal: null, none: '0', tight: 'clamp(8px,2vw,16px)', roomy: 'clamp(36px,9vw,96px)' };
const SCALE: Record<Look['text']['scale'], string | null> = { xs: '.8em', s: '.9em', m: null, l: '1.18em', xl: '1.4em' };

function lookStyle(l: Look): string {
  const v: string[] = [];
  if (l.width !== 'normal') v.push(`--look-w:${WIDTH[l.width]}`);
  if (l.align !== 'center') v.push(`--look-align:${l.align}`);
  const pad = PAD[l.space]; if (pad) v.push(`--look-pad:${pad}`);
  const scale = SCALE[l.text.scale]; if (scale) v.push(`--look-scale:${scale}`);
  const bg = l.background;
  let textOverImage = false;
  if ((bg.kind === 'solid' || bg.kind === 'gradient') && HEX.test(bg.from)) {
    const to = HEX.test(bg.to) ? bg.to : bg.from;
    v.push(bg.kind === 'solid' ? `background:${bg.from}` : `background:linear-gradient(${bg.angle}deg,${bg.from},${to})`);
  } else if (bg.kind === 'image' && SAFE_PATH.test(bg.image)) {
    const o = Math.min(0.8, Math.max(0, bg.overlay));
    v.push(`background:linear-gradient(rgba(0,0,0,${o}),rgba(0,0,0,${o})),url('${bg.image}') center/cover`);
    textOverImage = true;
  }
  const color = HEX.test(l.text.color) ? l.text.color : textOverImage ? '#fff' : '';
  if (color) v.push(`--look-text:${color}`);
  const heading = HEX.test(l.text.headingColor) ? l.text.headingColor : textOverImage ? '#fff' : '';
  if (heading) v.push(`--look-h:${heading}`);
  if (HEX.test(l.button.fill)) v.push(`--look-btn-bg:${l.button.fill}`);
  if (HEX.test(l.button.label)) v.push(`--look-btn-fg:${l.button.label}`);
  if (l.text.weight) v.push(`font-weight:${{ medium: 500, bold: 700, black: 800 }[l.text.weight]}`);
  if (l.text.italic) v.push('font-style:italic');
  // Fonts and the button go as attributes: the page's font list is read from them, and the rules live in the stylesheet.
  const attrs: string[] = [];
  if (l.text.font && fontByKey(l.text.font)?.family) attrs.push(` data-f="${e(l.text.font)}"`);
  if (l.text.headingFont && fontByKey(l.text.headingFont)?.family) attrs.push(` data-hf="${e(l.text.headingFont)}"`);
  if (l.button.size !== 'm') attrs.push(` data-bs="${l.button.size}"`);
  if (l.button.wide) attrs.push(' data-bw');
  return (v.length ? ` style="${e(v.join(';'))}"` : '') + attrs.join('');
}

const ICON = {
  check: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
  wa: '<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm5.3 14.2c-.2.6-1.3 1.2-1.8 1.2-.5.1-1 .2-3.3-.7-2.8-1.1-4.5-3.9-4.7-4.1-.1-.2-1.1-1.5-1.1-2.8s.7-2 1-2.2c.2-.3.5-.4.7-.4h.5c.2 0 .4 0 .6.5l.8 2c.1.2.1.3 0 .5l-.3.5-.4.4c-.1.2-.3.3-.1.6.1.3.7 1.1 1.5 1.8 1 .9 1.8 1.2 2.1 1.3.3.2.4.1.6-.1l.8-1c.2-.2.4-.2.6-.1l1.9.9c.3.1.5.2.5.3.1.2.1.8-.1 1.4Z"/></svg>',
  wallet: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="6" width="20" height="14" rx="2"/><path d="M16 13h2M2 10h20"/></svg>',
};

const rich = (v: string) => sanitizeRich(v);
const isPreview = (c: BlockCtx) => c.mode === 'preview';
const ed = (c: BlockCtx, path: string) => (isPreview(c) ? ` data-edit="${path}"` : '');
const ph = (c: BlockCtx, label: string) => (isPreview(c) ? `<div class="ph">${e(label)}</div>` : '');
const h2 = (c: BlockCtx, v: string, path = 'title') => (v ? `<h2 class="h2"${ed(c, path)}>${rich(v)}</h2>` : '');
const img = (src: string, cls = '', eager = false, alt = '') =>
  `<img src="${e(src)}" alt="${e(alt)}"${cls ? ` class="${cls}"` : ''}${eager ? ' fetchpriority="high"' : ' loading="lazy"'} decoding="async">`;

const cur = (c: BlockCtx) => ({ code: c.product?.currency ?? 'USD', minor: c.product?.minorUnit ?? 2 });
const money = (c: BlockCtx, v: number) => { const x = cur(c); return moneyText(v, x.code, x.minor); };

function liveOffers(c: BlockCtx): OmsOffer[] {
  return (c.product?.offers ?? [])
    .filter((o) => !o.endsAt || Date.parse(o.endsAt) > c.now)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.quantity - b.quantity);
}
const defaultOffer = (c: BlockCtx) => { const o = liveOffers(c); return o.find((x) => x.isDefault) ?? o[0] ?? null; };
const strike = (o: OmsOffer) => { const v = o.listPrice ?? o.compareAtPrice; return v != null && v > o.price ? v : null; };
function bestValueId(offers: OmsOffer[]): string | null {
  if (offers.length < 2) return null;
  let best: OmsOffer | null = null, bestU = Infinity;
  for (const o of offers) {
    const units = piecesOf(o);
    if (units <= 0) continue;
    const u = o.price / units;
    if (u < bestU) { bestU = u; best = o; }
  }
  return best?.id ?? null;
}
/** The pieces count under an offer's name: the total, from the offer's numbers only. The owner's wording («قطعتين + قطعة هدية») is the name, shown as it is. */
const pieces = (o: OmsOffer) => `${piecesOf(o)} قطعة`;
/** The badge on an offer: «عرض خاص» on a hidden offer (listed only where the page's «إظهار العرض المخفي» is on), else «الأوفر» on the best value. */
const tagOf = (o: OmsOffer, best: string | null) => (o.hidden === true ? '<span class="tag">عرض خاص</span>' : o.id === best ? '<span class="tag">الأوفر</span>' : '');

type R<T extends Section['type']> = (s: SectionOf<T>, c: BlockCtx) => string;
const lookStyleOf = (s: Section) => lookStyle(s.look);
function wrap(s: Section, cls: string, inner: string): string {
  return `<section class="s ${cls}" data-sid="${e(s.id)}"${lookStyle(s.look)}><div class="w">${inner}</div></section>`;
}

const announcement: R<'announcement'> = (s, c) => {
  if (!s.text) return isPreview(c) ? `<div data-sid="${e(s.id)}">${ph(c, 'شريط إعلان — اكتب جملة قصيرة')}</div>` : '';
  return `<div class="ann" data-sid="${e(s.id)}"${lookStyle(s.look)}${ed(c, 'text')}>${rich(s.text)}</div>`;
};

const hero: R<'hero'> = (s, c) => {
  const offers = liveOffers(c);
  const sel = defaultOffer(c);
  const shown = sel?.price ?? c.product?.basePrice ?? 0;
  const was = sel ? strike(sel) : null;
  const headline = s.headline || e(c.product?.name ?? '');
  const world = s.variant === 'worldFirst' && s.image && SAFE_PATH.test(s.image);
  const style = world ? ` style="background-image:url('${e(s.image)}')"` : lookStyle(s.look);
  const picture = !world && s.image ? img(s.image, 'img', true, c.product?.name ?? '') : (!world ? ph(c, 'صورة المنتج') : '');
  const price = s.showPrice && shown > 0
    ? `<div class="price" data-hp><b>${e(money(c, shown))}</b>${was ? `<s>${e(money(c, was))}</s><span class="off">وفّر ${Math.round((1 - shown / was) * 100)}%</span>` : ''}${sel?.deliveryIncluded ? '<span class="ok-del">شامل التوصيل</span>' : ''}</div>` : '';
  const line = sel && s.variant !== 'offerStrip'
    ? `<a class="oline" href="#lp-form" data-go>${e(sel.name)}${offers.length > 1 ? ` · ${offers.length} عروض — اختر عرضك` : ''}</a>` : '';
  const strip = s.variant === 'offerStrip' && offers.length
    ? `<div class="ostrip">${offers.map((o) => `<a href="#lp-form" data-offer="${e(o.id)}"${o.id === sel?.id ? ' data-on' : ''}><span>${e(o.name)}</span><b>${e(money(c, o.price))}</b></a>`).join('')}</div>` : '';
  return `<section class="s hero" data-v="${s.variant}" data-sid="${e(s.id)}"${style}><div class="w">
${picture}<h1${ed(c, 'headline')}>${rich(headline)}</h1>${s.subheadline ? `<p class="sub"${ed(c, 'subheadline')}>${rich(s.subheadline)}</p>` : ''}${strip}
<div class="buy">${price}${line}<a class="btn" href="#lp-form" data-go${ed(c, 'ctaText')}>${e(s.ctaText)}</a><p class="cod">${COD_LINE}</p></div></div></section>`;
};

const slider: R<'slider'> = (s, c) => {
  const imgs = s.images.filter(Boolean);
  if (!imgs.length) return isPreview(c) ? wrap(s, '', ph(c, 'صور متحركة — ارفع صورة أو أكثر')) : '';
  const dots = imgs.length > 1 ? `<div class="sl-d">${imgs.map((_, i) => `<button type="button" aria-label="الصورة ${i + 1}"${i === 0 ? ' aria-current="true"' : ''}></button>`).join('')}</div>` : '';
  return wrap(s, '', `${h2(c, s.title)}<div data-slider data-auto="${s.autoplay ? s.seconds : 0}"><div class="sl" role="region" aria-roledescription="carousel" aria-label="صور المنتج"><div class="sl-t">${imgs.map((src, i) => img(src, '', i === 0)).join('')}</div></div>${dots}</div>`);
};

const benefits: R<'benefits'> = (s, c) => {
  const items = s.items.map((it, i) => ({ ...it, i })).filter((it) => it.title || it.text);
  if (!items.length) return isPreview(c) ? wrap(s, '', ph(c, 'المميزات — أضف بندًا')) : '';
  return wrap(s, '', `${h2(c, s.title)}<ul class="ben">${items.map((it) => `<li><span class="ic">${ICON.check}</span><div><b${ed(c, `items.${it.i}.title`)}>${rich(it.title)}</b>${it.text ? `<span class="t"${ed(c, `items.${it.i}.text`)}>${rich(it.text)}</span>` : ''}</div></li>`).join('')}</ul>`);
};

const gallery: R<'gallery'> = (s, c) => {
  const imgs = s.images.filter(Boolean);
  if (!imgs.length) return isPreview(c) ? wrap(s, '', ph(c, 'معرض الصور — ارفع صورًا')) : '';
  return wrap(s, '', `${h2(c, s.title)}<div class="gal" data-l="${s.layout}">${imgs.map((src) => img(src)).join('')}</div>`);
};

const textBlock: R<'text'> = (s, c) => {
  if (!s.title && !s.body) return isPreview(c) ? wrap(s, '', ph(c, 'نص وشرح — اكتب هنا')) : '';
  const paras = s.body.split(/\n{2,}/).filter(Boolean).map((p) => `<p>${e(p).replace(/\n/g, '<br>')}</p>`).join('');
  return wrap(s, '', `${h2(c, s.title)}<div class="prose">${paras || ph(c, 'اكتب النص من اللوحة')}</div>`);
};

const offersBlock: R<'offers'> = (s, c) => {
  const offers = liveOffers(c);
  if (!offers.length) return isPreview(c) ? wrap(s, '', ph(c, 'العروض تُقرأ من نظام الطلبات — اربط منتجًا له عروض')) : '';
  const sel = defaultOffer(c);
  const best = bestValueId(offers);
  return wrap(s, '', `${h2(c, s.title)}<div class="ofg">${offers.map((o) => {
    const w = strike(o);
    return `<button type="button" class="ofc" data-offer="${e(o.id)}" aria-pressed="${o.id === sel?.id}">${tagOf(o, best)}<b>${e(o.name)}</b><span class="pr">${e(money(c, o.price))}${w ? `<s>${e(money(c, w))}</s>` : ''}</span><small>${e(pieces(o))}${o.deliveryIncluded ? ' · توصيل مجاني' : ''}</small></button>`;
  }).join('')}</div>`);
};

const SOURCE_AR = { whatsapp: 'عبر واتساب', facebook: 'عبر فيسبوك', call: 'مكالمة هاتفية', other: '' };
const reviews: R<'reviews'> = (s, c) => {
  const items = s.items.filter((it) => it.text);
  if (!items.length) return isPreview(c) ? wrap(s, '', ph(c, 'آراء العملاء — تضيف آراءً حقيقية من زبائنك')) : '';
  return wrap(s, '', `${h2(c, s.title)}<div class="rv">${items.map((it) => `<article>${it.photo ? img(it.photo, 'rv-ph') : ''}<div class="stars" aria-label="${it.stars} من 5">${'★'.repeat(it.stars)}</div><p>${rich(it.text)}</p><cite>${rich(it.name)}${SOURCE_AR[it.source] ? ` <small>· ${SOURCE_AR[it.source]}</small>` : ''}</cite></article>`).join('')}</div>`);
};

const faq: R<'faq'> = (s, c) => {
  const items = s.items.filter((it) => it.q);
  if (!items.length) return isPreview(c) ? wrap(s, '', ph(c, 'الأسئلة الشائعة — تكتب أسئلتك وأجوبتك')) : '';
  return wrap(s, '', `${h2(c, s.title)}<div class="fq">${items.map((it, i) => `<details${i === 0 ? ' open' : ''}><summary>${e(it.q)}</summary><p>${e(it.a)}</p></details>`).join('')}</div>`);
};

const comparison: R<'comparison'> = (s, c) => {
  const rows = s.rows.filter((r) => r.aspect);
  if (!rows.length) return isPreview(c) ? wrap(s, '', ph(c, 'جدول المقارنة — أضف أوجه المقارنة')) : '';
  return wrap(s, '', `${h2(c, s.title)}<table class="cmp"><thead><tr><th></th><th>${e(s.oursLabel)}</th><th>${e(s.theirsLabel)}</th></tr></thead><tbody>${rows.map((r) => `<tr><th scope="row">${e(r.aspect)}</th><td class="o">${e(r.ours)}</td><td class="t">${e(r.theirs)}</td></tr>`).join('')}</tbody></table>`);
};

const timeline: R<'timeline'> = (s, c) => {
  const pts = s.points.filter((p) => p.when || p.what);
  if (!pts.length) return isPreview(c) ? wrap(s, '', ph(c, 'خط زمني — متى، وماذا يحدث')) : '';
  return wrap(s, '', `${h2(c, s.title)}<ol class="tl">${pts.map((p) => `<li><b>${e(p.when)}</b><span>${e(p.what)}</span></li>`).join('')}</ol>`);
};

const quiz: R<'quiz'> = (s, c) => {
  const qs = s.questions.filter((q) => q.ask && q.options.some(Boolean));
  if (!qs.length) return isPreview(c) ? wrap(s, '', ph(c, 'ثلاثة أسئلة — كل واحد بخيارين أو ثلاثة')) : '';
  return wrap(s, '', `${h2(c, s.title)}<div class="qz" data-quiz data-n="${qs.length}">${qs.map((q) => `<div><p class="q">${e(q.ask)}</p><div class="opts">${q.options.filter(Boolean).map((o) => `<button type="button" aria-pressed="false">${e(o)}</button>`).join('')}</div></div>`).join('')}${s.result ? `<p class="res"${isPreview(c) ? '' : ' hidden'}>${rich(s.result)}</p>` : ''}</div>`);
};

const objections: R<'objections'> = (s, c) => {
  const items = s.items.filter((it) => it.doubt);
  if (!items.length && !s.guarantee) return isPreview(c) ? wrap(s, '', ph(c, 'الاعتراضات — الشك وجوابه')) : '';
  return wrap(s, '', `${h2(c, s.title)}<div class="ob">${items.map((it) => `<div><p class="d">${e(it.doubt)}</p><p class="a">${e(it.answer)}</p></div>`).join('')}${s.guarantee ? `<p class="grt">${rich(s.guarantee)}</p>` : ''}</div>`);
};

const mechanism: R<'mechanism'> = (s, c) => {
  const steps = s.steps.filter((x) => x.title || x.text);
  const ings = s.ingredients.filter((x) => x.name);
  if (!steps.length && !ings.length) return isPreview(c) ? wrap(s, '', ph(c, 'الخطوات والمكوّنات')) : '';
  return wrap(s, '', `${h2(c, s.title)}${steps.length ? `<ol class="mc">${steps.map((x) => `<li><div><b>${e(x.title)}</b><span>${e(x.text)}</span></div></li>`).join('')}</ol>` : ''}${ings.length ? `<dl class="ing">${ings.map((x) => `<dt>${e(x.name)}</dt><dd>${e(x.does)}</dd>`).join('')}</dl>` : ''}`);
};

const urgency: R<'urgency'> = (s, c) => {
  let cd = '';
  if (s.countdown === 'offer') {
    const ends = liveOffers(c).map((o) => o.endsAt).filter(Boolean).map((v) => Date.parse(v!)).sort((a, b) => a - b)[0];
    if (ends) cd = `<div class="cd" role="timer" data-until="${ends}">--:--</div>`;
  } else if (s.minutes > 0) {
    cd = `<div class="cd" role="timer" data-min="${s.minutes}" data-key="${e(s.id)}">--:--</div>`;
  }
  const st = c.product?.availableStock;
  const stock = s.showRealStock && st != null && st >= 1 && st <= 20 ? `<div class="stock">بقي ${st} فقط في المخزون</div>` : '';
  if (!s.text && !cd && !stock) return isPreview(c) ? wrap(s, '', ph(c, 'تحفيز — عدّاد أو جملة')) : '';
  return wrap(s, '', `<div class="ur">${s.text ? `<p>${rich(s.text)}</p>` : ''}${cd}${stock}</div>`);
};

function field(id: string, label: string, control: string, hint = ''): string {
  const h = hint ? `<small class="zk-hint" id="h-${id}">${e(hint)}</small>` : '';
  const ctl = hint ? control.replace(/^(<(?:input|textarea)\b[^>]*)>/, `$1 aria-describedby="h-${id}">`) : control;
  return `<div class="fld" data-f="${id}"><label for="f-${id}">${label}</label>${ctl}${h}<div class="err" id="e-${id}"></div></div>`;
}
/** A box's placeholder: the hints' when there are any (even '' — removed in the editor), else the box's own. */
const exampleOf = (own: string, hint: string | undefined) => (hint !== undefined ? hint : own);
const phAttr = (v: string) => (v ? ` placeholder="${e(v)}"` : '');

/**
 * The governorate: one tap per region (radios, so arrow keys and screen readers work natively) when the OMS
 * has a list, else a text box. The island reads `form.elements.city` — a RadioNodeList's `.value` is the checked one.
 */
function cityField(regions: { name: string }[]): string {
  if (!regions.length) return field('city', 'المدينة / المحافظة', `<input id="f-city" name="city" maxlength="60" autocomplete="address-level1">`);
  const taps = regions.map((x) => `<label class="cgo"><input type="radio" name="city" value="${e(x.name)}" required aria-describedby="e-city"><span>${e(x.name)}</span></label>`).join('');
  return `<fieldset class="fld cg" data-f="city"><legend>المدينة / المحافظة</legend><div class="cgg">${taps}</div><div class="err" id="e-city"></div></fieldset>`;
}

const form: R<'form'> = (s, c) => {
  // A store page takes the order in the chat: the form's place holds the button that opens it.
  if (c.store) {
    return `<section class="s fs st-cta" id="lp-form-anchor" data-sid="${e(s.id)}"${lookStyle(s.look)}><div class="w"><div class="card st-card" id="lp-form">
<div class="st-ic" aria-hidden="true"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg></div>
<h2 class="h2">${rich(s.title) || 'اطلب بسهولة عبر المحادثة'}</h2><p>اكتب بياناتك بالمحادثة، ومنأكدلك طلبك فورًا. الدفع عند الاستلام.</p>
<a class="btn wide" href="#lp-form" data-go>اطلب الآن</a></div></div></section>`;
  }
  if (isPreview(c) && !c.product) {
    return `<section class="s fs" id="lp-form-anchor" data-sid="${e(s.id)}"${lookStyle(s.look)}><div class="w">${h2(c, s.title)}<div class="ph">نموذج الطلب — يظهر كاملًا بعد ربط منتج</div></div></section>`;
  }
  const offers = liveOffers(c);
  const sel = defaultOffer(c);
  const best = bestValueId(offers);
  const r = c.product ? PHONE_RULES[c.product.country] : undefined;
  // #lp-form-anchor: where every order button lands — right above the quantity chooser, under «اختر الكمية».
  let picker = '<div class="fa" id="lp-form-anchor"></div>';
  if (offers.length) {
    if (s.offerStyle === 'select') {
      // A real dropdown, made to look pressable: the native arrow is hidden and the wrapper draws one chevron in the accent colour.
      const label = (o: OmsOffer) => `${o.name} — ${money(c, o.price)}${o.hidden === true ? ' (عرض خاص)' : o.id === best ? ' (الأوفر)' : ''}`;
      picker = `<div class="fa" id="lp-form-anchor"><p class="fa-h">اختر الكمية</p></div>${field('offer', '👇 اضغط هنا لاختيار العرض', `<div class="osel"><select id="f-offer" name="offer">${offers.map((o) => `<option value="${e(o.id)}"${o.id === sel?.id ? ' selected' : ''}>${e(label(o))}</option>`).join('')}</select></div>`).replace('class="fld"', 'class="fld ofs"')}`;
    } else {
      picker = `<fieldset class="opk" id="lp-form-anchor"><legend>اختر الكمية</legend>${offers.map((o) => {
        const w = strike(o);
        return `<label class="oc">${tagOf(o, best)}<input type="radio" name="offer" value="${e(o.id)}"${o.id === sel?.id ? ' checked' : ''}><span><b>${e(o.name)}</b><small>${e(pieces(o))}${o.deliveryIncluded ? ' · توصيل مجاني' : ''}</small></span><span class="pr">${e(money(c, o.price))}${w ? `<s>${e(money(c, w))}</s>` : ''}</span></label>`;
      }).join('')}</fieldset>`;
    }
  }
  // Sizes and colours: one picker per piece of the chosen offer; the island redraws them when the offer changes.
  // «مخفي»: none on the page; the team asks on the call.
  const vr = s.variantPicker === 'hidden' ? null : variantsOf(c.product);
  if (vr) picker += `<div class="un" id="lp-units" data-f="units">${piecesHtml(vr, piecesOf(sel), [], (x) => money(c, x))}<div class="err" id="e-units"></div></div>`;
  const city = cityField(c.geo?.regions ?? []);
  // «إرشادات الخانات»: the hint inside the box with the example, under it, or hidden; the country's texts unless the
  // page has its own. A page saved before the choice existed reads as it did (shared/form-hints.ts `formBoxes`).
  const h = formBoxes(s, c.product?.country);
  // «خانة العنوان بس»: one box for the whole address, no city list; the team sets the region when confirming.
  const addressOnly = s.cityField === 'address';
  const where = addressOnly
    ? field('address', 'العنوان', `<textarea id="f-address" name="address" autocomplete="street-address" maxlength="200" rows="2"${phAttr(exampleOf('المدينة، المنطقة، الشارع، أقرب معلم', h.address.ph))}></textarea>`, h.address.below)
    : `${city}${field('address', 'العنوان', `<input id="f-address" name="address" autocomplete="street-address" maxlength="200"${phAttr(exampleOf('', h.address.ph))}>`, h.address.below)}`;
  const opt = (mode: string) => (mode === 'optional' ? ' <small>(اختياري)</small>' : '');
  const name = field('full_name', 'الاسم الكامل', `<input id="f-full_name" name="full_name" autocomplete="name" maxlength="80" data-first${phAttr(exampleOf('', h.name.ph))}>`, h.name.below);
  const phone = field('phone', 'رقم الهاتف', `<input id="f-phone" name="phone" type="tel" inputmode="tel" dir="ltr" autocomplete="tel" maxlength="25"${phAttr(exampleOf(r?.example ?? '07xxxxxxxx', h.phone.ph))}>`, h.phone.below);
  // The hint inside the box: an Arabic sentence, read right to left even in the number box until a digit is typed.
  const inside = h.inside ? ' data-hin' : '';
  const alt = s.altPhone !== 'hidden' ? field('alt_phone', `رقم هاتف بديل${opt(s.altPhone)}`, `<input id="f-alt_phone" name="alt_phone" type="tel" inputmode="tel" dir="ltr" maxlength="25" autocomplete="off">`) : '';
  const notes = s.notes !== 'hidden' ? (s.notes === 'optional'
    ? `<button type="button" class="more" data-more>+ إضافة ملاحظة (اختياري)</button><div hidden data-notes>${field('notes', 'ملاحظات', `<textarea id="f-notes" name="notes" maxlength="500"></textarea>`)}</div>`
    : field('notes', 'ملاحظات', `<textarea id="f-notes" name="notes" maxlength="500"></textarea>`)) : '';
  const initial = sel?.price ?? c.product?.basePrice ?? 0;
  const inner = isPreview(c)
    ? `<div class="card"${inside}>${picker}${name}${phone}${addressOnly ? where : city}<button class="btn wide" type="button"${ed(c, 'submitLabel')}>${e(s.submitLabel)}</button></div>`
    : `<form id="lp-form" class="card ${s.formStyle}" novalidate data-alt="${s.altPhone}"${addressOnly ? ' data-addr-only' : ''}${inside} data-notes-mode="${s.notes}" data-submit="${e(s.submitLabel)}">
${picker}<div class="row2">${name}${phone}</div>${alt}${where}${notes}
<div class="hp" aria-hidden="true"><input name="website" tabindex="-1" autocomplete="off"></div>
<div class="sum" id="lp-sum"><div class="tot"><span>المجموع</span><span id="lp-total">${e(money(c, initial))}</span></div><div class="n" id="lp-del">${sel?.deliveryIncluded ? 'السعر شامل التوصيل' : 'تظهر أجرة التوصيل بعد اختيار المدينة'}</div></div>
<div class="gerr" id="lp-gerr" role="alert" hidden></div>
<button class="btn wide" id="lp-sub">${e(s.submitLabel)}</button><p class="hint">الدفع عند الاستلام. سيتواصل معك فريقنا لتأكيد الطلب.</p></form>`;
  return `<section class="s fs" data-sid="${e(s.id)}"${lookStyle(s.look)}><div class="w">${h2(c, s.title)}${s.subtitle ? `<p class="sub"${ed(c, 'subtitle')}>${rich(s.subtitle)}</p>` : ''}${inner}</div></section>`;
};

const trust: R<'trust'> = (s, c) => {
  const items = s.items.filter((x) => x.title);
  const cells = items.length
    ? items.map((x) => `<div><span class="ic">${ICON.check}</span><div><b>${rich(x.title)}</b>${x.text ? `<span class="t">${rich(x.text)}</span>` : ''}</div></div>`)
    : [`<div><span class="ic">${ICON.wallet}</span><b>${COD_LINE}</b></div>`, ...(c.guarantee ? [`<div><span class="ic">${ICON.check}</span><b>${rich(c.guarantee)}</b></div>`] : [])];
  return wrap(s, '', `<div class="tr">${cells.join('')}</div>`);
};

const footer: R<'footer'> = (s, c) => {
  const cols = s.columns.filter((col) => col.title || col.links.some((l) => l.label && l.url));
  // `lg`: the brand logo is never the page's hero picture (images.ts `heroFirst`).
  const logo = c.brand.logo ? img(c.brand.logo, 'lg', false, c.brand.name) : '';
  const phone = c.brand.phone ? `<a href="tel:${e(c.brand.phone.replace(/[^+\d]/g, ''))}" dir="ltr">${e(c.brand.phone)}</a>` : '';
  return `<footer class="ft" data-sid="${e(s.id)}"${lookStyle(s.look)}><div class="w">${logo}${cols.length ? `<div class="ftc">${cols.map((col) => `<div><b>${e(col.title)}</b>${col.links.filter((l) => l.label && l.url).map((l) => `<a href="${e(l.url)}" target="_blank" rel="noopener noreferrer nofollow">${e(l.label)}</a>`).join('')}</div>`).join('')}</div>` : ''}${phone}<p>${s.text ? rich(s.text) : 'جميع الحقوق محفوظة'}</p></div></footer>`;
};

const sticky: R<'sticky'> = (s, c) => {
  if (isPreview(c)) return `<div class="s" data-sid="${e(s.id)}">${ph(c, 'الزر العائم — يطفو أسفل الشاشة للزائر')}</div>`;
  const sel = defaultOffer(c);
  const shown = sel?.price ?? c.product?.basePrice ?? 0;
  const digits = c.whatsapp.replace(/\D/g, '');
  const wa = digits.length >= 8 ? `<a class="wab" href="https://wa.me/${digits}" target="_blank" rel="noopener" aria-label="واتساب">${ICON.wa}</a>` : '';
  const ms = { slow: 1.7, normal: 1, fast: 0.55 }[s.motionSpeed];
  if (s.style === 'mini') {
    const pic = c.stickyImage ?? c.product?.images?.[0];
    const was = sel ? strike(sel) : null;
    const price = s.showPrice && shown > 0 ? `<small><span id="lp-sp">${e(money(c, shown))}</span>${was ? ` <s>${e(money(c, was))}</s>` : ''}</small>` : '';
    return `<div class="st" id="lp-sticky" data-k="mini" data-m="${s.motion}" style="--ms:${ms}"><a class="stm" href="#lp-form" data-go>${pic ? img(pic, 'sti') : ''}<span class="stx"><b>${e(c.product?.name ?? '')}</b>${price}</span><span class="btn">${e(s.text)}</span></a>${wa}</div>`;
  }
  return `<div class="st" id="lp-sticky" data-m="${s.motion}" style="--ms:${ms}"><a class="btn" href="#lp-form" data-go>${e(s.text)}${s.showPrice && shown > 0 ? ` — <span id="lp-sp">${e(money(c, shown))}</span>` : ''}</a>${wa}</div>`;
};

const thankyou: R<'thankyou'> = (s, c) => (isPreview(c) ? `<div class="s" data-sid="${e(s.id)}">${ph(c, 'صفحة الشكر — تظهر مكان النموذج بعد إرسال الطلب')}</div>` : '');

const catalog: R<'catalog'> = (s, c) => {
  const list = s.limit ? c.catalog.slice(0, s.limit) : c.catalog;
  if (!list.length) return isPreview(c) ? wrap(s, '', ph(c, 'صفحات أخرى — تظهر صفحاتك المنشورة')) : '';
  return wrap(s, '', `${h2(c, s.title)}<div class="cat" style="--cols:${s.columns}">${list.map((p) => `<a href="/lp/${e(p.slug)}">${p.image ? img(p.image) : ''}<span>${e(p.name)}</span></a>`).join('')}</div>`);
};

// ── sections added after the YouCan survey ──
/** YouTube id from any of its link shapes. */
export function youtubeId(url: string): string {
  const m = url.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{11})/);
  return m ? m[1] : '';
}
const vimeoId = (url: string) => url.match(/vimeo\.com\/(?:video\/)?(\d{6,12})/)?.[1] ?? '';
const PLAY = '<svg width="64" height="64" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="31" fill="rgba(0,0,0,.55)"/><path d="M26 20v24l20-12z" fill="#fff"/></svg>';

const video: R<'video'> = (s, c) => {
  const yt = youtubeId(s.url), vm = vimeoId(s.url), mp4 = /^https:\/\/[^\s"'<>]+\.(mp4|webm)(\?|$)/i.test(s.url);
  if (!yt && !vm && !mp4) return isPreview(c) ? wrap(s, '', ph(c, 'فيديو — حط رابط يوتيوب أو فيميو أو mp4')) : '';
  const poster = s.poster || (yt ? `https://i.ytimg.com/vi/${yt}/hqdefault.jpg` : '');
  // Nothing from the video site loads until the visitor asks: the page stays light and private.
  const box = mp4
    ? `<video class="vid-v" controls playsinline preload="none"${poster ? ` poster="${e(poster)}"` : ''} src="${e(s.url)}"></video>`
    : `<button type="button" class="vid-p" data-video="${yt ? `https://www.youtube-nocookie.com/embed/${yt}?autoplay=1&rel=0&playsinline=1` : `https://player.vimeo.com/video/${vm}?autoplay=1`}" aria-label="تشغيل الفيديو">${poster ? img(poster, 'vid-i') : ''}${PLAY}</button>`;
  return wrap(s, '', `${h2(c, s.title)}<div class="vid">${box}</div>${s.caption ? `<p class="vid-c">${rich(s.caption)}</p>` : ''}`);
};

const compare: R<'compare'> = (s, c) => {
  if (!s.before || !s.after) return isPreview(c) ? wrap(s, '', ph(c, 'قبل وبعد — ارفع الصورتين')) : '';
  return wrap(s, '', `${h2(c, s.title)}<div class="ba" data-ba style="--p:50%">${img(s.after, 'ba-a')}<div class="ba-b">${img(s.before, '')}</div><span class="ba-l ba-lb">${e(s.beforeLabel)}</span><span class="ba-l ba-la">${e(s.afterLabel)}</span><span class="ba-h" aria-hidden="true"></span><input type="range" min="0" max="100" value="50" aria-label="حرّك لتقارن ${e(s.beforeLabel)} و${e(s.afterLabel)}"></div>`);
};

const marquee: R<'marquee'> = (s, c) => {
  const items = s.items.filter(Boolean);
  if (!items.length) return isPreview(c) ? `<div data-sid="${e(s.id)}">${ph(c, 'شريط متحرك — اكتب جمل قصيرة')}</div>` : '';
  const row = items.map((t) => `<span>${e(t)}</span><i aria-hidden="true">✦</i>`).join('');
  return `<div class="mq" data-sid="${e(s.id)}" data-sp="${s.speed}"${lookStyleOf(s)} role="marquee" aria-label="${e(items.join('، '))}"><div class="mq-t" aria-hidden="true">${row}${row}${row}${row}</div></div>`;
};

const imagetext: R<'imagetext'> = (s, c) => {
  if (!s.image && !s.text && !s.title) return isPreview(c) ? wrap(s, '', ph(c, 'صورة مع نص — ارفع صورة واكتب جملتين')) : '';
  const cta = s.ctaText ? `<a class="btn" href="#lp-form" data-go>${e(s.ctaText)}</a>` : '';
  return wrap(s, '', `<div class="it" data-side="${s.side}">${s.image ? img(s.image, 'it-i') : ph(c, 'الصورة')}<div class="it-t">${s.title ? `<h2 class="h2"${ed(c, 'title')}>${rich(s.title)}</h2>` : ''}${s.text ? `<p${ed(c, 'text')}>${rich(s.text)}</p>` : ''}${cta}</div></div>`);
};

const button: R<'button'> = (s, c) => {
  const toUrl = s.target === 'url' && s.url;
  const a = toUrl ? `<a class="btn" href="${e(s.url)}" target="_blank" rel="noopener noreferrer">${e(s.text)}</a>` : `<a class="btn" href="#lp-form" data-go>${e(s.text)}</a>`;
  return wrap(s, 'cta', `${a}${s.note ? `<p class="cta-n">${rich(s.note)}</p>` : ''}`);
};

const spacer: R<'spacer'> = (s) => `<div class="spx" data-sid="${e(s.id)}" data-size="${s.size}">${s.line ? '<hr>' : ''}</div>`;

const SOCIAL: Record<string, [string, string]> = {
  whatsapp: ['واتساب', 'M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Z'],
  facebook: ['فيسبوك', 'M14 8h3V4h-3a4 4 0 0 0-4 4v2H8v4h2v8h4v-8h3l1-4h-4V8Z'],
  instagram: ['إنستغرام', 'M7 3h10a4 4 0 0 1 4 4v10a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4Zm5 5a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z'],
  tiktok: ['تيك توك', 'M14 3h3a4 4 0 0 0 4 4v3a7 7 0 0 1-4-1.3V15a6 6 0 1 1-6-6v3a3 3 0 1 0 3 3V3Z'],
  telegram: ['تيليجرام', 'M21 4 3 11l5 2 2 6 3-4 5 4 3-15Z'],
  youtube: ['يوتيوب', 'M22 8s0-3-3-3H5C2 5 2 8 2 8v8s0 3 3 3h14c3 0 3-3 3-3V8ZM10 9l5 3-5 3V9Z'],
};
const social: R<'social'> = (s, c) => {
  const links = (Object.keys(SOCIAL) as (keyof typeof SOCIAL)[]).filter((k) => (s as any)[k]);
  if (!links.length) return isPreview(c) ? wrap(s, '', ph(c, 'وسائل التواصل — حط روابط حساباتك')) : '';
  return wrap(s, '', `${h2(c, s.title)}<div class="soc">${links.map((k) => `<a href="${e((s as any)[k])}" target="_blank" rel="noopener noreferrer" aria-label="${SOCIAL[k][0]}"><svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${SOCIAL[k][1]}"/></svg></a>`).join('')}</div>`);
};

// ── the clothes rail ──
// A garment drawn in the piece's own colour when the seller has no photo. One shape per kind, a few
// translucent layers for volume; the colour comes from --c on the piece, so the stylesheet stays shared.
const GM_SHADE = 'fill="#000" fill-opacity=".1"';
const GM_LINE = 'fill="none" stroke="#000" stroke-opacity=".16" stroke-width="1.4" stroke-linecap="round"';
const GM_RIB = 'stroke="#000" stroke-opacity=".13" stroke-dasharray="1 3"';
const GARMENT = {
  hoodie: {
    body: 'M76 22C66 24 58 27 50 32L32 46C24 54 21 64 20 78L14 222C14 228 18 231 24 231H40C45 231 48 228 48 223L54 104V236C54 243 58 247 65 247H135C142 247 146 243 146 236V104L152 223C152 228 155 231 160 231H176C182 231 186 228 186 222L180 78C179 64 176 54 168 46L150 32C142 27 134 24 124 22C118 30 82 30 76 22Z',
    common: `<path d="M54 104C52 80 50 50 50 32M146 104C148 80 150 50 150 32M40 118C35 150 33 180 32 212M160 118C165 150 167 180 168 212" ${GM_LINE}/><path d="M54 104V236H78V64C66 68 58 80 54 104Z" fill="#fff" fill-opacity=".08"/><path d="M146 104V236H130V70C138 76 144 88 146 104Z" ${GM_SHADE}/><path d="M15 213H48L48 223C48 228 45 231 40 231H24C18 231 14 228 14 222ZM152 213H185L186 222C186 228 182 231 176 231H160C155 231 152 228 152 223Z" ${GM_SHADE}/><path d="M17 222H46M154 222H184" stroke-width="15" ${GM_RIB}/><path d="M54 232H146V236C146 243 142 247 135 247H65C58 247 54 243 54 236Z" ${GM_SHADE}/><path d="M56 240H144" stroke-width="13" ${GM_RIB}/>`,
    front: `<path d="M64 30C58 2 142 2 136 30C124 22 76 22 64 30Z" class="b"/><path d="M64 30C58 2 142 2 136 30C124 22 76 22 64 30Z" fill="#000" fill-opacity=".22"/>@@<path d="M76 22C82 42 118 42 124 22C116 31 84 31 76 22Z" fill="#000" fill-opacity=".3"/><path d="M90 34L88 80M110 34L112 80" stroke="#f4f4f5" stroke-width="2.6" stroke-linecap="round"/><path d="M88 80V87M112 80V87" stroke="#c9ccd2" stroke-width="3.4" stroke-linecap="round"/><path d="M70 166H130L140 214H60Z" fill="#000" fill-opacity=".07" stroke="#000" stroke-opacity=".18" stroke-width="1.2" stroke-linejoin="round"/>`,
    back: `@@<path d="M72 24C60 60 70 104 100 114C130 104 140 60 128 24C118 32 82 32 72 24Z" fill="#000" fill-opacity=".1" stroke="#000" stroke-opacity=".18" stroke-width="1.2"/><path d="M100 32V110" ${GM_LINE}/>`,
  },
  tee: {
    body: 'M78 22C70 24 62 26 54 30L22 54L38 88L56 78V238C56 243 59 246 64 246H136C141 246 144 243 144 238V78L162 88L178 54L146 30C138 26 130 24 122 22C116 34 84 34 78 22Z',
    common: `<path d="M56 78V238H76V60C66 62 58 70 56 78Z" fill="#fff" fill-opacity=".08"/><path d="M144 78V238H128V64C136 66 142 72 144 78Z" ${GM_SHADE}/><path d="M28 66L42 82M172 66L158 82M58 236H142" ${GM_LINE}/>`,
    front: `@@<path d="M78 22C84 38 116 38 122 22" fill="none" stroke="#000" stroke-opacity=".25" stroke-width="4"/>`,
    back: `@@<path d="M78 22C86 29 114 29 122 22" fill="none" stroke="#000" stroke-opacity=".25" stroke-width="4"/>`,
  },
} as const;
function garmentSvg(kind: 'hoodie' | 'tee', face: 'front' | 'back'): string {
  const g = GARMENT[kind];
  return `<svg class="gm" viewBox="0 0 200 260" aria-hidden="true" focusable="false">${g[face].replace('@@', `<path d="${g.body}" class="b"/>${g.common}`)}</svg>`;
}
const HANGER = '<svg class="rl-hg" viewBox="0 0 200 44" aria-hidden="true" focusable="false"><path d="M100 32V15C100 7 107 3 112 8" fill="none" stroke="#8d939c" stroke-width="3" stroke-linecap="round"/><path class="hb" d="M34 40Q100 16 166 40" fill="none" stroke-width="6" stroke-linecap="round"/></svg>';
const ARROW = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5M11 6l-6 6 6 6"/></svg>';
const chips = (v: string) => v.split(/[،,\n]/).map((x) => x.trim()).filter(Boolean).slice(0, 6);
const CHEVRON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const BAG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8h12l-1 12H7L6 8Z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/></svg>';
const SIZE_OPTION = /مقاس|قياس|size/i;
/** The sizes the studio close-up offers: the OMS's own when the product has a size option, else the seller's. */
export function railSizes(s: SectionOf<'rail'>, product: OmsProduct | null): { label: string; note: string }[] {
  const notes = new Map(s.sizes.map((x) => [x.label.trim().toLowerCase(), x.note]));
  const opt = variantsOf(product)?.options.find((o) => SIZE_OPTION.test(o.name));
  if (opt) return opt.values.map((x) => ({ label: x.label, note: notes.get(x.label.trim().toLowerCase()) ?? '' }));
  return s.sizes.filter((x) => x.label.trim());
}
const count = (n: number) => (n === 1 ? 'قطعة وحدة' : n === 2 ? 'قطعتين' : `${n} قطع`);
const two = (n: number) => String(n).padStart(2, '0');

const rail: R<'rail'> = (s, c) => {
  const items = s.items.filter((it) => it.name || it.image);
  if (!items.length) return isPreview(c) ? wrap(s, 'rail', ph(c, 'رف الملابس — أضف قطعة بلونها أو صورتها')) : '';
  const studio = s.style === 'studio';
  // The rail draws its own hanger unless there is none, or the pictures bring theirs.
  const drawn = s.hanger !== 'none' && s.hanger !== 'photo';
  const sel = defaultOffer(c);
  const price = s.showPrice ? (sel?.price ?? c.product?.basePrice ?? 0) : 0;
  const capId = `rl-cap-${e(s.id)}`;
  const tagOf = (it: (typeof items)[number]) => it.tag || (price > 0 ? money(c, price) : '');
  const pieces = items.map((it, i) => {
    const tag = tagOf(it);
    const front = it.image ? img(it.image, '', i === 0, it.name) : garmentSvg(s.kind, 'front');
    // The back waits inside a hidden box: a lazy picture there is not fetched until the close-up asks for it.
    const back = it.image ? (it.backImage ? img(it.backImage, '', false, it.name) : '') : garmentSvg(s.kind, 'back');
    const ch = chips(it.details);
    return `<li class="rl-i" style="--c:${it.color};--i:${i}"${studio && tag ? ` data-pr="${e(tag)}"` : ''}><button type="button" class="rl-p" aria-pressed="false" aria-describedby="${capId}" aria-label="${e(it.name || `القطعة ${i + 1}`)}"><span class="rl-sw"><span class="rl-g">${drawn ? HANGER : ''}<span class="rl-f">${front}</span></span></span>${tag && s.hanger !== 'photo' ? `<span class="rl-tag">${e(tag)}</span>` : ''}</button>
<div class="rl-x" hidden><h3>${e(it.name)}</h3>${it.description ? `<p>${e(it.description)}</p>` : ''}${ch.length ? `<ul class="rl-ch">${ch.map((x) => `<li>${e(x)}</li>`).join('')}</ul>` : ''}${back ? `<div class="rl-bk">${back}</div>` : ''}</div></li>`;
  }).join('');
  const dots = !studio && items.length > 1 ? `<div class="rl-dots">${items.map((it, i) => `<button type="button" aria-label="${e(it.name || `القطعة ${i + 1}`)}"></button>`).join('')}</div>` : '';
  const tag = c.hasHero ? 'h2' : 'h1';
  const title = s.title ? `<${tag} class="rl-h"${ed(c, 'title')}>${rich(s.title)}</${tag}>` : '';
  const cap = s.caption ? `<p class="rl-cap" id="${capId}"${ed(c, 'caption')}>${e(s.caption)}</p>` : '';
  const cta = s.ctaText ? `<a class="rl-cta" href="#lp-form" data-go>${e(s.ctaText)}${ARROW}</a>` : '';
  const sid = e(s.id);
  let dialog = '';
  if (!isPreview(c) && !studio) {
    dialog = `<div class="rl-dlg" role="dialog" aria-modal="true" aria-labelledby="rl-dn-${sid}" hidden><div class="rl-dc">
<button type="button" class="rl-close" aria-label="إغلاق">×</button><div class="rl-st"><div class="rl-spin"><div class="rl-sf"></div><div class="rl-sb"></div></div></div>
<div class="rl-seg" role="group" aria-label="وجه القطعة"><button type="button" aria-pressed="true" data-face="f">أمام</button><button type="button" aria-pressed="false" data-face="b">خلف</button></div>
<h3 id="rl-dn-${sid}" class="rl-dn"></h3><div class="rl-dd"></div><button type="button" class="btn wide" data-rl-order>${e(s.orderText)}</button></div></div>`;
  } else if (!isPreview(c)) {
    // The studio close-up: the whole screen, the piece on the rope, its colours down the side, «02 / 08», sizes with
    // their measurements, one dark press. Everything per piece is filled in by the script from the piece's own row.
    const sizes = railSizes(s, c.product);
    const colours = items.length > 1
      ? `<div class="rl-cl" role="radiogroup" aria-label="اللون">${items.map((it, i) => `<button type="button" role="radio" aria-checked="false" data-ci="${i}" style="--c:${it.color};--n:${i}" aria-label="${e(it.name || `القطعة ${i + 1}`)}"></button>`).join('')}<small class="rl-cn" aria-hidden="true"></small></div>`
      : '';
    const sizeBox = sizes.length
      ? `<div class="rl-sz"><div class="rl-szh"><span id="rl-szl-${sid}">المقاس</span><small class="rl-szn"></small></div><div class="rl-szp" role="radiogroup" aria-labelledby="rl-szl-${sid}">${sizes.map((x) => `<button type="button" role="radio" aria-checked="false" data-size="${e(x.label)}" data-note="${e(x.note)}">${e(x.label)}</button>`).join('')}</div><small class="rl-sze" role="alert"></small></div>`
      : '';
    dialog = `<div class="rl-dlg rl-full" data-h="${s.hanger}" role="dialog" aria-modal="true" aria-labelledby="rl-dn-${sid}" hidden><div class="rl-dc">
<button type="button" class="rl-close" aria-label="رجوع">${CHEVRON}</button><span class="rl-dbag" aria-hidden="true">${BAG}<b class="rl-cnt"></b></span><div class="rl-st"><span class="rl-rope" aria-hidden="true"></span>${drawn ? `<span class="rl-sh">${HANGER}</span>` : ''}<div class="rl-sway"><div class="rl-spin"><div class="rl-core" aria-hidden="true"></div><div class="rl-sf"></div><div class="rl-sb"></div></div></div>${colours}</div>
<p class="rl-no"><b class="rl-ix"></b> / ${two(items.length)}</p><h3 id="rl-dn-${sid}" class="rl-dn"></h3><p class="rl-dp"></p>
<div class="rl-seg" role="group" aria-label="وجه القطعة"><button type="button" aria-pressed="true" data-face="f" aria-label="أمام"></button><button type="button" aria-pressed="false" data-face="b" aria-label="خلف"></button><small class="rl-fl" aria-hidden="true"></small></div>
${sizeBox}<button type="button" class="rl-add" data-rl-order>${BAG}<span class="rl-al">${e(s.orderText)}</span></button><div class="rl-dd"></div></div></div>`;
  }
  // Under the studio rail: how to use it until a piece is chosen, then that piece's name and price; how far along the
  // rail; and on the other side the seller's line with the link to the order.
  const mid = Math.floor((items.length - 1) / 2), first = items[mid];
  const foot = studio
    ? `<div class="rl-ft"><div class="rl-l">${cap}<div class="rl-now"><b class="rl-nm">${e(first.name)}</b><span class="rl-pr">${e(tagOf(first))}</span></div><span class="rl-pg"><i style="--p:${(mid + 1) / items.length}"></i><small>${count(items.length)}</small></span></div><div class="rl-sd">${s.blurb ? `<p class="rl-bl"${ed(c, 'blurb')}>${e(s.blurb)}</p>` : ''}${cta}</div></div>`
    : `${cap}${cta}`;
  // The studio's top line: the page's name at the start, the bag (to the order) at the end, the small line under them.
  const head = studio
    ? `<div class="rl-hd">${title || '<span></span>'}<a class="rl-bag" href="#lp-form" data-go aria-label="${e(s.ctaText || 'اطلب')}">${BAG}</a></div>`
    : '';
  return `<section class="s rail" data-sid="${sid}"${studio ? ' data-style="studio"' : ''}${lookStyle(s.look)}><div class="w">
${head}${s.eyebrow ? `<p class="rl-eb"${ed(c, 'eyebrow')}>${e(s.eyebrow)}</p>` : ''}${studio ? '' : title}
<div class="rl" data-rail data-h="${s.hanger}"${s.autoplay ? ' data-auto' : ''} role="group" aria-roledescription="رف ملابس" aria-label="${e(stripTags(s.title) || 'التشكيلة')}"><div class="rl-bar" aria-hidden="true"></div><ul class="rl-t">${pieces}</ul></div>${dots}
${foot}</div>${dialog}</section>`;
};

const looks: R<'looks'> = (s, c) => {
  const items = s.items.filter((it) => it.image);
  if (!items.length) return isPreview(c) ? wrap(s, 'looks', ph(c, 'جرّب اللوك — ارفع صور موديل لابس القطع')) : '';
  const dots = items.length > 1 ? `<div class="lk-d">${items.map((it, i) => `<button type="button" aria-label="${e(it.name || `اللوك ${i + 1}`)}"${i === 0 ? ' aria-current="true"' : ''}></button>`).join('')}</div>` : '';
  return wrap(s, 'looks', `${h2(c, s.title)}${s.subtitle ? `<p class="lk-sub"${ed(c, 'subtitle')}>${rich(s.subtitle)}</p>` : ''}<div data-looks><div class="lk-t" role="region" aria-roledescription="carousel" aria-label="${e(stripTags(s.title) || 'اللوكات')}" tabindex="0">${items.map((it, i) => `<figure class="lk-i"${i === 0 ? ' data-on' : ''}>${img(it.image, '', false, it.name)}${it.name || it.pieces ? `<figcaption>${it.name ? `<b>${e(it.name)}</b>` : ''}${it.pieces ? `<small>${e(it.pieces)}</small>` : ''}</figcaption>` : ''}</figure>`).join('')}</div>${dots}</div>`);
};
/** Plain text of a rich value, for an attribute (escaped again where it is written). */
const ENT: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };
const stripTags = (v: string) => v.replace(/<[^>]*>/g, '').replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m) => ENT[m]).trim();

const RENDER: { [K in Section['type']]: R<K> } = {
  announcement, hero, slider, benefits, gallery, text: textBlock, offers: offersBlock, reviews, faq, comparison,
  timeline, quiz, objections, mechanism, urgency, form, trust, footer, sticky, thankyou, catalog,
  video, compare, marquee, imagetext, button, spacer, social, rail, looks,
};

export function renderSections(sections: Section[], ctx: BlockCtx): string {
  return sections.filter((s) => s.enabled).map((s) => (RENDER[s.type] as R<typeof s.type>)(s as never, ctx)).join('\n');
}

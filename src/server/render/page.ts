import { ensureSellingCore, type PageContent, type Section, type SectionOf } from '../../shared/sections.ts';
import { escapeHtml as e } from '../../shared/rich-text.ts';
import { CURRENCY_AR } from '../../shared/money.ts';
import { stripEmoji } from '../../shared/pixel-events.ts';
import { PHONE_RULES, phoneError } from '../../shared/phone-rules.ts';
import type { OmsGeo, OmsProduct } from '../../shared/oms-types.ts';
import { renderSections, type BlockCtx } from './blocks.ts';
import { piecesOf, variantsOf } from '../../shared/variants.ts';
import { pageCss } from './css.ts';
import { fontFaces, fontsUsed, themeVars } from './theme.ts';

export interface PublicPixel {
  platform: 'META' | 'TIKTOK' | 'SNAPCHAT' | 'GOOGLE';
  pixelId: string;
  orderEvent: 'Purchase' | 'Lead';
  sendViewContent: boolean;
  sendAddToCart: boolean;
  sendInitiateCheckout: boolean;
  purchaseOnServer: boolean;
}

export interface RenderInput {
  mode: 'public' | 'preview';
  /** kind 'store': a product page for ad traffic, where ordering happens in the assistant's chat. */
  page: { id: string; slug: string; name: string; kind?: string };
  variant: 'a' | 'b';
  content: PageContent;
  product: OmsProduct | null;
  geo: OmsGeo | null;
  brand: { name: string; logo: string; phone: string; whatsapp: string; messenger?: string; consentRequired?: boolean };
  catalog: { slug: string; name: string; image: string }[];
  pixels: PublicPixel[];
  canonical: string;
  islandSrc: string;
  previewSrc?: string;
  /** The owner's own snippets, written into the live page only. */
  customCode?: { head: string; foot: string };
  /** ATTRIBUTION_COOKIE_DAYS: how long the island keeps the ad a visitor came from (the zp_attr cookie). */
  attrDays?: number;
  /** «عندك سؤال؟»: the assistant is offered before the order (decided by the server: page setting and an AI key). */
  preChat?: boolean;
  /** «📞 اتصل الآن»: Sarah's voice call is switched on («مكالمة سارة (رَدّ)» in the settings). */
  callNow?: boolean;
}

/**
 * The sticky card's picture, also the product's picture for search engines: the one chosen in the editor, else the
 * product's (copied into /m/ like every picture of the page), else the page gallery's first.
 */
export function stickyImage(sections: Section[], product: OmsProduct | null): string {
  const st = sections.find((s) => s.type === 'sticky') as SectionOf<'sticky'> | undefined;
  const gallery = sections.find((s) => s.type === 'gallery' && s.enabled) as SectionOf<'gallery'> | undefined;
  return st?.image || product?.images?.[0] || gallery?.images?.[0] || '';
}

function ctxFor(i: RenderInput): BlockCtx {
  const secs = i.content.sections.filter((s) => s.enabled);
  const objections = secs.find((s) => s.type === 'objections') as SectionOf<'objections'> | undefined;
  return {
    mode: i.mode, product: i.product, geo: i.geo, whatsapp: i.brand.whatsapp, brand: i.brand, catalog: i.catalog,
    pageHasOffers: secs.some((s) => s.type === 'offers'), guarantee: objections?.guarantee ?? '', now: Date.now(),
    store: i.page.kind === 'store', hasHero: secs.some((s) => s.type === 'hero'),
    stickyImage: stickyImage(i.content.sections, i.product),
  };
}

export function renderFragment(i: RenderInput): { html: string; css: string; vars: string } {
  const sections = i.mode === 'public' ? ensureSellingCore(i.content.sections) : i.content.sections;
  const types = new Set(sections.filter((s) => s.enabled).map((s) => s.type));
  const html = renderSections(sections, ctxFor({ ...i, content: { ...i.content, sections } }));
  const faces = fontFaces(fontsUsed(i.content.theme, html));
  // The pickers' styles only where pickers are drawn: a form that hides them carries none (page weight).
  const asked = sections.some((s) => s.type === 'form' && s.enabled && s.variantPicker !== 'hidden');
  return {
    html,
    css: faces.css + pageCss(types, i.content.theme.treatment, asked && i.page.kind !== 'store' && !!variantsOf(i.product)),
    vars: themeVars(i.content.theme),
  };
}

function jsonForScript(v: unknown): string {
  return JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

export function renderPage(i: RenderInput): string {
  const f = renderFragment(i);
  const { seo } = i.content;
  const title = seo.title || i.product?.name || i.page.name;
  const form = i.content.sections.find((s) => s.type === 'form') as SectionOf<'form'> | undefined;
  const thanks = i.content.sections.find((s) => s.type === 'thankyou') as SectionOf<'thankyou'> | undefined;
  const thanksOn = thanks?.enabled ? thanks : undefined;
  const p = i.product;
  const rule = p ? PHONE_RULES[p.country] : undefined;
  const cfg = i.mode === 'public' ? {
    id: i.page.id, slug: i.page.slug, v: i.variant,
    p: p ? { id: p.id, name: p.name, base: p.basePrice } : null,
    cur: p?.currency ?? 'USD', lab: CURRENCY_AR[p?.currency ?? ''] ?? p?.currency ?? '', min: p?.minorUnit ?? 2,
    o: (p?.offers ?? []).map((x) => ({ id: x.id, n: x.name, pr: x.price, d: x.deliveryIncluded, q: piecesOf(x) })),
    ph: rule ? { d: rule.dial, r: rule.national, f: !!rule.acceptsForeign, e: phoneError(p!.country) } : { e: phoneError('') },
    px: i.pixels,
    wa: { on: !!form?.whatsappAfter, l: form?.whatsappLabel ?? '', m: stripEmoji(form?.whatsappMessage ?? ''), n: i.brand.whatsapp },
    ms: { on: !!form?.messengerAfter, l: form?.messengerLabel ?? '', m: stripEmoji(form?.messengerMessage ?? ''), p: i.brand.messenger ?? '' },
    ty: { t: thanksOn?.title ?? 'تم تسجيل طلبك بنجاح', m: thanksOn?.message ?? 'سنتواصل معك قريبًا لتأكيد الطلب.' },
    up: { t: thanks?.upsellTitle ?? 'لحظة! عرض خاص قبل ما نجهّز طلبك', x: thanks?.upsellText ?? '', i: thanks?.upsellImage || p?.images?.[0] || '', y: thanks?.upsellYes ?? (p?.country === 'EG' ? 'أيوه، عايز العرض' : 'أيوه، بدي العرض'), n: thanks?.upsellNo ?? 'لا شكرًا',
      // The line under the bigger offer, in the country's own words.
      r: p?.country === 'JO' ? 'بدل طلبك، مش فوقه' : p?.country === 'EG' ? 'بدل طلبك، مش زيادة عليه' : 'بدل طلبك الحالي، مو فوقه' },
    cc: !!i.brand.consentRequired,
    ad: i.attrDays ?? 7,
    st: i.page.kind === 'store',
    ...(i.preChat && i.page.kind !== 'store' ? { pc: true } : {}),
    // «📞 اتصل الآن» beside «عندك سؤال؟»: Sarah's voice call (RADD) is on, so the visitor can talk before and after ordering.
    ...(i.preChat && i.callNow && i.page.kind !== 'store' ? { cl: true } : {}),
    // «فتح الكيبورد عند الضغط على اطلب»: 1/0 on a landing page (the visit and the order are counted under it); absent on a store page.
    ...(i.page.kind !== 'store' ? { af: form?.autoFocus === true ? 1 : 0 } : {}),
    // The form while the customer types: how it moves, and whether the bar and the chat bubble step aside. Absent on a
    // store page (no form) and on a page cached before it existed — the island then does what it always did.
    ...(i.page.kind !== 'store' && form ? { kb: { m: form.motion, h: form.typingHide ? 1 : 0 } } : {}),
  } : null;
  // Sizes and colours: the island redraws one picker per piece. Left out entirely for a product without them, and for a
  // form that hides them (the team asks on the call).
  const vr = form?.variantPicker === 'hidden' ? null : variantsOf(p);
  if (cfg && vr && p) Object.assign(cfg, { vr, vq: Object.fromEntries(p.offers.map((x) => [x.id, piecesOf(x)])) });
  const faces = fontFaces(fontsUsed(i.content.theme, f.html));
  const code = i.mode === 'public' ? i.customCode : undefined;
  const t = i.content.theme;
  const finish = ` data-btn="${t.buttonStyle}" data-shadow="${t.shadow}" data-pattern="${t.pattern}"${t.animate ? ' data-anim' : ''}${t.pulse ? ' data-pulse' : ''}`;
  const firstImg = seo.image || p?.images?.[0] || '';
  // The sticky card's picture first (finishPublic swaps each for its /m/ copy, as a full address).
  const pic = stickyImage(i.content.sections, p);
  const ldImages = pic ? [pic, ...(p?.images ?? []).filter((x) => x !== pic)] : p?.images ?? [];
  const ld = p ? jsonForScript({
    '@context': 'https://schema.org', '@type': 'Product', name: p.name, description: p.description || undefined, image: ldImages.length ? ldImages : undefined,
    offers: { '@type': 'Offer', price: p.offers.find((o) => o.isDefault)?.price ?? p.basePrice, priceCurrency: p.currency, availability: 'https://schema.org/InStock' },
  }) : '';
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${e(title)}</title>${seo.description ? `<meta name="description" content="${e(seo.description)}">` : ''}${seo.noindex || i.mode === 'preview' ? '<meta name="robots" content="noindex">' : ''}
<link rel="canonical" href="${e(i.canonical)}"><meta property="og:type" content="product"><meta property="og:title" content="${e(title)}">${seo.description ? `<meta property="og:description" content="${e(seo.description)}">` : ''}${firstImg ? `<meta property="og:image" content="${e(firstImg)}">` : ''}
<meta name="theme-color" content="${e(i.content.theme.accent)}">${faces.preload.map((h) => `<link rel="preload" as="font" type="font/woff2" crossorigin href="${h}">`).join('')}
<style id="lp-vars">:root{${f.vars}}</style><style id="lp-css">${f.css}</style>${ld && i.mode === 'public' ? `<script type="application/ld+json">${ld}</script>` : ''}${code?.head ?? ''}</head>
<body data-t="${i.content.theme.treatment}"${finish}><div id="lp-root">${f.html}</div>${cfg ? `<script type="application/json" id="lp-cfg">${jsonForScript(cfg)}</script><script src="${i.islandSrc}" defer></script>` : ''}${i.previewSrc ? `<script src="${i.previewSrc}" defer></script>` : ''}${code?.foot ?? ''}</body></html>`;
}

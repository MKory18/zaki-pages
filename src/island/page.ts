// The only JavaScript a shopper downloads. Displays numbers the server returns; computes none.
import { createCustom, createEngine, metaLoaded, type Params, type Px } from './tracking.ts';
import { fired as fxFired, newFunnelId, shouldFire, type FunnelData, type FunnelEvent, type FunnelState } from '../shared/funnel.ts';
import { dropChat, mountAsk, mountCallNow, mountChat, rememberChat, storedChat, type ChatHandle } from './chat.ts';
import { mountLooks, mountRails } from './rail.ts';
import { attrCookie, captureAttribution, DEFAULT_ATTR_DAYS, readAttrCookie } from '../shared/attribution.ts';
import { canPick, choiceOf, choosePieceMessage, piecesHtml, piecesOf, pieceNote, resizePieces, settle, unitOf, type PieceChoice } from '../shared/variants.ts';
import type { OmsVariants } from '../shared/oms-types.ts';

interface Cfg {
  id: string; slug: string; v: string;
  p: { id: string; name: string; base: number } | null;
  cur: string; lab: string; min: number;
  o: { id: string; n: string; pr: number; d: boolean; q?: number }[];
  ph: { d?: string; r?: string; f?: boolean; e: string };
  px: Px[];
  wa: { on: boolean; l: string; m: string; n: string };
  ms: { on: boolean; l: string; m: string; p: string };
  /** r: the line under the bigger offer, in the country's words (absent on a page cached before it existed). */
  up: { t: string; x: string; i: string; y: string; n: string; r?: string };
  ty: { t: string; m: string };
  cc: boolean;
  st?: boolean;
  /** «عندك سؤال؟»: the assistant is offered on this landing page before the order. */
  pc?: boolean;
  /** «📞 اتصل الآن»: the assistant's voice call is on, beside «عندك سؤال؟». */
  cl?: boolean;
  /** ATTRIBUTION_COOKIE_DAYS. */
  ad?: number;
  /** Sizes and colours (§1), and each offer's total pieces; absent for a product without them. */
  vr?: OmsVariants;
  vq?: Record<string, number>;
  /** «فتح الكيبورد عند الضغط على اطلب»: 1 on, 0 off; absent on a store page. Sent with the visit and the order. */
  af?: 0 | 1;
  /** The form while typing: m = how it moves when a box is tapped, h = 1 the bar and the chat bubble step aside. Absent = as before. */
  kb?: { m: 'up' | 'button' | 'none' | 'center'; h: 0 | 1 };
}

const $ = <T extends HTMLElement = HTMLElement>(s: string, r: ParentNode = document) => r.querySelector<T>(s);
const $$ = <T extends HTMLElement = HTMLElement>(s: string, r: ParentNode = document) => Array.from(r.querySelectorAll<T>(s));
document.documentElement.classList.add('js');
const cfgEl = $('#lp-cfg');
const c: Cfg = JSON.parse(cfgEl!.textContent!);
const money = (v: number, cur = c.cur, lab = c.lab) => `${Number(v).toLocaleString('en-US', { maximumFractionDigits: c.min })} ${cur === c.cur ? lab : cur}`;
const smooth = (): ScrollBehavior => (matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth');
const ss = { get(k: string) { try { return sessionStorage.getItem(k); } catch { return null; } }, set(k: string, v: string) { try { sessionStorage.setItem(k, v); } catch { /* private mode */ } } };

// ── consent gate ──
function consentOk(): boolean {
  if (!c.cc) return true;
  try { return localStorage.getItem('lp_consent') === '1'; } catch { return false; }
}
const track = createEngine(c.px, consentOk);
const custom = createCustom(c.px, consentOk);

// ── attribution: the ad this visit came from (src/shared/attribution.ts has the rules) ──
// Kept in a first-party cookie (zp_attr, c.ad days, this host only) so a visitor who comes back later still
// orders with the ad they first clicked; a newer tagged click replaces it. The cookie waits for consent where
// the workspace asks for it; until then the visit keeps it in sessionStorage, as before.
const ssAttr = (() => { try { return JSON.parse(ss.get('lp_attr') || '{}') as Record<string, string>; } catch { return {}; } })();
const cookieAttr = readAttrCookie(document.cookie);
const captured = captureAttribution(location.search, Object.keys(cookieAttr).length ? cookieAttr : ssAttr, { url: location.href, referrer: document.referrer, now: Date.now() });
const attr = captured.attr;
ss.set('lp_attr', JSON.stringify(attr));
// Written once per click: a later untagged visit leaves the cookie (and its expiry) as it is.
let attrKept = !captured.fresh && Object.keys(cookieAttr).length > 0;
function keepAttr() {
  if (attrKept || !consentOk()) return;
  const line = attrCookie(attr, c.ad ?? DEFAULT_ATTR_DAYS, location.protocol === 'https:');
  if (line) { try { document.cookie = line; } catch { /* cookies off */ } }
  attrKept = true;
}
keepAttr();
const cookie = (n: string) => document.cookie.split('; ').find((x) => x.startsWith(n + '='))?.split('=')[1];
/** What goes with an order, a chat or a cart: the stored tags plus the ad platforms' own cookies right now. */
const attrOut = () => ({ ...attr, ...Object.fromEntries(([['fbp', '_fbp'], ['fbc', '_fbc'], ['ttp', '_ttp'], ['scid', '_scid'], ['ga', '_ga']] as const).flatMap(([k, n]) => (cookie(n) ? [[k, cookie(n)!]] : []))) });

// ── beacons ──
// First visit to this page today on this device: counted once as a visitor, every load as a visit.
const seenKey = `lp_seen_${c.id}`, now = new Date(), dayKey = now.toISOString().slice(0, 10);
let isNew = 0;
try { if (localStorage.getItem(seenKey) !== dayKey) { localStorage.setItem(seenKey, dayKey); isNew = 1; } } catch { isNew = 1; }
function beacon(t: string, extra: Record<string, unknown> = {}) {
  const body = JSON.stringify({ p: c.id, v: c.v, t, u: attr.utm_source || '', w: now.getDay(), h: now.getHours(), n: t === 'view' ? isNew : 0, ...(c.af === 0 || c.af === 1 ? { f: c.af } : {}), ...extra });
  if (!navigator.sendBeacon?.('/lp-api/e', body)) fetch('/lp-api/e', { method: 'POST', body, keepalive: true }).catch(() => {});
}
beacon('view');
track('PageView');

/**
 * The order's Purchase in the browser, and a beacon saying which pixels fired it (and on which Meta's library
 * never loaded, which an ad blocker does), so «البكسل» can set the browser's count beside the server's.
 */
function purchase(a: Params) {
  const sent = track('Purchase', a);
  if (!a.eventId || !sent.length) return;
  const meta = sent.filter((p) => p.platform === 'META').map((p) => p.pixelId);
  const t0 = Date.now();
  const report = () => {
    const blocked = meta.length && !metaLoaded() ? meta : [];
    beacon('px', { e: a.eventId, x: sent.map((p) => p.pixelId).filter((id) => !blocked.includes(id)), k: blocked });
  };
  if (!meta.length || metaLoaded()) return report();
  const iv = window.setInterval(() => { if (metaLoaded() || Date.now() - t0 > 4000) { clearInterval(iv); report(); } }, 250);
}

// ── the order-form funnel: Meta custom events, browser and server with one event id (src/shared/funnel.ts) ──
const fxKey = `lp_fx_${c.id}`;
let fxState: FunnelState = (() => { try { return JSON.parse(ss.get(fxKey) || '{}') as FunnelState; } catch { return {}; } })();
const hasMeta = c.px.some((p) => p.platform === 'META');
/** Fires one meaning once per session (OfferSelected: once per offer change). Returns the event id, or '' when it did not fire. */
function fx(name: FunnelEvent, data: FunnelData, key = '', viaServer = true): string {
  if (!hasMeta || !consentOk() || !shouldFire(fxState, name, key)) return '';
  const id = newFunnelId();
  fxState = fxFired(fxState, name, key);
  ss.set(fxKey, JSON.stringify(fxState));
  custom(name, data as Record<string, unknown>, id);
  if (viaServer) {
    const a = attrOut();
    fetch(`/lp-api/fx/${c.slug}`, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'omit', keepalive: true, body: JSON.stringify({ e: name, id, d: data, attr: { fbp: a.fbp, fbc: a.fbc } }) }).catch(() => {});
  }
  return id;
}
if (c.p) track('ViewContent', { ids: [c.p.id], name: c.p.name, value: c.p.base, currency: c.cur });

// ── smooth jump to the form ──
// Every order button lands on #lp-form-anchor, right above «اختر الكمية». With «فتح الكيبورد» on (c.af), the name box
// takes the cursor too — inside the press itself, the only moment iOS Safari opens a keyboard for a script — and the
// keyboard-aware scroll below brings it above the keyboard. Off: the scroll alone, nothing focused, no keyboard.
function goForm() {
  const f = $('#lp-form');
  if (!f) return;
  const anchor = $('#lp-form-anchor') ?? f;
  anchor.scrollIntoView({ behavior: smooth(), block: 'start' });
  if (c.af === 1) $<HTMLInputElement>('[data-first]', f)?.focus({ preventScroll: true });
  // Light the card up once it has arrived, so the eye lands on it.
  const card = f.closest('.card') ?? f;
  card.removeAttribute('data-hl');
  setTimeout(() => card.setAttribute('data-hl', ''), 450);
  setTimeout(() => card.removeAttribute('data-hl'), 2000);
}
document.addEventListener('click', (ev) => {
  const t = ev.target as HTMLElement;
  const off = t.closest<HTMLElement>('[data-offer]');
  // A store product page has no form: ordering happens in the assistant's chat.
  if (c.st && (off || t.closest('[data-go]'))) { ev.preventDefault(); if (off) setOffer(off.dataset.offer!); atc(); void startIntake(off?.dataset.offer ?? ''); return; }
  if (off) { ev.preventDefault(); setOffer(off.dataset.offer!); atc(); goForm(); return; }
  if (t.closest('[data-go]')) { ev.preventDefault(); atc(); goForm(); }
});

let intakeBusy = false;
/** An order placed in the chat counts as a sale on the ad platforms, with the same event id the server sends. */
function onPlaced(d: { orderNumber?: string; total?: number; currency?: string; eventId?: string }) {
  if (d.orderNumber && d.total != null) purchase({ ids: c.p ? [c.p.id] : undefined, name: c.p?.name, value: d.total, currency: d.currency, orderId: d.orderNumber, eventId: d.eventId });
}
async function startIntake(offerId: string, ask = false, call = false) {
  // The same visitor comes back to the same conversation; a new one only for a new visit.
  const earlier = storedChat(c.id);
  if (earlier) { mountChat(earlier, money, true, onPlaced, call); askBtn?.remove(); return; }
  if (intakeBusy) return;
  intakeBusy = true;
  try {
    const r = await fetch(`/lp-api/store-chat/${c.slug}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'omit',
      body: JSON.stringify({ offerId, attr: attrOut(), variant: c.v, ...(call ? { call: true } : {}) }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.id) { storeNote(j.error || 'تعذر فتح المحادثة، جرّب كمان مرة'); return; }
    // A question is not a checkout: only «اطلب الآن» on a store page counts as one.
    if (!ask) ic();
    rememberChat(c.id, j);
    askBtn?.remove(); askBtn = null;
    mountChat(j, money, true, onPlaced, call);
  } catch { storeNote('تعذر الاتصال، تحقق من الإنترنت وجرّب كمان مرة'); } finally { intakeBusy = false; }
}
let askBtn: HTMLButtonElement | null = null;
function storeNote(msg: string) {
  const n = document.createElement('div');
  n.setAttribute('role', 'alert');
  n.style.cssText = 'position:fixed;inset-inline:16px;inset-block-end:90px;z-index:80;background:#111b21;color:#fff;border-radius:12px;padding:12px 14px;text-align:center;font-weight:700';
  n.textContent = msg;
  document.body.appendChild(n);
  setTimeout(() => n.remove(), 4000);
}

// ── offers ──
const form = $<HTMLFormElement>('#lp-form');
let offer = c.o.length ? ($<HTMLInputElement>('input[name=offer]:checked')?.value ?? $<HTMLSelectElement>('select[name=offer]')?.value ?? c.o[0].id) : '';
const curOffer = () => c.o.find((o) => o.id === offer) ?? null;
function setOffer(id: string) {
  if (!c.o.some((o) => o.id === id)) return;
  offer = id;
  const r = $<HTMLInputElement>(`input[name=offer][value="${CSS.escape(id)}"]`); if (r) r.checked = true;
  const s = $<HTMLSelectElement>('select[name=offer]'); if (s) s.value = id;
  $$('.ofc').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.offer === id)));
  $$('.ostrip a').forEach((a) => (a.dataset.offer === id ? a.setAttribute('data-on', '') : a.removeAttribute('data-on')));
  const o = curOffer();
  if (o) {
    const hp = $('[data-hp] b'); if (hp) hp.textContent = money(o.pr);
    const sp = $('#lp-sp'); if (sp) sp.textContent = money(o.pr);
  }
  drawUnits();
  // The button shows the new offer's price at once; the OMS quote (with delivery) replaces it when it answers.
  lastCod = null; syncSubmit();
  void quote();
  if (o) fx('OfferSelected', { offer_id: o.id, offer_name: o.n, ...(o.q ? { qty: o.q } : {}), value: o.pr, currency: c.cur }, o.id);
}

// ── sizes and colours: one choice per piece of the chosen offer (src/shared/variants.ts) ──
const vr = c.vr ?? null;
const unitsBox = $('#lp-units');
const countOf = (id: string) => c.vq?.[id] ?? 1;
/** Each piece's choice as the radios hold it (a restored form keeps what the visitor picked). */
function readPieces(root: ParentNode, n: number, ns = ''): PieceChoice[] {
  return Array.from({ length: n }, (_, i) => settle(vr!, vr!.options.map((_, k) => $<HTMLInputElement>(`input[name="${ns}u${i}-${k}"]:checked`, root)?.value ?? null)));
}
let pieces: PieceChoice[] = vr && unitsBox ? readPieces(unitsBox, countOf(offer)) : [];
let drawn = vr ? String(countOf(offer)) : '';
/** The variant ids, paid pieces first; null while any piece is unfinished. */
function unitIds(list = pieces): string[] | null {
  if (!vr) return null;
  const ids = list.map((p) => unitOf(vr, p)?.id ?? '');
  return ids.every(Boolean) ? ids : null;
}
/** Redrawn only when the offer's pieces change; earlier pieces keep their choice. */
function drawUnits() {
  if (!vr || !unitsBox) return;
  const count = countOf(offer), key = String(count);
  if (key === drawn) return;
  drawn = key;
  pieces = resizePieces(vr, pieces, count);
  unitsBox.innerHTML = `${piecesHtml(vr, count, pieces, (x) => money(x))}<div class="err" id="e-units"></div>`;
}
/** Updates the radios in place, so the keyboard focus stays where it is. */
function paintUnits(root: ParentNode, list: PieceChoice[], ns = '') {
  if (!vr) return;
  list.forEach((choice, i) => {
    const box = $(`[data-f="${ns}units.${i}"]`, root); if (!box) return;
    vr.options.forEach((o, k) => {
      $$<HTMLInputElement>(`input[name="${ns}u${i}-${k}"]`, box).forEach((r) => { r.checked = choice[k] === r.value; r.disabled = !canPick(vr, choice, k, r.value); });
      const pk = $$('.upk', box)[k], lab = o.values.find((x) => x.id === choice[k])?.label;
      if (pk) pk.textContent = lab ? `: ${lab}` : '';
    });
    const n = $('.un-n', box); if (n) n.textContent = pieceNote(unitOf(vr, choice), (x) => money(x));
  });
}
/** A radio of a picker changed: true when it was one. */
function pickUnit(t: HTMLInputElement, list: PieceChoice[], ns = ''): boolean {
  const m = vr && new RegExp(`^${ns}u(\\d+)-(\\d+)$`).exec(t.name);
  if (!m || !vr) return false;
  const i = Number(m[1]), k = Number(m[2]);
  if (!list[i]) return true;
  list[i][k] = t.value;
  list[i] = settle(vr, list[i]);
  return true;
}
/** «اطلب هذا اللون»: the colour goes on every piece still without one, where it fits. False when no option has it. */
function pickColour(name: string): boolean {
  const want = name.trim().toLowerCase();
  let hit = false;
  vr?.options.forEach((o, k) => {
    const val = o.values.find((x) => x.label.trim().toLowerCase() === want);
    if (!val) return;
    hit = true;
    pieces = pieces.map((p) => { if (p[k] != null) return p; const t = p.slice(); t[k] = val.id; return canPick(vr, t, k, val.id) ? settle(vr, t) : p; });
  });
  if (hit && unitsBox) { paintUnits(unitsBox, pieces); void quote(); }
  return hit;
}

// ── server-computed quote: the total the customer will actually pay ──
let qseq = 0, lastCod: number | null = null;
async function quote() {
  if (!form) return;
  // A text box, or the governorate taps: a RadioNodeList, whose value is the checked one ('' when none).
  const city = (form.elements.namedItem('city') as { value: string } | null)?.value ?? '';
  const totalEl = $('#lp-total'), delEl = $('#lp-del');
  const o = curOffer();
  if (!city) {
    lastCod = null;
    if (o && totalEl) totalEl.textContent = money(o.pr);
    if (delEl) delEl.textContent = o?.d ? 'السعر شامل التوصيل' : form.hasAttribute('data-addr-only') ? 'تُضاف أجرة التوصيل عند تأكيد الطلب' : 'تظهر أجرة التوصيل بعد اختيار المدينة';
    return syncSubmit();
  }
  const my = ++qseq;
  try {
    // Once every piece has its size and colour, the OMS prices those choices too (§3).
    const ids = unitIds();
    const r = await fetch(`/lp-api/quote/${c.slug}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ids ? { offerId: offer, city, units: ids } : { offerId: offer, city }) });
    if (my !== qseq) return;
    if (!r.ok) {
      // A choice that sold out meanwhile: the OMS names the piece.
      if (r.status === 400 && ids) Object.entries(((await r.json().catch(() => ({}))).fieldErrors ?? {}) as Record<string, string>).forEach(([k, m]) => { if (k.startsWith('units')) setErr(k, m); });
      return;
    }
    const q = await r.json();
    lastCod = q.cod;
    if (totalEl) totalEl.textContent = money(q.cod);
    if (delEl) delEl.textContent = q.deliveryIncluded ? 'التوصيل مجاني ضمن هذا السعر'
      : !q.feeKnown ? 'تُضاف أجرة التوصيل عند تأكيد الطلب'
      : q.deliveryFee === 0 ? 'التوصيل مجاني ضمن هذا السعر'
      : q.feeExact ? `يشمل أجرة التوصيل ${money(q.deliveryFee)}` : `يشمل أجرة توصيل بحد أقصى ${money(q.deliveryFee)}`;
    syncSubmit();
  } catch { /* the order itself is still re-priced by the OMS */ }
}
function syncSubmit() {
  const b = $('#lp-sub'); if (!b || b.hasAttribute('disabled')) return;
  const v = lastCod ?? curOffer()?.pr;
  b.textContent = `${form!.dataset.submit}${v ? ` — ${money(v)}` : ''}`;
}

// ── sticky bar ──
const sticky = $('#lp-sticky');
if (sticky && form && 'IntersectionObserver' in window) {
  // Hidden while its twin is on screen: the hero's own button at the top, the form further down.
  const seen = new Set<Element>();
  const heroBuy = $('.hero .buy') ?? $('.rail .rl-cta');
  const update = () => (seen.size ? sticky.setAttribute('data-away', '') : sticky.removeAttribute('data-away'));
  const io = new IntersectionObserver((list) => { for (const x of list) x.isIntersecting ? seen.add(x.target) : seen.delete(x.target); update(); }, { threshold: 0.01 });
  io.observe(form);
  if (heroBuy) { sticky.setAttribute('data-away', ''); io.observe(heroBuy); }
}
// Its picture, when it does not load, is taken away: never a broken-image icon beside «اطلب».
const stImg = $<HTMLImageElement>('#lp-sticky .sti');
if (stImg) {
  const drop = () => (stImg.closest('picture') ?? stImg).remove();
  if (stImg.complete && stImg.currentSrc && !stImg.naturalWidth) drop(); else stImg.addEventListener('error', drop, { once: true });
}

// ── order form ──
// AddToCart: the visitor chose something. InitiateCheckout: the visitor started typing.
const intent = () => { const o = curOffer(); return { ids: c.p ? [c.p.id] : undefined, name: c.p?.name, value: o?.pr ?? c.p?.base, currency: c.cur }; };
let atcSent = false;
function atc() { if (atcSent) return; atcSent = true; track('AddToCart', intent()); }
let icSent = false;
function ic() { if (icSent) return; icSent = true; beacon('ic'); track('InitiateCheckout', intent()); }
const started = Date.now();
const setErr = (f: string, msg: string) => {
  const w = $(`[data-f="${f}"]`), e = document.getElementById(`e-${f}`);
  if (e) e.textContent = msg;
  if (w) msg ? w.setAttribute('data-bad', '') : w.removeAttribute('data-bad');
};
const digits = (s: string) => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));
function phoneOk(raw: string): boolean {
  const latin = digits(raw).trim();
  if (!/^[+0-9()\s-]+$/.test(latin)) return false;
  let d = latin.replace(/\D/g, '');
  if (!c.ph.r) return d.length >= 7 && d.length <= 15;
  const all = d;
  if (latin.startsWith('+') || latin.startsWith('00')) d = d.replace(/^00/, '');
  if (d.startsWith(c.ph.d!) && d.length - c.ph.d!.length > 6) d = d.slice(c.ph.d!.length);
  d = d.replace(/^0/, '');
  if (new RegExp(c.ph.r).test(d)) return true;
  if (c.ph.f) { const f = all.replace(/^00/, '').replace(/^0+/, ''); return f.length >= 10 && f.length <= 15 && !f.startsWith(c.ph.d!) && !(f.startsWith('9') && f.length <= 10); }
  return false;
}

function idemKey(): string {
  let k = ss.get(`lp_idem_${c.id}`);
  if (!k) { k = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`; ss.set(`lp_idem_${c.id}`, k); }
  return k;
}

// ── abandoned orders: kept as soon as the phone is valid, removed when the order arrives ──
let leadSent = '', leadTimer = 0;
function saveLead() {
  if (!form || !consentOk()) return;
  const val = (n: string) => ((form.elements.namedItem(n) as HTMLInputElement | null)?.value ?? '').trim();
  const phone = val('phone');
  if (!phoneOk(phone) || val('website')) return;
  const body = { key: idemKey(), name: val('full_name'), phone, city: val('city'), attr: attrOut() };
  const sig = JSON.stringify(body);
  if (sig === leadSent) return;
  leadSent = sig;
  // The first save of the session is the AbandonedCart: the browser fires it, the server sends its copy with the cart.
  const o = curOffer();
  const fxId = fx('AbandonedCart', { value: o?.pr ?? c.p?.base, currency: c.cur, ...(o ? { offer_id: o.id } : {}) }, '', false);
  fetch(`/lp-api/lead/${c.slug}`, { method: 'POST', headers: { 'content-type': 'application/json' }, keepalive: true, body: JSON.stringify({ ...body, offerId: offer || undefined, ...(fxId ? { fx: fxId } : {}) }) }).catch(() => { leadSent = ''; });
}
const LEAD_FIELDS = new Set(['full_name', 'phone', 'city']);

// ── the form while the customer types (the form's «حركة النموذج» and «إخفاء الشريط والفقاعة», c.kb) ──
// Waits for the keyboard (the visual viewport shrinking) where the browser reports it, else 300ms, then moves once.
// A newer focus cancels the wait of the one before; nothing loops, and every listener and timer is removed.
//   center — the box in the middle of what the keyboard leaves: every page saved before the choice (and a page cached
//            before c.kb existed), on a desk too, exactly as it always was;
//   up     — the box (with its label) at the top of what is left, and «تأكيد الطلب» docked above the keyboard while
//            the real one is out of sight;
//   button — down until «تأكيد الطلب» sits above the keyboard, never so far that the box leaves the screen; docked if
//            it still cannot be seen;
//   none   — nothing: the phone does what it does.
// The new choices act only on a touch screen: a desk never jumps.
const TYPED = /^(text|tel|email|number|search|url)$/;
const kb = c.kb ?? { m: 'center' as const, h: 0 as const };
// A phone says one or the other (Android emulators and some stylus phones report a fine pointer or a hover); a desk
// with a mouse says neither.
const touch = matchMedia('(hover:none), (pointer:coarse)').matches;
const vv = window.visualViewport;
const seenTop = () => (vv ? vv.offsetTop : 0);
const seenBottom = () => (vv ? vv.offsetTop + vv.height : innerHeight);
const realSub = () => $<HTMLButtonElement>('#lp-sub');
let kbCancel: (() => void) | null = null;
function afterKeyboard(el: HTMLElement, act: () => void) {
  kbCancel?.();
  if (kb.m === 'center') {
    // As it always was: once, on the first resize or after 300ms.
    let timer = 0;
    const done = () => { kbCancel = null; clearTimeout(timer); vv?.removeEventListener('resize', fire); };
    const fire = () => { done(); if (document.activeElement === el) act(); };
    vv?.addEventListener('resize', fire);
    timer = window.setTimeout(fire, 300);
    kbCancel = done;
    return;
  }
  // A keyboard opens in steps (and the number pad is shorter than the letters), and once it is open the browser
  // scrolls the box back to the middle on its own: act once things settle, and again after every later step or
  // scroll for two seconds. The customer's own finger on the screen ends it at once.
  let settle = 0;
  const go = () => { if (document.activeElement === el) act(); };
  const again = () => { clearTimeout(first); clearTimeout(settle); settle = window.setTimeout(go, 120); };
  const stop = () => kbCancel?.();
  const first = window.setTimeout(go, 450);
  const end = window.setTimeout(stop, 2000);
  vv?.addEventListener('resize', again);
  addEventListener('scroll', again, { passive: true });
  addEventListener('touchstart', stop, { passive: true });
  kbCancel = () => {
    kbCancel = null; clearTimeout(settle); clearTimeout(first); clearTimeout(end);
    vv?.removeEventListener('resize', again); removeEventListener('scroll', again); removeEventListener('touchstart', stop);
  };
}
function typedBox(t: EventTarget | null): HTMLElement | null {
  if (t instanceof HTMLTextAreaElement) return t;
  return t instanceof HTMLInputElement && TYPED.test(t.type) && t.name !== 'website' ? t : null;
}
const inSight = (r: DOMRect) => r.top >= seenTop() + 2 && r.bottom <= seenBottom() - 2;
function move(el: HTMLElement) {
  if (kb.m === 'center') return el.scrollIntoView({ behavior: smooth(), block: 'center' });
  const box = el.closest<HTMLElement>('.fld') ?? el;
  const fromTop = box.getBoundingClientRect().top - seenTop() - 10;
  // At once: a smooth glide is cut short by the browser's own scroll while the keyboard is still opening.
  if (kb.m === 'up') { if (Math.abs(fromTop) > 2) window.scrollBy({ top: fromTop, behavior: 'instant' }); }
  else if (kb.m === 'button') {
    const sub = realSub();
    if (!sub || (inSight(sub.getBoundingClientRect()) && inSight(box.getBoundingClientRect()))) return;
    const down = sub.getBoundingClientRect().bottom - seenBottom() + 12;
    const by = Math.min(down, fromTop);
    if (by > 2) window.scrollBy({ top: by, behavior: 'instant' });
  }
}

// «تأكيد الطلب» above the keyboard: a twin of the form's own button, shown only while a box is being typed in and the
// real one is out of sight. Pressing it keeps the box's focus until the press is done, then submits the real form.
let dock: HTMLButtonElement | null = null;
let typing = false;
function placeDock() {
  if (!dock) return;
  const sub = realSub();
  const show = typing && !!sub && !sub.disabled && !inSight(sub.getBoundingClientRect());
  dock.hidden = !show;
  if (!show) return;
  dock.textContent = sub!.textContent;
  dock.style.transform = `translateY(${Math.round(seenBottom() - dock.offsetHeight - 8)}px)`;
}
let placing = 0;
const placeSoon = () => { if (!placing) placing = requestAnimationFrame(() => { placing = 0; placeDock(); }); };
if (form && touch && (kb.m === 'up' || kb.m === 'button')) {
  dock = document.createElement('button');
  dock.type = 'button'; dock.className = 'btn wide kbsub'; dock.hidden = true; dock.tabIndex = -1;
  dock.addEventListener('pointerdown', (ev) => ev.preventDefault());
  dock.addEventListener('mousedown', (ev) => ev.preventDefault());
  dock.addEventListener('click', () => { const sub = realSub(); (document.activeElement as HTMLElement | null)?.blur(); sub?.click(); });
  document.body.appendChild(dock);
  vv?.addEventListener('resize', placeSoon);
  vv?.addEventListener('scroll', placeSoon);
  addEventListener('scroll', placeSoon, { passive: true });
}
/** A box took the cursor, or the last one let it go: the bar and the bubble step aside (if chosen), the dock follows. */
function setTyping(on: boolean) {
  typing = on;
  if (kb.h === 1 && touch) on ? document.documentElement.setAttribute('data-typing', '') : document.documentElement.removeAttribute('data-typing');
  placeSoon();
}

if (form) {
  form.addEventListener('focusin', (ev) => {
    atc();
    const box = typedBox(ev.target);
    if (!box) return;
    setTyping(true);
    if (kb.m === 'center' || (touch && kb.m !== 'none')) afterKeyboard(box, () => { move(box); placeSoon(); });
  });
  // Moving from one box to the next is not leaving: the bar and the bubble come back once no box has the cursor.
  form.addEventListener('focusout', () => setTimeout(() => { if (!typedBox(document.activeElement) || !form.contains(document.activeElement)) setTyping(false); }, 120));
  form.addEventListener('change', (ev) => {
    const t = ev.target as HTMLInputElement;
    if (pickUnit(t, pieces)) {
      const i = t.name.slice(1).split('-')[0];
      setErr(`units.${i}`, ''); setErr('units', '');
      paintUnits(unitsBox!, pieces); atc(); void quote();
      return;
    }
    if (t.name === 'offer') { setOffer(t.value); atc(); }
    if (t.name === 'city') {
      setErr('city', ''); void quote();
      // A governorate tap or a pick from the list says which; typed text only says that one was given.
      if (t.type === 'radio' || t.tagName === 'SELECT') fx('GovernorateSelected', { governorate: t.value });
      else if (t.value.trim().length >= 2) fx('GovernorateSelected', {});
    }
    if (LEAD_FIELDS.has(t.name)) saveLead();
  });
  form.addEventListener('input', (ev) => {
    const t = ev.target as HTMLInputElement;
    if (!t.name || t.name === 'offer' || /^u\d+-\d+$/.test(t.name)) return;
    setErr(t.name, ''); ic();
    // FormStart: the first typing in the form, the moment InitiateCheckout marks (which stays as it is).
    fx('FormStart', { value: intent().value, currency: c.cur });
    if (LEAD_FIELDS.has(t.name)) { clearTimeout(leadTimer); leadTimer = window.setTimeout(saveLead, 1200); }
  });
  $('[data-more]', form)?.addEventListener('click', (ev) => {
    (ev.currentTarget as HTMLElement).remove();
    const n = $('[data-notes]', form)!; n.hidden = false; $('textarea', n)?.focus();
  });
  form.addEventListener('submit', submit);
  if (unitsBox) paintUnits(unitsBox, pieces);
  void quote();
  syncSubmit();
}

async function submit(ev: Event) {
  ev.preventDefault();
  const f = form!;
  const v = (n: string) => ((f.elements.namedItem(n) as HTMLInputElement | null)?.value ?? '').trim();
  const errs: Record<string, string> = {};
  // A size and a colour for every piece, before anything else: the pickers sit above the name.
  if (vr) pieces.forEach((p, i) => { if (!unitOf(vr, p)) errs[`units.${i}`] = choosePieceMessage(vr); });
  if (vr) { pieces.forEach((_, i) => setErr(`units.${i}`, errs[`units.${i}`] ?? '')); setErr('units', ''); }
  if (v('full_name').length < 2) errs.full_name = 'يرجى إدخال الاسم الكامل.';
  if (!phoneOk(v('phone'))) errs.phone = c.ph.e;
  if (!v('city') && !f.hasAttribute('data-addr-only')) errs.city = 'يرجى اختيار المدينة.';
  if (v('address').length < 5) errs.address = 'يرجى إدخال العنوان بشكل أوضح.';
  if (f.dataset.alt === 'required' && !v('alt_phone')) errs.alt_phone = 'اكتب رقم هاتف بديل';
  if (f.dataset.notesMode === 'required' && !v('notes')) errs.notes = 'اكتب ملاحظتك';
  ['full_name', 'phone', 'city', 'address', 'alt_phone', 'notes'].forEach((k) => setErr(k, errs[k] ?? ''));
  const gerr = $('#lp-gerr')!; gerr.hidden = true;
  const first = Object.keys(errs)[0];
  if (first) { $(`[data-f="${first}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }

  const btn = $<HTMLButtonElement>('#lp-sub')!;
  btn.disabled = true; btn.textContent = 'جارٍ تسجيل الطلب…';
  const fail = (m: string) => { gerr.textContent = m; gerr.hidden = false; btn.disabled = false; syncSubmit(); };
  try {
    const r = await fetch(`/lp-api/order/${c.slug}`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': idemKey() }, credentials: 'omit',
      body: JSON.stringify({
        full_name: v('full_name'), phone: v('phone'), alt_phone: v('alt_phone'), address: v('address'), city: v('city'), notes: v('notes'),
        offerId: offer, website: v('website'), ms: Date.now() - started, variant: c.v,
        attr: attrOut(),
        ...(vr ? { units: unitIds() ?? [] } : {}),
        // The «فتح الكيبورد» setting this visitor's page ran with: kept with the order in Pages, never sent to the OMS.
        ...(c.af === 0 || c.af === 1 ? { af: c.af } : {}),
        // A conversation from before the order goes on about it (the server checks it is this page's, and still open).
        ...(storedChat(c.id) ? { chat: storedChat(c.id) } : {}),
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (j.fieldErrors) Object.entries(j.fieldErrors as Record<string, string>).forEach(([k, m]) => setErr(k, m));
      return fail(j.error || 'تعذر إرسال الطلب، حاول مرة أخرى');
    }
    placed(j, v);
  } catch { fail('تعذر الاتصال، تحقق من الإنترنت وأعد المحاولة'); }
}

function escapeText(s: string) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

function placed(j: any, v: (n: string) => string) {
  try { sessionStorage.removeItem(`lp_idem_${c.id}`); } catch { /* */ }
  sticky?.remove();
  clearTimeout(leadTimer);
  if (j.held) {
    // Held orders never count as a sale, and the page says nothing about any earlier order.
    form!.innerHTML = '';
    const b = document.createElement('div'); b.className = 'rcpt';
    b.innerHTML = `<h3>${escapeText(c.ty.t)}</h3><p>${j.held === 'test' ? 'هذا طلب تجريبي ولم يُرسل لفريق التأكيد.' : 'طلبك وصلنا من قبل، وفريقنا رح يتواصل معك لتأكيده.'}</p>`;
    form!.appendChild(b); form!.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  if (j.orderNumber && j.total != null) purchase({ ids: c.p ? [c.p.id] : undefined, name: c.p?.name, value: j.total, currency: j.currency, orderId: j.orderNumber, eventId: j.eventId });
  const num = j.orderNumber as string | undefined;
  const digitsWa = c.wa.n.replace(/\D/g, '');
  const waBtn = c.wa.on && num && digitsWa.length >= 8
    ? `<a class="btn wide wa" target="_blank" rel="noopener" href="https://wa.me/${digitsWa}?text=${encodeURIComponent(c.wa.m.replace('{رقم_الطلب}', num))}">${escapeText(c.wa.l)}</a>` : '';
  const msBtn = c.ms.on && num && c.ms.p
    ? `<a class="btn wide ms" target="_blank" rel="noopener" href="https://m.me/${encodeURIComponent(c.ms.p)}?text=${encodeURIComponent(c.ms.m.replace('{رقم_الطلب}', num))}">${escapeText(c.ms.l)}</a>` : '';
  form!.innerHTML = '';
  form!.noValidate = true;
  const box = document.createElement('div');
  box.className = 'rcpt';
  const payable = j.cod ?? j.total;
  const feeNote = j.feeKnown === false ? ' + أجرة التوصيل' : j.feeExact === false ? ' كحد أقصى' : '';
  box.innerHTML = `<div class="okc"><svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg></div><h3>${escapeText(c.ty.t)}</h3>${num ? `<p>رقم الطلب: <span class="no">${escapeText(num)}</span></p>` : ''}${payable != null ? `<p id="lp-payl"><span id="lp-paylab">تدفعه عند الاستلام</span>: <b id="lp-paid">${escapeText(money(payable, j.currency))}</b><span id="lp-payn">${feeNote}</span></p>` : ''}<p>${escapeText(c.ty.m)}</p><div id="lp-up"></div>${msBtn}${waBtn}`;
  form!.appendChild(box);
  form!.scrollIntoView({ behavior: 'smooth', block: 'center' });
  void v;
  // The confirmation chat opens by itself, after the one-time offer if there is one.
  const chat = j.chat as (ChatHandle & { open?: boolean }) | undefined;
  if (chat) rememberChat(c.id, { id: chat.id, token: chat.token });
  // The conversation from before the order now carries it: its window is read again, with the order in it.
  if (chat) dropChat(chat.id);
  askBtn?.remove(); askBtn = null;
  const talk = () => { if (chat) mountChat(chat, money, chat.open !== false); };
  if (j.postOrderOffer && j.addonToken) upsell(j, talk); else talk();
}

// One full-screen offer, shown once after the order. The order is already placed whatever the answer is.
function upsell(j: any, then: () => void) {
  const o = j.postOrderOffer;
  const ends = Date.now() + j.postOrderWindowMinutes * 60000;
  const root = document.createElement('div');
  root.className = 'upp'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', c.up.t);
  // §5: the order has a size and colour per piece, so the new offer needs one for each of its pieces; the order's own come first.
  const up = vr && unitIds() ? resizePieces(vr, pieces.map((p) => p.slice()), piecesOf(o)) : null;
  const upErr = (k: string, m: string) => { const e = document.getElementById(`e-up${k}`); if (e) e.textContent = m; const w = $(`[data-f="up${k}"]`, root); if (w) m ? w.setAttribute('data-bad', '') : w.removeAttribute('data-bad'); };
  root.innerHTML = `<div class="upc">${c.up.i ? '<img alt="" decoding="async">' : ''}<h3>${escapeText(c.up.t)}</h3>${c.up.x ? `<p>${escapeText(c.up.x)}</p>` : ''}<div class="upo"><div><b>${escapeText(o.name)}</b><small>${escapeText(c.up.r ?? 'بدل طلبك الحالي، مو فوقه')}</small></div><span>${escapeText(money(o.price, j.currency))}</span></div>${up ? `<div class="un">${piecesHtml(vr!, piecesOf(o), up, (x) => money(x, j.currency), 'up')}</div>` : ''}<div class="gerr" role="alert" hidden></div><button type="button" class="btn wide" data-y>${escapeText(c.up.y)}</button><button type="button" class="more" data-n>${escapeText(c.up.n)}</button></div>`;
  const pic = $<HTMLImageElement>('img', root); if (pic) pic.src = c.up.i;
  const yes = $<HTMLButtonElement>('[data-y]', root)!, err = $('.gerr', root)!;
  const close = () => { root.remove(); document.documentElement.style.overflow = ''; removeEventListener('keydown', onKey); form!.scrollIntoView({ block: 'center' }); then(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
  const refuse = (m: string) => { err.textContent = m; err.hidden = false; yes.remove(); };
  $('[data-n]', root)!.addEventListener('click', close);
  addEventListener('keydown', onKey);
  if (up) root.addEventListener('change', (ev) => {
    const t = ev.target as HTMLInputElement;
    if (!pickUnit(t, up, 'up')) return;
    paintUnits(root, up, 'up'); upErr(`units.${t.name.slice(3).split('-')[0]}`, ''); err.hidden = true;
  });
  yes.onclick = async () => {
    if (Date.now() > ends) return refuse('انتهت مدة العرض.');
    const ids = up ? unitIds(up) : null;
    if (up) {
      up.forEach((p, i) => upErr(`units.${i}`, unitOf(vr!, p) ? '' : choosePieceMessage(vr!)));
      if (!ids) { $(`[data-bad]`, root)?.scrollIntoView({ block: 'center' }); return; }
    }
    yes.disabled = true;
    try {
      const r = await fetch(`/lp-api/upsell/${c.slug}/${encodeURIComponent(j.orderNumber)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ids ? { token: j.addonToken, offerId: o.id, units: ids } : { token: j.addonToken, offerId: o.id }) });
      const x = await r.json().catch(() => ({}));
      // A piece's choice ran out meanwhile: the OMS names it, and the visitor picks another.
      const unitErrs = Object.entries((x.fieldErrors ?? {}) as Record<string, string>).filter(([k]) => k.startsWith('units'));
      if (!r.ok && up && unitErrs.length) { unitErrs.forEach(([k, m]) => upErr(k, m)); err.textContent = x.error || ''; err.hidden = !x.error; yes.disabled = false; return; }
      if (!r.ok) return refuse(x.error || 'تعذر تبديل العرض');
      // Every figure is the OMS's own for the new offer; this page computes no money.
      $('#lp-paid')!.textContent = money(x.cod ?? x.total, j.currency);
      $('#lp-payn')!.textContent = x.cod == null || x.feeKnown === false ? ' + أجرة التوصيل' : x.feeExact === false ? ' كحد أقصى' : '';
      $('#lp-up')!.innerHTML = `<p><b>تم تبديل طلبك إلى ${escapeText(x.offer?.name ?? o.name)} ✓</b></p>`;
      close();
    } catch { yes.disabled = false; err.textContent = 'تعذر الاتصال، حاول مرة أخرى'; err.hidden = false; }
  };
  document.body.appendChild(root);
  document.documentElement.style.overflow = 'hidden';
  yes.focus();
}

// A conversation started on an earlier visit waits behind a small button.
const earlier = storedChat(c.id);
if (earlier) mountChat(earlier, money, false, onPlaced);
// «عندك سؤال؟ احكي معنا» on a landing page, from the first moment; the conversation starts only when pressed.
else if (c.pc && !c.st && form) askBtn = mountAsk(() => void startIntake(offer, true));
// «📞 اتصل الآن» beside it: straight into the voice call with the assistant — about the product before ordering, about
// the order after it (the conversation that carries it is the one remembered).
if (c.cl && !c.st && form) mountCallNow(() => void startIntake(offer, true, true));

// ── sections rise in as they reach the screen ──
if (document.body.hasAttribute('data-anim') && 'IntersectionObserver' in window && !matchMedia('(prefers-reduced-motion:reduce)').matches) {
  const io = new IntersectionObserver((list) => list.forEach((en) => { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } }), { rootMargin: '0px 0px -8% 0px' });
  $$('.s').forEach((s) => io.observe(s));
} else $$('.s').forEach((s) => s.classList.add('in'));

// ── small widgets ──
$$('[data-slider]').forEach((root) => {
  const track_ = $('.sl-t', root)!, dots = $$<HTMLButtonElement>('.sl-d button', root), n = track_.children.length;
  let i = 0, timer = 0, x0: number | null = null;
  const go = (to: number) => {
    i = (to + n) % n;
    track_.style.transform = `translateX(${i * 100}%)`; // rtl: positive moves toward the next image
    dots.forEach((d, k) => (k === i ? d.setAttribute('aria-current', 'true') : d.removeAttribute('aria-current')));
  };
  dots.forEach((d, k) => (d.onclick = () => go(k)));
  const secs = Number(root.dataset.auto);
  const calm = matchMedia('(prefers-reduced-motion:reduce)').matches;
  const stop = () => clearInterval(timer);
  const play = () => { stop(); if (secs && n > 1 && !calm) timer = window.setInterval(() => go(i + 1), secs * 1000); };
  root.addEventListener('pointerdown', (e) => { x0 = e.clientX; stop(); });
  addEventListener('pointerup', (e) => { if (x0 == null) return; const dx = e.clientX - x0; x0 = null; if (Math.abs(dx) >= 40) go(i + (dx > 0 ? 1 : -1)); play(); });
  play();
});

// The video site loads only now, on the visitor's press.
document.addEventListener('click', (ev) => {
  const b = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-video]');
  if (!b) return;
  const f = document.createElement('iframe');
  f.src = b.dataset.video!; f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen'; f.allowFullscreen = true; f.title = 'فيديو';
  b.replaceWith(f);
});
$$('[data-ba]').forEach((ba) => {
  const r = $<HTMLInputElement>('input', ba)!;
  // RTL: the range runs right to left, the cut runs from the start edge.
  const set = () => ba.style.setProperty('--p', `${r.value}%`);
  r.addEventListener('input', set); set();
});

$$('[data-quiz]').forEach((q) => {
  const res = $('.res', q);
  q.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button'); if (!b) return;
    $$('button', b.parentElement!).forEach((x) => x.setAttribute('aria-pressed', 'false'));
    b.setAttribute('aria-pressed', 'true');
    if (res && $$('[aria-pressed=true]', q).length === Number(q.dataset.n)) res.hidden = false;
  });
});

$$('[role=timer]').forEach((el) => {
  let end = Number(el.dataset.until);
  if (!end) {
    const key = `lp-cd:${location.pathname}:${el.dataset.key}:${el.dataset.min}`;
    let saved = 0; try { saved = Number(localStorage.getItem(key)); } catch { /* */ }
    if (saved && Date.now() < saved + 864e5) end = saved;
    else { end = Date.now() + Number(el.dataset.min) * 60000; try { localStorage.setItem(key, String(end)); } catch { /* */ } }
  }
  const p2 = (n: number) => String(n).padStart(2, '0');
  const tick = () => {
    const s = Math.max(0, Math.floor((end - Date.now()) / 1000));
    if (s === 0) { el.textContent = 'انتهى وقت العرض'; clearInterval(t); return; }
    const h = Math.floor(s / 3600);
    el.textContent = `${h ? p2(h) + ':' : ''}${p2(Math.floor(s / 60) % 60)}:${p2(s % 60)}`;
  };
  const t = setInterval(tick, 1000); tick();
});

// ── clothes rail and looks ──
// «اطلب هذا اللون»: the colour (and the studio close-up's size) ride in the order's notes, where the team and the
// confirming assistant both read them. A product with that option in the OMS takes it on the pieces' own picker instead.
const noteLine = (ta: HTMLTextAreaElement, key: string, value: string) => {
  const box = ta.closest<HTMLElement>('[data-notes]');
  if (box?.hidden) { box.hidden = false; $('[data-more]')?.remove(); }
  const line = `${key}: ${value}`, re = new RegExp(`^${key}: .*$`, 'm');
  ta.value = (re.test(ta.value) ? ta.value.replace(re, line) : ta.value ? `${line}\n${ta.value}` : line).slice(0, 500);
};
mountRails(({ colour, size }) => {
  const ta = $<HTMLTextAreaElement>('#f-notes');
  // The size line goes first so the colour line ends up on top, as before.
  if (size && !(vr && unitsBox && pickColour(size)) && ta) noteLine(ta, 'المقاس', size);
  if (colour && !(vr && unitsBox && pickColour(colour)) && ta) noteLine(ta, 'اللون', colour);
  atc();
  if (c.st) void startIntake(''); else goForm();
});
mountLooks();

// ── consent, only where the workspace requires it ──
if (c.cc && !consentOk()) {
  const bar = document.createElement('div');
  bar.style.cssText = 'position:fixed;inset-inline:12px;inset-block-start:12px;z-index:50;background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:10px 12px;display:flex;gap:10px;align-items:center;font-size:14px;box-shadow:0 10px 30px -12px #0005';
  bar.innerHTML = '<span style="flex:1">نستخدم ملفات تعريف لقياس الإعلانات.</span><button type="button" class="btn" style="min-height:38px;padding:4px 16px;font-size:14px">موافق</button>';
  $('button', bar)!.onclick = () => {
    try { localStorage.setItem('lp_consent', '1'); } catch { /* */ }
    bar.remove();
    keepAttr();
    track('PageView');
    if (c.p) track('ViewContent', { ids: [c.p.id], name: c.p.name, value: c.p.base, currency: c.cur });
  };
  document.body.appendChild(bar);
}

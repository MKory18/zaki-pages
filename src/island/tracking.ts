// Browser pixel engine. Closed event list; no PII ever reaches a pixel from here.
import { GOOGLE_EVENT as GOOG, SNAP_EVENT as SNAP, TIKTOK_EVENT as TT } from '../shared/pixel-events.ts';

export interface Px { platform: 'META' | 'TIKTOK' | 'SNAPCHAT' | 'GOOGLE'; pixelId: string; orderEvent: 'Purchase' | 'Lead'; sendViewContent: boolean; sendAddToCart: boolean; sendInitiateCheckout: boolean; purchaseOnServer: boolean }
export type Ev = 'PageView' | 'ViewContent' | 'AddToCart' | 'InitiateCheckout' | 'Purchase';
export interface Params { ids?: string[]; name?: string; value?: number; currency?: string; orderId?: string; eventId?: string }

declare global { interface Window { fbq?: any; _fbq?: any; ttq?: any; snaptr?: any; dataLayer?: any[]; gtag?: any; TiktokAnalyticsObject?: string } }

const loaded = new Set<string>();
/** Pixels already initialised, shared by the standard and the custom events (one `init` per pixel per page). */
const ready = new Set<string>();
function load(src: string) {
  if (loaded.has(src)) return;
  loaded.add(src);
  const s = document.createElement('script');
  s.async = true; s.src = src;
  document.head.appendChild(s);
}

function init(p: Px) {
  const w = window;
  if (p.platform === 'META') {
    if (!w.fbq) {
      const f: any = function (...a: any[]) { f.callMethod ? f.callMethod.apply(f, a) : f.queue.push(a); };
      f.push = f; f.loaded = true; f.version = '2.0'; f.queue = [];
      w.fbq = f; w._fbq = f;
      load('https://connect.facebook.net/en_US/fbevents.js');
    }
    w.fbq('init', p.pixelId);
  } else if (p.platform === 'TIKTOK') {
    if (!w.ttq) {
      const q: any = []; q.methods = ['page', 'track', 'identify', 'instances', 'debug', 'on', 'off', 'once', 'ready', 'alias', 'group', 'enableCookie', 'disableCookie'];
      q.setAndDefer = (t: any, m: string) => { t[m] = (...a: any[]) => { t.push([m, ...a]); }; };
      q.methods.forEach((m: string) => q.setAndDefer(q, m));
      q.instance = (id: string) => { const i = q._i[id] || []; q.methods.forEach((m: string) => q.setAndDefer(i, m)); return i; };
      q._i = {}; q._t = {};
      q.load = (id: string) => {
        q._i[id] = []; q._i[id]._u = 'https://analytics.tiktok.com/i18n/pixel/events.js'; q._t[id] = +new Date();
        load(`https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=${encodeURIComponent(id)}&lib=ttq`);
      };
      w.TiktokAnalyticsObject = 'ttq'; w.ttq = q;
    }
    w.ttq.load(p.pixelId);
  } else if (p.platform === 'SNAPCHAT') {
    if (!w.snaptr) {
      const s: any = function (...a: any[]) { s.handleRequest ? s.handleRequest.apply(s, a) : s.queue.push(a); };
      s.queue = []; w.snaptr = s;
      load('https://sc-static.net/scevent.min.js');
    }
    w.snaptr('init', p.pixelId);
  } else {
    if (!w.gtag) {
      w.dataLayer = w.dataLayer || [];
      w.gtag = function () { w.dataLayer!.push(arguments); };
      w.gtag('js', new Date());
      load(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(p.pixelId)}`);
    }
    w.gtag('config', p.pixelId.split('/')[0], { send_page_view: false });
  }
}

function send(p: Px, ev: string, a: Params) {
  const w = window;
  const value = a.value != null ? { value: a.value, currency: a.currency } : {};
  if (p.platform === 'META') {
    w.fbq('trackSingle', p.pixelId, ev, { content_type: 'product', ...(a.ids ? { content_ids: a.ids } : {}), ...(a.name ? { content_name: a.name } : {}), ...value }, a.eventId ? { eventID: a.eventId } : undefined);
  } else if (p.platform === 'TIKTOK') {
    const i = w.ttq.instance(p.pixelId);
    if (ev === 'PageView') i.page();
    else i.track(TT[ev], { ...(a.ids?.[0] ? { content_id: a.ids[0], content_type: 'product' } : {}), ...(a.name ? { content_name: a.name } : {}), ...value }, a.eventId ? { event_id: a.eventId } : undefined);
  } else if (p.platform === 'SNAPCHAT') {
    w.snaptr('track', SNAP[ev], { ...(a.ids ? { item_ids: a.ids } : {}), ...(a.value != null ? { price: a.value, currency: a.currency } : {}), ...(a.orderId ? { transaction_id: a.orderId } : {}), ...(a.eventId ? { client_dedup_id: a.eventId } : {}) });
  } else {
    const tag = p.pixelId.split('/')[0];
    w.gtag('event', GOOG[ev], { send_to: tag, ...(a.ids ? { items: [{ item_id: a.ids[0], item_name: a.name }] } : {}), ...value, ...(a.orderId ? { transaction_id: a.orderId } : {}) });
    if (ev === 'Purchase' && p.pixelId.includes('/')) w.gtag('event', 'conversion', { send_to: p.pixelId, ...value, ...(a.orderId ? { transaction_id: a.orderId } : {}) });
  }
}

/** Did Meta's own library arrive (an ad blocker stops it)? The stub above has no callMethod until it does. */
export const metaLoaded = () => typeof window.fbq?.callMethod === 'function';

/**
 * Meta custom events (the order-form funnel), browser half: the server sends the same name with the same
 * event id, so Meta keeps one. Meta only; TikTok, Snapchat and Google get no funnel events. Returns the pixels it fired on.
 */
export function createCustom(pixels: Px[], allowed: () => boolean) {
  return (name: string, data: Record<string, unknown>, eventId: string): string[] => {
    if (!allowed()) return [];
    const out: string[] = [];
    for (const p of pixels) {
      if (p.platform !== 'META') continue;
      try {
        if (!ready.has(p.platform + p.pixelId)) { init(p); ready.add(p.platform + p.pixelId); }
        window.fbq('trackSingleCustom', p.pixelId, name, data, { eventID: eventId });
        out.push(p.pixelId);
      } catch { /* a broken pixel must never break the page */ }
    }
    return out;
  };
}

export function createEngine(pixels: Px[], allowed: () => boolean) {
  const fired = new Set<string>();
  const key = (p: Px, ev: string, a: Params) => {
    const who = p.platform === 'SNAPCHAT' ? '*' : p.pixelId;
    return `${p.platform}:${who}:${ev}:${ev === 'ViewContent' ? a.ids?.[0] ?? '' : ev === 'Purchase' || ev === 'Lead' ? a.orderId ?? '' : ''}`;
  };
  /** Returns the pixels this call fired on. */
  return (event: Ev, a: Params = {}): Px[] => {
    const out: Px[] = [];
    if (!allowed()) return out;
    for (const p of pixels) {
      try {
        if (event === 'ViewContent' && (!p.sendViewContent || !a.ids?.length)) continue;
        if (event === 'AddToCart' && !p.sendAddToCart) continue;
        if (event === 'InitiateCheckout' && !p.sendInitiateCheckout) continue;
        if (event === 'Purchase' && p.purchaseOnServer) continue; // sent at confirmation/delivery instead
        const reported = event === 'Purchase' && p.orderEvent === 'Lead' ? 'Lead' : event;
        const k = key(p, reported, a);
        if (fired.has(k)) continue;
        fired.add(k);
        if (!ready.has(p.platform + p.pixelId)) { init(p); ready.add(p.platform + p.pixelId); }
        send(p, reported, a);
        out.push(p);
      } catch { /* a broken pixel must never break the page */ }
    }
    return out;
  };
}

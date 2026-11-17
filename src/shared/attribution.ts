// Which ad a visit came from: read from the landing URL, kept in a first-party cookie, sent with the order
// and the abandoned cart to the OMS (contracts/pages-mediabuyer.v1.json, contracts/oms-lp.v1.md §4).
// Shared by the island (capture + cookie) and the server (the object the OMS receives). Pure: no DOM, no I/O.
//
// Never a customer's name, phone or address here: only ad tags, click ids and the page's own address.
// A bad value is dropped, never cut down (a truncated id is somebody else's id) and never a reason to refuse an order.

/** The cookie's name (first-party, per host: a custom domain keeps its own). */
export const ATTR_COOKIE = 'zp_attr';
/** Browsers stop at about 4 KB per cookie; stay well under it. */
export const ATTR_COOKIE_MAX = 3000;
export const DEFAULT_ATTR_DAYS = 7;

/** Query parameters read from the landing URL (`ScCid` is Snapchat's spelling, kept as `sccid`). */
export const URL_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'ad_name', 'fbclid', 'gclid', 'ttclid', 'c'] as const;

/**
 * Per-key limits. The contract's own keys use the contract's maxLength; the keys Pages sent before the contract
 * (PR #1, read by the OMS's landing-attribution branch) keep that reader's limits.
 */
const LIMITS: Record<string, number> = {
  // contract keys (pages-mediabuyer.v1 request_schema)
  utm_source: 40, utm_medium: 60, ad_name: 120, fbclid: 200, fbc: 200, fbp: 200, landing_url: 300,
  // earlier keys: the OMS branch reads utm_content/utm_campaign/utm_term as ids of up to 100
  utm_campaign: 100, utm_term: 100, utm_content: 100,
  gclid: 200, ttclid: 200, sccid: 200, ttp: 200, scid: 200, ga: 200, c: 100, landing_ref: 200,
};
/** Every key this module keeps, in a stable order. */
export const KEPT_KEYS = Object.keys(LIMITS);

/** Meta's cookie shape: `fb.<subdomain index>.<creation time>.<value>` (the OMS drops anything else). */
const META_COOKIE = /^fb\.\d+\.\d+\.\S+$/;
const ID = /^\d{6,25}$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** A trimmed string within `max`, with no control character, or ''. */
function cleanValue(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  const s = v.trim();
  return !s || s.length > max || CONTROL.test(s) ? '' : s;
}

/** An http(s) address with no query string or fragment (those can carry anything), or ''. */
export function cleanUrl(v: unknown, max = LIMITS.landing_url): string {
  if (typeof v !== 'string' || !v.trim()) return '';
  try {
    const u = new URL(v.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    const s = `${u.origin}${u.pathname}`;
    return s.length > max ? '' : s;
  } catch { return ''; }
}

/** The kept keys of anything (a cookie, a request body), each checked; everything else dropped. Never throws. */
export function cleanAttr(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const r = raw as Record<string, unknown>;
  for (const k of KEPT_KEYS) {
    const v = k === 'landing_url' ? cleanUrl(r[k]) : cleanValue(r[k], LIMITS[k]);
    if (!v) continue;
    if ((k === 'fbc' || k === 'fbp') && !META_COOKIE.test(v)) continue;
    out[k] = v;
  }
  return out;
}

/** Keys that mean "this visit came from a tagged or paid link". */
const CLICK_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'ad_name', 'fbclid', 'gclid', 'ttclid', 'sccid', 'c'];
export const isClick = (a: Record<string, string>): boolean => CLICK_KEYS.some((k) => !!a[k]);

/**
 * THE RULE (contract «pages.capture»): first touch wins for the whole window, unless a newer tagged/paid click
 * arrives — then the new click's tags REPLACE the stored set whole (no mixing two ads' tags in one object).
 * A visit with no tags keeps what is stored. `fresh` says the cookie must be (re)written.
 */
export function captureAttribution(search: string, stored: Record<string, string>, visit: { url: string; referrer: string; now: number }): { attr: Record<string, string>; fresh: boolean } {
  const qs = new URLSearchParams(search);
  const fromUrl: Record<string, unknown> = {};
  for (const k of URL_KEYS) { const v = qs.get(k); if (v) fromUrl[k] = v; }
  const sc = qs.get('ScCid'); if (sc) fromUrl.sccid = sc;
  const tags = cleanAttr(fromUrl);
  if (isClick(tags)) {
    const attr: Record<string, string> = { ...tags };
    const url = cleanUrl(visit.url); if (url) attr.landing_url = url;
    const ref = cleanValue(visit.referrer.slice(0, LIMITS.landing_ref), LIMITS.landing_ref); if (ref) attr.landing_ref = ref;
    // Meta's own click cookie, as its pixel would write it, from the click's time.
    if (attr.fbclid) { const fbc = `fb.1.${visit.now}.${attr.fbclid}`; if (fbc.length <= LIMITS.fbc) attr.fbc = fbc; }
    return { attr, fresh: true };
  }
  const kept = cleanAttr(stored);
  if (Object.keys(kept).length) return { attr: kept, fresh: false };
  // An untagged first visit: where it landed and from where, for this visit only (no cookie for it).
  const attr: Record<string, string> = {};
  const url = cleanUrl(visit.url); if (url) attr.landing_url = url;
  const ref = cleanValue(visit.referrer.slice(0, LIMITS.landing_ref), LIMITS.landing_ref); if (ref) attr.landing_ref = ref;
  return { attr, fresh: false };
}

/** The stored set from `document.cookie`, cleaned; {} when absent or unreadable. */
export function readAttrCookie(cookieHeader: string): Record<string, string> {
  const part = cookieHeader.split(/;\s*/).find((x) => x.startsWith(`${ATTR_COOKIE}=`));
  if (!part) return {};
  try { return cleanAttr(JSON.parse(decodeURIComponent(part.slice(ATTR_COOKIE.length + 1)))); } catch { return {}; }
}

/** Least useful first: what goes when the cookie would be too big. */
const SHED = ['landing_ref', 'ga', 'scid', 'ttp', 'gclid', 'ttclid', 'sccid', 'landing_url', 'ad_name'];

/**
 * The `document.cookie` assignment for this set: `Max-Age` = days, `Path=/` (the whole host, so a second page
 * of the same domain still knows the ad), `SameSite=Lax`, `Secure` on https. Only tagged sets are kept;
 * '' means "write nothing".
 */
export function attrCookie(attr: Record<string, string>, days: number, https: boolean): string {
  const a = cleanAttr(attr);
  if (!isClick(a)) return '';
  const d = Number.isFinite(days) && days > 0 ? Math.min(90, Math.floor(days)) : DEFAULT_ATTR_DAYS;
  let value = encodeURIComponent(JSON.stringify(a));
  for (const k of SHED) {
    if (value.length <= ATTR_COOKIE_MAX) break;
    delete a[k];
    value = encodeURIComponent(JSON.stringify(a));
  }
  if (value.length > ATTR_COOKIE_MAX) return '';
  return `${ATTR_COOKIE}=${value}; Max-Age=${d * 86400}; Path=/; SameSite=Lax${https ? '; Secure' : ''}`;
}

/**
 * The keys Pages sent before the contract (PR #1): kept, additively, because the OMS's landing-attribution branch
 * reads them today (utm_content → adId, utm_campaign → metaCampaignId, utm_term → refCode). The contract's
 * schema is `additionalProperties: false`, so these are the one deviation from it: see the contract test.
 */
export const LEGACY_KEYS = ['utm_campaign', 'utm_term', 'utm_content', 'gclid', 'ttclid', 'sccid', 'ttp', 'scid', 'ga', 'c', 'landing_ref'] as const;

/** The contract's own keys (request_schema.properties.attribution.properties). */
export const CONTRACT_KEYS = ['method', 'ad_id', 'adset_id', 'campaign_id', 'ad_name', 'utm_source', 'utm_medium', 'fbclid', 'fbc', 'fbp', 'landing_url'] as const;

export type OmsAttribution = Partial<Record<(typeof CONTRACT_KEYS)[number] | (typeof LEGACY_KEYS)[number], string>>;

/**
 * The `attribution` object the OMS receives with an order or a cart. `pageUrl` is the page's own address,
 * used when the browser did not say where the visit landed. Empty object when there is nothing to tell.
 */
export function omsAttribution(raw: unknown, pageUrl = ''): OmsAttribution {
  const a = cleanAttr(raw);
  const out: Record<string, string> = {};
  // ids: Meta's numeric ids only (6–25 digits); anything else is not an id and is left out.
  const ids: [string, string][] = [['ad_id', a.utm_content], ['adset_id', a.utm_term], ['campaign_id', a.utm_campaign]];
  for (const [k, v] of ids) if (v && ID.test(v)) out[k] = v;
  if (a.ad_name) out.ad_name = a.ad_name;
  if (out.ad_id || out.adset_id || out.campaign_id || out.ad_name) out.method = 'url_tags';
  for (const k of ['utm_source', 'utm_medium', 'fbclid', 'fbc', 'fbp'] as const) if (a[k]) out[k] = a[k];
  const landing = a.landing_url || cleanUrl(pageUrl);
  if (landing) out.landing_url = landing;
  for (const k of LEGACY_KEYS) if (a[k]) out[k] = a[k];
  return out as OmsAttribution;
}

/** Only the contract's keys of an attribution object (what a strict reader of the contract sees). */
export function contractView(a: OmsAttribution): OmsAttribution {
  const out: OmsAttribution = {};
  for (const k of CONTRACT_KEYS) if (a[k] !== undefined) out[k] = a[k];
  return out;
}

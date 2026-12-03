import sharp from 'sharp';
import { promises as dns } from 'node:dns';
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { config } from './config.ts';
import { all, get, run, uid } from './db.ts';
import { isPrivateAddress } from './net-guard.ts';

export const IMAGE_SIDE = 800;
export const IMAGE_TARGET_BYTES = 50 * 1024;
/** What one picture may weigh on the page: the phone size and the large-screen size. */
export const VARIANTS = [{ side: 480, target: 15 * 1024 }, { side: 800, target: 28 * 1024 }] as const;
const QUALITIES = [80, 72, 64, 56, 48, 40, 32, 26];

export interface Compressed { data: Buffer; width: number; height: number }

/** A WebP at most `side` pixels a side, stepping quality down until it fits the budget. */
export async function toWebp(input: Buffer, side = IMAGE_SIDE, target = IMAGE_TARGET_BYTES): Promise<Compressed> {
  const meta = await sharp(input, { animated: true }).metadata();
  const animated = (meta.pages ?? 1) > 1;
  // A tall picture (a designed landing strip) is held by its width, not its height, or its text turns to mush;
  // it gets a budget in step with its extra length.
  const tall = animated ? 1 : Math.min(3, Math.max(1, (meta.height ?? 1) / (meta.width ?? 1)));
  if (tall > 1.2) target = Math.round(target * tall);
  const base = () => (animated ? sharp(input, { animated: true }) : sharp(input).rotate()).resize(side, tall > 1.2 ? Math.round(side * tall) : side, { fit: 'inside', withoutEnlargement: true });
  let out = await base().webp({ quality: QUALITIES[0], effort: 5 }).toBuffer({ resolveWithObject: true });
  for (const quality of QUALITIES.slice(1)) {
    if (out.data.length <= target) break;
    out = await base().webp({ quality, effort: 5, smartSubsample: true }).toBuffer({ resolveWithObject: true });
  }
  return { data: out.data, width: out.info.width, height: out.info.pageHeight ?? out.info.height };
}

export function storeMedia(data: Buffer, ext: 'webp' | 'avif' = 'webp'): string {
  const name = `${uid()}.${ext}`;
  writeFileSync(join(config.dataDir, 'media', name), data);
  return `/m/${name}`;
}

// ── the original of an upload, kept beside its served file (media/originals/<served name>.<its own type>) ──
const ORIGINALS = () => join(config.dataDir, 'media', 'originals');
const servedName = (src: string) => src.slice(3).replace(/\.[a-z]+$/i, '');
/** The original upload behind a served `/m/…` file, when one was kept. */
export function originalOf(src: string): string | null {
  if (!LOCAL_MEDIA.test(src) || !existsSync(ORIGINALS())) return null;
  const stem = servedName(src);
  const f = readdirSync(ORIGINALS()).find((n) => n.replace(/\.[a-z]+$/i, '') === stem);
  return f ? join(ORIGINALS(), f) : null;
}
/**
 * Keeps the uploaded bytes untouched as the original of `src` (its type from its own signature). `replace`: the owner
 * hands the original of a picture made without one («صور بحاجة لأصل»); otherwise the first one kept stays.
 */
export function keepOriginal(src: string, data: Buffer, ext: string, replace = false) {
  mkdirSync(ORIGINALS(), { recursive: true });
  for (const n of readdirSync(ORIGINALS())) {
    if (n.replace(/\.[a-z]+$/i, '') !== servedName(src)) continue;
    if (!replace) return;
    unlinkSync(join(ORIGINALS(), n));
  }
  writeFileSync(join(ORIGINALS(), `${servedName(src)}.${ext}`), data);
}

const LOCAL_MEDIA = /^\/m\/[\w-]+\.(?:png|jpe?g|gif|webp)$/;
const remoteOk = () => (config.production ? /^https:\/\/[^\s"'<>]+$/ : /^https?:\/\/[^\s"'<>]+$/);

/** A picture the page may serve compressed: any https address, or a file in the media folder. */
export function compressible(src: string): boolean {
  return LOCAL_MEDIA.test(src) || remoteOk().test(src);
}

async function fetchRemote(url: string): Promise<Buffer> {
  let target = new URL(url);
  for (let hop = 0; hop < 4; hop++) {
    if (!remoteOk().test(target.href)) throw new Error('scheme');
    if (config.production) {
      const host = target.hostname.replace(/^\[|\]$/g, '');
      const ips = isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((a) => a.address);
      if (!ips.length || ips.some(isPrivateAddress)) throw new Error('private address');
    }
    const r = await fetch(target, { redirect: 'manual', signal: AbortSignal.timeout(20_000) });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { target = new URL(r.headers.get('location')!, target); continue; }
    if (!r.ok || !(r.headers.get('content-type') ?? '').startsWith('image/')) throw new Error(`status ${r.status}`);
    if (Number(r.headers.get('content-length') ?? 0) > 15 * 1024 * 1024) throw new Error('too large');
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 15 * 1024 * 1024) throw new Error('too large');
    return buf;
  }
  throw new Error('too many redirects');
}

/** The best bytes for a picture: its kept original, else the file itself (a remote address is its own original). */
async function sourceBytes(src: string): Promise<Buffer> {
  if (LOCAL_MEDIA.test(src)) {
    const orig = originalOf(src);
    if (orig) return readFileSync(orig);
    const p = join(config.dataDir, 'media', src.slice(3));
    if (!existsSync(p)) throw new Error('missing');
    return readFileSync(p);
  }
  return fetchRemote(src);
}

// ── the page's pictures, swapped for compressed copies once they exist ──
/** One width of a picture: AVIF (absent for an animation) and WebP, with their weights. */
export interface Variant { w: number; h: number; avif?: string; webp: string; avifBytes?: number; webpBytes: number }
export interface Ready { url: string; url480: string; width: number; height: number; variants: Variant[] | null }
export function ready(src: string): Ready | null {
  const row = get('SELECT * FROM image_cache WHERE src=?', src);
  let variants: Variant[] | null = null;
  try { variants = row?.variants ? JSON.parse(row.variants) : null; } catch { variants = null; }
  // A picture being made again (the new widths) keeps serving its old copies until the new ones exist.
  if (row?.url && row.url480 && (row.status === 'done' || variants === null)) return { url: row.url, url480: row.url480, width: row.width ?? 0, height: row.height ?? 0, variants };
  if (!row) run(`INSERT OR IGNORE INTO image_cache(src,status,attempts,next_at) VALUES(?,'pending',0,0)`, src);
  return null;
}

const unescape = (s: string) => s.replace(/&amp;/g, '&').replace(/\\u0026/g, '&');
/** The page column is 520px wide at most: on a phone a picture is the screen's width. */
export const SIZES = '(max-width: 520px) 100vw, 520px';
/** The widths made of every picture (never wider than its original). */
export const WIDTHS = [480, 720, 1080] as const;
/** The width that stands for a picture on a phone's first screen (the hero's weight in the budget, a background, the JSON). */
export const MAIN_WIDTH = 720;
export const mainVariant = (v: Variant[]) => v.find((x) => x.w >= MAIN_WIDTH) ?? v.at(-1)!;
const srcsetOf = (v: Variant[], k: 'avif' | 'webp') => v.filter((x) => x[k]).map((x) => `${x[k]} ${x.w}w`).join(', ');

/** An <img> as a <picture>: AVIF then WebP, every width, the main WebP as the plain fallback, its size stated. */
function pictureOf(tag: string, srcAttr: string, v: Variant[]): string {
  const main = mainVariant(v);
  const img = tag.replace(srcAttr, ` src="${main.webp}" srcset="${srcsetOf(v, 'webp')}" sizes="${SIZES}" width="${main.w}" height="${main.h}"`)
    .replace(/\s(width|height)="\d+"(?=[^>]*\s\1=")/g, '');
  const avif = srcsetOf(v, 'avif');
  return `<picture>${avif ? `<source type="image/avif" srcset="${avif}" sizes="${SIZES}">` : ''}<source type="image/webp" srcset="${srcsetOf(v, 'webp')}" sizes="${SIZES}">${img}</picture>`;
}

/**
 * Every picture in the public page: an <img> gets the phone and the large copy with its size (no layout jump),
 * a background gets the large copy, a value inside the page's JSON the phone copy. Until a copy exists the original stays.
 */
/**
 * ONE picture loads first: the page's first picture (its hero) eager with fetchpriority="high"; every other one lazy and
 * decoded off the main thread. A hero drawn as a background (the «worldFirst» hero) is the first picture itself, so then
 * every <img> waits. The sticky bar's thumbnail and the brand logo never count as the hero.
 */
export function heroFirst(html: string): string {
  let taken = /class="s hero" data-v="worldFirst"[^>]*url\(/.test(html);
  return html.replace(/<img\b[^>]*>/g, (tag) => {
    const t = tag.replace(/\s(?:fetchpriority|loading|decoding)="[^"]*"/g, '');
    if (!taken && !/\sclass="(?:sti|lg)"/.test(t)) { taken = true; return t.replace(/^<img/, '<img fetchpriority="high"'); }
    return t.replace(/>$/, ' loading="lazy" decoding="async">');
  });
}

export function localizeImages(html: string): string {
  let out = heroFirst(html).replace(/<img\b[^>]*>/g, (tag) => {
    const m = /\ssrc="([^"]+)"/.exec(tag);
    if (!m) return tag;
    const src = unescape(m[1]);
    if (!compressible(src)) return tag;
    const r = ready(src);
    if (!r) return tag;
    if (r.variants?.length) return pictureOf(tag.replace(/\s(width|height)="\d+"/g, ''), m[0], r.variants);
    // Copies from before the widths existed: their true width, never a width they do not have.
    const dims = r.width && r.height ? ` width="${r.width}" height="${r.height}"` : '';
    return tag.replace(m[0], ` src="${r.url}" srcset="${r.url480} 480w, ${r.url} ${r.width || 800}w" sizes="${SIZES}"${dims}`);
  });
  out = out.replace(/url\((&#39;|'|&quot;|")?([^'")&]+?)(&#39;|'|&quot;|")?\)/g, (whole, q1, src, q2) => {
    const s = unescape(src);
    if (!compressible(s)) return whole;
    const r = ready(s);
    return r ? `url(${q1 ?? ''}${r.variants?.length ? mainVariant(r.variants).webp : r.url}${q2 ?? ''})` : whole;
  });
  // Inside the page script's JSON only (the after-order picture): the phone copy.
  out = out.replace(/(<script type="application\/json" id="lp-cfg">)([\s\S]*?)(<\/script>)/, (_, open: string, json: string, close: string) =>
    open + json.replace(/"(https?:\/\/[^"\s]+|\/m\/[\w-]+\.(?:png|jpe?g|gif|webp))"/g, (whole: string, src: string) => {
      const s = unescape(src);
      if (!compressible(s) || !/\.(png|jpe?g|gif|webp|svg)(\?|$)|\/media\//i.test(s)) return whole;
      const r = ready(s);
      return r ? `"${r.variants?.length ? mainVariant(r.variants).webp : r.url480}"` : whole;
    }) + close);
  // The product's pictures for search engines: our own copy as a full address, never the OMS's (it may be down).
  out = out.replace(/(<script type="application\/ld\+json">)([\s\S]*?)(<\/script>)/, (_, open: string, json: string, close: string) =>
    open + json.replace(/"(https?:\/\/[^"\s]+|\/m\/[\w-]+\.(?:png|jpe?g|gif|webp))"/g, (whole: string, src: string) => {
      const s = unescape(src);
      if (!compressible(s) || !/\.(png|jpe?g|gif|webp)(\?|$)|\/media\//i.test(s)) return whole;
      const r = ready(s);
      const url = r ? (r.variants?.length ? r.variants.at(-1)!.webp : r.url) : s;
      return `"${url.startsWith('/') ? config.publicBase + url : src}"`;
    }) + close);
  // The share preview: crawlers want a full address, and a light picture they fetch before giving up.
  out = out.replace(/<meta property="og:image" content="([^"]+)">/, (whole, src: string) => {
    const s = unescape(src);
    const r = compressible(s) ? ready(s) : null;
    // The largest WebP: sharp in a chat preview, a format every crawler reads.
    const url = r ? (r.variants?.length ? r.variants.at(-1)!.webp : r.url) : s;
    return `<meta property="og:image" content="${url.startsWith('/') ? config.publicBase + url : url}">`;
  });
  return out;
}

/**
 * What one width may weigh at most. AVIF 50 / WebP 78 are where every picture starts; a long picture (a designed strip
 * 720×1280) at those qualities came out heavier than the light copy served before (62KB AVIF, 81KB WebP for a 49KB
 * hero), which would slow the first screen on a slow line — so a width over its ceiling steps its quality down.
 */
export const CEILING: Record<number, number> = { 480: 24 * 1024, 720: 48 * 1024, 1080: 96 * 1024 };
const AVIF_Q = [50, 45, 40, 36, 32];
const WEBP_Q = [78, 72, 66, 60, 54, 48];
const ceilingOf = (w: number) => CEILING[[480, 720, 1080].find((x) => w <= x) ?? 1080];

/**
 * Every width of a picture (480 / 720 / 1080, never beyond the original), each as AVIF (from quality 50) and WebP (from
 * 78), sharpened lightly after the resize, held under its width's ceiling; sharp writes no metadata. An animation stays
 * an animated WebP (no AVIF). A picture whose AVIF is not lighter than its WebP is served as WebP only.
 */
export async function makeVariants(buf: Buffer): Promise<Variant[]> {
  const meta = await sharp(buf, { animated: true }).metadata();
  const animated = (meta.pages ?? 1) > 1;
  const rotated = !animated && (meta.orientation ?? 1) >= 5;
  const width = (rotated ? meta.height : meta.width) ?? WIDTHS[0];
  const widths = [...new Set(WIDTHS.map((w) => Math.min(w, width)))];
  const out: Variant[] = [];
  for (const w of widths) {
    const base = () => (animated ? sharp(buf, { animated: true }) : sharp(buf).rotate()).resize({ width: w, withoutEnlargement: true }).sharpen({ sigma: 0.5 });
    const cap = ceilingOf(w);
    let webp = await base().webp({ quality: WEBP_Q[0], effort: 5, smartSubsample: true }).toBuffer({ resolveWithObject: true });
    for (const q of WEBP_Q.slice(1)) { if (webp.data.length <= cap) break; webp = await base().webp({ quality: q, effort: 5, smartSubsample: true }).toBuffer({ resolveWithObject: true }); }
    let avif = animated ? null : await base().avif({ quality: AVIF_Q[0], effort: 4 }).toBuffer();
    for (const q of AVIF_Q.slice(1)) { if (!avif || avif.length <= cap) break; avif = await base().avif({ quality: q, effort: 4 }).toBuffer(); }
    out.push({
      w: webp.info.width, h: webp.info.pageHeight ?? webp.info.height,
      webp: storeMedia(webp.data), webpBytes: webp.data.length,
      ...(avif ? { avif: storeMedia(avif, 'avif'), avifBytes: avif.length } : {}),
    });
  }
  // AVIF only where it is the lighter one at every width (an already-compressed source can come out heavier).
  if (out.some((v) => v.avif && (v.avifBytes ?? 0) >= v.webpBytes)) for (const v of out) { delete v.avif; delete v.avifBytes; }
  return out;
}

async function compressOne(row: Record<string, any>): Promise<boolean> {
  try {
    const buf = await sourceBytes(row.src);
    const v = await makeVariants(buf);
    const main = mainVariant(v), small = v[0];
    // url / url480 stay filled (the main and the smallest WebP) for every reader that knows only those.
    const noOriginal = LOCAL_MEDIA.test(row.src) && !originalOf(row.src) ? 1 : 0;
    run(`UPDATE image_cache SET url=?, url480=?, bytes=?, bytes480=?, width=?, height=?, variants=?, no_original=?, status='done' WHERE src=?`,
      main.webp, small.webp, main.webpBytes, small.webpBytes, main.w, main.h, JSON.stringify(v), noOriginal, row.src);
    return true;
  } catch (e) {
    console.error('[images] could not compress', row.src.slice(0, 120), '-', e instanceof Error ? e.message : e);
    const attempts = row.attempts + 1;
    run(`UPDATE image_cache SET attempts=?, next_at=?, status=? WHERE src=?`, attempts, Date.now() + 3600_000, attempts >= 5 ? 'failed' : 'pending', row.src);
    return false;
  }
}

export async function drainImages(limit = 5): Promise<number> {
  const due = all(`SELECT * FROM image_cache WHERE status='pending' AND next_at<=? LIMIT ?`, Date.now(), limit);
  let done = 0;
  for (const row of due) if (await compressOne(row)) done++;
  return done;
}

/** At publish: compress what this page shows now, so its first visitor already gets the light copies. */
export async function compressNow(html: string, budgetMs = 25_000): Promise<void> {
  localizeImages(html); // queues every picture it finds
  const until = Date.now() + budgetMs;
  const srcs = new Set<string>();
  for (const m of html.matchAll(/(?:src="|url\((?:&#39;|'|&quot;|")?)((?:https?:\/\/|\/m\/)[^"'\s)&]+)/g)) if (compressible(unescape(m[1]))) srcs.add(unescape(m[1]));
  for (const src of srcs) {
    if (Date.now() > until) break;
    const row = get(`SELECT * FROM image_cache WHERE src=? AND status='pending'`, src);
    if (row) await compressOne(row);
  }
}

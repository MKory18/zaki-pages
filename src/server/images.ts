import sharp from 'sharp';
import { promises as dns } from 'node:dns';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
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

export function storeMedia(data: Buffer): string {
  const name = `${uid()}.webp`;
  writeFileSync(join(config.dataDir, 'media', name), data);
  return `/m/${name}`;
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

async function sourceBytes(src: string): Promise<Buffer> {
  if (LOCAL_MEDIA.test(src)) {
    const p = join(config.dataDir, 'media', src.slice(3));
    if (!existsSync(p)) throw new Error('missing');
    return readFileSync(p);
  }
  return fetchRemote(src);
}

// ── the page's pictures, swapped for compressed copies once they exist ──
interface Ready { url: string; url480: string; width: number; height: number }
function ready(src: string): Ready | null {
  const row = get('SELECT * FROM image_cache WHERE src=?', src);
  if (row?.status === 'done' && row.url && row.url480) return { url: row.url, url480: row.url480, width: row.width ?? 0, height: row.height ?? 0 };
  if (!row) run(`INSERT OR IGNORE INTO image_cache(src,status,attempts,next_at) VALUES(?,'pending',0,0)`, src);
  return null;
}

const unescape = (s: string) => s.replace(/&amp;/g, '&').replace(/\\u0026/g, '&');
const SIZES = '(max-width:560px) 94vw, 560px';

/**
 * Every picture in the public page: an <img> gets the phone and the large copy with its size (no layout jump),
 * a background gets the large copy, a value inside the page's JSON the phone copy. Until a copy exists the original stays.
 */
export function localizeImages(html: string): string {
  let out = html.replace(/<img\b[^>]*>/g, (tag) => {
    const m = /\ssrc="([^"]+)"/.exec(tag);
    if (!m) return tag;
    const src = unescape(m[1]);
    if (!compressible(src)) return tag;
    const r = ready(src);
    if (!r) return tag;
    const dims = r.width && r.height ? ` width="${r.width}" height="${r.height}"` : '';
    return tag.replace(m[0], ` src="${r.url}" srcset="${r.url480} 480w, ${r.url} 800w" sizes="${SIZES}"${dims}`);
  });
  out = out.replace(/url\((&#39;|'|&quot;|")?([^'")&]+?)(&#39;|'|&quot;|")?\)/g, (whole, q1, src, q2) => {
    const s = unescape(src);
    if (!compressible(s)) return whole;
    const r = ready(s);
    return r ? `url(${q1 ?? ''}${r.url}${q2 ?? ''})` : whole;
  });
  // Inside the page script's JSON only (the after-order picture): the phone copy.
  out = out.replace(/(<script type="application\/json" id="lp-cfg">)([\s\S]*?)(<\/script>)/, (_, open: string, json: string, close: string) =>
    open + json.replace(/"(https?:\/\/[^"\s]+|\/m\/[\w-]+\.(?:png|jpe?g|gif|webp))"/g, (whole: string, src: string) => {
      const s = unescape(src);
      if (!compressible(s) || !/\.(png|jpe?g|gif|webp|svg)(\?|$)|\/media\//i.test(s)) return whole;
      const r = ready(s);
      return r ? `"${r.url480}"` : whole;
    }) + close);
  // The share preview: crawlers want a full address, and a light picture they fetch before giving up.
  out = out.replace(/<meta property="og:image" content="([^"]+)">/, (whole, src: string) => {
    const s = unescape(src);
    const r = compressible(s) ? ready(s) : null;
    const url = r ? r.url : s;
    return `<meta property="og:image" content="${url.startsWith('/') ? config.publicBase + url : url}">`;
  });
  return out;
}

async function compressOne(row: Record<string, any>): Promise<boolean> {
  try {
    const buf = await sourceBytes(row.src);
    const [small, large] = await Promise.all(VARIANTS.map((v) => toWebp(buf, v.side, v.target)));
    run(`UPDATE image_cache SET url=?, url480=?, bytes=?, bytes480=?, width=?, height=?, status='done' WHERE src=?`,
      storeMedia(large.data), storeMedia(small.data), large.data.length, small.data.length, large.width, large.height, row.src);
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

import sharp from 'sharp';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.ts';
import { all, get, run, uid } from './db.ts';

export const IMAGE_SIDE = 800;
export const IMAGE_TARGET_BYTES = 50 * 1024;
const QUALITIES = [80, 72, 64, 56, 48, 40, 32];

export interface Compressed { data: Buffer; width: number; height: number }

/** Any accepted upload becomes a WebP at most 800px a side, stepping quality down until it fits the weak-network budget. */
export async function toWebp(input: Buffer): Promise<Compressed> {
  const animated = ((await sharp(input, { animated: true }).metadata()).pages ?? 1) > 1;
  const base = () => (animated ? sharp(input, { animated: true }) : sharp(input).rotate()).resize(IMAGE_SIDE, IMAGE_SIDE, { fit: 'inside', withoutEnlargement: true });
  let out = await base().webp({ quality: QUALITIES[0], effort: 5 }).toBuffer({ resolveWithObject: true });
  for (const quality of QUALITIES.slice(1)) {
    if (out.data.length <= IMAGE_TARGET_BYTES) break;
    out = await base().webp({ quality, effort: 5 }).toBuffer({ resolveWithObject: true });
  }
  return { data: out.data, width: out.info.width, height: out.info.pageHeight ?? out.info.height };
}

export function storeMedia(data: Buffer): string {
  const name = `${uid()}.webp`;
  writeFileSync(join(config.dataDir, 'media', name), data);
  return `/m/${name}`;
}

// ── OMS product photos: served from here once compressed, from the OMS until then ──
const origin = new URL(config.omsBase).origin;
const omsUrl = new RegExp(`${origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/[^"'\\s<>)]+`, 'g');

export function localizeImages(html: string): string {
  return html.replace(omsUrl, (found) => {
    const src = found.replace(/&amp;|\\u0026/g, '&');
    const row = get('SELECT url FROM image_cache WHERE src=?', src);
    if (row?.url) return row.url;
    if (!row) run(`INSERT OR IGNORE INTO image_cache(src,status,attempts,next_at) VALUES(?,'pending',0,0)`, src);
    return found;
  });
}

export async function drainImages(): Promise<number> {
  const due = all(`SELECT * FROM image_cache WHERE status='pending' AND next_at<=? LIMIT 5`, Date.now());
  let done = 0;
  for (const row of due) {
    try {
      const r = await fetch(row.src, { signal: AbortSignal.timeout(20_000) });
      if (!r.ok || !(r.headers.get('content-type') ?? '').startsWith('image/')) throw new Error(`status ${r.status}`);
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > 12 * 1024 * 1024) throw new Error('too large');
      const out = await toWebp(buf);
      run(`UPDATE image_cache SET url=?, bytes=?, status='done' WHERE src=?`, storeMedia(out.data), out.data.length, row.src);
      done++;
    } catch {
      const attempts = row.attempts + 1;
      run(`UPDATE image_cache SET attempts=?, next_at=?, status=? WHERE src=?`, attempts, Date.now() + 3600_000, attempts >= 5 ? 'failed' : 'pending', row.src);
    }
  }
  return done;
}

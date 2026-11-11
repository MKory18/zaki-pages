import subsetFont from 'subset-font';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.ts';

const DIR = join(config.dataDir, 'fonts');
mkdirSync(DIR, { recursive: true });

// Every base letter, so anything the page script writes later (errors, the receipt, a typed name) still has its glyphs.
const ARABIC_ALWAYS = 'ءآأؤإئابةتثجحخدذرزسشصضطظعغفقكلمنهوىيـ٠١٢٣٤٥٦٧٨٩،؛؟٪ًٌٍَُِّْ';
// Digits and the signs around a price or a phone number: what a visitor may type or the script may print.
const LATIN_ALWAYS = ' 0123456789+-().,:/%$#×✓…–—';

const pending = new Map<string, Promise<string | null>>();

/** What a visitor can read: the text between tags, entities decoded, plus the page's JSON (offer names, messages). */
function visibleText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/g, ' ')
    .replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

async function subsetOne(file: string, chars: string): Promise<string | null> {
  const key = createHash('sha1').update(file).update('\0').update(chars).digest('hex').slice(0, 20);
  const name = `${key}.woff2`;
  if (existsSync(join(DIR, name))) return `/a/fs/${name}`;
  let job = pending.get(name);
  if (!job) {
    job = (async () => {
      const src = join('dist/public/f', file);
      if (!existsSync(src)) return null;
      const out = await subsetFont(readFileSync(src), chars, { targetFormat: 'woff2' });
      writeFileSync(join(DIR, name), out);
      return `/a/fs/${name}`;
    })().catch((e) => { console.error('[fonts] subset failed', file, e); return null; }).finally(() => pending.delete(name));
    pending.set(name, job);
  }
  return job;
}

/**
 * Swaps every full font file the page names for a copy holding only the glyphs this page can show.
 * A failure leaves the full file in place: the page always renders.
 */
export async function subsetFontsIn(html: string): Promise<string> {
  return (await subsetFontsMap(html)).html;
}

/** The same, also saying which cut-down copy replaced which file (the weight meter needs it). */
export async function subsetFontsMap(html: string): Promise<{ html: string; map: Record<string, string> }> {
  const files = [...new Set([...html.matchAll(/\/a\/f\/([\w.-]+\.woff2)/g)].map((m) => m[1]))];
  if (!files.length) return { html, map: {} };
  const seen = [...new Set(visibleText(html))];
  const arabic = [...new Set([...ARABIC_ALWAYS, ...seen.filter((c) => /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/.test(c))])].sort().join('');
  // Latin glyphs come from what is shown, not from the page script's JSON keys and addresses.
  const shown = [...new Set(visibleText(html.replace(/<script[\s\S]*?<\/script>/g, ' ')))];
  const latin = [...new Set([...LATIN_ALWAYS, ...shown.filter((c) => c.charCodeAt(0) < 0x0600 && c.charCodeAt(0) > 0x1f)])].sort().join('');
  const swaps = await Promise.all(files.map(async (f) => [f, await subsetOne(f, f.includes('-latin-') ? latin : arabic)] as const));
  let out = html;
  const map: Record<string, string> = {};
  for (const [f, url] of swaps) if (url) { out = out.split(`/a/f/${f}`).join(url); map[f] = url; }
  return { html: out, map };
}

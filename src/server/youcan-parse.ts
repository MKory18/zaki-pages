// Reading a YouCan page-builder landing page: its sections in order, and the Zaki sections that stand for them.
import { newSection, type Section } from '../shared/sections.ts';

const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
/** Readable text of a piece of markup: blocks become paragraphs, styles and scripts disappear. */
function textOf(html: string): string {
  return decode(html.replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|h\d|li)>/gi, '\n\n').replace(/<[^>]+>/g, ''))
    .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
const attr = (tag: string, name: string) => { const m = tag.match(new RegExp(`\\s${name.replace(':', '\\:')}="([^"]*)"`)); return m ? decode(m[1]) : ''; };
const httpsImg = (u: string) => /^https:\/\/[^\s"'<>()]+$/.test(u);

export interface YcBlock { kind: 'images' | 'text' | 'form' | 'sticky'; images?: string[]; text?: string; heading?: string; button?: string; background?: string; product?: string }

/** The page's sections in order, as plain blocks. */
export function parseYouCan(html: string): { title: string; blocks: YcBlock[] } {
  const title = decode((html.match(/<title>([^<]*)<\/title>/i)?.[1] ?? '').trim());
  const starts = [...html.matchAll(/<section\b[^>]*class="([^"]*\bpage-section\b[^"]*)"[^>]*>/g)];
  const blocks: YcBlock[] = [];
  starts.forEach((m, i) => {
    const body = html.slice(m.index!, i + 1 < starts.length ? starts[i + 1].index : html.length);
    const id = m[0].match(/\sid="([^"]+)"/)?.[1] ?? '';
    const type = (m[1].match(/\b([a-z-]+)-section\b/g) ?? []).map((x) => x.replace(/-section$/, '')).find((x) => x !== 'page') ?? '';
    if (type === 'image' || type === 'images' || type === 'gallery' || type === 'slider') {
      const images = [...new Set([...body.matchAll(/<img\b[^>]*\ssrc="([^"]+)"/g)].map((x) => decode(x[1])).filter(httpsImg))];
      if (images.length) blocks.push({ kind: 'images', images });
    } else if (type === 'express-checkout-form' || type === 'checkout' || type === 'product') {
      const tag = body.slice(0, body.indexOf('>', body.indexOf('<express-checkout-form')) + 1);
      let product = '';
      try { product = JSON.parse(attr(tag, ':product') || 'null')?.name ?? ''; } catch { /* no product */ }
      const bg = id ? html.match(new RegExp(`#${id}\\s*\\{[^}]*?background(?:-image)?:\\s*url\\(([^)]+)\\)`))?.[1]?.replace(/["']/g, '') ?? '' : '';
      blocks.push({ kind: 'form', heading: textOf(attr(tag, 'form-header')).replace(/\n+/g, ' ').trim(), button: attr(tag, 'button-text'), background: httpsImg(bg) ? bg : '', product });
    } else if (type === 'link-button' && /sticky/.test(m[1])) {
      const t = body.match(/class="inner-text"[^>]*>([\s\S]*?)<\/span>/)?.[1];
      if (t) blocks.push({ kind: 'sticky', text: textOf(t) });
    } else if (type === 'title' || type === 'text' || type === 'rich-text' || type === 'paragraph') {
      const view = body.match(/class="fr-view"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/)?.[1] ?? body;
      const text = textOf(view);
      if (text) blocks.push({ kind: 'text', text });
    }
  });
  return { title, blocks };
}

export const norm = (s: string) => s.replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();

/** Zaki sections for the blocks: pictures run edge to edge, the form keeps its heading, button and background. */
export function sectionsFrom(blocks: YcBlock[]): Section[] {
  const out: Section[] = [];
  const pics = (images: string[]) => {
    for (let i = 0; i < images.length; i += 12) out.push(newSection('gallery', { images: images.slice(i, i + 12), layout: 'stack', title: '', look: { width: 'full', space: 'none' } }));
  };
  let form: Section | null = null;
  let sticky = '';
  for (const b of blocks) {
    const last = out[out.length - 1];
    if (b.kind === 'images') {
      // Consecutive picture sections read as one long strip.
      if (last?.type === 'gallery' && last.images.length + b.images!.length <= 12) last.images.push(...b.images!);
      else pics(b.images!);
    } else if (b.kind === 'text') {
      const short = b.text!.length <= 110 && !b.text!.includes('\n');
      out.push(newSection('text', short ? { title: b.text, body: '' } : { title: '', body: b.text!.slice(0, 4000) }));
    } else if (b.kind === 'form' && !form) {
      form = newSection('form', {
        title: (b.heading || '').slice(0, 120), subtitle: '', submitLabel: (b.button || 'تأكيد الطلب').slice(0, 40),
        ...(b.background ? { look: { background: { kind: 'image', image: b.background, overlay: 0 } } } : {}),
      });
      out.push(form);
    } else if (b.kind === 'sticky') sticky = b.text ?? '';
  }
  if (!form) out.push(newSection('form'));
  out.push(newSection('sticky', sticky ? { text: sticky.slice(0, 40) } : {}));
  out.push(newSection('thankyou'));
  return out;
}


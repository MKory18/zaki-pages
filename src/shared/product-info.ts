// What the store owner tells the assistant about one product, whichever landing page sells it.
import { z } from 'zod';

const text = (max: number) => z.string().max(max, `النص أطول من ${max} حرفًا`).default('');

export const productInfoSchema = z.object({
  description: text(3000), features: text(2000), usage: text(2000), ingredients: text(2000),
  shipping: text(1000), warranty: text(1000),
  faq: z.array(z.object({ q: text(200), a: text(800) })).max(30).default([]),
});
export type ProductInfo = z.infer<typeof productInfoSchema>;

export const INFO_KEYS = ['description', 'features', 'usage', 'ingredients', 'shipping', 'warranty'] as const;

/** Only what was written: empty fields and half-written questions are left out. Null when nothing is left. */
export function cleanInfo(i: Partial<ProductInfo> | null | undefined): Record<string, unknown> | null {
  if (!i) return null;
  const out: Record<string, unknown> = {};
  for (const k of INFO_KEYS) if (i[k]?.trim()) out[k] = i[k]!.trim();
  const faq = (i.faq ?? []).filter((f) => f.q?.trim() && f.a?.trim()).map((f) => ({ q: f.q.trim(), a: f.a.trim() }));
  if (faq.length) out.faq = faq;
  return Object.keys(out).length ? out : null;
}

const plain = (s: unknown) => String(s ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim();

/** What landing pages already say about their product: text sections, benefits, how-to, FAQ. */
export function infoFromSections(sections: { type: string; enabled?: boolean; [k: string]: unknown }[]): Partial<ProductInfo> {
  const on = sections.filter((s) => s.enabled !== false) as any[];
  const texts = on.filter((s) => s.type === 'text');
  const isUsage = (s: any) => /استعمال|استخدام|طريقة/.test(plain(s.title));
  const block = (s: any) => [plain(s.title), plain(s.body ?? s.text)].filter(Boolean).join('\n');
  return {
    description: texts.filter((s) => !isUsage(s)).map(block).filter(Boolean).join('\n\n'),
    usage: texts.filter(isUsage).map(block).join('\n\n'),
    features: on.filter((s) => s.type === 'benefits').flatMap((s) => (s.items ?? []).map((i: any) => `- ${[plain(i.title), plain(i.text)].filter(Boolean).join(': ')}`)).join('\n'),
    faq: on.filter((s) => s.type === 'faq').flatMap((s) => (s.items ?? []).map((i: any) => ({ q: plain(i.q), a: plain(i.a) }))).filter((f) => f.q && f.a),
  };
}

/** Several sources into one suggestion: the first non-empty text wins per field, questions are merged without repeats. */
export function mergeInfo(...parts: Partial<ProductInfo>[]): ProductInfo {
  const out = productInfoSchema.parse({});
  for (const p of parts) {
    for (const k of INFO_KEYS) if (!out[k] && p[k]?.trim()) out[k] = p[k]!.trim().slice(0, k === 'description' ? 3000 : k === 'shipping' || k === 'warranty' ? 1000 : 2000);
    const have = new Set(out.faq.map((f) => f.q));
    for (const f of p.faq ?? []) if (f.q && f.a && !have.has(f.q) && out.faq.length < 30) { out.faq.push({ q: f.q.slice(0, 200), a: f.a.slice(0, 800) }); have.add(f.q); }
  }
  return out;
}

// A YouCan page-builder landing page, read from its public address and rebuilt as Zaki sections in the same order:
// its pictures, its texts, the order form (heading, button, background picture) and the floating button.
import { promises as dns } from 'node:dns';
import { isIP } from 'node:net';
import { adminApp } from './admin.ts';
import { config } from './config.ts';
import { isPrivateAddress } from './net-guard.ts';
import { omsFor } from './oms.ts';
import { activeCountry } from './countries.ts';
import { activeStore } from './stores.ts';
import { norm, parseYouCan, sectionsFrom } from './youcan-parse.ts';

async function fetchPage(url: string): Promise<string> {
  let target = new URL(url);
  for (let hop = 0; hop < 4; hop++) {
    if (target.protocol !== 'https:') throw new Error('الرابط لازم يبلّش بـ https');
    if (config.production) {
      const host = target.hostname.replace(/^\[|\]$/g, '');
      const ips = isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((a) => a.address);
      if (!ips.length || ips.some(isPrivateAddress)) throw new Error('عنوان غير مسموح');
    }
    const r = await fetch(target, { redirect: 'manual', headers: { 'user-agent': 'Mozilla/5.0 (compatible; ZakiPages importer)' }, signal: AbortSignal.timeout(20_000) });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { target = new URL(r.headers.get('location')!, target); continue; }
    if (!r.ok) throw new Error(`الصفحة ردّت ${r.status}`);
    if (!(r.headers.get('content-type') ?? '').includes('text/html')) throw new Error('هاد مش رابط صفحة');
    const html = await r.text();
    if (html.length > 6_000_000) throw new Error('الصفحة كبيرة كتير');
    return html;
  }
  throw new Error('تحويلات كتير');
}

adminApp.post('/import/youcan', async (c) => {
  const role = c.get('user').role;
  if (role === 'viewer') return c.json({ error: 'ليس لديك صلاحية لهذا الإجراء' }, 403);
  const b = await c.req.json().catch(() => ({})) as { url?: string };
  let html: string;
  try { html = await fetchPage(String(b.url ?? '')); } catch (e) { return c.json({ error: e instanceof Error ? e.message : 'ما قدرنا نفتح الرابط' }, 400); }
  const { title, blocks } = parseYouCan(html);
  if (!blocks.some((x) => x.kind === 'images' || x.kind === 'form')) return c.json({ error: 'ما لقينا بهالصفحة أقسام من باني صفحات يوكان' }, 422);
  const productName = blocks.find((x) => x.kind === 'form')?.product ?? '';
  let productId: string | null = null;
  if (productName) {
    try {
      const list = await omsFor(activeStore(c.get('user'), activeCountry(c.get('user')))).listProducts();
      const want = norm(productName);
      productId = (list.find((p) => norm(p.name) === want) ?? list.find((p) => want.includes(norm(p.name)) || norm(p.name).includes(want)))?.id ?? null;
    } catch { /* the page is still built; the product can be linked later */ }
  }
  return c.json({ name: title.trim().slice(0, 80) || productName || 'صفحة من يوكان', productName, productId, sections: sectionsFrom(blocks), counts: { images: blocks.reduce((n, x) => n + (x.images?.length ?? 0), 0), texts: blocks.filter((x) => x.kind === 'text').length, form: blocks.some((x) => x.kind === 'form') } });
});

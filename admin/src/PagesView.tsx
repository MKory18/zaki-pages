import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowUpDown, ChevronLeft, ChevronRight, Copy, ExternalLink, GalleryHorizontal, LayoutGrid, List, Package, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { api, fmt, navigate, when } from './api.ts';
import type { OmsProduct } from '../../src/shared/oms-types.ts';

export interface PageRow {
  id: string; slug: string; name: string; productId: string | null; status: string; publishAt: number | null; updatedAt: number; hasUnpublished: boolean;
  design: string; designName: string; accent: string; thumb: string; views7: number; orders7: number; revenue7: number;
}

const STATUS: Record<string, string> = { draft: 'مسودة', published: 'منشورة', paused: 'موقوفة' };
const statusOf = (p: PageRow) => (p.hasUnpublished ? 'تعديلات غير منشورة' : p.publishAt ? 'مجدولة' : STATUS[p.status] ?? p.status);
const rate = (orders: number, views: number) => (views ? `${Math.round((orders / views) * 1000) / 10}%` : '—');
type View = 'flow' | 'grid' | 'list';
type Actions = { dup: (p: PageRow) => void; del: (p: PageRow) => void };

/** One product and the landing pages built for it: the unit the slider turns. */
interface Group { id: string; name: string; image: string; sub: string; inactive: string; accent: string; pages: PageRow[]; views: number; orders: number }
const NO_PRODUCT = '__none__';

export function PagesView({ pages, reload, onNew }: { pages: PageRow[]; reload: () => void; onNew: (productId?: string) => void }) {
  const [view, setView] = useState<View>(() => (localStorage.getItem('zp_pages_view') as View) || 'flow');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [sort, setSort] = useState<'updated' | 'orders' | 'views'>('updated');
  const [products, setProducts] = useState<OmsProduct[] | null>(null);
  const [allProducts, setAllProducts] = useState(false);
  useEffect(() => { localStorage.setItem('zp_pages_view', view); }, [view]);
  useEffect(() => { api('/products').then((r) => setProducts(r.products)).catch(() => setProducts([])); }, []);

  const s = q.trim().toLowerCase();
  const shown = useMemo(() => {
    const list = pages.filter((p) => (!status || p.status === status) && (!s || `${p.name} ${p.slug} ${p.designName}`.toLowerCase().includes(s)));
    return sort === 'updated' ? list : [...list].sort((a, b) => (sort === 'orders' ? b.orders7 - a.orders7 : b.views7 - a.views7));
  }, [pages, s, status, sort]);

  const groups = useMemo(() => {
    const byProduct = new Map<string, PageRow[]>();
    for (const p of pages.filter((x) => !status || x.status === status)) {
      const k = p.productId ?? NO_PRODUCT;
      byProduct.set(k, [...(byProduct.get(k) ?? []), p]);
    }
    const known = new Map((products ?? []).map((p) => [p.id, p]));
    const out: Group[] = [];
    const make = (id: string, list: PageRow[], prod?: OmsProduct): Group => ({
      id, pages: list, name: prod?.name ?? (id === NO_PRODUCT ? 'صفحات بدون منتج' : list[0]?.name ?? 'منتج'),
      image: prod?.images?.[0] ?? list.find((p) => p.thumb)?.thumb ?? '',
      sub: prod ? `${prod.storeName} · ${fmt(prod.basePrice)} ${prod.currency}` : id === NO_PRODUCT ? 'ما إلها منتج بنظام الطلبات' : 'المنتج مش ظاهر بنظام الطلبات',
      inactive: prod && (prod.status !== 'ACTIVE' || !prod.storeActive) ? (prod.status !== 'ACTIVE' ? 'غير نشط' : 'المتجر موقوف') : '',
      accent: list[0]?.accent ?? '#0f766e',
      views: list.reduce((n, p) => n + p.views7, 0), orders: list.reduce((n, p) => n + p.orders7, 0),
    });
    for (const [id, list] of byProduct) out.push(make(id, list, known.get(id)));
    if (allProducts && !status) for (const p of products ?? []) if (!byProduct.has(p.id)) out.push(make(p.id, [], p));
    const filtered = out.filter((g) => !s || g.name.toLowerCase().includes(s) || g.pages.some((p) => `${p.name} ${p.slug}`.toLowerCase().includes(s)));
    // Busiest products first; products without pages last; the leftover group at the very end.
    return filtered.sort((a, b) => Number(a.id === NO_PRODUCT) - Number(b.id === NO_PRODUCT) || Number(!a.pages.length) - Number(!b.pages.length)
      || (sort === 'views' ? b.views - a.views : sort === 'orders' ? b.orders - a.orders : Math.max(0, ...b.pages.map((p) => p.updatedAt)) - Math.max(0, ...a.pages.map((p) => p.updatedAt))));
  }, [pages, products, allProducts, status, s, sort]);

  const count = (st: string) => pages.filter((p) => !st || p.status === st).length;
  const actions: Actions = {
    dup: async (p) => { await api(`/pages/${p.id}/duplicate`, 'POST'); reload(); },
    del: async (p) => { if (confirm(`حذف «${p.name}» نهائيًا؟`)) { await api(`/pages/${p.id}`, 'DELETE'); reload(); } },
  };
  return <>
    <div className="pv-bar">
      <div className="pv-search"><Search size={16} /><input type="search" placeholder={view === 'flow' ? 'ابحث بالمنتج أو الصفحة' : 'ابحث بالاسم أو الرابط أو التصميم'} value={q} onChange={(e) => setQ(e.target.value)} aria-label="بحث" /></div>
      <div className="chips">{[['', 'الكل'], ['published', 'منشورة'], ['draft', 'مسودة'], ['paused', 'موقوفة']].map(([k, l]) => <button key={k} type="button" className={status === k ? 'on' : ''} onClick={() => setStatus(k)}>{l} <small>{count(k)}</small></button>)}</div>
      {/* On a phone this is an icon button: the real <select> lies invisibly over the icon, so the native picker opens on tap. */}
      <label className="pv-sort"><ArrowUpDown size={18} aria-hidden="true" /><select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} aria-label="الترتيب"><option value="updated">آخر تعديل</option><option value="orders">الأكثر طلبات</option><option value="views">الأكثر زيارات</option></select></label>
      <div className="seg view-seg" role="radiogroup" aria-label="طريقة العرض">
        {([['flow', GalleryHorizontal, 'المنتجات'], ['grid', LayoutGrid, 'كل الصفحات: شبكة'], ['list', List, 'كل الصفحات: قائمة']] as const).map(([k, Icon, l]) => <button key={k} type="button" role="radio" aria-checked={view === k} title={l} aria-label={l} className={view === k ? 'on' : ''} onClick={() => setView(k)}><Icon size={16} /></button>)}
      </div>
    </div>
    {view === 'flow' ? <>
      {products && products.length > 0 && <label className="pv-all"><input type="checkbox" checked={allProducts} onChange={(e) => setAllProducts(e.target.checked)} /> اعرض كمان المنتجات اللي ما إلها صفحة ({fmt(products.filter((p) => !pages.some((x) => x.productId === p.id)).length)})</label>}
      {groups.length === 0 ? <p className="muted pv-none">ما في منتج بهالبحث.</p> : <ProductFlow groups={groups} actions={actions} onNew={onNew} />}
    </>
      : shown.length === 0 ? <p className="muted pv-none">ما في صفحة بهالبحث.</p>
      : view === 'grid' ? <div className="pg-grid">{shown.map((p) => <PageCard key={p.id} p={p} actions={actions} />)}</div>
      : <div className="table-wrap"><table className="tbl pg-table"><thead><tr><th>الصفحة</th><th>الحالة</th><th className="num">زيارات 7 أيام</th><th className="num">طلبات 7 أيام</th><th className="num">تحويل</th><th>آخر تعديل</th><th /></tr></thead>
        <tbody>{shown.map((p) => <tr key={p.id}>
          <td><button type="button" className="tbl-link pg-row" onClick={() => navigate(`/edit/${p.id}`)}><span className="pg-mini"><Thumb src={p.thumb} name={p.name} accent={p.accent} /></span><span><b>{p.name}</b><small dir="ltr">/lp/{p.slug}</small></span></button></td>
          <td><span className={`pill ${p.status}`}>{statusOf(p)}</span></td>
          {/* data-label: the column's name, printed beside the number when the table turns into cards on a phone */}
          <td className="num" data-label="زيارات 7 أيام">{fmt(p.views7)}</td><td className="num" data-label="طلبات 7 أيام">{fmt(p.orders7)}</td><td className="num" data-label="تحويل">{rate(p.orders7, p.views7)}</td>
          <td className="muted" data-label="آخر تعديل">{when(p.updatedAt)}</td><td className="acts"><Acts p={p} actions={actions} bare /></td></tr>)}</tbody></table></div>}
  </>;
}

function Thumb({ src, name, accent }: { src: string; name: string; accent: string }) {
  return src ? <img src={src} alt="" loading="lazy" draggable={false} />
    : <span className="pg-ph" style={{ background: `linear-gradient(150deg, ${accent}, color-mix(in oklab, ${accent} 55%, #000))` }}>{name.trim().slice(0, 1)}</span>;
}

function PageCard({ p, actions }: { p: PageRow; actions: Actions }) {
  return <article className="pg-card">
    <button type="button" className="pg-shot" onClick={() => navigate(`/edit/${p.id}`)} aria-label={`تعديل ${p.name}`}><Thumb src={p.thumb} name={p.name} accent={p.accent} /><span className={`pg-st s-${p.status}`}>{statusOf(p)}</span></button>
    <div className="pg-body"><b>{p.name}</b><small dir="ltr">/lp/{p.slug}</small>{p.designName && <small>{p.designName}</small>}
      <div className="pg-stats"><span><b>{fmt(p.views7)}</b>زيارة</span><span><b>{fmt(p.orders7)}</b>طلب</span><span><b>{rate(p.orders7, p.views7)}</b>تحويل</span></div></div>
    <Acts p={p} actions={actions} />
  </article>;
}

function Acts({ p, actions, bare }: { p: PageRow; actions: Actions; bare?: boolean }) {
  return <div className={bare ? 'row' : 'pg-acts'}>
    {/* In the table the name opens the editor; on a phone, where a row is a card, this button is there too. */}
    <button type="button" className={`btn primary small${bare ? ' pg-edit' : ''}`} onClick={() => navigate(`/edit/${p.id}`)}><Pencil size={14} /> تعديل</button>
    {p.status === 'published' && <a className="icon-btn" href={`/lp/${p.slug}`} target="_blank" rel="noreferrer" aria-label="فتح الصفحة" title="فتح الصفحة"><ExternalLink size={15} /></a>}
    <button type="button" className="icon-btn" aria-label="نسخ الصفحة" title="نسخ الصفحة" onClick={() => actions.dup(p)}><Copy size={15} /></button>
    {p.status !== 'published' && <button type="button" className="icon-btn" aria-label="حذف الصفحة" title="حذف الصفحة" onClick={() => actions.del(p)}><Trash2 size={15} /></button>}
  </div>;
}

/** The product ring, and under it every landing page of the product in the centre. */
function ProductFlow({ groups, actions, onNew }: { groups: Group[]; actions: Actions; onNew: (productId?: string) => void }) {
  const [sel, setSel] = useState(0);
  const below = useRef<HTMLDivElement>(null);
  const g = groups[Math.min(sel, groups.length - 1)];
  return <>
    <Coverflow count={groups.length} label="المنتجات" onSelect={setSel}
      onOpen={() => below.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
      card={(i) => { const x = groups[i]; return <>
        <Thumb src={x.image} name={x.name} accent={x.accent} />
        <span className="cf-shade" />
        <span className={`pg-st ${x.pages.length ? 's-published' : ''}`}>{x.pages.length ? `${fmt(x.pages.length)} ${x.pages.length === 1 ? 'صفحة' : x.pages.length === 2 ? 'صفحتين' : 'صفحات'}` : 'بدون صفحة'}</span>
        {x.inactive && <span className="pg-st s-paused cf-st2">{x.inactive}</span>}
        <span className="cf-name"><b>{x.name}</b><small>{x.pages.length ? `${fmt(x.orders)} طلب · ${fmt(x.views)} زيارة` : 'اكبس لتبني إلو صفحة'}</small></span>
      </>; }}
      title={(i) => groups[i].name} />
    {g && <div className="cf-cap" key={g.id}>
      <h2>{g.name}</h2>
      <p><small>{g.sub}</small>{g.inactive && <span className="pill paused">{g.inactive}</span>}</p>
      <dl className="cf-meta">
        <div><dt>صفحات</dt><dd>{fmt(g.pages.length)}</dd></div>
        <div><dt>زيارات 7 أيام</dt><dd>{fmt(g.views)}</dd></div>
        <div><dt>طلبات</dt><dd>{fmt(g.orders)}</dd></div>
        <div><dt>تحويل</dt><dd>{rate(g.orders, g.views)}</dd></div>
      </dl>
    </div>}
    {g && <section className="prod-pages" ref={below}>
      <div className="prod-pages-h"><h3><Package size={17} /> صفحات «{g.name}»</h3>
        {g.id !== NO_PRODUCT && !g.inactive && <button type="button" className="btn primary small" onClick={() => onNew(g.id)}><Plus size={14} /> صفحة جديدة لهالمنتج</button>}</div>
      {g.pages.length === 0 ? <div className="o-empty"><Package size={26} /><b>ما في صفحة لهالمنتج بعد</b><p>{g.inactive ? 'فعّل المنتج بنظام الطلبات أول، بعدين ابنيله صفحة.' : 'اكبس «صفحة جديدة لهالمنتج» وبتختار البنية والتصميم بس.'}</p></div>
        : <div className="pg-grid">{[...g.pages].sort((a, b) => b.orders7 - a.orders7 || b.updatedAt - a.updatedAt).map((p) => <PageCard key={p.id} p={p} actions={actions} />)}</div>}
    </section>}
  </>;
}

/**
 * Cards on a ring: the centre one faces you, its neighbours tilt and recede. Drag, flick, arrow keys or the dots.
 * Positions are painted straight to the DOM each frame; React only hears which card is centred.
 * Reading runs right to left, so the next card sits to the left.
 */
function Coverflow({ count, card, title, label, onSelect, onOpen }: { count: number; card: (i: number) => ReactNode; title: (i: number) => string; label: string; onSelect: (i: number) => void; onOpen: (i: number) => void }) {
  const ROTATE = 42, DEPTH = 0.6, FALLOFF = 0.56, FADE = 0.12, GAP = 0.06, DIR = -1;
  const loop = count > 2;
  const frameRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<(HTMLDivElement | null)[]>([]);
  const pos = useRef(0), target = useRef(0), width = useRef(0), raf = useRef<number | null>(null);
  const drag = useRef<{ id: number; x: number; pos: number; v: number; t: number; moved: number } | null>(null);
  const [sel, setSelState] = useState(0);
  const setSel = useCallback((i: number) => { setSelState(i); onSelect(i); }, [onSelect]);
  const indexAt = useCallback((x: number) => ((Math.round(x) % count) + count) % count, [count]);
  const clamp = useCallback((x: number) => (loop ? x : Math.max(0, Math.min(count - 1, x))), [count, loop]);

  const paint = useCallback(() => {
    const w = width.current;
    if (!w) return;
    const pitch = w * (1 + GAP);
    cardRefs.current.forEach((el, i) => {
      if (!el || i >= count) return;
      let off = i - pos.current;
      if (loop) { off = ((off % count) + count) % count; if (off > count / 2) off -= count; }
      const dist = Math.abs(off);
      const ramp = Math.pow(dist, FALLOFF);
      const tilt = Math.min(ROTATE * ramp, 82) * Math.sign(off) * DIR;
      el.style.transform = `translateX(calc(-50% + ${off * pitch * DIR}px)) translateZ(${-DEPTH * w * ramp}px) rotateY(${-tilt}deg)`;
      const edge = loop ? Math.min(1, Math.max(0, count / 2 - dist)) : 1;
      el.style.opacity = String(Math.max(0, 1 - FADE * dist) * edge);
      el.style.zIndex = String(100 - Math.round(dist));
      el.style.pointerEvents = dist > 3.5 ? 'none' : '';
      el.classList.toggle('on', dist < 0.5);
    });
  }, [count, loop]);

  const settle = useCallback((to: number) => {
    if (raf.current !== null) cancelAnimationFrame(raf.current);
    target.current = to;
    setSel(indexAt(to));
    const step = () => {
      const rem = to - pos.current;
      if (Math.abs(rem) < 0.0004) { pos.current = to; paint(); raf.current = null; return; }
      pos.current += rem * 0.16;
      paint();
      raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
  }, [indexAt, paint, setSel]);

  const goTo = useCallback((i: number) => settle(clamp(loop ? i + Math.round((target.current - i) / count) * count : i)), [clamp, count, loop, settle]);
  const nudge = useCallback((by: number) => settle(clamp(Math.round(target.current) + by)), [clamp, settle]);

  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const measure = () => { const c = cardRefs.current[0]; if (c) { width.current = c.offsetWidth; paint(); } };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(frame);
    return () => ro.disconnect();
  }, [paint]);
  // The set changed under the ring (search, filter): start again from the first.
  useEffect(() => { pos.current = 0; target.current = 0; setSel(0); paint(); }, [count, paint, setSel]);
  useEffect(() => () => { if (raf.current !== null) cancelAnimationFrame(raf.current); }, []);

  return <div className="cf" role="region" aria-roledescription="carousel" aria-label={label}>
    <div className="cf-stage">
      <div ref={frameRef} className="cf-frame" tabIndex={0}
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button,a')) return;
          if (raf.current !== null) { cancelAnimationFrame(raf.current); raf.current = null; }
          try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* a synthetic pointer */ }
          target.current = pos.current;
          drag.current = { id: e.pointerId, x: e.clientX, pos: pos.current, v: 0, t: performance.now(), moved: 0 };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || d.id !== e.pointerId) return;
          const pitch = width.current * (1 + GAP);
          if (!pitch) return;
          const now = performance.now(), prev = pos.current;
          d.moved = Math.max(d.moved, Math.abs(e.clientX - d.x));
          // The cards follow the finger; with the ring running right to left that means moving with it, not against it.
          pos.current = clamp(d.pos + (e.clientX - d.x) / pitch);
          d.v = ((pos.current - prev) / Math.max(now - d.t, 1)) * 1000;
          d.t = now;
          const i = indexAt(pos.current);
          if (i !== sel) { setSelState(i); onSelect(i); }
          paint();
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          if (!d || d.id !== e.pointerId) return;
          drag.current = null;
          if (d.moved < 6) {
            // A tap, not a drag: the centre card opens, a side card comes to the centre.
            const el = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest<HTMLElement>('[data-i]');
            const i = el ? Number(el.dataset.i) : -1;
            if (i === indexAt(target.current)) { onOpen(i); settle(target.current); return; }
            if (i >= 0) { goTo(i); return; }
          }
          settle(clamp(Math.round(pos.current + Math.max(-2, Math.min(2, d.v * 0.18)))));
        }}
        onPointerCancel={() => { drag.current = null; settle(clamp(Math.round(pos.current))); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') { e.preventDefault(); nudge(1); }
          else if (e.key === 'ArrowRight') { e.preventDefault(); nudge(-1); }
          else if (e.key === 'Enter') onOpen(sel);
        }}>
        <div className="cf-track">
          {Array.from({ length: count }, (_, i) => <div key={i} data-i={i} ref={(n) => { cardRefs.current[i] = n; }} className="cf-card" role="group" aria-roledescription="slide" aria-label={`${title(i)}، ${i + 1} من ${count}`}>{card(i)}</div>)}
        </div>
      </div>
      {count > 1 && <>
        <button type="button" className="cf-nav prev" aria-label="السابق" onClick={() => nudge(-1)}><ChevronRight size={20} /></button>
        <button type="button" className="cf-nav next" aria-label="التالي" onClick={() => nudge(1)}><ChevronLeft size={20} /></button>
      </>}
    </div>
    {count > 1 && (count <= 24
      ? <div className="cf-dots">{Array.from({ length: count }, (_, i) => <button key={i} type="button" aria-label={`اذهب إلى ${title(i)}`} aria-current={i === sel} className={i === sel ? 'on' : ''} onClick={() => goTo(i)} />)}</div>
      : <p className="cf-count">{fmt(sel + 1)} من {fmt(count)}</p>)}
  </div>;
}

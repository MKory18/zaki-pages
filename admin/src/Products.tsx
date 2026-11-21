import { useEffect, useMemo, useState } from 'react';
import { BookOpen, CheckCircle2, ExternalLink, Image as ImageIcon, Package, Plus, Search, Sparkles, Trash2, Wand2, X } from 'lucide-react';
import { api, fmt, navigate } from './api.ts';
import { Field } from './Fields.tsx';

interface Row { id: string; name: string; image: string; status: string; storeName: string; country: string; price: number; currency: string; pages: number; livePages: number; filled: number; updatedAt: number | null }
interface Info { description: string; features: string; usage: string; ingredients: string; shipping: string; warranty: string; faq: { q: string; a: string }[] }

const FIELDS: [keyof Omit<Info, 'faq'>, string, string, number, number][] = [
  ['description', 'وصف المنتج', 'شو هو، ولمين، وشو بيميّزه', 3000, 5],
  ['features', 'المميزات والفوائد', 'كل ميزة بسطر', 2000, 4],
  ['usage', 'طريقة الاستعمال', 'كيف ومتى وقديش', 2000, 3],
  ['ingredients', 'المكونات أو المواصفات', 'المكونات، المقاسات، الخامة، الأبعاد…', 2000, 3],
  ['shipping', 'التوصيل', 'المدة والمناطق وطريقة الدفع (بدون أسعار: الأسعار من نظام الطلبات)', 1000, 2],
  ['warranty', 'الضمان والاسترجاع والتبديل', 'شروطه ومدته', 1000, 2],
];
const STATUS_AR: Record<string, string> = { ACTIVE: 'فعّال', DRAFT: 'مسودة', ARCHIVED: 'مؤرشف', INACTIVE: 'موقوف' };

/** Every product in the order system, and what the assistant should tell customers about each. */
export function Products({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [total, setTotal] = useState(7);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<'all' | 'empty' | 'done'>('all');
  const [open, setOpen] = useState(() => new URLSearchParams(location.search).get('id') ?? '');
  const [err, setErr] = useState('');
  const load = () => api<{ products: Row[]; total: number }>('/product-info').then((r) => { setRows(r.products); setTotal(r.total); }).catch((e) => setErr(e.message));
  useEffect(() => { void load(); }, []);
  const list = useMemo(() => (rows ?? []).filter((r) => (!q || r.name.includes(q.trim()))
    && (filter === 'all' || (filter === 'empty' ? r.filled === 0 : r.filled >= total))), [rows, q, filter, total]);

  return <div className="screen pr">
    <header className="screen-h"><div><h1>المنتجات</h1><p>كل منتجات نظام الطلبات. اكتب لكل منتج وصفه ومعلوماته، والمساعد الذكي بيجاوب الزباين منها بكل صفحة بتبيعه.</p></div></header>
    <div className="pr-bar">
      <label className="pr-search"><Search size={16} /><input placeholder="دوّر على منتج…" value={q} onChange={(e) => setQ(e.target.value)} /></label>
      <div className="seg" role="radiogroup" aria-label="الفلتر">
        {([['all', 'الكل'], ['empty', 'بدون معلومات'], ['done', 'مكتملة']] as const).map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={filter === k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{l}</button>)}
      </div>
    </div>
    {err && <p className="err-text">{err}</p>}
    {!rows ? !err && <div className="spinner" /> : !list.length ? <div className="empty"><Package size={28} /><b>ما في منتجات هون</b></div>
      : <div className="pr-grid">{list.map((r) => <button key={r.id} type="button" className="pr-card" onClick={() => setOpen(r.id)}>
        <span className="pr-img">{r.image ? <img src={r.image} alt="" loading="lazy" /> : <Package size={28} />}</span>
        <span className="pr-body">
          <b>{r.name}</b>
          <small>{fmt(r.price)} {r.currency} · <span className={`pr-st ${r.status === 'ACTIVE' ? 'ok' : ''}`}>{STATUS_AR[r.status] ?? r.status}</span></small>
          <small className="muted">{r.pages ? `${r.pages} صفحة هبوط${r.livePages ? ` (${r.livePages} منشورة)` : ''}` : 'ما إلو صفحات'}</small>
          <span className="pr-meter" title={`${r.filled} من ${total}`}><i style={{ width: `${Math.round((Math.min(r.filled, total) / total) * 100)}%` }} /></span>
          <small className={r.filled ? 'pr-ok' : 'muted'}>{r.filled >= total ? <><CheckCircle2 size={13} /> معلوماته مكتملة</> : r.filled ? `معلومات ${r.filled} من ${total}` : 'ما في معلومات للمساعد'}</small>
        </span>
      </button>)}</div>}
    {open && <ProductDrawer id={open} canEdit={canEdit} onClose={() => { setOpen(''); history.replaceState(null, '', '/admin/products'); }} onSaved={load} />}
  </div>;
}

function ProductDrawer({ id, canEdit, onClose, onSaved }: { id: string; canEdit: boolean; onClose: () => void; onSaved: () => void }) {
  const [data, setData] = useState<{ product: any; info: Info; pages: { id: string; name: string; slug: string; status: string }[]; images?: { product: number; review: number; recent: { id: string; url: string; kind: string }[] } } | null>(null);
  const [info, setInfo] = useState<Info | null>(null);
  const [busy, setBusy] = useState(''); const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  useEffect(() => { api(`/product-info/${id}`).then((r) => { setData(r); setInfo(r.info); }).catch((e) => setErr(e.message)); }, [id]);
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [onClose]);
  const set = (k: keyof Info, v: unknown) => { setInfo({ ...info!, [k]: v }); setMsg(''); };
  const dirty = !!data && !!info && JSON.stringify(info) !== JSON.stringify(data.info);
  const fill = async () => {
    setBusy('fill'); setErr('');
    try {
      const { info: got } = await api<{ info: Info }>(`/product-info/${id}/suggest`);
      // Only what is still empty: nothing already written is replaced.
      const next = { ...info! };
      for (const [k] of FIELDS) if (!next[k].trim() && got[k]) next[k] = got[k];
      const have = new Set(next.faq.map((f) => f.q.trim()));
      next.faq = [...next.faq, ...got.faq.filter((f) => !have.has(f.q))].slice(0, 30);
      setInfo(next); setMsg(JSON.stringify(next) === JSON.stringify(info) ? 'ما لقينا شي جديد بصفحات المنتج' : 'تعبّت الخانات الفاضية. راجعها واحفظ.');
    } catch (e) { setErr((e as Error).message); } finally { setBusy(''); }
  };
  const save = async () => {
    setBusy('save'); setErr('');
    try { const r = await api<{ info: Info }>(`/product-info/${id}`, 'PUT', info); setData({ ...data!, info: r.info }); setInfo(r.info); setMsg('انحفظ. المساعد صار يعرفه بكل صفحات هالمنتج.'); onSaved(); } catch (e) { setErr((e as Error).message); } finally { setBusy(''); }
  };
  const p = data?.product;
  const testPage = data?.pages[0];

  return <div className="as-drawer" role="dialog" aria-modal="true" aria-label={p?.name ?? 'المنتج'} onClick={(e) => e.target === e.currentTarget && onClose()}>
    <div className="as-drawer-p pr-drawer">
      <div className="as-drawer-h"><div className="pr-head">
        {p?.images?.[0] && <img src={p.images[0]} alt="" />}
        <div><b>{p?.name ?? '…'}</b>{p && <small className="muted">{p.storeName} · {fmt(p.offers?.find((o: any) => o.isDefault)?.price ?? p.basePrice)} {p.currency}</small>}</div>
      </div><button type="button" className="tb-btn" aria-label="إغلاق" onClick={onClose}><X size={18} /></button></div>
      {err && <p className="err-text">{err}</p>}
      {!info ? !err && <div className="spinner" /> : <div className="pr-form">
        {!!data!.pages.length && <div className="pr-pages"><small className="muted">صفحاته:</small>{data!.pages.map((pg) => <a key={pg.id} href={`/admin/edit/${pg.id}`} onClick={(e) => { e.preventDefault(); navigate(`/edit/${pg.id}`); }}>{pg.name}{pg.status === 'published' ? '' : ' (مسودة)'} <ExternalLink size={11} /></a>)}</div>}
        {data!.images && <div className="pr-photos">
          <div className="pr-photos-h"><b><ImageIcon size={14} /> صور للمساعد</b>
            <a href={`/admin/media?product=${encodeURIComponent(id)}`} onClick={(e) => { e.preventDefault(); navigate(`/media?product=${encodeURIComponent(id)}`); }}>{data!.images.product + data!.images.review ? 'افتحها بمكتبة الصور' : 'اربط صور من مكتبة الصور'} <ExternalLink size={11} /></a></div>
          <small className="muted">{data!.images.product + data!.images.review ? `صورة المنتج: ${data!.images.product} · رأي عميل: ${data!.images.review}. المساعد بيبعتها للزبون إذا طلب يشوف المنتج أو آراء الناس.` : 'ما في صور مربوطة بهالمنتج. اربط صوره وآراء الزباين من «مكتبة الصور» والمساعد بيبعتها بالمحادثة.'}</small>
          {!!data!.images.recent.length && <div className="pr-photos-row">{data!.images.recent.map((m) => <img key={m.id} src={m.url} alt={m.kind === 'review' ? 'رأي عميل' : 'صورة المنتج'} loading="lazy" />)}</div>}
        </div>}
        <p className="hint"><BookOpen size={13} /> المساعد بيجاوب الزبون من هالمعلومات بس، وما بيخترع شي مش مكتوب. الأسعار والعروض دايمًا من نظام الطلبات.</p>
        {canEdit && <button type="button" className="btn ghost pr-fill" disabled={!!busy} onClick={fill}><Wand2 size={15} /> {busy === 'fill' ? 'عم يجيب…' : 'املأ من صفحات هالمنتج'}</button>}
        {FIELDS.map(([k, l, h, max, rows]) => <Field key={k} label={l} hint={h}><textarea rows={rows} maxLength={max} value={info[k]} disabled={!canEdit} onChange={(e) => set(k, e.target.value)} /></Field>)}
        <div className="field"><span className="lbl">أسئلة وأجوبة</span>
          {info.faq.map((f, i) => <div key={i} className="ai-faq">
            <input placeholder="السؤال" maxLength={200} value={f.q} disabled={!canEdit} onChange={(e) => set('faq', info.faq.map((x, j) => (j === i ? { ...x, q: e.target.value } : x)))} />
            <textarea rows={2} placeholder="الجواب" maxLength={800} value={f.a} disabled={!canEdit} onChange={(e) => set('faq', info.faq.map((x, j) => (j === i ? { ...x, a: e.target.value } : x)))} />
            {canEdit && <button type="button" className="icon-btn" aria-label="احذف السؤال" onClick={() => set('faq', info.faq.filter((_, j) => j !== i))}><Trash2 size={14} /></button>}
          </div>)}
          {canEdit && info.faq.length < 30 && <button type="button" className="link-btn" onClick={() => set('faq', [...info.faq, { q: '', a: '' }])}><Plus size={14} /> سؤال جديد</button>}
        </div>
      </div>}
      {info && <div className="pr-save">
        {canEdit && <button type="button" className="btn primary" disabled={!dirty || !!busy} onClick={save}>{busy === 'save' ? 'عم يحفظ…' : 'احفظ'}</button>}
        {testPage && <button type="button" className="btn ghost" disabled={dirty} title={dirty ? 'احفظ أول' : 'محادثة تجريبية على صفحة هالمنتج'} onClick={() => navigate(`/assistant?test=${testPage.id}`)}><Sparkles size={15} /> جرّب المساعد</button>}
        {msg && <span className="as-ok">{msg}</span>}
      </div>}
    </div>
  </div>;
}

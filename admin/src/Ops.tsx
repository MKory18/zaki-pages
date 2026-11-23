import { useEffect, useState } from 'react';
import { MessageCircle, Phone, RotateCcw, Trash2, Upload } from 'lucide-react';
import { api, fmt, upload, when } from './api.ts';
import { Field } from './Fields.tsx';

const kb = (n: number) => `${Math.round(n / 1024)}KB`;

export function Leads() {
  const [list, setList] = useState<any[] | null>(null);
  const load = () => api('/leads').then((r) => setList(r.leads));
  useEffect(() => { load(); }, []);
  const set = async (id: string, status: string) => { await api(`/leads/${id}`, 'PATCH', { status }); load(); };
  if (!list) return <div className="spinner" />;
  return <div className="screen">
    <header className="screen-h"><div><h1>السلات المهجورة</h1><p>زبائن كتبوا رقمهم وما كملوا. يظهر الرقم بعد ربع ساعة من آخر كتابة، وبينبعت لخانة «السلات المهجورة» بنظام الطلبات، وينشال تلقائيًا إذا وصل طلبه.</p></div></header>
    <section className="card">{list.length === 0 ? <p className="hint">ما في سلات مهجورة الآن.</p> :
      <table className="tbl"><thead><tr><th>الزبون</th><th>الصفحة</th><th>المدينة</th><th>آخر نشاط</th><th>الحالة</th><th /></tr></thead><tbody>{list.map((l) => <tr key={l.id}>
        <td>{l.name || 'بدون اسم'}<small dir="ltr" className="mono">+{l.phone}</small></td><td>{l.page}</td><td>{l.city || '—'}</td><td>{when(l.at)}</td>
        <td><span className={`pill ${l.status === 'contacted' ? 'published' : 'draft'}`}>{l.status === 'contacted' ? 'تم التواصل' : 'جديد'}</span>
          <small className={l.inOms ? 'pr-ok' : 'muted'} title={l.omsError || undefined}>{l.inOms ? '✓ بنظام الطلبات' : l.omsError ? 'بانتظار نظام الطلبات' : 'لسا ما انبعتت'}</small></td>
        <td className="acts"><a className="icon-btn" href={`tel:+${l.phone}`} aria-label="اتصال"><Phone size={15} /></a><a className="icon-btn" href={`https://wa.me/${l.phone}`} target="_blank" rel="noopener" aria-label="واتساب"><MessageCircle size={15} /></a>
          {l.status === 'new' && <button type="button" className="btn ghost small" onClick={() => set(l.id, 'contacted')}>تم التواصل</button>}<button type="button" className="btn ghost small" onClick={() => set(l.id, 'closed')}>إغلاق</button></td>
      </tr>)}</tbody></table>}</section>
  </div>;
}

type Media = { id: string; url: string; name: string; width: number; height: number; bytes: number; original_bytes: number; product_id: string | null; kind: 'product' | 'review' | null; caption: string };
const KIND_AR = { product: 'صورة المنتج', review: 'رأي عميل' } as const;
const CAPTION_MAX = 120;

type NeedsOriginal = { src: string; name: string; width: number; pages: { id: string; name: string; slug: string }[] };

/**
 * «صور بحاجة لأصل»: pictures on live pages that were uploaded before originals were kept, so they cannot be made
 * sharper than their light copy. Uploading the original makes every width again from it; the page keeps its address.
 */
function NeedsOriginalCard() {
  const [list, setList] = useState<NeedsOriginal[] | null>(null);
  const [busy, setBusy] = useState(''); const [err, setErr] = useState('');
  const load = () => api<{ images: NeedsOriginal[] }>('/media/needs-original').then((r) => setList(r.images)).catch(() => setList([]));
  useEffect(() => { void load(); }, []);
  if (!list || list.length === 0) return null;
  const send = async (src: string, f: File | undefined) => {
    if (!f) return;
    setBusy(src); setErr('');
    try {
      const fd = new FormData(); fd.append('file', f); fd.append('src', src);
      const r = await fetch('/admin-api/media/original', { method: 'POST', body: fd, credentials: 'same-origin' });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? 'تعذر الرفع');
      await load();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(''); }
  };
  return <section className="card">
    <h3>صور بحاجة لأصل ({list.length})</h3>
    <p className="muted">هالصور انرفعت قبل ما نصير نحفظ الأصل، فما منقدر نطلع منها نسخة أوضح على الموبايلات. ارفع الصورة الأصلية (بأعلى دقة عندك) لكل وحدة، وبتتجهّز من جديد بنفس الرابط بالصفحات.</p>
    <table className="tbl"><thead><tr><th>الصورة</th><th>عرضها الحالي</th><th>بالصفحات</th><th /></tr></thead><tbody>{list.map((m) => <tr key={m.src}>
      <td><img src={m.src} alt="" width={56} height={56} style={{ objectFit: 'cover', borderRadius: 6 }} /> {m.name}</td>
      <td dir="ltr">{m.width}px</td>
      <td>{m.pages.map((p) => p.name).join('، ')}</td>
      <td><label className="btn ghost small"><Upload size={14} /> {busy === m.src ? 'عم يرفع…' : 'ارفع الأصل'}<input type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden disabled={!!busy} onChange={(e) => send(m.src, e.target.files?.[0])} /></label></td>
    </tr>)}</tbody></table>
    {err && <p className="err-text">{err}</p>}
  </section>;
}

export function MediaLibrary() {
  const [list, setList] = useState<Media[] | null>(null);
  const [products, setProducts] = useState<{ id: string; name: string }[]>([]);
  // Filters, from the link on «المنتجات» too: ?product=<id>&kind=product|review|none
  const qs = new URLSearchParams(location.search);
  const [product, setProduct] = useState(qs.get('product') ?? '');
  const [kind, setKind] = useState(qs.get('kind') ?? '');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const load = () => api<{ media: Media[] }>(`/media${product || kind ? `?${new URLSearchParams({ ...(product ? { product } : {}), ...(kind ? { kind } : {}) })}` : ''}`).then((r) => setList(r.media)).catch((e) => setErr(e.message));
  useEffect(() => { void load(); history.replaceState(null, '', `/admin/media${product || kind ? `?${new URLSearchParams({ ...(product ? { product } : {}), ...(kind ? { kind } : {}) })}` : ''}`); }, [product, kind]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { api<{ products: { id: string; name: string }[] }>('/products').then((r) => setProducts(r.products)).catch(() => {}); }, []);
  const add = async (files: FileList | null) => {
    if (!files) return;
    setBusy(true); setErr('');
    try { for (const f of Array.from(files)) await upload(f); await load(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const saved = (m: Media) => setList((l) => l?.map((x) => (x.id === m.id ? m : x)) ?? l);
  const names = new Map(products.map((p) => [p.id, p.name]));
  return <div className="screen">
    <header className="screen-h"><div><h1>مكتبة الصور</h1><p>بننحفظ الصورة الأصلية، والصفحات بتاخد منها تلقائيًا AVIF و WebP بثلاث أحجام (480 و720 و1080) حسب شاشة الزائر. اربط الصورة بمنتج (صورة المنتج أو رأي عميل) والمساعد الذكي بيقدر يبعتها للزبون بالمحادثة.</p></div>
      <label className="btn primary"><Upload size={15} /> {busy ? 'جارٍ الرفع…' : 'رفع صور'}<input type="file" multiple hidden accept="image/jpeg,image/png,image/webp,image/gif" onChange={(e) => add(e.target.files)} /></label></header>
    <NeedsOriginalCard />
    <div className="row wrap media-filter">
      <select value={product} onChange={(e) => setProduct(e.target.value)} aria-label="فلتر المنتج">
        <option value="">كل المنتجات</option>
        {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        {product && !names.has(product) && <option value={product}>{product}</option>}
      </select>
      <div className="seg" role="radiogroup" aria-label="نوع الصورة">
        {([['', 'الكل'], ['product', KIND_AR.product], ['review', KIND_AR.review], ['none', 'بدون ربط']] as const).map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{l}</button>)}
      </div>
    </div>
    {err && <p className="err-text">{err}</p>}
    {!list ? <div className="spinner" /> : list.length === 0 ? <section className="card"><p className="hint">{product || kind ? 'ما في صور بهالفلتر.' : 'ما في صور بعد.'}</p></section> :
      <div className="media-grid">{list.map((m) => <figure key={m.id}><img src={m.url} alt={m.name} loading="lazy" />
        <figcaption><small dir="ltr">{m.width}×{m.height}</small><small>{kb(m.original_bytes)} ← <b className={m.bytes > 51200 ? 'over' : ''}>{kb(m.bytes)}</b></small><button type="button" className="icon-btn" aria-label="حذف من المكتبة" onClick={async () => { await api(`/media/${m.id}`, 'DELETE'); void load(); }}><Trash2 size={14} /></button></figcaption>
        <MediaTag m={m} products={products} onSaved={saved} />
      </figure>)}</div>}
  </div>;
}

/** One image's link for the assistant: a product, a kind, a caption. Saved as soon as it changes (the caption when it loses focus). */
function MediaTag({ m, products, onSaved }: { m: Media; products: { id: string; name: string }[]; onSaved: (m: Media) => void }) {
  const [caption, setCaption] = useState(m.caption ?? '');
  const [state, setState] = useState<'' | 'saving' | 'saved' | string>('');
  useEffect(() => setCaption(m.caption ?? ''), [m.caption]);
  const save = async (patch: { productId?: string | null; kind?: 'product' | 'review'; caption?: string }) => {
    setState('saving');
    try {
      const productId = patch.productId !== undefined ? patch.productId : m.product_id;
      const r = await api<{ media: Media }>(`/media/${m.id}`, 'PATCH', { productId, kind: patch.kind ?? m.kind ?? 'product', caption: patch.caption ?? caption });
      onSaved(r.media); setState('saved');
    } catch (e) { setState((e as Error).message); }
  };
  return <div className="media-tag">
    <select value={m.product_id ?? ''} aria-label="المنتج المربوط" onChange={(e) => save({ productId: e.target.value || null })}>
      <option value="">بدون منتج</option>
      {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      {m.product_id && !products.some((p) => p.id === m.product_id) && <option value={m.product_id}>{m.product_id}</option>}
    </select>
    {m.product_id && <>
      <div className="seg small" role="radiogroup" aria-label="نوع الصورة">
        {(['product', 'review'] as const).map((k) => <button key={k} type="button" role="radio" aria-checked={m.kind === k} className={m.kind === k ? 'on' : ''} onClick={() => m.kind !== k && save({ kind: k })}>{KIND_AR[k]}</button>)}
      </div>
      <input value={caption} maxLength={CAPTION_MAX} placeholder="تعليق قصير بتقوله سارة مع الصورة (اختياري)" aria-label="تعليق الصورة" onChange={(e) => { setCaption(e.target.value); setState(''); }} onBlur={() => caption !== (m.caption ?? '') && save({ caption })} />
    </>}
    {state && <small className={state === 'saved' ? 'pr-ok' : state === 'saving' ? 'muted' : 'err-text'}>{state === 'saved' ? 'انحفظ ✓' : state === 'saving' ? 'عم يحفظ…' : state}</small>}
  </div>;
}

export function CustomCode() {
  const [pages, setPages] = useState<any[]>([]);
  const [scope, setScope] = useState('store');
  const [code, setCode] = useState<{ head: string; foot: string; versions: any[] } | null>(null);
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  useEffect(() => { api('/pages').then((r) => setPages(r.pages)); }, []);
  useEffect(() => { setCode(null); setErr(''); api(`/code?scope=${encodeURIComponent(scope)}`).then(setCode).catch((e) => setErr((e as Error).message)); }, [scope]);
  const done = (r: any, text: string) => { setCode(r); setMsg(text); setTimeout(() => setMsg(''), 2500); };
  const isStore = scope === 'store';
  return <div className="screen narrow">
    <header className="screen-h"><div><h1>الكود المخصص</h1><p>يعمل عند كل زائر في الصفحات الحية فقط، ولا يظهر في المعاينة. كل حفظ ينشئ نسخة تقدر ترجع لها.</p></div></header>
    <section className="card"><Field label="المكان"><select value={scope} onChange={(e) => setScope(e.target.value)}><option value="store">كل الصفحات</option>{pages.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
      <p className="hint">الكود يقدر يقرأ بيانات الزبون بالنموذج ويبطّئ الصفحة، وما تحط بكسل موجود بشاشة البكسل حتى ما ينعد مرتين.</p>
      {err && <p className="err-text">{err}</p>}
      {code && <>
        {isStore && <Field label="الهيدر: داخل head"><textarea className="code" dir="ltr" rows={8} spellCheck={false} value={code.head} onChange={(e) => setCode({ ...code, head: e.target.value })} /></Field>}
        <Field label={isStore ? 'الفوتر: آخر الصفحة' : 'كود هذه الصفحة: آخر الصفحة'}><textarea className="code" dir="ltr" rows={8} spellCheck={false} value={code.foot} onChange={(e) => setCode({ ...code, foot: e.target.value })} /></Field>
        <button type="button" className="btn primary" onClick={async () => { setErr(''); try { done(await api('/code', 'PUT', { scope, head: code.head, foot: code.foot }), 'تم الحفظ وتطبيقه على الصفحات'); } catch (e) { setErr((e as Error).message); } }}>حفظ</button> {msg && <span className="muted">{msg}</span>}
      </>}
    </section>
    {code && code.versions.length > 0 && <section className="card"><h3>النسخ المحفوظة</h3><table className="tbl"><tbody>{code.versions.map((v, i) => <tr key={v.id}><td>{when(v.created_at)}</td><td dir="ltr" style={{ textAlign: 'right' }}>{v.by_email}</td><td>{fmt(v.size)} حرف</td><td className="acts">{i === 0 ? <span className="muted">الحالية</span> : <button type="button" className="btn ghost small" onClick={async () => done(await api(`/code/versions/${v.id}/restore`, 'POST'), 'تم الرجوع للنسخة')}><RotateCcw size={14} /> رجوع</button>}</td></tr>)}</tbody></table></section>}
  </div>;
}

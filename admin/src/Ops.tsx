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

export function MediaLibrary() {
  const [list, setList] = useState<any[] | null>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const load = () => api('/media').then((r) => setList(r.media));
  useEffect(() => { load(); }, []);
  const add = async (files: FileList | null) => {
    if (!files) return;
    setBusy(true); setErr('');
    try { for (const f of Array.from(files)) await upload(f); await load(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  if (!list) return <div className="spinner" />;
  return <div className="screen">
    <header className="screen-h"><div><h1>مكتبة الصور</h1><p>كل صورة تتحوّل تلقائيًا إلى WebP بقياس 800 بكسل، ويستهدف الضغط أقل من 50KB.</p></div>
      <label className="btn primary"><Upload size={15} /> {busy ? 'جارٍ الرفع…' : 'رفع صور'}<input type="file" multiple hidden accept="image/jpeg,image/png,image/webp,image/gif" onChange={(e) => add(e.target.files)} /></label></header>
    {err && <p className="err-text">{err}</p>}
    {list.length === 0 ? <section className="card"><p className="hint">ما في صور بعد.</p></section> :
      <div className="media-grid">{list.map((m) => <figure key={m.id}><img src={m.url} alt={m.name} loading="lazy" /><figcaption><small dir="ltr">{m.width}×{m.height}</small><small>{kb(m.original_bytes)} ← <b className={m.bytes > 51200 ? 'over' : ''}>{kb(m.bytes)}</b></small><button type="button" className="icon-btn" aria-label="حذف من المكتبة" onClick={async () => { await api(`/media/${m.id}`, 'DELETE'); load(); }}><Trash2 size={14} /></button></figcaption></figure>)}</div>}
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

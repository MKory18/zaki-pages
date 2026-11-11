import { useEffect, useMemo, useState } from 'react';
import { Check, Copy, ExternalLink, Files, Globe, Plus, Trash2 } from 'lucide-react';
import { api, fmt, navigate, when } from './api.ts';
import { Field, ImageInput, Toggle } from './Fields.tsx';
import { STRUCTURES } from '../../src/shared/structures.ts';
import { DESIGNS } from '../../src/shared/designs.ts';
import type { OmsProduct } from '../../src/shared/oms-types.ts';

export function Pages() {
  const [pages, setPages] = useState<any[] | null>(null);
  const [wizard, setWizard] = useState(false);
  const load = () => api('/pages').then((r) => setPages(r.pages));
  useEffect(() => { load(); }, []);
  const STATUS: Record<string, string> = { draft: 'مسودة', published: 'منشورة', paused: 'موقوفة' };
  return <div className="screen">
    <header className="screen-h"><div><h1>صفحات الهبوط</h1><p>كل صفحة مربوطة بمنتج في نظام الطلبات.</p></div><button type="button" className="btn primary" onClick={() => setWizard(true)}><Plus size={16} /> صفحة جديدة</button></header>
    {pages === null ? <div className="spinner" /> : pages.length === 0 ? <div className="empty"><h3>ما في صفحات بعد</h3><p>اختر منتجًا وبنية إقناع وتصميمًا، وخلال دقيقة بتكون صفحتك جاهزة للتعديل.</p><button type="button" className="btn primary" onClick={() => setWizard(true)}>أنشئ أول صفحة</button></div> :
      <div className="table-wrap"><table className="tbl"><thead><tr><th>الصفحة</th><th>الحالة</th><th className="num">زيارات 7 أيام</th><th className="num">طلبات 7 أيام</th><th className="num">تحويل</th><th>آخر تعديل</th><th /></tr></thead>
        <tbody>{pages.map((p) => <tr key={p.id}>
          <td><button type="button" className="tbl-link" onClick={() => navigate(`/edit/${p.id}`)}><b>{p.name}</b><small dir="ltr">/lp/{p.slug}</small></button></td>
          <td><span className={`pill ${p.status}`}>{p.hasUnpublished ? 'تعديلات غير منشورة' : p.publishAt ? 'مجدولة' : STATUS[p.status]}</span></td>
          <td className="num">{fmt(p.views7)}</td><td className="num">{fmt(p.orders7)}</td><td className="num">{p.views7 ? `${fmt((p.orders7 / p.views7) * 100)}%` : '—'}</td>
          <td className="muted">{when(p.updatedAt)}</td>
          <td className="acts">
            {p.status === 'published' && <a className="icon-btn" href={`/lp/${p.slug}`} target="_blank" rel="noreferrer" aria-label="فتح الصفحة"><ExternalLink size={15} /></a>}
            <button type="button" className="icon-btn" aria-label="نسخ الصفحة" onClick={async () => { await api(`/pages/${p.id}/duplicate`, 'POST'); load(); }}><Copy size={15} /></button>
            {p.status !== 'published' && <button type="button" className="icon-btn" aria-label="حذف الصفحة" onClick={async () => { if (confirm(`حذف «${p.name}» نهائيًا؟`)) { await api(`/pages/${p.id}`, 'DELETE'); load(); } }}><Trash2 size={15} /></button>}
          </td></tr>)}</tbody></table></div>}
    {wizard && <Wizard onClose={() => setWizard(false)} />}
  </div>;
}

function Wizard({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState(0);
  const [products, setProducts] = useState<OmsProduct[] | null>(null);
  const [omsErr, setOmsErr] = useState('');
  const [productId, setProductId] = useState('');
  const [structure, setStructure] = useState(STRUCTURES[0].id);
  const [design, setDesign] = useState(DESIGNS[0].id);
  const [cat, setCat] = useState('');
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => { api('/products').then((r) => setProducts(r.products)).catch((e) => setOmsErr(e.message)); }, []);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (products ?? []).filter((p) => !q || `${p.name} ${p.sku} ${p.storeName}`.toLowerCase().includes(q));
  }, [products, query]);
  const cats = useMemo(() => [...new Set(DESIGNS.map((d) => d.category))], []);
  const create = async () => {
    setErr('');
    try {
      const prod = products?.find((p) => p.id === productId);
      const r = await api('/pages', 'POST', { name: name.trim() || prod?.name || 'صفحة جديدة', productId, structure, design });
      navigate(`/edit/${r.id}`);
    } catch (e) { setErr((e as Error).message); }
  };
  const STEPS = ['المنتج', 'البنية', 'التصميم'];
  return <div className="modal-bg" onClick={onClose}><div className="modal wide" role="dialog" aria-modal="true" aria-label="صفحة جديدة" onClick={(e) => e.stopPropagation()}>
    <header><div className="steps">{STEPS.map((s, i) => <span key={s} className={i === step ? 'on' : i < step ? 'done' : ''}>{i < step ? <Check size={13} /> : i + 1}<b>{s}</b></span>)}</div><button type="button" className="icon-btn" aria-label="إغلاق" onClick={onClose}>×</button></header>
    <div className="wiz-body">
      {step === 0 && <>
        {omsErr && <div className="banner err"><span>{omsErr}</span></div>}
        {products === null && !omsErr ? <div className="spinner" /> : <>
          <div className="prod-search"><input type="search" placeholder="ابحث بالاسم أو الرمز أو المتجر" aria-label="بحث في المنتجات" value={query} onChange={(e) => setQuery(e.target.value)} /><small>{fmt(shown.length)} من {fmt(products?.length ?? 0)} منتج في نظام الطلبات</small></div>
          {shown.length === 0 ? <p className="muted">لا يوجد منتج بهذا الاسم.</p> : <div className="prod-grid">{shown.map((p) => {
            const canSell = p.status === 'ACTIVE' && p.storeActive;
            return <button type="button" key={p.id} disabled={!canSell} title={canSell ? '' : 'فعّله في نظام الطلبات حتى تبني له صفحة'} className={`prod ${productId === p.id ? 'on' : ''}`} onClick={() => { setProductId(p.id); setName(p.name); }}>{p.images[0] ? <img src={p.images[0]} alt="" /> : <span className="noimg" />}<b>{p.name}</b><small>{p.storeName} · {p.offers.length} عروض · {fmt(p.basePrice)} {p.currency}</small>{!canSell && <span className="pill paused">{p.status !== 'ACTIVE' ? 'غير نشط' : 'المتجر موقوف'}</span>}</button>;
          })}</div>}
        </>}
      </>}
      {step === 1 && <div className="struct-grid">{STRUCTURES.map((s) => <button type="button" key={s.id} className={`struct ${structure === s.id ? 'on' : ''}`} onClick={() => setStructure(s.id)}><b>{s.name}</b><small>{s.forWhom}</small></button>)}</div>}
      {step === 2 && <>
        <Field label="اسم الصفحة"><input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></Field>
        <div className="chips"><button type="button" className={!cat ? 'on' : ''} onClick={() => setCat('')}>الكل</button>{cats.map((c) => <button type="button" key={c} className={cat === c ? 'on' : ''} onClick={() => setCat(c)}>{c}</button>)}</div>
        <div className="designs big">{DESIGNS.filter((d) => !cat || d.category === cat).map((d) => <button type="button" key={d.id} className={`design ${design === d.id ? 'on' : ''}`} onClick={() => setDesign(d.id)}><span className="design-frame"><iframe title={d.name} loading="lazy" tabIndex={-1} src={`/admin-api/design-preview/${d.id}?structure=${structure}`} /></span><span className="design-name">{d.name}{design === d.id && <Check size={13} />}</span></button>)}</div>
        {err && <p className="err-text">{err}</p>}
      </>}
    </div>
    <footer>{step > 0 && <button type="button" className="btn ghost" onClick={() => setStep(step - 1)}>السابق</button>}<span style={{ flex: 1 }} />{step < 2 ? <button type="button" className="btn primary" disabled={step === 0 && !productId} onClick={() => setStep(step + 1)}>التالي</button> : <button type="button" className="btn primary" onClick={create}>أنشئ الصفحة</button>}</footer>
  </div></div>;
}

function Bars({ data, field, label, format }: { data: any[]; field: string; label: string; format: (v: number) => string }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 560, H = 170, P = { t: 12, b: 24, l: 8, r: 42 };
  const max = Math.max(1, ...data.map((d) => d[field]));
  const niceMax = (() => { const m = 10 ** Math.floor(Math.log10(max)); const n = Math.ceil(max / m); return n * m; })();
  const n = Math.max(1, data.length);
  const step = (W - P.l - P.r) / n;
  const bw = Math.max(3, Math.min(22, step - 2));
  // RTL reading: most recent day on the left edge of time's direction is confusing in charts, so time runs right-to-left with the document.
  const x = (i: number) => W - P.r - (i + 1) * step + (step - bw) / 2;
  const y = (v: number) => P.t + (H - P.t - P.b) * (1 - v / niceMax);
  const base = H - P.b;
  const bar = (i: number, v: number) => {
    const top = y(v), r = Math.min(4, bw / 2, base - top);
    const X = x(i);
    return `M${X},${base}V${top + r}Q${X},${top} ${X + r},${top}H${X + bw - r}Q${X + bw},${top} ${X + bw},${top + r}V${base}Z`;
  };
  const d = hover != null ? data[hover] : null;
  return <figure className="chart"><figcaption><b>{label}</b></figcaption>
    <div className="chart-box" onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
        {[0, 0.5, 1].map((t) => <g key={t}><line x1={P.l} x2={W - P.r} y1={y(niceMax * t)} y2={y(niceMax * t)} stroke="#e7e5df" strokeWidth={1} /><text x={W - P.r + 6} y={y(niceMax * t) + 4} className="tick" textAnchor="start">{format(niceMax * t)}</text></g>)}
        {data.map((row, i) => row[field] > 0 && <path key={row.day} d={bar(i, row[field])} fill={hover === i ? '#0b7d73' : '#0d9488'} />)}
        {data.map((row, i) => <rect key={row.day} x={x(i) - (step - bw) / 2} y={P.t} width={step} height={H - P.t} fill="transparent" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} />)}
        {data.length > 0 && <><text x={x(0) + bw / 2} y={H - 6} className="tick" textAnchor="middle">{data[0].day.slice(5)}</text>{data.length > 1 && <text x={x(data.length - 1) + bw / 2} y={H - 6} className="tick" textAnchor="middle">{data.at(-1).day.slice(5)}</text>}</>}
      </svg>
      {d && <div className="tip" style={{ insetInlineStart: `${Math.min(80, Math.max(2, (x(hover!) / W) * 100 - 8))}%`, direction: 'rtl', left: `${Math.min(78, Math.max(2, (x(hover!) / W) * 100 - 8))}%` }}><small dir="ltr">{d.day}</small><b>{format(d[field])}</b></div>}
    </div></figure>;
}

export function Analytics() {
  const [days, setDays] = useState(30);
  const [pageId, setPageId] = useState('');
  const [a, setA] = useState<any>(null);
  const [pages, setPages] = useState<any[]>([]);
  useEffect(() => { api('/pages').then((r) => setPages(r.pages)); }, []);
  useEffect(() => { api(`/analytics?days=${days}${pageId ? `&pageId=${pageId}` : ''}`).then(setA); }, [days, pageId]);
  const sum = (k: string) => (a?.series ?? []).reduce((n: number, r: any) => n + (r[k] ?? 0), 0);
  const filled = useMemo(() => {
    if (!a) return [];
    const map = new Map(a.series.map((r: any) => [r.day, r]));
    const out: any[] = [];
    for (let i = a.days - 1; i >= 0; i--) {
      const day = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10);
      out.push(map.get(day) ?? { day, views: 0, orders: 0, revenue: 0 });
    }
    return out;
  }, [a]);
  const views = sum('views'), orders = sum('orders'), ics = sum('ics');
  const tile = (l: string, v: string, sub?: string) => <div className="tile"><span>{l}</span><b>{v}</b>{sub && <small>{sub}</small>}</div>;
  return <div className="screen">
    <header className="screen-h"><div><h1>التحليلات</h1><p>الطلبات من وقت الإرسال، والتأكيد والتسليم من أحداث نظام الطلبات.</p></div>
      <div className="filters"><select value={pageId} onChange={(e) => setPageId(e.target.value)} aria-label="الصفحة"><option value="">كل الصفحات</option>{pages.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      <div className="seg">{[7, 30, 90].map((d) => <button key={d} type="button" className={days === d ? 'on' : ''} onClick={() => setDays(d)}>{d} يوم</button>)}</div></div></header>
    {!a ? <div className="spinner" /> : <>
      <div className="tiles">{tile('الزيارات', fmt(views))}{tile('بدأوا الطلب', fmt(ics), views ? `${fmt((ics / views) * 100)}% من الزيارات` : undefined)}{tile('الطلبات', fmt(orders), views ? `${fmt((orders / views) * 100)}% تحويل` : undefined)}{tile('مؤكّدة', fmt(sum('confirmed')), orders ? `${fmt((sum('confirmed') / orders) * 100)}% من الطلبات` : undefined)}{tile('مسلّمة', fmt(sum('delivered')), orders ? `${fmt((sum('delivered') / orders) * 100)}% من الطلبات` : undefined)}{tile('ملغاة أو مرتجعة', fmt(sum('cancelled') + sum('returned')))}</div>
      <div className="charts"><Bars data={filled} field="views" label="الزيارات اليومية" format={(v) => fmt(v)} /><Bars data={filled} field="orders" label="الطلبات اليومية" format={(v) => fmt(v)} /></div>
      <div className="two">
        <section className="card"><h3>حسب الصفحة</h3>{a.pages.length === 0 ? <p className="muted">لا توجد بيانات بعد.</p> : <table className="tbl"><thead><tr><th>الصفحة</th><th className="num">زيارات</th><th className="num">طلبات</th><th className="num">تحويل</th><th className="num">مسلّمة</th></tr></thead><tbody>{a.pages.map((p: any) => <tr key={p.id}><td>{p.name}</td><td className="num">{fmt(p.views)}</td><td className="num">{fmt(p.orders)}</td><td className="num">{p.views ? `${fmt((p.orders / p.views) * 100)}%` : '—'}</td><td className="num">{fmt(p.delivered)}</td></tr>)}</tbody></table>}</section>
        <section className="card"><h3>حسب المصدر (utm_source)</h3>{a.sources.length === 0 ? <p className="muted">لا توجد بيانات بعد.</p> : <table className="tbl"><thead><tr><th>المصدر</th><th className="num">زيارات</th><th className="num">طلبات</th></tr></thead><tbody>{a.sources.map((s: any) => <tr key={s.source}><td dir="ltr" style={{ textAlign: 'right' }}>{s.source}</td><td className="num">{fmt(s.views)}</td><td className="num">{fmt(s.orders)}</td></tr>)}</tbody></table>}</section>
      </div>
      <details className="card"><summary>جدول الأرقام اليومية</summary><table className="tbl"><thead><tr><th>اليوم</th><th className="num">زيارات</th><th className="num">طلبات</th></tr></thead><tbody>{filled.filter((r) => r.views || r.orders).reverse().map((r) => <tr key={r.day}><td dir="ltr" style={{ textAlign: 'right' }}>{r.day}</td><td className="num">{fmt(r.views)}</td><td className="num">{fmt(r.orders)}</td></tr>)}</tbody></table></details>
    </>}
  </div>;
}

const PLATFORM: Record<string, string> = { META: 'ميتا', TIKTOK: 'تيك توك', SNAPCHAT: 'سناب شات', GOOGLE: 'جوجل' };

export function Pixels() {
  const [list, setList] = useState<any[] | null>(null);
  const [pages, setPages] = useState<any[]>([]);
  const [form, setForm] = useState({ platform: 'META', pixelId: '', name: '' });
  const [err, setErr] = useState('');
  const load = () => api('/pixels').then((r) => setList(r.pixels));
  useEffect(() => { load(); api('/pages').then((r) => setPages(r.pages)); }, []);
  const patch = async (id: string, body: object) => { setErr(''); try { await api(`/pixels/${id}`, 'PATCH', body); load(); } catch (e) { setErr((e as Error).message); } };
  return <div className="screen narrow">
    <header className="screen-h"><div><h1>البكسل والتحويلات</h1><p>بكسل المتصفح والتحويلات من الخادم للمنصات الأربع، بمعرّف واحد لكل طلب حتى ما ينعد مرتين.</p></div></header>
    <section className="card"><h3>إضافة بكسل</h3><div className="row wrap">
      <select value={form.platform} aria-label="المنصة" onChange={(e) => setForm({ ...form, platform: e.target.value })}>{Object.entries(PLATFORM).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      <input dir="ltr" placeholder="معرّف البكسل" value={form.pixelId} onChange={(e) => setForm({ ...form, pixelId: e.target.value })} />
      <input placeholder="اسم للتمييز" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
      <button type="button" className="btn primary" disabled={!form.pixelId} onClick={async () => { setErr(''); try { await api('/pixels', 'POST', form); setForm({ ...form, pixelId: '', name: '' }); load(); } catch (e) { setErr((e as Error).message); } }}>إضافة</button>
    </div>{err && <p className="err-text">{err}</p>}</section>
    {list?.map((p) => <section className="card" key={p.id}>
      <div className="card-h"><div><b>{p.name || PLATFORM[p.platform]}</b> <span className="pill">{PLATFORM[p.platform]}</span><small dir="ltr" className="mono">{p.pixelId}</small></div>
        <div className="row"><Toggle on={p.enabled} onChange={(v) => patch(p.id, { enabled: v })} label="مفعّل" /><button type="button" className="icon-btn" aria-label="حذف البكسل" onClick={async () => { if (confirm('حذف البكسل؟')) { await api(`/pixels/${p.id}`, 'DELETE'); load(); } }}><Trash2 size={15} /></button></div></div>
      <div className="grid2">
        <Field label="يبلّغ عن الطلب كـ"><select value={p.orderEvent} onChange={(e) => patch(p.id, { orderEvent: e.target.value })}><option value="Purchase">شراء</option><option value="Lead">عميل محتمل</option></select></Field>
        <Field label="الصفحات"><select value={p.pageIds?.[0] ?? ''} onChange={(e) => patch(p.id, { pageIds: e.target.value ? [e.target.value] : null })}><option value="">كل الصفحات</option>{pages.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
        <div className="field"><Toggle on={p.sendViewContent} onChange={(v) => patch(p.id, { sendViewContent: v })} label="مشاهدة المنتج" /></div>
        <div className="field"><Toggle on={p.sendAddToCart} onChange={(v) => patch(p.id, { sendAddToCart: v })} label="إضافة للسلة" /></div>
        <div className="field"><Toggle on={p.sendInitiateCheckout} onChange={(v) => patch(p.id, { sendInitiateCheckout: v })} label="بدء الطلب" /></div>
      </div>
      {(p.platform !== 'GOOGLE' || p.pixelId.startsWith('G-')) && <CapiBox p={p} patch={patch} />}
    </section>)}
  </div>;
}

function CapiBox({ p, patch }: { p: any; patch: (id: string, b: object) => void }) {
  const [token, setToken] = useState('');
  return <div className="sub"><h4>التحويلات من الخادم</h4>
    <div className="grid2">
      <Field label={p.platform === 'GOOGLE' ? 'API secret' : 'رمز الوصول'} hint={p.capiHint ? `محفوظ ${p.capiHint}` : 'الرمز يُخزَّن مشفّرًا ولا يعود للمتصفح'}><div className="row"><input dir="ltr" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} /><button type="button" className="btn ghost" disabled={!token} onClick={() => { patch(p.id, { capiToken: token }); setToken(''); }}>حفظ</button></div></Field>
      <Field label="متى يُرسل" hint="عند التأكيد أو التسليم، المتصفح لا يرسل الشراء ويرسله الخادم وحده"><select value={p.capiOn} onChange={(e) => patch(p.id, { capiOn: e.target.value })}><option value="created">عند إنشاء الطلب</option><option value="confirmed">عند تأكيد الطلب</option><option value="delivered">عند التسليم</option></select></Field>
      {(p.platform === 'META' || p.platform === 'TIKTOK') && <Field label="رمز الاختبار (اختياري)"><input dir="ltr" defaultValue={p.capiTestCode} onBlur={(e) => e.target.value !== p.capiTestCode && patch(p.id, { capiTestCode: e.target.value })} placeholder="TEST12345" /></Field>}
    </div></div>;
}

export function Domains() {
  const [list, setList] = useState<any[] | null>(null);
  const [pages, setPages] = useState<any[]>([]);
  const [host, setHost] = useState(''); const [pageId, setPageId] = useState('');
  const [err, setErr] = useState(''); const [msg, setMsg] = useState<Record<string, string>>({});
  const load = () => api('/domains').then((r) => setList(r.domains));
  useEffect(() => { load(); api('/pages').then((r) => setPages(r.pages)); }, []);
  return <div className="screen narrow">
    <header className="screen-h"><div><h1>النطاقات الخاصة</h1><p>النطاق لا يُخدم ولا يأخذ شهادة قبل إثبات ملكيته.</p></div></header>
    <section className="card"><h3>إضافة نطاق</h3><div className="row wrap"><input dir="ltr" placeholder="shop.example.com" value={host} onChange={(e) => setHost(e.target.value)} /><select value={pageId} aria-label="الصفحة" onChange={(e) => setPageId(e.target.value)}><option value="">اختر الصفحة</option>{pages.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select><button type="button" className="btn primary" disabled={!host || !pageId} onClick={async () => { setErr(''); try { await api('/domains', 'POST', { host, pageId }); setHost(''); load(); } catch (e) { setErr((e as Error).message); } }}>إضافة</button></div>{err && <p className="err-text">{err}</p>}</section>
    {list?.map((d) => <section className="card" key={d.id}>
      <div className="card-h"><div><Globe size={15} /> <b dir="ltr">{d.host}</b> <span className={`pill ${d.verified ? 'published' : 'draft'}`}>{d.verified ? 'موثّق' : 'بانتظار التحقق'}</span></div><div className="row"><button type="button" className="btn ghost small" onClick={async () => { const r = await api(`/domains/${d.id}/verify`, 'POST'); setMsg({ ...msg, [d.id]: r.message }); load(); }}>تحقق الآن</button><button type="button" className="icon-btn" aria-label="حذف النطاق" onClick={async () => { if (confirm('حذف النطاق؟')) { await api(`/domains/${d.id}`, 'DELETE'); load(); } }}><Trash2 size={15} /></button></div></div>
      {!d.verified && <div className="dns"><p>أضف هذا السجل عند مزوّد النطاق:</p><table className="tbl"><thead><tr><th>النوع</th><th>الاسم</th><th>القيمة</th></tr></thead><tbody><tr><td>TXT</td><td dir="ltr" className="mono">{d.txtName}</td><td dir="ltr" className="mono">{d.txtValue}</td></tr>{d.edgeCname && <tr><td>CNAME</td><td dir="ltr" className="mono">{d.host}</td><td dir="ltr" className="mono">{d.edgeCname}</td></tr>}{d.edgeIpv4 && <tr><td>A</td><td dir="ltr" className="mono">{d.host}</td><td dir="ltr" className="mono">{d.edgeIpv4}</td></tr>}</tbody></table></div>}
      {(msg[d.id] || d.lastResult) && <p className="hint">{msg[d.id] || d.lastResult}</p>}
    </section>)}
  </div>;
}

export function Settings() {
  const [s, setS] = useState<any>(null);
  const [status, setStatus] = useState<any>(null);
  const [users, setUsers] = useState<any[]>([]);
  const [nu, setNu] = useState({ email: '', password: '', role: 'editor' });
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const loadUsers = () => api('/users').then((r) => setUsers(r.users)).catch(() => {});
  useEffect(() => { api('/settings').then(setS); api('/status').then(setStatus); loadUsers(); }, []);
  if (!s) return <div className="spinner" />;
  const set = (k: string, v: unknown) => setS({ ...s, [k]: v });
  return <div className="screen narrow">
    <header className="screen-h"><div><h1>الإعدادات</h1></div></header>
    <section className="card"><h3>الربط مع نظام الطلبات</h3>{status && <div className="status"><span className={`dot ${status.oms ? 'ok' : 'bad'}`} />{status.oms ? 'متصل' : 'غير متصل'}<span className="muted">· طلبات بالطابور: {fmt(status.queued)}{status.dead ? ` · فشلت نهائيًا: ${fmt(status.dead)}` : ''}{status.failedConversions ? ` · تحويلات فشلت: ${fmt(status.failedConversions)}` : ''}</span></div>}</section>
    <section className="card"><h3>هوية الصفحات</h3>
      <div className="grid2"><Field label="الاسم"><input value={s.name ?? ''} onChange={(e) => set('name', e.target.value)} /></Field><Field label="الهاتف"><input dir="ltr" value={s.phone ?? ''} onChange={(e) => set('phone', e.target.value)} /></Field><Field label="رقم واتساب" hint="مع رمز البلد، يظهر بالزر العائم وبعد الطلب"><input dir="ltr" value={s.whatsapp ?? ''} onChange={(e) => set('whatsapp', e.target.value)} /></Field><Field label="صفحة ماسنجر" hint="اسم الصفحة أو رابطها، يظهر الزر بصفحة الشكر"><input dir="ltr" value={s.messenger ?? ''} onChange={(e) => set('messenger', e.target.value)} placeholder="m.me/yourpage" /></Field><Field label="الشعار"><ImageInput value={s.logo ?? ''} onChange={(v) => set('logo', v)} /></Field></div>
      <div className="field"><Toggle on={!!s.consentRequired} onChange={(v) => set('consentRequired', v)} label="طلب موافقة الزائر قبل تشغيل البكسل" /></div>
      <h4>الطلبات المكررة والتجريبية</h4>
      <div className="grid2"><Field label="نافذة الطلب المكرر بالساعات" hint="نفس الرقم على نفس المنتج خلال هذه المدة يُحجز ولا يصل لفريق التأكيد. 0 يوقف الفحص"><input type="number" dir="ltr" min={0} max={720} value={s.duplicateHours ?? 24} onChange={(e) => set('duplicateHours', Number(e.target.value))} /></Field><Field label="أرقام الطلبات التجريبية" hint="رقم بكل سطر. طلبات هذه الأرقام لا تصل لنظام الطلبات ولا تُحسب بالبكسل"><textarea dir="ltr" rows={3} value={(s.testPhones ?? []).join('\n')} onChange={(e) => set('testPhones', e.target.value.split('\n'))} /></Field></div>
      <button type="button" className="btn primary" onClick={async () => { setErr(''); try { setS(await api('/settings', 'PUT', s)); setMsg('تم الحفظ'); setTimeout(() => setMsg(''), 2000); } catch (e) { setErr((e as Error).message); } }}>حفظ</button> {msg && <span className="muted">{msg}</span>}{err && <p className="err-text">{err}</p>}
    </section>
    <section className="card"><h3>المستخدمون</h3>
      <table className="tbl"><tbody>{users.map((u) => <tr key={u.id}><td dir="ltr" style={{ textAlign: 'right' }}>{u.email}</td><td>{{ owner: 'مالك', publisher: 'ناشر', editor: 'محرر', viewer: 'مشاهد' }[u.role as string]}</td><td className="acts">{u.role !== 'owner' && <button type="button" className="icon-btn" aria-label="حذف المستخدم" onClick={async () => { await api(`/users/${u.id}`, 'DELETE'); loadUsers(); }}><Trash2 size={15} /></button>}</td></tr>)}</tbody></table>
      <div className="row wrap mt"><input dir="ltr" placeholder="email" value={nu.email} onChange={(e) => setNu({ ...nu, email: e.target.value })} /><input dir="ltr" type="password" autoComplete="new-password" placeholder="كلمة مرور 10 أحرف" value={nu.password} onChange={(e) => setNu({ ...nu, password: e.target.value })} /><select value={nu.role} aria-label="الدور" onChange={(e) => setNu({ ...nu, role: e.target.value })}><option value="editor">محرر</option><option value="publisher">ناشر</option><option value="viewer">مشاهد</option><option value="owner">مالك</option></select><button type="button" className="btn ghost" onClick={async () => { setErr(''); try { await api('/users', 'POST', nu); setNu({ email: '', password: '', role: 'editor' }); loadUsers(); } catch (e) { setErr((e as Error).message); } }}>إضافة</button></div>
    </section>
  </div>;
}

export { Files };

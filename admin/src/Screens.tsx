import { useEffect, useMemo, useState } from 'react';
import { Check, Files, Globe, Plus, Trash2 } from 'lucide-react';
import { api, fmt, navigate } from './api.ts';
import { PagesView, type PageRow } from './PagesView.tsx';
import { TelegramCard } from './Telegram.tsx';
import { AiKeyCard } from './AiKey.tsx';
import { OmsTokenCard } from './OmsToken.tsx';
import { DailyTable, PixelWarnings, SendLog, TestEvent, type Health } from './PixelHealth.tsx';
import { Field, ImageInput, Toggle } from './Fields.tsx';
import { STRUCTURES } from '../../src/shared/structures.ts';
import { DESIGNS } from '../../src/shared/designs.ts';
import type { OmsProduct } from '../../src/shared/oms-types.ts';

export function Pages() {
  const [pages, setPages] = useState<PageRow[] | null>(null);
  // false: closed; '': open on the product step; an id: open with that product already chosen.
  const [wizard, setWizard] = useState<string | false>(false);
  const load = () => api('/pages').then((r) => setPages(r.pages));
  useEffect(() => { load(); }, []);
  return <div className="screen pages-screen">
    <header className="screen-h"><div><h1>صفحات الهبوط</h1><p>اسحب بين منتجاتك، وتحت كل منتج صفحاته. أو بدّل لكل الصفحات كشبكة أو قائمة.</p></div><button type="button" className="btn primary" onClick={() => setWizard('')}><Plus size={16} /> صفحة جديدة</button></header>
    {pages === null ? <div className="spinner" /> : pages.length === 0 ? <div className="empty"><h3>ما في صفحات بعد</h3><p>اختر منتجًا وبنية إقناع وتصميمًا، وخلال دقيقة بتكون صفحتك جاهزة للتعديل.</p><button type="button" className="btn primary" onClick={() => setWizard('')}>أنشئ أول صفحة</button></div> :
      <PagesView pages={pages} reload={load} onNew={(id) => setWizard(id ?? '')} />}
    {wizard !== false && <Wizard productId={wizard} onClose={() => setWizard(false)} />}
  </div>;
}

function Wizard({ onClose, productId: preset = '' }: { onClose: () => void; productId?: string }) {
  const [step, setStep] = useState(preset ? 1 : 0);
  const [products, setProducts] = useState<OmsProduct[] | null>(null);
  const [omsErr, setOmsErr] = useState('');
  const [productId, setProductId] = useState(preset);
  const [structure, setStructure] = useState(STRUCTURES[0].id);
  const [design, setDesign] = useState(DESIGNS[0].id);
  const [cat, setCat] = useState('');
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => { api('/products').then((r) => { setProducts(r.products); const p = r.products.find((x: OmsProduct) => x.id === preset); if (p) setName(p.name); }).catch((e) => setOmsErr(e.message)); }, []);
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
      {step === 1 && <div className="struct-grid">{STRUCTURES.map((s) => <button type="button" key={s.id} className={`struct ${structure === s.id ? 'on' : ''}`} onClick={() => { setStructure(s.id); if (s.design) { setDesign(s.design); setCat(''); } }}><b>{s.name}</b><small>{s.forWhom}</small></button>)}</div>}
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

const PLATFORM: Record<string, string> = { META: 'ميتا', TIKTOK: 'تيك توك', SNAPCHAT: 'سناب شات', GOOGLE: 'جوجل' };

export function Pixels() {
  const [list, setList] = useState<any[] | null>(null);
  const [pages, setPages] = useState<any[]>([]);
  const [form, setForm] = useState({ platform: 'META', pixelId: '', name: '' });
  const [err, setErr] = useState('');
  const [health, setHealth] = useState<Record<string, Health>>({});
  const loadHealth = () => api('/pixels/health').then((r) => setHealth(Object.fromEntries(r.pixels.map((h: Health) => [h.id, h])))).catch(() => {});
  const load = () => { loadHealth(); return api('/pixels').then((r) => setList(r.pixels)); };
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
      {health[p.id] && <PixelWarnings warnings={health[p.id].warnings} />}
      <div className="grid2">
        <Field label="يبلّغ عن الطلب كـ"><select value={p.orderEvent} onChange={(e) => patch(p.id, { orderEvent: e.target.value })}><option value="Purchase">شراء</option><option value="Lead">عميل محتمل</option></select></Field>
        <Field label="الصفحات"><select value={p.pageIds?.[0] ?? ''} onChange={(e) => patch(p.id, { pageIds: e.target.value ? [e.target.value] : null })}><option value="">كل الصفحات</option>{pages.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
        <div className="field"><Toggle on={p.sendViewContent} onChange={(v) => patch(p.id, { sendViewContent: v })} label="مشاهدة المنتج" /></div>
        <div className="field"><Toggle on={p.sendAddToCart} onChange={(v) => patch(p.id, { sendAddToCart: v })} label="إضافة للسلة" /></div>
        <div className="field"><Toggle on={p.sendInitiateCheckout} onChange={(v) => patch(p.id, { sendInitiateCheckout: v })} label="بدء الطلب" /></div>
      </div>
      {(p.platform !== 'GOOGLE' || p.pixelId.startsWith('G-')) && <CapiBox p={p} patch={patch} />}
      {p.platform === 'META' && p.capiHint && <TestEvent pixelId={p.id} savedCode={p.capiTestCode} onDone={loadHealth} />}
      {health[p.id] && (p.capiHint || health[p.id].lastSends.length > 0) && <details className="sub"><summary><b>المتصفح مقابل الخادم، آخر 14 يوم</b></summary><DailyTable days={health[p.id].daily} /></details>}
      {health[p.id] && (p.capiHint || health[p.id].lastSends.length > 0) && <details className="sub"><summary><b>سجل الإرسال من الخادم</b></summary><SendLog sends={health[p.id].lastSends} /></details>}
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

export function Settings({ owner = false }: { owner?: boolean }) {
  const [s, setS] = useState<any>(null);
  const [status, setStatus] = useState<any>(null);
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  useEffect(() => { api('/settings').then(setS); api('/status').then(setStatus); }, []);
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
    {owner && <OmsTokenCard />}
    {owner && <AiKeyCard />}
    {owner && <TelegramCard />}
  </div>;
}

export { Files };

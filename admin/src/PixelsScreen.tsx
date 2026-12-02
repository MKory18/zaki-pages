// «بكسل الإعلانات»: the same screen as the OMS's (TrackingPixelsSection + CustomConversionsCard), in this kit.
// One card for the pixels (platform tabs, a row per pixel: where it runs, what an order is reported as, the two
// earlier events, a status line); one for the custom conversions (the Meta token, checked with Meta before it is
// kept; the moments; how to switch it on) and the OMS order-status hook they listen on.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, Copy, KeyRound, Pencil, PlugZap, PlusCircle, Radar, RefreshCw, Target, Trash2 } from 'lucide-react';
import { api, ApiError, fmt } from './api.ts';
import { DailyTable, PixelWarnings, SendLog, TestEvent, type Health } from './PixelHealth.tsx';

type Platform = 'META' | 'TIKTOK' | 'SNAPCHAT' | 'GOOGLE';
interface Status { lastAt: number | null; lastEvent: string | null; lastOk: boolean | null; today: number; failedToday: number; late: number; reason: string | null }
interface PixelRow {
  id: string; platform: Platform; pixelId: string; name: string; enabled: boolean; pageIds: string[] | null; scope: 'ALL' | 'LANDING' | 'PAGES' | 'COUNTRY'; country: string | null;
  /** The one store it fires in; null: every store (a pixel from before stores, until given to one). */
  store: string | null;
  orderEvent: 'Purchase' | 'Lead'; sendViewContent: boolean; sendInitiateCheckout: boolean; capiOn: string; capiTestCode: string; capiHint: string; capiDataset: string; status: Status;
}
interface PageOpt { id: string; name: string; kind: string }
interface Country { code: string; name: string }
interface StoreOpt { id: string; name: string; country: string; countryName: string }
type Msg = { ok: boolean; text: string } | null;

/** What Meta says the token is (`debug_token`) — never the token itself. */
interface TokenDiagnostic { app: string | null; type: string | null; valid: boolean | null; scopes: string[]; expiresAt: number | null; business: string | null }

/**
 * 21/11: why a token was kept or refused, in plain words — the app it belongs to, its kind, its permissions and its
 * expiry, as Meta reports them. «(#100) Missing Permission» alone told the owner nothing.
 */
function TokenDiagnosticBox({ d }: { d: TokenDiagnostic }) {
  const kind = d.type === 'SYSTEM_USER' ? 'مستخدم نظام (SYSTEM_USER)' : d.type === 'USER' ? 'مستخدم عادي (USER) — ينتهي ويتعطّل مع كلمة السر' : d.type ?? '—';
  const expiry = d.expiresAt === 0 ? 'لا ينتهي' : d.expiresAt ? new Date(d.expiresAt * 1000).toLocaleDateString('ar', { dateStyle: 'medium', numberingSystem: 'latn' } as Intl.DateTimeFormatOptions) : '—';
  return <div className="px-box px-diag" role="note">
    <p className="px-label"><Radar size={15} /> ماذا تقول ميتا عن هذا الرمز</p>
    <dl className="px-diag-list">
      <dt>التطبيق</dt><dd dir="auto">{d.app ?? '—'}</dd>
      <dt>النوع</dt><dd>{kind}</dd>
      {d.business && <><dt>البزنس</dt><dd dir="ltr" className="mono">{d.business}</dd></>}
      <dt>صالح</dt><dd>{d.valid === null ? '—' : d.valid ? 'نعم' : 'لا'}</dd>
      <dt>الصلاحيات</dt><dd dir="ltr" className="mono">{d.scopes.length ? d.scopes.join(', ') : '—'}</dd>
      <dt>الانتهاء</dt><dd>{expiry}</dd>
    </dl>
  </div>;
}

const PLATFORMS: { key: Platform; label: string; placeholder: string; mark: string; bg: string; fg: string }[] = [
  { key: 'META', label: 'Meta', placeholder: '123456789012345', mark: 'f', bg: '#1877f2', fg: '#fff' },
  { key: 'TIKTOK', label: 'TikTok', placeholder: 'C4ABCD1234567890', mark: '♪', bg: '#000', fg: '#fff' },
  { key: 'SNAPCHAT', label: 'Snapchat', placeholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx', mark: '👻', bg: '#fffc00', fg: '#000' },
  { key: 'GOOGLE', label: 'Google', placeholder: 'G-XXXXXXXXXX أو AW-123456789/التسمية', mark: 'G', bg: '#fff', fg: '#4285f4' },
];

/** One select over the three kinds of answer to «where does it run», like the OMS's WherePicker. */
const scopeValue = (p: Pick<PixelRow, 'scope' | 'pageIds' | 'country'>) =>
  p.scope === 'PAGES' ? (p.pageIds?.length === 1 ? `PAGE:${p.pageIds[0]}` : 'PAGES:many') : p.scope === 'COUNTRY' ? `COUNTRY:${p.country}` : p.scope;
function scopeBody(v: string): object {
  const [kind, id] = v.split(':');
  if (kind === 'PAGE') return { scope: 'PAGES', pageIds: [id] };
  if (kind === 'COUNTRY') return { scope: 'COUNTRY', country: id };
  return { scope: kind === 'LANDING' ? 'LANDING' : 'ALL' };
}
function ScopePicker({ value, pages, countries, many, onChange, disabled }: { value: string; pages: PageOpt[]; countries: Country[]; many?: number; onChange: (v: string) => void; disabled?: boolean }) {
  return <select aria-label="أين يعمل" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
    <option value="ALL">كل صفحات البيع</option>
    <option value="LANDING">صفحات الهبوط فقط</option>
    {many ? <option value="PAGES:many">صفحات مختارة ({fmt(many)})</option> : null}
    {pages.length > 0 && <optgroup label="صفحة واحدة">{pages.map((p) => <option key={p.id} value={`PAGE:${p.id}`}>{p.name}</option>)}</optgroup>}
    {countries.length > 0 && <optgroup label="صفحات بلد واحد">{countries.map((c) => <option key={c.code} value={`COUNTRY:${c.code}`}>{c.name}</option>)}</optgroup>}
  </select>;
}

const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60_000);
  return m < 1 ? 'الآن' : m < 60 ? `قبل ${fmt(m)} د` : m < 1440 ? `قبل ${fmt(Math.round(m / 60))} س` : `قبل ${fmt(Math.round(m / 1440))} يوم`;
};

function StatusLine({ s, p }: { s: Status; p: PixelRow }) {
  if (!s.lastAt && !s.late) {
    return <p className="px-status muted">{p.platform === 'META' && !p.capiHint ? 'يعمل من المتصفح فقط — الخادم لا يرسل شيئاً لهذا البكسل بعد.' : 'لم يُرسل الخادم أي حدث بعد.'}</p>;
  }
  return <p className="px-status">
    {s.lastAt && <span>آخر حدث: <b dir="ltr">{s.lastEvent}</b> {ago(s.lastAt)}</span>}
    <span>اليوم <b>{fmt(s.today)}</b></span>
    {s.late > 0 && <span className="px-warn">متأخّر {fmt(s.late)}</span>}
    {s.failedToday > 0 && <span className="px-bad">فشل {fmt(s.failedToday)}{s.reason ? `: ${s.reason}` : ''}</span>}
    {s.failedToday === 0 && s.lastOk === false && s.reason && <span className="px-bad">آخر إرسال فشل: {s.reason}</span>}
  </p>;
}

export function PixelsScreen() {
  const [pixels, setPixels] = useState<PixelRow[] | null>(null);
  const [pages, setPages] = useState<PageOpt[]>([]);
  const [countries, setCountries] = useState<Country[]>([]);
  const [stores, setStores] = useState<StoreOpt[]>([]);
  const [health, setHealth] = useState<Record<string, Health>>({});
  const load = useCallback(async () => {
    try {
      const r = await api('/pixels');
      setPixels(r.pixels); setPages(r.pages ?? []); setCountries(r.countries ?? []); setStores(r.stores ?? []);
    } catch { setPixels([]); }
    api('/pixels/health').then((r) => setHealth(Object.fromEntries(r.pixels.map((h: Health) => [h.id, h])))).catch(() => {});
  }, []);
  useEffect(() => { void load(); }, [load]);
  return <div className="screen narrow">
    <header className="screen-h"><div><h1>بكسل الإعلانات</h1><p>البكسلات التي تحمّلها صفحاتك، وما يُرسله الخادم بعد الطلب — في مكان واحد.</p></div></header>
    <TrackingCard pixels={pixels} pages={pages} countries={countries} stores={stores} health={health} reload={load} />
    <CustomConversionsCard pixels={pixels} reload={load} />
  </div>;
}

function TrackingCard({ pixels, pages, countries, stores, health, reload }: { pixels: PixelRow[] | null; pages: PageOpt[]; countries: Country[]; stores: StoreOpt[]; health: Record<string, Health>; reload: () => Promise<void> }) {
  const [platform, setPlatform] = useState<Platform>('META');
  const [newId, setNewId] = useState('');
  const [newWhere, setNewWhere] = useState('ALL');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [open, setOpen] = useState<string | null>(null);
  const counts = useMemo(() => { const o: Record<string, number> = {}; for (const p of pixels ?? []) o[p.platform] = (o[p.platform] ?? 0) + 1; return o; }, [pixels]);
  const meta = PLATFORMS.find((p) => p.key === platform)!;
  const rows = (pixels ?? []).filter((p) => p.platform === platform);

  const send = async (path: string, method: string, body: object | undefined, ok: string) => {
    setMsg(null);
    try { await api(path, method, body); setMsg({ ok: true, text: ok }); await reload(); return true; }
    catch (e) { setMsg({ ok: false, text: (e as Error).message || 'تعذر الحفظ' }); return false; }
  };
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try {
      const p = await api('/pixels', 'POST', { platform, pixelId: newId.trim(), name: `${meta.label} ${(counts[platform] ?? 0) + 1}` });
      if (newWhere !== 'ALL') await api(`/pixels/${p.id}`, 'PATCH', scopeBody(newWhere));
      setNewId(''); setMsg({ ok: true, text: 'أُضيف البكسل.' }); await reload();
    } catch (err) { setMsg({ ok: false, text: (err as Error).message }); } finally { setBusy(false); }
  };
  const rename = async (p: PixelRow) => {
    const name = prompt('اسم البكسل', p.name);
    if (!name || name.trim() === p.name) return;
    await send(`/pixels/${p.id}`, 'PATCH', { name: name.trim().slice(0, 60) }, 'حُفظ الاسم.');
  };
  const remove = async (p: PixelRow) => {
    if (!confirm(`حذف البكسل «${p.name}»؟ يتوقف تحميله على صفحاتك فوراً. التحويلات المخصّصة المربوطة به تُحذف معه.`)) return;
    await send(`/pixels/${p.id}`, 'DELETE', undefined, 'حُذف البكسل.');
  };

  return <section className="card px-card">
    <div className="px-title"><Radar size={17} /><h3>بكسل الإعلانات</h3></div>
    <p className="muted px-lead">البكسلات تعمل على صفحات البيع وحدها — صفحات الهبوط وصفحات المتجر — ولا تُحمَّل أبداً داخل لوحة التحكم ولا في المعاينة.{stores.length > 1 && ' كل بكسل لمتجر واحد: البكسل اللي بتضيفه هون بيشتغل على صفحات المتجر المختار فوق بس.'}</p>
    <div className="banner warn px-banner"><AlertTriangle size={16} /><span>كل بكسل إضافي سكربت آخر يحمّله متصفح الزبون قبل أن تكتمل الصفحة — أضف ما تحتاجه فعلاً، وعطّل ما لم تعد تستعمله بدل أن تتركه يعمل.</span></div>
    <div className="px-tabs" role="tablist">
      {PLATFORMS.map((p) => <button key={p.key} type="button" role="tab" aria-selected={p.key === platform} className={`px-tab${p.key === platform ? ' on' : ''}`} onClick={() => { setPlatform(p.key); setNewId(''); setMsg(null); }}>
        <span className="px-mark" style={{ background: p.bg, color: p.fg }} aria-hidden>{p.mark}</span>{p.label}
        {counts[p.key] ? <span className="px-count">{fmt(counts[p.key])}</span> : null}
      </button>)}
    </div>
    {pixels === null ? <div className="spinner" /> : <div className="px-list">
      {rows.length === 0 && <p className="px-empty">لا بكسل {meta.label} بعد.</p>}
      {rows.map((p) => <div key={p.id} className="px-row" data-testid="pixel-row">
        <div className="px-main">
          <span className={`dot ${p.enabled ? 'ok' : ''}`} title={p.enabled ? 'يعمل' : 'معطّل'} />
          <div className="px-name"><b>{p.name}</b><small dir="ltr" className="mono">{p.pixelId}</small>{p.store === null && stores.length > 1 && <small className="cc-code">كل المتاجر</small>}</div>
          <div className="px-acts">
            <button type="button" className="btn small ghost" onClick={() => void send(`/pixels/${p.id}`, 'PATCH', { enabled: !p.enabled }, p.enabled ? 'عُطّل البكسل.' : 'فُعّل البكسل.')}>{p.enabled ? 'تعطيل' : 'تفعيل'}</button>
            <button type="button" className="icon-btn" aria-label="تعديل الاسم" title="تعديل الاسم" onClick={() => void rename(p)}><Pencil size={15} /></button>
            <button type="button" className="icon-btn" aria-label="حذف" title="حذف" onClick={() => void remove(p)}><Trash2 size={15} /></button>
          </div>
        </div>
        <div className="px-ctrls">
          <ScopePicker value={scopeValue(p)} pages={pages} countries={countries} many={p.scope === 'PAGES' && (p.pageIds?.length ?? 0) > 1 ? p.pageIds!.length : 0}
            onChange={(v) => void send(`/pixels/${p.id}`, 'PATCH', scopeBody(v), 'حُفظ.')} />
          <select aria-label="الهدف عند الطلب" title="بماذا يُبلَّغ هذا البكسل حين يصل طلب" value={p.orderEvent} onChange={(e) => void send(`/pixels/${p.id}`, 'PATCH', { orderEvent: e.target.value }, 'حُفظ.')}>
            <option value="Purchase">الطلب = شراء</option><option value="Lead">الطلب = عميل محتمل</option>
          </select>
          <label className="px-check"><input type="checkbox" checked={p.sendViewContent} onChange={(e) => void send(`/pixels/${p.id}`, 'PATCH', { sendViewContent: e.target.checked }, 'حُفظ.')} /> مشاهدة المنتج</label>
          <label className="px-check"><input type="checkbox" checked={p.sendInitiateCheckout} onChange={(e) => void send(`/pixels/${p.id}`, 'PATCH', { sendInitiateCheckout: e.target.checked }, 'حُفظ.')} /> بدء الطلب</label>
          {p.store === null && stores.length > 1 && <select aria-label="المتجر" title="بكسل من قبل المتاجر بيشتغل على كل المتاجر: اختار متجره" value="" onChange={(e) => { if (e.target.value && confirm('بعد ما تختار المتجر، البكسل بيشتغل على صفحات هالمتجر بس، وما بيرجع لكل المتاجر.')) void send(`/pixels/${p.id}`, 'PATCH', { store: e.target.value }, 'صار البكسل لهالمتجر.'); }}>
            <option value="">كل المتاجر — اختار متجره…</option>
            {stores.map((st) => <option key={st.id} value={st.id}>{st.name} ({st.countryName})</option>)}
          </select>}
        </div>
        <StatusLine s={p.status} p={p} />
        {health[p.id] && <PixelWarnings warnings={health[p.id].warnings.filter((w) => w.code !== 'no_token')} />}
        <button type="button" className="link-btn px-more" aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? null : p.id)}><ChevronDown size={14} className={open === p.id ? 'rot' : ''} /> التفاصيل والفحص</button>
        {open === p.id && <PixelDetails p={p} health={health[p.id]} send={send} />}
      </div>)}
      <form onSubmit={add} className="px-add">
        <input dir="ltr" value={newId} onChange={(e) => setNewId(e.target.value)} placeholder={meta.placeholder} maxLength={64} disabled={busy} aria-label={`رقم بكسل ${meta.label}`} />
        <ScopePicker value={newWhere} pages={pages} countries={countries} onChange={setNewWhere} />
        <button type="submit" className="btn ghost" disabled={busy || !newId.trim()}><PlusCircle size={16} /> أضف</button>
      </form>
      {msg && <p className={msg.ok ? 'as-ok' : 'err-text'} role="status">{msg.text}</p>}
    </div>}
  </section>;
}

/** What used to be the whole card: the server token for the other platforms, the test event, the log and the daily table. */
function PixelDetails({ p, health, send }: { p: PixelRow; health?: Health; send: (path: string, method: string, body: object | undefined, ok: string) => Promise<boolean> }) {
  const [token, setToken] = useState('');
  const canServer = p.platform !== 'GOOGLE' || p.pixelId.startsWith('G-');
  return <div className="px-details">
    {p.capiOn !== 'created' && <div className="note">حدث الطلب يُرسل من الخادم عند {p.capiOn === 'confirmed' ? 'تأكيد الطلب' : 'التسليم'} (إعداد سابق)، والمتصفح لا يرسله.{' '}
      <button type="button" className="link-btn" onClick={() => void send(`/pixels/${p.id}`, 'PATCH', { capiOn: 'created' }, 'صار حدث الطلب يُرسل لحظة الطلب، من المتصفح والخادم بنفس الرقم.')}>أرسله لحظة الطلب</button>
      <span className="hint"> — للتأكيد والتسليم استعمل «التحويلات المخصّصة» تحت.</span></div>}
    {p.platform !== 'META' && canServer && <div className="field"><label>{p.platform === 'GOOGLE' ? 'API secret للخادم' : 'رمز الوصول للخادم'}</label>
      <div className="row"><input dir="ltr" type="password" name="zp-server-access-key" autoComplete="new-password" data-lpignore="true" data-1p-ignore="true" value={token} placeholder={p.capiHint ? `محفوظ ${p.capiHint}` : ''} onChange={(e) => setToken(e.target.value)} />
        <button type="button" className="btn ghost" disabled={!token} onClick={async () => { if (await send(`/pixels/${p.id}`, 'PATCH', { capiToken: token }, 'حُفظ الرمز.')) setToken(''); }}>حفظ</button></div>
      <p className="hint">يُخزَّن مشفّراً ولا يعود للمتصفح. الخادم يرسل حدث الطلب بنفس رقم حدث المتصفح.</p></div>}
    {p.platform === 'META' && p.capiHint && <TestEvent pixelId={p.id} savedCode={p.capiTestCode} onDone={() => {}} />}
    {health && (p.capiHint || health.lastSends.length > 0) && <>
      <details className="sub"><summary><b>المتصفح مقابل الخادم، آخر 14 يوم</b></summary><DailyTable days={health.daily} /></details>
      <details className="sub"><summary><b>سجل الإرسال من الخادم</b></summary><SendLog sends={health.lastSends} /></details>
    </>}
  </div>;
}

// ── التحويلات المخصّصة ──
interface Moment { value: 'submit' | 'confirmed' | 'delivered_paid'; label: string; hint: string; suggested: string }
interface Conversion { id: string; name: string; eventName: string; moment: Moment['value']; enabled: boolean; pixel: { id: string; name: string; pixelId: string; connected: boolean }; stats: { sent: number; pending: number; failed: number; late: number }; shared?: boolean }

function CustomConversionsCard({ pixels, reload }: { pixels: PixelRow[] | null; reload: () => Promise<void> }) {
  const metaPixels = useMemo(() => (pixels ?? []).filter((p) => p.platform === 'META'), [pixels]);
  const [pixelId, setPixelId] = useState('');
  const [conversions, setConversions] = useState<Conversion[]>([]);
  const [moments, setMoments] = useState<Moment[]>([]);
  const [token, setToken] = useState('');
  const [dataset, setDataset] = useState<string | null>(null);
  const [testCode, setTestCode] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<Msg>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ moment: '' as Moment['value'] | '', name: '', eventName: '' });
  const [howOpen, setHowOpen] = useState(false);
  const loadConv = useCallback(() => api('/conversions').then((r) => { setConversions(r.conversions); setMoments(r.options.moments); }).catch(() => {}), []);
  useEffect(() => { void loadConv(); }, [loadConv]);
  useEffect(() => { if (!pixelId && metaPixels[0]) setPixelId(metaPixels[0].id); }, [metaPixels, pixelId]);
  const pixel = metaPixels.find((p) => p.id === pixelId) ?? null;
  const connected = !!pixel?.capiHint;
  const ds = dataset ?? pixel?.capiDataset ?? '';
  const tc = testCode ?? pixel?.capiTestCode ?? '';
  const mine = conversions.filter((c) => c.pixel.id === pixelId);
  const showForm = adding || mine.length === 0;
  const labelOf = (m: string) => moments.find((x) => x.value === m)?.label ?? m;

  const act = async (what: string, fn: () => Promise<string>) => {
    setBusy(what); setMsg(null);
    try { const text = await fn(); setMsg({ ok: true, text }); await reload(); await loadConv(); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message || 'تعذر الحفظ' }); } finally { setBusy(''); }
  };
  const capi = (body: object) => api(`/pixels/${pixel!.id}/capi`, 'PUT', body);
  // Shown after «اربط», kept or refused: Meta's own view of the token (app, kind, permissions, expiry).
  const [diag, setDiag] = useState<TokenDiagnostic | null>(null);
  const saveToken = () => act('token', async () => {
    setDiag(null);
    try {
      const r = await capi({ token: token.trim(), ...(ds.trim() ? { datasetId: ds.trim() } : {}) });
      setDiag(r.diagnostic ?? null);
      setToken(''); setDataset(null);
      return `ربط ✓ — وصل حدث التحقق «ZakiVerify» إلى ميتا (يظهر في Test Events بالرمز ZAKIVERIFY).`;
    } catch (e) {
      if (e instanceof ApiError && e.data?.diagnostic) setDiag(e.data.diagnostic as TokenDiagnostic);
      throw e;
    }
  });
  const pick = (m: Moment) => setForm((f) => ({ moment: m.value, name: f.name || m.label, eventName: f.eventName && !moments.some((x) => x.suggested === f.eventName) ? f.eventName : m.suggested }));
  const ready = !!form.moment && form.name.trim().length >= 2 && form.eventName.trim().length >= 3;

  return <section className="card px-card">
    <div className="px-title"><Target size={17} /><h3>التحويلات المخصّصة</h3></div>
    <p className="muted px-lead">البكسل أعلاه يُطلق حدثه لحظة تعبئة النموذج. هنا تختار أنت لحظة أخرى من رحلة الطلب — التأكيد أو الاستلام — ويرسلها خادمنا إلى ميتا باسم حدث خاصّ بها. البكسل لا يتغيّر، ولا ازدواج في العدّ. تُرسَل طلبات صفحاتك وحدها، ولبكسل صفحتها فقط.</p>
    {pixels === null ? <div className="spinner" /> : metaPixels.length === 0 ? <p className="px-box muted">أضف بكسل ميتا أعلاه أولاً — التحويل يُرسَل إلى بكسل بعينه.</p> : <>
      {metaPixels.length > 1 && <select className="px-pick" value={pixelId} aria-label="البكسل" onChange={(e) => { setPixelId(e.target.value); setDataset(null); setTestCode(null); }}>
        {metaPixels.map((p) => <option key={p.id} value={p.id}>{p.name} — {p.pixelId}</option>)}</select>}
      <div className="px-box">
        {connected ? <>
          <p className="as-ok"><CheckCircle2 size={15} /> واجهة التحويلات مربوطة <span dir="ltr" className="mono muted">{pixel!.capiHint}</span>
            <button type="button" className="icon-btn" aria-label="فصل" title="فصل" onClick={() => { if (confirm(`فصل واجهة التحويلات عن «${pixel!.name}»؟ التحويلات المعرَّفة والـ Dataset يبقون كما هم، لكن الإرسال يتوقف حتى تضيف رمزاً جديداً.`)) void act('rm', async () => { await capi({ remove: true }); return 'فُصلت واجهة التحويلات.'; }); }}><Trash2 size={15} /></button></p>
          <div className="field"><label>رمز الاختبار (اختياري)</label>
            <div className="row"><input dir="ltr" name="zp-capi-test-code" autoComplete="off" data-lpignore="true" data-1p-ignore="true" value={tc} placeholder="TEST12345" onChange={(e) => setTestCode(e.target.value)} />
              <button type="button" className="btn small ghost" disabled={busy === 'test'} onClick={() => void act('test', async () => { await capi({ testCode: tc.trim() }); setTestCode(null); return tc.trim() ? 'وضع الاختبار مفعّل — الأحداث تظهر في Test Events ولا تُحتسب تحويلات. امسح الرمز حين تنتهي.' : 'أُوقف وضع الاختبار. الأحداث تُحتسب الآن.'; })}>حفظ</button></div>
            <p className="hint">من Events Manager ← Test Events. حين يكون موجوداً تظهر الأحداث في لوحة الاختبار و<b>لا تُحتسب تحويلات</b> — فامسحه حين تنتهي.</p></div>
          <div className="field"><label>Dataset ID (اختياري)</label>
            <div className="row"><input dir="ltr" inputMode="numeric" name="zp-capi-dataset-no" autoComplete="off" data-lpignore="true" data-1p-ignore="true" value={ds} placeholder={pixel!.pixelId} onChange={(e) => setDataset(e.target.value.replace(/\D/g, ''))} />
              <button type="button" className="btn small ghost" disabled={busy === 'ds' || ds === (pixel!.capiDataset ?? '')} onClick={() => void act('ds', async () => { await capi({ datasetId: ds.trim() }); setDataset(null); return ds.trim() ? `الأحداث تذهب الآن إلى الـ Dataset ${ds.trim()}.` : 'الأحداث تذهب إلى البكسل نفسه.'; })}>حفظ</button></div>
            <p className="hint">فارغ = الأحداث تذهب إلى البكسل نفسه. عبّئه فقط إن أنشأت في Events Manager مجموعة بيانات منفصلة لأحداث الخادم.</p></div>
        </> : <>
          <label className="px-label"><KeyRound size={15} /> رمز واجهة التحويلات</label>
          {/* Names and autocomplete that no browser or password manager fills: a saved password or phone landing here
              looked like a refused token, or sent events to a «Dataset» that was somebody's number (21/11). */}
          <input dir="ltr" type="password" name="zp-capi-access-key" autoComplete="new-password" data-lpignore="true" data-1p-ignore="true" spellCheck={false} value={token} placeholder="EAAG..." onChange={(e) => setToken(e.target.value)} />
          <p className="hint">يُشفَّر قبل الحفظ ولا يُعرَض بعدها أبداً، ولا يُكتب في سجل التدقيق. نتحقق منه بإرسال حدث تجريبي واحد «ZakiVerify» لا يظهر إلا في Test Events — الخلل هنا لا يظهر إلا بعد أيام داخل عامل لا يراقبه أحد.</p>
          <label className="px-label">Dataset ID (اختياري)</label>
          <input dir="ltr" inputMode="numeric" name="zp-capi-dataset-no" autoComplete="off" data-lpignore="true" data-1p-ignore="true" value={ds} placeholder={`فارغ = ${pixel?.pixelId ?? 'رقم البكسل'}`} onChange={(e) => setDataset(e.target.value.replace(/\D/g, ''))} />
          <button type="button" className="btn primary mt" disabled={busy === 'token' || token.trim().length < 20} onClick={() => void saveToken()}><PlugZap size={15} /> {busy === 'token' ? 'نتحقق مع ميتا…' : 'اربط'}</button>
        </>}
        {diag && <TokenDiagnosticBox d={diag} />}
      </div>

      {mine.length > 0 && <div className="px-convs">{mine.map((c) => <div key={c.id} className="px-conv">
        <div>
          <p className="px-conv-h"><b>{c.name}</b> <span dir="ltr" className="pill mono">{c.eventName}</span>{!c.enabled && <span className="pill">موقوف</span>}{c.shared && <span className="pill" title="البكسل من قبل المتاجر: بيشتغل على كل المتاجر لحتى تعطيه لمتجر واحد">على كل المتاجر</span>}</p>
          <p className="hint">عند: {labelOf(c.moment)}</p>
          <p className="px-status"><span>أُرسل <b className="px-good">{fmt(c.stats.sent)}</b></span>{c.stats.pending > 0 && <span>بالانتظار {fmt(c.stats.pending)}</span>}{c.stats.failed > 0 && <span className="px-bad">فشل {fmt(c.stats.failed)}</span>}{c.stats.late > 0 && <span className="px-warn">متأخّر {fmt(c.stats.late)}</span>}</p>
        </div>
        <div className="row">
          <button type="button" className="btn small ghost" onClick={() => void act('t', async () => { await api(`/conversions/${c.id}`, 'PATCH', { enabled: !c.enabled }); return c.enabled ? 'أُوقف التحويل.' : 'شُغّل التحويل.'; })}>{c.enabled ? 'أوقف' : 'شغّل'}</button>
          <button type="button" className="icon-btn" aria-label="حذف" title="حذف" onClick={() => { const n = c.stats.sent + c.stats.pending; if (confirm(n ? `حذف «${c.name}»؟ سيُحذف سجلّ ${n} إرسالاً معه. الأحداث التي وصلت ميتا تبقى عندهم — إيقافه بدل حذفه يحفظ السجلّ.` : `حذف «${c.name}»؟ لم يُرسَل منه شيء بعد.`)) void act('d', async () => { const r = await api(`/conversions/${c.id}`, 'DELETE'); return r.message ?? 'حُذف التحويل.'; }); }}><Trash2 size={15} /></button>
        </div>
      </div>)}</div>}

      {!showForm ? <button type="button" className="btn ghost full" onClick={() => setAdding(true)}><PlusCircle size={16} /> أضف تحويلاً</button> : <div className="px-box">
        <label className="px-label">متى يُحتسب التحويل؟</label>
        <div className="px-moments">{moments.map((m) => <button key={m.value} type="button" className={`px-moment${form.moment === m.value ? ' on' : ''}`} onClick={() => pick(m)}>
          <b>{m.label}</b><span>{m.hint}</span></button>)}</div>
        {form.moment && <>
          <div className="field"><label>الاسم عندك</label><input value={form.name} maxLength={60} placeholder="شراء موصَّل" onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
          <div className="field"><label>اسم الحدث في ميتا</label><input dir="ltr" value={form.eventName} placeholder="OrderDelivered" onChange={(e) => setForm({ ...form, eventName: e.target.value })} />
            <p className="hint">حروف إنجليزية وأرقام وشرطة سفلية فقط. من هذا الاسم تبني التحويل المخصّص في مدير الأحداث. لا تستخدم <code>Purchase</code> — البكسل يرسله أصلاً وسيتضاعف العدّ.</p></div>
          <div className="row">
            <button type="button" className="btn primary" disabled={busy === 'create' || !ready} onClick={() => void act('create', async () => {
              const r = await api('/conversions', 'POST', { pixelId, moment: form.moment, name: form.name.trim(), eventName: form.eventName.trim() });
              setForm({ moment: '', name: '', eventName: '' }); setAdding(false);
              return r.warning || r.note || 'أُضيف التحويل.';
            })}>أضف</button>
            {mine.length > 0 && <button type="button" className="btn ghost" onClick={() => setAdding(false)}>إلغاء</button>}
          </div>
        </>}
      </div>}
      {msg && <p className={msg.ok ? 'as-ok' : 'err-text'} role="status">{msg.text}</p>}
      <StatusHook />
    </>}
    <button type="button" className="link-btn px-more" aria-expanded={howOpen} onClick={() => setHowOpen(!howOpen)}><ChevronDown size={14} className={howOpen ? 'rot' : ''} /> كيف أُشغّلها؟</button>
    {howOpen && <ol className="px-how">
      <li><b>1.</b> في <a href="https://business.facebook.com/events_manager2" target="_blank" rel="noopener noreferrer">مدير الأحداث</a> اختر بكسلك ← <b>Settings</b> ← <b>Conversions API</b> ← <b>Generate access token</b>، والصقه أعلاه.</li>
      <li><b>2.</b> أضف تحويلاً هنا واختر اللحظة. الاسم الذي تكتبه هو ما ستراه ميتا. للتأكيد والاستلام انسخ الرابط والسر أدناه إلى نظام الطلبات.</li>
      <li><b>3.</b> بعد أوّل طلب يصل تلك اللحظة، سترى الحدث في مدير الأحداث باسمه.</li>
      <li><b>4.</b> ثمّ <b>Custom Conversions ← Create</b>، واختر حدثك اسماً للتحويل المخصّص. هناك تضيف شروط الرابط أو النطاق إن أردت — هذا مكانها، لا هنا.</li>
      <li className="px-how-note">ميتا ترفض حدثاً أقدم من <b>7 أيام</b>. طلب تأخّر تسليمه أكثر من ذلك يُسجَّل «متأخّر» ولا يُرسَل — ليس خللاً، بل حدود نافذة الإسناد عندهم.</li>
    </ol>}
  </section>;
}

/** «تأكّد الطلب» and «استلم ودفع» arrive from the OMS: the address and the secret it signs with (owner only; the secret shows once). */
function StatusHook() {
  const [v, setV] = useState<{ url: string; set: boolean; secret?: string } | null>(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState('');
  useEffect(() => { api('/settings/status-hook').then(setV).catch(() => setHidden(true)); }, []);
  if (hidden || !v) return null;
  const copy = (what: string, text: string) => { void navigator.clipboard?.writeText(text).then(() => { setCopied(what); setTimeout(() => setCopied(''), 1500); }); };
  const make = async () => {
    if (v.set && !confirm('سرّ جديد يُبطل القديم فوراً — لازم تلصق الجديد بنظام الطلبات. نكمل؟')) return;
    setBusy(true);
    try { setV(await api('/settings/status-hook', 'POST')); } finally { setBusy(false); }
  };
  return <div className="px-box px-hook">
    <label className="px-label"><RefreshCw size={15} /> حالات الطلب من نظام الطلبات</label>
    <p className="hint">«تأكّد الطلب» و«استلم ودفع» يعرفهما نظام الطلبات. انسخ الرابط والسر والصقهم ببطاقة «صفحات ذكي» بإعدادات «بكسل الإعلانات» بنظام الطلبات.</p>
    <div className="row"><input dir="ltr" readOnly value={v.url} aria-label="الرابط" /><button type="button" className="btn small ghost" onClick={() => copy('url', v.url)}><Copy size={14} /> {copied === 'url' ? 'نُسخ' : 'انسخ'}</button></div>
    {v.secret ? <>
      <div className="row mt"><input dir="ltr" readOnly value={v.secret} aria-label="السر" className="mono" /><button type="button" className="btn small ghost" onClick={() => copy('secret', v.secret!)}><Copy size={14} /> {copied === 'secret' ? 'نُسخ' : 'انسخ'}</button></div>
      <p className="px-warn">انسخ السر الآن — لن يظهر مرة ثانية.</p>
    </> : <p className="hint">{v.set ? 'السر محفوظ ولا يُعرض مرة ثانية.' : 'لا يوجد سر بعد.'}</p>}
    <button type="button" className="btn small ghost mt" disabled={busy} onClick={() => void make()}>{v.set ? 'ولّد سراً جديداً' : 'ولّد السر'}</button>
  </div>;
}

import { useEffect, useState } from 'react';
import { CheckCircle2, CircleAlert, Earth, Link2, Pencil, PlugZap, Plus, Store, Trash2 } from 'lucide-react';
import { api } from './api.ts';

interface StoreToken { store: string; storeName: string; main: boolean; set: boolean; source: 'settings' | 'env' | 'none'; envSet: boolean; last4?: string }
interface TokenView extends StoreToken { country: string; name: string; stores: StoreToken[] }
interface Tokens { countries: TokenView[]; choices: { code: string; name: string }[] }
type Ping = { ok: boolean; ms?: number; error?: string };

/**
 * «الربط بنظام الطلبات»: one OMS system token per STORE, write-only. A country starts with one store («المتجر الرئيسي»,
 * whose token is the country's as before); «أضف متجر» adds another independent store to the same country, with its own
 * token — a key bound to that store on the OMS. Saved encrypted on the server; the screen gets back only each token's
 * last 4 characters.
 */
export function OmsTokenCard() {
  const [d, setD] = useState<Tokens | null>(null);
  const [err, setErr] = useState('');
  const load = () => api<Tokens>('/settings/oms-tokens').then(setD).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);
  const many = (d?.countries.length ?? 0) > 1 || (d?.countries.some((c) => c.stores.length > 1) ?? false);
  return <section className="card">
    <div className="card-h"><div><h3><Link2 size={17} /> الربط بنظام الطلبات</h3>
      <small>اعمل توكن من نظام الطلبات: «الإعدادات ← توكنات الأنظمة» ← «نظام صفحات الهبوط»{many ? ' واختار البلد والمتجر' : ''}، والصقه هون مرة وحدة. بينحفظ مشفّر، وما بيرجع يطلع غير آخر 4 خانات. كل متجر إله توكنه وصفحاته وبكسله ومساعده، والعملة من نظام الطلبات حسب بلد المتجر.</small></div></div>
    {!d ? !err && <div className="spinner" /> : <>
      {d.countries.map((v) => <div key={v.country} className={many ? 'cc-block' : ''}>
        {many && <h4 className="cc-title"><Earth size={15} /> {v.name} <span className="cc-code" dir="ltr">{v.country}</span></h4>}
        {v.stores.map((s) => <StoreTokenRow key={s.store} v={s} country={v} many={many} onChange={load} />)}
        <AddStore country={v} onAdded={load} />
      </div>)}
      <AddCountry choices={d.choices} onAdded={() => { load(); }} />
    </>}
    {err && <p className="err-text">{err}</p>}
  </section>;
}

function StoreTokenRow({ v: initial, country, many, onChange }: { v: StoreToken; country: TokenView; many: boolean; onChange: () => void }) {
  const [v, setV] = useState(initial);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(''); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const [ping, setPing] = useState<Ping | null>(null);
  useEffect(() => setV(initial), [initial]);
  const act = async (what: string, fn: () => Promise<void>) => { setBusy(what); setErr(''); setMsg(''); try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(''); } };
  const label = country.stores.length > 1 ? `${v.storeName} (${country.name})` : country.name;
  const q = `?store=${encodeURIComponent(v.store)}`;
  const save = () => act('save', async () => { const r = await api<StoreToken>('/settings/oms-token', 'PUT', { token, store: v.store }); setV({ ...v, ...r }); setToken(''); setPing(null); setMsg(`انحفظ التوكن، وطلبات ${label} صارت تروح فيه`); });
  const remove = () => act('del', async () => {
    if (!confirm(v.envSet ? 'نحذف التوكن المحفوظ؟ الصفحات رح ترجع تستعمل المفتاح من Coolify (OMS_API_KEY).' : `نحذف توكن ${label}؟ طلبات صفحاته رح توقف توصل لنظام الطلبات (بتستنى بالدور) لحد ما تحط توكن.`)) return;
    const r = await api<StoreToken>(`/settings/oms-token${q}`, 'DELETE'); setV({ ...v, ...r }); setPing(null); setMsg('انحذف التوكن');
  });
  const test = () => act('test', async () => { setPing(null); setPing(await api<Ping>('/settings/oms-token/test', 'POST', token.trim() ? { token: token.trim(), store: v.store } : { store: v.store })); });
  const rename = () => act('rename', async () => {
    const name = prompt('اسم المتجر', v.storeName)?.trim();
    if (!name || name === v.storeName) return;
    await api(`/stores/${encodeURIComponent(v.store)}`, 'PATCH', { name }); onChange();
  });
  const dropStore = () => act('drop', async () => {
    if (!confirm(`نشيل «${v.storeName}» من البرنامج؟ توكنه وبكسله ومساعده بينحذفوا. (ما بينفع إذا في صفحات لهالمتجر)`)) return;
    await api(`/stores/${encodeURIComponent(v.store)}`, 'DELETE'); onChange();
  });
  const dropCountry = () => act('drop', async () => {
    if (!confirm(`نشيل ${country.name} من البرنامج؟ توكنه بينحذف. (ما بينفع إذا في صفحات أو متاجر تانية لهالبلد)`)) return;
    await api(`/countries/${country.country}`, 'DELETE'); onChange();
  });
  const id = `oms-token-${v.store}`;
  const several = country.stores.length > 1;
  return <div className={several ? 'cc-block' : ''}>
    {several && <h4 className="cc-title"><Store size={15} /> {v.storeName}{v.main && <span className="cc-code">الرئيسي</span>}</h4>}
    <p className="status">
      {v.source === 'settings' ? <span className="as-ok"><CheckCircle2 size={15} /> محفوظ ✓{v.last4 && <> · آخر 4 خانات <code dir="ltr">{v.last4}</code></>}، والطلبات عم تروح فيه</span>
        : v.source === 'env' ? <span className="as-ok"><CheckCircle2 size={15} /> الصفحات عم تستعمل المفتاح من Coolify (OMS_API_KEY). إذا حطيت توكن هون، بيصير هو المستعمل.</span>
        : <span className="as-bad"><CircleAlert size={15} /> ما في توكن: الطلبات بتستنى بالدور وما بتوصل لنظام الطلبات</span>}
    </p>
    <label className="field"><span className="lbl">{v.set ? 'بدّل التوكن' : 'التوكن'}</span>
      <input dir="ltr" type="password" autoComplete="off" spellCheck={false} value={token} maxLength={400} placeholder={v.set ? `•••••••• ${v.last4 ?? ''} (محفوظ)` : 'zk1_…'} onChange={(e) => setToken(e.target.value)} aria-describedby={`${id}-hint`} />
      <small id={`${id}-hint`} className="muted">«اختبر الربط» بيجرّب التوكن اللي كتبته قبل الحفظ، أو التوكن المستعمل إذا الخانة فاضية.</small></label>
    <div className="row wrap">
      <button type="button" className="btn primary" disabled={!token.trim() || !!busy} onClick={save}>{busy === 'save' ? 'عم يحفظ…' : 'احفظ'}</button>
      <button type="button" className="btn ghost" disabled={!!busy || (!token.trim() && v.source === 'none')} onClick={test}><PlugZap size={15} /> {busy === 'test' ? 'عم جرّب…' : 'اختبر الربط'}</button>
      {v.set && <button type="button" className="btn ghost" disabled={!!busy} onClick={remove}><Trash2 size={15} /> احذف التوكن</button>}
      {several && <button type="button" className="btn ghost" disabled={!!busy} onClick={rename}><Pencil size={15} /> غيّر الاسم</button>}
      {!v.main && <button type="button" className="btn ghost" disabled={!!busy} onClick={dropStore}>شيل المتجر</button>}
      {v.main && many && <button type="button" className="btn ghost" disabled={!!busy} onClick={dropCountry}>شيل البلد</button>}
    </div>
    {ping && (ping.ok ? <p className="as-ok"><CheckCircle2 size={15} /> نظام الطلبات ردّ خلال {ping.ms} ms، والتوكن شغّال</p> : <p className="as-bad"><CircleAlert size={15} /> {ping.error}</p>)}
    {msg && <p className="as-ok">{msg}</p>}{err && <p className="err-text">{err}</p>}
  </div>;
}

interface OmsStoreOpt { id: string; name: string; active: boolean; country: string; currency: string; linkedTo: { id: string; name: string } | null }

/**
 * «متاجر هالبلد بنظام الطلبات»: the OMS's own stores of this country, read with the country's token — each with its
 * currency, linked here already or added with one press (its name comes from the OMS; only its own token is pasted).
 * An OMS that cannot list them (older release, or no token yet) leaves «أضف متجر» with a name typed by hand, as before.
 */
function AddStore({ country, onAdded }: { country: TokenView; onAdded: () => void }) {
  const [oms, setOms] = useState<OmsStoreOpt[] | null | undefined>(undefined);
  const [open, setOpen] = useState<OmsStoreOpt | 'byName' | null>(null);
  const [name, setName] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const load = () => api<{ stores: OmsStoreOpt[] | null }>(`/oms-stores?country=${country.country}`).then((r) => setOms(r.stores)).catch(() => setOms(null));
  useEffect(() => { load(); }, [country.country, country.stores.length]);
  const chosen = open && open !== 'byName' ? open : null;
  const add = async () => {
    setBusy(true); setErr('');
    const label = chosen ? chosen.name : name.trim();
    try {
      await api('/stores', 'POST', { country: country.country, token: token.trim(), ...(chosen ? { omsStoreId: chosen.id } : { name: name.trim() }) });
      setOpen(null); setToken(''); setName(''); setMsg(`انضاف «${label}»: بدّل له من علامة المتجر فوق، وأنشئ صفحاته وبكسله`); onAdded(); load();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return <>
    {oms === undefined ? <div className="spinner" /> : oms && oms.length > 0 && <div className="cc-block">
      <h4 className="cc-title"><Store size={15} /> متاجر {country.name} بنظام الطلبات</h4>
      {oms.map((o) => <div key={o.id} className="row wrap" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
        <span><b>{o.name}</b> <span className="cc-code" dir="ltr">{o.currency}</span>{!o.active && <small className="muted"> · موقوف بنظام الطلبات</small>}</span>
        {o.linkedTo ? <span className="as-ok"><CheckCircle2 size={15} /> مربوط بـ«{o.linkedTo.name}»</span>
          : <button type="button" className="btn ghost" disabled={busy} onClick={() => { setOpen(o); setErr(''); setMsg(''); }}><Plus size={15} /> أضفه كمتجر مستقل</button>}
      </div>)}
      <small className="muted">المتجر الرئيسي بيشتغل بتوكن البلد. كل متجر بتضيفه هون إله توكنه وصفحاته وبكسله ومساعده، وعملته عملة بلده ({oms[0].currency}).</small>
    </div>}
    {msg && <p className="as-ok">{msg}</p>}
    {!open && (oms === null || (oms && oms.length === 0)) && <div className="row wrap"><button type="button" className="btn ghost" onClick={() => { setOpen('byName'); setMsg(''); }}><Plus size={15} /> أضف متجر تاني بـ{country.name}</button></div>}
    {open && <div className="cc-block">
      <h4 className="cc-title"><Plus size={15} /> {chosen ? `ربط «${chosen.name}»` : `متجر جديد بـ${country.name}`}</h4>
      {!chosen && <label className="field"><span className="lbl">اسم المتجر</span>
        <input value={name} maxLength={40} placeholder="متل اسمه بنظام الطلبات" onChange={(e) => setName(e.target.value)} /></label>}
      <label className="field"><span className="lbl">توكن هالمتجر</span>
        <input dir="ltr" type="password" autoComplete="off" spellCheck={false} value={token} maxLength={400} placeholder="zk1_…" onChange={(e) => setToken(e.target.value)} />
        <small className="muted">من نظام الطلبات: «توكنات الأنظمة» ← توكن جديد لـ«نظام صفحات الهبوط» مع «البلد: {country.name}» و«المتجر: {chosen ? chosen.name : '…'}». منجرّبه قبل ما نحفظه.</small></label>
      <div className="row wrap">
        <button type="button" className="btn primary" disabled={(!chosen && name.trim().length < 2) || !token.trim() || busy} onClick={add}>{busy ? 'عم نجرّب…' : chosen ? 'اربط المتجر' : 'أضف المتجر'}</button>
        <button type="button" className="btn ghost" disabled={busy} onClick={() => { setOpen(null); setErr(''); }}>إلغاء</button>
      </div>
      {err && <p className="err-text">{err}</p>}
    </div>}
  </>;
}

/** «أضف بلد»: the country is chosen here (clear even for a token with no products yet), then its token; the OMS checks it. */
function AddCountry({ choices, onAdded }: { choices: { code: string; name: string }[]; onAdded: () => void }) {
  const [open, setOpen] = useState(false);
  const [country, setCountry] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  if (!choices.length) return null;
  if (!open) return <div className="row wrap">{msg && <p className="as-ok">{msg}</p>}<button type="button" className="btn ghost" onClick={() => { setOpen(true); setMsg(''); }}><Plus size={15} /> أضف بلد ثاني (بتوكن من نظام الطلبات لهالبلد)</button></div>;
  const add = async () => {
    setBusy(true); setErr('');
    try {
      await api('/countries', 'POST', { country, token: token.trim() });
      const name = choices.find((c) => c.code === country)?.name ?? country;
      setOpen(false); setToken(''); setCountry(''); setMsg(`انضاف ${name}: بدّل له من علامة البلد فوق، وأنشئ صفحاته`); onAdded();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return <div className="cc-block">
    <h4 className="cc-title"><Plus size={15} /> بلد جديد</h4>
    <label className="field"><span className="lbl">البلد</span>
      <select value={country} onChange={(e) => setCountry(e.target.value)}><option value="">اختار البلد…</option>{choices.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</select></label>
    <label className="field"><span className="lbl">توكن هالبلد</span>
      <input dir="ltr" type="password" autoComplete="off" spellCheck={false} value={token} maxLength={400} placeholder="zk1_…" onChange={(e) => setToken(e.target.value)} />
      <small className="muted">من نظام الطلبات: «توكنات الأنظمة» ← توكن جديد لـ«نظام صفحات الهبوط» مع «البلد». منجرّبه قبل ما نحفظه.</small></label>
    <div className="row wrap">
      <button type="button" className="btn primary" disabled={!country || !token.trim() || busy} onClick={add}>{busy ? 'عم نجرّب…' : 'أضف البلد'}</button>
      <button type="button" className="btn ghost" disabled={busy} onClick={() => { setOpen(false); setErr(''); }}>إلغاء</button>
    </div>
    {err && <p className="err-text">{err}</p>}
  </div>;
}

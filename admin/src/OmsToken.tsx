import { useEffect, useState } from 'react';
import { CheckCircle2, CircleAlert, Earth, Link2, PlugZap, Plus, Trash2 } from 'lucide-react';
import { api } from './api.ts';

interface TokenView { country: string; name: string; set: boolean; source: 'settings' | 'env' | 'none'; envSet: boolean; last4?: string }
interface Tokens { countries: TokenView[]; choices: { code: string; name: string }[] }
type Ping = { ok: boolean; ms?: number; error?: string };

/**
 * «الربط بنظام الطلبات»: one OMS system token per country, write-only. Saved encrypted on the server; the screen gets back
 * only each token's last 4 characters. Adding a country = choosing it and pasting its token (checked with the OMS first).
 */
export function OmsTokenCard() {
  const [d, setD] = useState<Tokens | null>(null);
  const [err, setErr] = useState('');
  const load = () => api<Tokens>('/settings/oms-tokens').then(setD).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);
  const many = (d?.countries.length ?? 0) > 1;
  return <section className="card">
    <div className="card-h"><div><h3><Link2 size={17} /> الربط بنظام الطلبات</h3>
      <small>اعمل توكن من نظام الطلبات: «الإعدادات ← توكنات الأنظمة» ← «نظام صفحات الهبوط»{many ? ' واختار البلد' : ''}، والصقه هون مرة وحدة. بينحفظ مشفّر، وما بيرجع يطلع غير آخر 4 خانات. كل بلد إله توكنه، وباقي الإعدادات مشتركة.</small></div></div>
    {!d ? !err && <div className="spinner" /> : <>
      {d.countries.map((v) => <CountryToken key={v.country} v={v} many={many} onChange={load} />)}
      <AddCountry choices={d.choices} onAdded={() => { load(); }} />
    </>}
    {err && <p className="err-text">{err}</p>}
  </section>;
}

function CountryToken({ v: initial, many, onChange }: { v: TokenView; many: boolean; onChange: () => void }) {
  const [v, setV] = useState(initial);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(''); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const [ping, setPing] = useState<Ping | null>(null);
  useEffect(() => setV(initial), [initial]);
  const act = async (what: string, fn: () => Promise<void>) => { setBusy(what); setErr(''); setMsg(''); try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(''); } };
  const q = `?country=${v.country}`;
  const save = () => act('save', async () => { const r = await api<TokenView>('/settings/oms-token', 'PUT', { token, country: v.country }); setV({ ...v, ...r }); setToken(''); setPing(null); setMsg(`انحفظ التوكن، وطلبات ${v.name} صارت تروح فيه`); });
  const remove = () => act('del', async () => {
    if (!confirm(v.envSet ? 'نحذف التوكن المحفوظ؟ الصفحات رح ترجع تستعمل المفتاح من Coolify (OMS_API_KEY).' : `نحذف توكن ${v.name}؟ طلبات صفحات ${v.name} رح توقف توصل لنظام الطلبات (بتستنى بالدور) لحد ما تحط توكن.`)) return;
    const r = await api<TokenView>(`/settings/oms-token${q}`, 'DELETE'); setV({ ...v, ...r }); setPing(null); setMsg('انحذف التوكن');
  });
  const test = () => act('test', async () => { setPing(null); setPing(await api<Ping>('/settings/oms-token/test', 'POST', token.trim() ? { token: token.trim(), country: v.country } : { country: v.country })); });
  const drop = () => act('drop', async () => {
    if (!confirm(`نشيل ${v.name} من البرنامج؟ توكنه بينحذف. (ما بينفع إذا في صفحات لهالبلد)`)) return;
    await api(`/countries/${v.country}`, 'DELETE'); onChange();
  });
  const id = `oms-token-${v.country}`;
  return <div className={many ? 'cc-block' : ''}>
    {many && <h4 className="cc-title"><Earth size={15} /> {v.name} <span className="cc-code" dir="ltr">{v.country}</span></h4>}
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
      {many && <button type="button" className="btn ghost" disabled={!!busy} onClick={drop}>شيل البلد</button>}
    </div>
    {ping && (ping.ok ? <p className="as-ok"><CheckCircle2 size={15} /> نظام الطلبات ردّ خلال {ping.ms} ms، والتوكن شغّال</p> : <p className="as-bad"><CircleAlert size={15} /> {ping.error}</p>)}
    {msg && <p className="as-ok">{msg}</p>}{err && <p className="err-text">{err}</p>}
  </div>;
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

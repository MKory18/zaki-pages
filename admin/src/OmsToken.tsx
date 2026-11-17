import { useEffect, useState } from 'react';
import { CheckCircle2, CircleAlert, Link2, PlugZap, Trash2 } from 'lucide-react';
import { api } from './api.ts';

interface TokenView { set: boolean; source: 'settings' | 'env' | 'none'; envSet: boolean; last4?: string }
type Ping = { ok: boolean; ms?: number; error?: string };

/** «الربط بنظام الطلبات»: the OMS system token, write-only. Saved encrypted on the server; the screen gets back only its last 4 characters. */
export function OmsTokenCard() {
  const [v, setV] = useState<TokenView | null>(null);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(''); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const [ping, setPing] = useState<Ping | null>(null);
  useEffect(() => { api<TokenView>('/settings/oms-token').then(setV).catch((e) => setErr(e.message)); }, []);
  const act = async (what: string, fn: () => Promise<void>) => { setBusy(what); setErr(''); setMsg(''); try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(''); } };
  const save = () => act('save', async () => { setV(await api<TokenView>('/settings/oms-token', 'PUT', { token })); setToken(''); setPing(null); setMsg('انحفظ التوكن، والطلبات صارت تروح فيه'); });
  const remove = () => act('del', async () => {
    if (!confirm(v?.envSet ? 'نحذف التوكن المحفوظ؟ الصفحات رح ترجع تستعمل المفتاح من Coolify (OMS_API_KEY).' : 'نحذف التوكن؟ الطلبات رح توقف توصل لنظام الطلبات (بتستنى بالدور) لحد ما تحط توكن.')) return;
    setV(await api<TokenView>('/settings/oms-token', 'DELETE')); setPing(null); setMsg('انحذف التوكن');
  });
  const test = () => act('test', async () => { setPing(null); setPing(await api<Ping>('/settings/oms-token/test', 'POST', token.trim() ? { token: token.trim() } : {})); });

  return <section className="card">
    <div className="card-h"><div><h3><Link2 size={17} /> الربط بنظام الطلبات</h3>
      <small>اعمل توكن من نظام الطلبات: «الإعدادات ← توكنات الأنظمة» ← «نظام صفحات الهبوط»، والصقه هون مرة وحدة. بينحفظ مشفّر، وما بيرجع يطلع غير آخر 4 خانات.</small></div></div>
    {!v ? !err && <div className="spinner" /> : <>
      <p className="status">
        {v.source === 'settings' ? <span className="as-ok"><CheckCircle2 size={15} /> محفوظ ✓{v.last4 && <> · آخر 4 خانات <code dir="ltr">{v.last4}</code></>}، والطلبات عم تروح فيه</span>
          : v.source === 'env' ? <span className="as-ok"><CheckCircle2 size={15} /> الصفحات عم تستعمل المفتاح من Coolify (OMS_API_KEY). إذا حطيت توكن هون، بيصير هو المستعمل.</span>
          : <span className="as-bad"><CircleAlert size={15} /> ما في توكن: الطلبات بتستنى بالدور وما بتوصل لنظام الطلبات</span>}
      </p>
      <label className="field"><span className="lbl">{v.set ? 'بدّل التوكن' : 'التوكن'}</span>
        <input dir="ltr" type="password" autoComplete="off" spellCheck={false} value={token} maxLength={400} placeholder={v.set ? `•••••••• ${v.last4 ?? ''} (محفوظ)` : 'zk1_…'} onChange={(e) => setToken(e.target.value)} aria-describedby="oms-token-hint" />
        <small id="oms-token-hint" className="muted">«اختبر الربط» بيجرّب التوكن اللي كتبته قبل الحفظ، أو التوكن المستعمل إذا الخانة فاضية.</small></label>
      <div className="row wrap">
        <button type="button" className="btn primary" disabled={!token.trim() || !!busy} onClick={save}>{busy === 'save' ? 'عم يحفظ…' : 'احفظ'}</button>
        <button type="button" className="btn ghost" disabled={!!busy || (!token.trim() && v.source === 'none')} onClick={test}><PlugZap size={15} /> {busy === 'test' ? 'عم جرّب…' : 'اختبر الربط'}</button>
        {v.set && <button type="button" className="btn ghost" disabled={!!busy} onClick={remove}><Trash2 size={15} /> احذف</button>}
      </div>
      {ping && (ping.ok ? <p className="as-ok"><CheckCircle2 size={15} /> نظام الطلبات ردّ خلال {ping.ms} ms، والتوكن شغّال</p> : <p className="as-bad"><CircleAlert size={15} /> {ping.error}</p>)}
    </>}
    {msg && <p className="as-ok">{msg}</p>}{err && <p className="err-text">{err}</p>}
  </section>;
}

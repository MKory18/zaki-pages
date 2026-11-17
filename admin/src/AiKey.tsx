import { useEffect, useState } from 'react';
import { CheckCircle2, CircleAlert, KeyRound, PlugZap, Trash2 } from 'lucide-react';
import { api } from './api.ts';

interface KeyView { set: boolean; source: 'settings' | 'env' | 'none'; envSet: boolean }
type Ping = { ok: boolean; model?: string; ms?: number; reply?: string; error?: string };

/** «مفتاح الذكاء الاصطناعي»: write-only. Saved encrypted on the server; the screen never gets it back. */
export function AiKeyCard() {
  const [v, setV] = useState<KeyView | null>(null);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(''); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const [ping, setPing] = useState<Ping | null>(null);
  useEffect(() => { api<KeyView>('/settings/ai-key').then(setV).catch((e) => setErr(e.message)); }, []);
  const act = async (what: string, fn: () => Promise<void>) => { setBusy(what); setErr(''); setMsg(''); try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(''); } };
  const save = () => act('save', async () => { setV(await api<KeyView>('/settings/ai-key', 'PUT', { key })); setKey(''); setPing(null); setMsg('انحفظ المفتاح، والمساعد صار يستعمله'); });
  const remove = () => act('del', async () => {
    if (!confirm(v?.envSet ? 'نحذف المفتاح المحفوظ؟ المساعد رح يرجع يستعمل مفتاح Coolify.' : 'نحذف المفتاح؟ المحادثة الذكية رح توقف بكل الصفحات لحد ما تحط مفتاح.')) return;
    setV(await api<KeyView>('/settings/ai-key', 'DELETE')); setPing(null); setMsg('انحذف المفتاح');
  });
  const test = () => act('test', async () => { setPing(null); setPing(await api<Ping>('/settings/ai-key/test', 'POST', key.trim() ? { key: key.trim() } : {})); });

  return <section className="card">
    <div className="card-h"><div><h3><KeyRound size={17} /> مفتاح الذكاء الاصطناعي</h3>
      <small>مفتاح الموديل اللي بيشغّل المساعد الذكي. بينحفظ مشفّر، وما بيرجع يطلع لحدا بعد الحفظ.</small></div></div>
    {!v ? !err && <div className="spinner" /> : <>
      <p className="status">
        {v.source === 'settings' ? <span className="as-ok"><CheckCircle2 size={15} /> في مفتاح محفوظ من هون، والمساعد عم يستعمله</span>
          : v.source === 'env' ? <span className="as-ok"><CheckCircle2 size={15} /> المساعد عم يستعمل المفتاح من Coolify (AI_API_KEY). إذا حطيت مفتاح هون، بيصير هو المستعمل.</span>
          : <span className="as-bad"><CircleAlert size={15} /> ما في مفتاح: المحادثة الذكية مطفية بكل الصفحات</span>}
      </p>
      <label className="field"><span className="lbl">{v.set ? 'بدّل المفتاح' : 'المفتاح'}</span>
        <input dir="ltr" type="password" autoComplete="off" spellCheck={false} value={key} maxLength={400} placeholder={v.set ? '•••••••• (محفوظ)' : 'الصق المفتاح هون'} onChange={(e) => setKey(e.target.value)} aria-describedby="ai-key-hint" />
        <small id="ai-key-hint" className="muted">«اختبر» بيجرّب المفتاح اللي كتبته قبل الحفظ، أو المفتاح المستعمل إذا الخانة فاضية.</small></label>
      <div className="row wrap">
        <button type="button" className="btn primary" disabled={!key.trim() || !!busy} onClick={save}>{busy === 'save' ? 'عم يحفظ…' : 'احفظ'}</button>
        <button type="button" className="btn ghost" disabled={!!busy || (!key.trim() && v.source === 'none')} onClick={test}><PlugZap size={15} /> {busy === 'test' ? 'عم جرّب…' : 'اختبر'}</button>
        {v.set && <button type="button" className="btn ghost" disabled={!!busy} onClick={remove}><Trash2 size={15} /> احذف</button>}
      </div>
      {ping && (ping.ok ? <p className="as-ok"><CheckCircle2 size={15} /> الموديل ردّ خلال {ping.ms} ms: «{ping.reply}»</p> : <p className="as-bad"><CircleAlert size={15} /> {ping.error}</p>)}
    </>}
    {msg && <p className="as-ok">{msg}</p>}{err && <p className="err-text">{err}</p>}
  </section>;
}

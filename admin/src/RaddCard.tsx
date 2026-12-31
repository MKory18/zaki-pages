import { useEffect, useState } from 'react';
import { CheckCircle2, CircleAlert, PhoneCall, PlugZap, Trash2 } from 'lucide-react';
import { api } from './api.ts';

interface RaddView { url: string; enabled: boolean; voice: string; model: string; models: string[]; keySet: boolean; last4: string }
type Ping = { ok: boolean; error?: string };

/**
 * «مكالمة سارة (رَدّ)»: the customer presses «📞 نحكي بمكالمة» in Sarah's chat and talks with her by voice in the browser.
 * RADD carries the voice; its key (made in RADD's «ربط التطبيقات») is saved encrypted and never comes back to the screen.
 */
export function RaddCard() {
  const [v, setV] = useState<RaddView | null>(null);
  const [url, setUrl] = useState(''); const [key, setKey] = useState(''); const [voice, setVoice] = useState(''); const [model, setModel] = useState('');
  const [busy, setBusy] = useState(''); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const [ping, setPing] = useState<Ping | null>(null);
  const take = (x: RaddView) => { setV(x); setUrl(x.url); setVoice(x.voice); setModel(x.model); };
  useEffect(() => { api<RaddView>('/settings/radd').then(take).catch((e) => setErr(e.message)); }, []);
  const act = async (what: string, fn: () => Promise<void>) => { setBusy(what); setErr(''); setMsg(''); try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(''); } };
  const save = (enabled: boolean) => act('save', async () => {
    take(await api<RaddView>('/settings/radd', 'PUT', { url: url.trim(), ...(key.trim() ? { key: key.trim() } : {}), voice: voice.trim(), model, enabled }));
    setKey(''); setPing(null);
    setMsg(enabled ? 'انحفظ: زر المكالمة صار يطلع بمحادثة سارة' : 'انحفظ، والمكالمة مطفية');
  });
  const remove = () => act('del', async () => {
    if (!confirm('نشيل ربط رَدّ؟ زر المكالمة بيختفي من محادثة سارة بكل الصفحات.')) return;
    take(await api<RaddView>('/settings/radd', 'DELETE')); setPing(null); setMsg('انشال الربط');
  });
  const test = () => act('test', async () => { setPing(null); setPing(await api<Ping>('/settings/radd/test', 'POST', { url: url.trim(), ...(key.trim() ? { key: key.trim() } : {}) })); });
  const canSave = !!url.trim() && (!!key.trim() || !!v?.keySet);

  return <section className="card">
    <div className="card-h"><div><h3><PhoneCall size={17} /> مكالمة سارة (رَدّ)</h3>
      <small>الزبون بيكبس «📞 نحكي بمكالمة» بمحادثة سارة وبيحكي معها بالصوت من المتصفح، وبعد المكالمة سارة بتكمّل بالمحادثة وبتأكد الطلب. الصوت من نظام رَدّ.</small></div></div>
    {!v ? !err && <div className="spinner" /> : <>
      <p className="status">
        {v.enabled && v.keySet && v.url ? <span className="as-ok"><CheckCircle2 size={15} /> شغّالة: زر المكالمة بيطلع بمحادثة سارة</span>
          : <span className="as-bad"><CircleAlert size={15} /> مطفية: ما في زر مكالمة بالمحادثة</span>}
      </p>
      <label className="field"><span className="lbl">عنوان رَدّ</span>
        <input dir="ltr" type="url" autoComplete="off" spellCheck={false} value={url} maxLength={300} placeholder="https://radd.zakiai.io" onChange={(e) => setUrl(e.target.value)} /></label>
      <label className="field"><span className="lbl">{v.keySet ? `مفتاح التطبيقات (محفوظ، آخره …${v.last4})` : 'مفتاح التطبيقات'}</span>
        <input dir="ltr" type="password" autoComplete="off" spellCheck={false} value={key} maxLength={200} placeholder={v.keySet ? '•••••••• (محفوظ)' : 'radd_…'} onChange={(e) => setKey(e.target.value)} aria-describedby="radd-key-hint" />
        <small id="radd-key-hint" className="muted">من رَدّ: الإعدادات ← «ربط التطبيقات» ← «ولّد مفتاح جديد»، وانسخه لهون.</small></label>
      <div className="row wrap">
        <label className="field"><span className="lbl">صوت سارة</span>
          <input dir="ltr" autoComplete="off" spellCheck={false} value={voice} maxLength={40} placeholder="الافتراضي (مثلاً Kore)" onChange={(e) => setVoice(e.target.value)} /></label>
        <label className="field"><span className="lbl">موديل الصوت</span>
          <select dir="ltr" value={model} onChange={(e) => setModel(e.target.value)}>
            <option value="">الأسرع ({v.models[0]})</option>
            {v.models.slice(1).map((m) => <option key={m} value={m}>{m}</option>)}
          </select></label>
      </div>
      <div className="row wrap">
        <button type="button" className="btn primary" disabled={!canSave || !!busy} onClick={() => save(true)}>{busy === 'save' ? 'عم يحفظ…' : v.enabled ? 'احفظ' : 'احفظ وشغّل'}</button>
        {v.enabled && <button type="button" className="btn ghost" disabled={!!busy} onClick={() => save(false)}>طفّي المكالمة</button>}
        <button type="button" className="btn ghost" disabled={!!busy || !url.trim() || (!key.trim() && !v.keySet)} onClick={test}><PlugZap size={15} /> {busy === 'test' ? 'عم جرّب…' : 'اختبر'}</button>
        {(v.keySet || v.url) && <button type="button" className="btn ghost" disabled={!!busy} onClick={remove}><Trash2 size={15} /> شيل الربط</button>}
      </div>
      {ping && (ping.ok ? <p className="as-ok"><CheckCircle2 size={15} /> رَدّ قبل المفتاح ✓ (ما انفتحت مكالمة ولا انصرف شي)</p> : <p className="as-bad"><CircleAlert size={15} /> {ping.error}</p>)}
    </>}
    {msg && <p className="as-ok">{msg}</p>}{err && <p className="err-text">{err}</p>}
  </section>;
}

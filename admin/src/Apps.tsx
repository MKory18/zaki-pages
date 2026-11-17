import { useEffect, useState } from 'react';
import { CheckCircle2, Plug, Trash2, Unplug } from 'lucide-react';
import { api, when } from './api.ts';

interface App { id: string; name: string; redirectUris: string[]; createdAt: number; createdBy: string; connected: boolean; scopes: string[]; connectedAt: number | null; lastUsedAt: number | null }
interface View { apps: App[]; scopes: { id: string; label: string }[]; discovery: string; authorize: string }

/** «التطبيقات المربوطة»: other Zaki systems that read orders, analytics and cart counts, with the owner's «اسمح». Owner only. */
export function Apps() {
  const [v, setV] = useState<View | null>(null);
  const [name, setName] = useState(''); const [uris, setUris] = useState('');
  const [busy, setBusy] = useState(''); const [err, setErr] = useState(''); const [made, setMade] = useState<{ id: string; name: string } | null>(null);
  useEffect(() => { api<View>('/apps').then(setV).catch((e) => setErr(e.message)); }, []);
  const act = async (what: string, fn: () => Promise<void>) => { setBusy(what); setErr(''); try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(''); } };
  const label = (s: string) => v?.scopes.find((x) => x.id === s)?.label ?? s;

  const register = () => act('add', async () => {
    const r = await api<{ id: string; apps: App[] }>('/apps', 'POST', { name, redirectUris: uris.split('\n').map((u) => u.trim()).filter(Boolean) });
    setV((old) => old && { ...old, apps: r.apps }); setMade({ id: r.id, name }); setName(''); setUris('');
  });
  const revoke = (a: App) => act(a.id, async () => {
    if (!confirm(`نلغي ربط «${a.name}»؟ كل التوكنات تبعه بتوقف فورًا، وبيحتاج يرجع ياخد موافقتك («اربط ← اسمح»).`)) return;
    const r = await api<{ apps: App[] }>(`/apps/${a.id}/revoke`, 'POST');
    setV((old) => old && { ...old, apps: r.apps });
  });
  const remove = (a: App) => act(a.id, async () => {
    if (!confirm(`نحذف «${a.name}»؟ بينلغى ربطه، وما عاد بيقدر يطلب موافقة بنفس رقم التطبيق.`)) return;
    const r = await api<{ apps: App[] }>(`/apps/${a.id}`, 'DELETE');
    setV((old) => old && { ...old, apps: r.apps });
  });

  if (!v) return err ? <p className="err-text">{err}</p> : <div className="spinner" />;
  return <div className="screen narrow">
    <header className="screen-h"><div><h1>التطبيقات المربوطة</h1>
      <p>أنظمة زكي التانية (متل الميديا باير) بتقرا من هون الطلبات والتحليلات وعدد السلات المهجورة، بعد ما تسمحلها: «اربط ← اسمح». قراءة بس، وما بتشوف ولا مرة اسم الزبون أو رقمه أو عنوانه.</p></div></header>

    <section className="card">
      {v.apps.length === 0 ? <p className="hint">ما في تطبيقات مسجّلة بعد.</p> :
        <table className="tbl"><thead><tr><th>التطبيق</th><th>شو بيقرا</th><th>انربط</th><th>آخر استعمال</th><th /></tr></thead><tbody>{v.apps.map((a) => <tr key={a.id}>
          <td>{a.name}<small dir="ltr" className="mono">{a.id}</small></td>
          <td>{a.connected ? a.scopes.map((s) => <small key={s}>{label(s)}</small>) : <span className="pill draft">مش مربوط</span>}</td>
          <td>{a.connectedAt ? when(a.connectedAt) : '—'}</td>
          <td>{a.lastUsedAt ? when(a.lastUsedAt) : a.connected ? 'لسا ما استعمله' : '—'}</td>
          <td className="acts">
            {a.connected && <button type="button" className="btn ghost small" disabled={!!busy} onClick={() => revoke(a)}><Unplug size={14} /> إلغاء الربط</button>}
            <button type="button" className="icon-btn" aria-label={`احذف ${a.name}`} disabled={!!busy} onClick={() => remove(a)}><Trash2 size={14} /></button>
          </td>
        </tr>)}</tbody></table>}
    </section>

    <section className="card">
      <div className="card-h"><div><h3><Plug size={17} /> سجّل تطبيق جديد</h3>
        <small>بتاخد رقم تطبيق (client_id) بتحطه بإعدادات التطبيق التاني. ما في كلمة سر: التطبيق بيفتحلك صفحة «اربط ← اسمح»، وإنت بتوافق.</small></div></div>
      <label className="field"><span className="lbl">اسم التطبيق</span><input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="الميديا باير" /></label>
      <label className="field"><span className="lbl">روابط الرجوع (رابط بكل سطر)</span>
        <textarea dir="ltr" rows={3} value={uris} onChange={(e) => setUris(e.target.value)} placeholder="https://…/oauth/callback" aria-describedby="apps-uri-hint" />
        <small id="apps-uri-hint" className="muted">لازم تبدأ بـ https://، إلا للتجربة على localhost. بتنقارن حرف بحرف.</small></label>
      <div className="row wrap"><button type="button" className="btn primary" disabled={!name.trim() || !uris.trim() || !!busy} onClick={register}>{busy === 'add' ? 'عم يسجّل…' : 'سجّل'}</button></div>
      {made && <p className="as-ok"><CheckCircle2 size={15} /> انسجّل «{made.name}». رقم التطبيق: <code dir="ltr">{made.id}</code></p>}
      <small className="muted">للمطوّر: <code dir="ltr">{v.discovery}</code></small>
    </section>
    {err && <p className="err-text">{err}</p>}
  </div>;
}

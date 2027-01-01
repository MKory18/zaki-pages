import { useEffect, useState } from 'react';
import { CheckCircle2, Copy, KeyRound, Plus, Trash2 } from 'lucide-react';
import { api, when } from './api.ts';

interface Tok { id: string; name: string; scopes: string[]; last4: string; createdAt: number; createdBy: string; expiresAt: number; lastUsedAt: number | null; status: 'active' | 'expired' | 'revoked' }
interface View { tokens: Tok[]; scopes: { id: string; label: string }[]; defaultDays: number; maxDays: number }
const STATUS = { active: 'شغّال', expired: 'انتهى', revoked: 'ملغي' } as const;
/** The system a permission is for: the token's name until the owner writes another. */
const SCOPE_NAME: Record<string, string> = { 'command.read': 'مركز القيادة', 'catalog.read': 'رَدّ' };

/**
 * «توكنات الأنظمة»: a read token for another Zaki system (today «مركز القيادة»). The owner mints it here, copies it ONCE and
 * pastes it into that system. The server keeps only its hash: the screen can show the full token this one time and
 * afterwards only its last 4 characters. Owner only.
 */
export function SystemTokensCard() {
  const [v, setV] = useState<View | null>(null);
  const [name, setName] = useState('مركز القيادة'); const [days, setDays] = useState('');
  const [scope, setScope] = useState('command.read');
  /** The name follows the permission while the owner has not typed their own. */
  const pickScope = (s: string) => { setScope(s); setName((n) => (Object.values(SCOPE_NAME).includes(n) || !n.trim() ? SCOPE_NAME[s] ?? n : n)); };
  const [busy, setBusy] = useState(''); const [err, setErr] = useState('');
  const [fresh, setFresh] = useState<{ name: string; token: string } | null>(null); const [copied, setCopied] = useState(false);
  useEffect(() => { api<View>('/system-tokens').then(setV).catch((e) => setErr(e.message)); }, []);
  const act = async (what: string, fn: () => Promise<void>) => { setBusy(what); setErr(''); try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(''); } };
  const mint = () => act('mint', async () => {
    const r = await api<{ token: string; tokens: Tok[] }>('/system-tokens', 'POST', { name, scopes: [scope], ...(days.trim() ? { days: Number(days) } : {}) });
    setV((old) => old && { ...old, tokens: r.tokens }); setFresh({ name: name.trim(), token: r.token }); setCopied(false); setDays('');
  });
  const revoke = (t: Tok) => act(t.id, async () => {
    if (!confirm(`نلغي توكن «${t.name}» (…${t.last4})؟ أول طلب فيه بعد هيك بينرفض.`)) return;
    const r = await api<{ tokens: Tok[] }>(`/system-tokens/${t.id}/revoke`, 'POST');
    setV((old) => old && { ...old, tokens: r.tokens });
  });
  const copy = async () => { if (!fresh) return; try { await navigator.clipboard.writeText(fresh.token); setCopied(true); } catch { setErr('ما قدرنا ننسخ: حدّد التوكن وانسخه يدويًا'); } };

  return <section className="card">
    <div className="card-h"><div><h3><KeyRound size={17} /> توكنات الأنظمة</h3>
      <small>توكن بتعطيه لنظام تاني من أنظمة زكي ليقرا من هون: «مركز القيادة» بيقرا أرقام يومية مجمّعة لكل صفحة، و«رَدّ» بيقرا المنتجات والأسعار والعروض ليحكي عنها بالمكالمات. قراءة بس، وما بيشوف ولا مرة اسم الزبون أو رقمه أو عنوانه. بيظهر كامل مرة وحدة، وبعدها بنحفظ منه بصمة بس.</small></div></div>
    {!v ? !err && <div className="spinner" /> : <>
      {fresh && <div className="cc-block" role="status">
        <p className="as-ok"><CheckCircle2 size={15} /> انعمل توكن «{fresh.name}». انسخه هلأ وحطه بإعدادات النظام التاني: ما رح يظهر مرة تانية.</p>
        <input dir="ltr" readOnly value={fresh.token} onFocus={(e) => e.currentTarget.select()} aria-label="التوكن الجديد" />
        <div className="row wrap"><button type="button" className="btn primary" onClick={copy}><Copy size={15} /> {copied ? 'اننسخ ✓' : 'انسخ'}</button>
          <button type="button" className="btn ghost" onClick={() => setFresh(null)}>خلصت، أخفيه</button></div>
      </div>}
      {v.tokens.length === 0 ? <p className="hint">ما في توكنات بعد.</p> :
        <table className="tbl"><thead><tr><th>النظام</th><th>الصلاحية</th><th>الحالة</th><th>آخر استعمال</th><th /></tr></thead><tbody>{v.tokens.map((t) => <tr key={t.id}>
          <td>{t.name}<small className="mono" dir="ltr">zpk_…{t.last4}</small><small>{t.createdBy} · {when(t.createdAt)}</small></td>
          <td>{t.scopes.map((s) => <small key={s} dir="ltr">{s}</small>)}</td>
          <td><span className={`pill ${t.status === 'active' ? '' : 'draft'}`}>{STATUS[t.status]}</span><small>{t.status === 'revoked' ? '' : `لحد ${when(t.expiresAt)}`}</small></td>
          <td>{t.lastUsedAt ? when(t.lastUsedAt) : 'لسا ما انستعمل'}</td>
          <td className="acts">{t.status === 'active' && <button type="button" className="icon-btn" aria-label={`إلغاء توكن ${t.name}`} disabled={!!busy} onClick={() => revoke(t)}><Trash2 size={14} /></button>}</td>
        </tr>)}</tbody></table>}
      <h4 className="cc-title"><Plus size={15} /> توكن جديد</h4>
      <div className="grid2">
        <label className="field"><span className="lbl">اسم النظام</span><input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></label>
        <label className="field"><span className="lbl">المدة بالأيام</span><input dir="ltr" type="number" min={1} max={v.maxDays} value={days} placeholder={String(v.defaultDays)} onChange={(e) => setDays(e.target.value)} /></label>
      </div>
      <label className="field"><span className="lbl">الصلاحية</span>
        <select value={scope} onChange={(e) => pickScope(e.target.value)}>{v.scopes.map((s) => <option key={s.id} value={s.id}>{SCOPE_NAME[s.id] ?? s.id} ({s.id})</option>)}</select></label>
      <small className="muted">{v.scopes.find((s) => s.id === scope)?.label}</small>
      <div className="row wrap"><button type="button" className="btn primary" disabled={!name.trim() || !!busy} onClick={mint}>{busy === 'mint' ? 'عم نعمله…' : 'اعمل توكن'}</button></div>
    </>}
    {err && <p className="err-text">{err}</p>}
  </section>;
}

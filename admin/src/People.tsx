import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Eye, EyeOff, KeyRound, Plus, RefreshCw, Trash2, UserPlus, X } from 'lucide-react';
import { api } from './api.ts';
import { ago } from './Home.tsx';
import { ACCENTS, FONTS, PRESETS, SIZES, applyLook, type Look } from './look.ts';

export const ROLE_NAME: Record<string, string> = { owner: 'مالك', publisher: 'ناشر', editor: 'محرر', viewer: 'مشاهد' };
const ROLE_TEXT: Record<string, string> = {
  viewer: 'بيشوف الصفحات والطلبات والتحليلات، وما بيعدّل شي.',
  editor: 'بيعدّل الصفحات كمسودات، والنشر بيضل لغيره.',
  publisher: 'بيعدّل وبينشر ويوقف الصفحات.',
  owner: 'كل شي: الإعدادات، الفريق، البكسل، والكود المخصص.',
};
const ROLE_ORDER = ['viewer', 'editor', 'publisher', 'owner'];

/** A password someone can type from a phone: no look-alike letters, 14 characters. */
function makePassword() {
  const abc = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const r = crypto.getRandomValues(new Uint32Array(14));
  return Array.from(r, (n) => abc[n % abc.length]).join('');
}

const initials = (name: string, email: string) => (name || email).trim().slice(0, 1).toUpperCase();
const hue = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

interface Member { id: string; email: string; name: string; role: string; createdAt: number; lastSeenAt: number | null }

export function Team({ me }: { me: { id: string } }) {
  const [list, setList] = useState<Member[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [reset, setReset] = useState<Member | null>(null);
  const [err, setErr] = useState('');
  const load = () => api('/users').then((r) => setList(r.users)).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);
  const patch = async (id: string, body: object) => { setErr(''); try { await api(`/users/${id}`, 'PATCH', body); load(); } catch (e) { setErr((e as Error).message); load(); } };
  return <div className="screen">
    <header className="screen-h"><div><h1>الفريق</h1><p>كل شخص بحسابه وكلمة سرّه، وكل واحد بيشوف ويعمل حسب دوره.</p></div>
      <button type="button" className="btn primary" onClick={() => setAdding(true)}><UserPlus size={16} /> أضف شخص</button></header>
    <div className="roles">{ROLE_ORDER.map((r) => <div key={r} className={`role-card r-${r}`}><b>{ROLE_NAME[r]}</b><small>{ROLE_TEXT[r]}</small></div>)}</div>
    {err && <div className="banner err"><span>{err}</span></div>}
    {!list ? <div className="spinner" /> : <div className="members">{list.map((u) => <div key={u.id} className="member">
      <span className="avatar" style={{ background: `hsl(${hue(u.email)} 55% 45%)` }}>{initials(u.name, u.email)}</span>
      <div className="m-who"><b>{u.name || u.email.split('@')[0]}{u.id === me.id && <span className="pill">أنت</span>}</b><small dir="ltr">{u.email}</small></div>
      <small className="m-seen">{u.lastSeenAt ? `آخر دخول ${ago(u.lastSeenAt)}` : 'ما دخل بعد'}</small>
      <select value={u.role} aria-label={`دور ${u.email}`} onChange={(e) => patch(u.id, { role: e.target.value })}>{ROLE_ORDER.map((r) => <option key={r} value={r}>{ROLE_NAME[r]}</option>)}</select>
      <div className="m-acts">
        <button type="button" className="icon-btn" title="كلمة سر جديدة" aria-label={`كلمة سر جديدة لـ ${u.email}`} onClick={() => setReset(u)}><KeyRound size={16} /></button>
        {u.id !== me.id && <button type="button" className="icon-btn" title="إزالة من الفريق" aria-label={`إزالة ${u.email}`} onClick={async () => { if (confirm(`إزالة ${u.email} من الفريق؟ ما رح يقدر يدخل بعدها.`)) { try { await api(`/users/${u.id}`, 'DELETE'); load(); } catch (e) { setErr((e as Error).message); } } }}><Trash2 size={16} /></button>}
      </div>
    </div>)}</div>}
    {adding && <AddMember onClose={() => setAdding(false)} onDone={load} />}
    {reset && <ResetPassword who={reset} onClose={() => setReset(null)} />}
  </div>;
}

function Credentials({ email, password }: { email: string; password: string }) {
  const [copied, setCopied] = useState(false);
  const text = `رابط الدخول: ${location.origin}/admin\nالبريد: ${email}\nكلمة السر: ${password}`;
  return <div className="creds"><p>ابعتله هالمعلومات بشكل خاص حتى يدخل:</p><pre dir="auto">{text}</pre>
    <button type="button" className="btn ghost" onClick={async () => { await navigator.clipboard.writeText(text); setCopied(true); }}>{copied ? <Check size={15} /> : <Copy size={15} />} {copied ? 'انسخت' : 'انسخ'}</button></div>;
}

function PasswordField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [show, setShow] = useState(false);
  return <div className="pw-field"><input dir="ltr" type={show ? 'text' : 'password'} autoComplete="new-password" value={value} onChange={(e) => onChange(e.target.value)} placeholder="10 أحرف على الأقل" />
    <button type="button" className="icon-btn" aria-label={show ? 'إخفاء' : 'إظهار'} onClick={() => setShow(!show)}>{show ? <EyeOff size={16} /> : <Eye size={16} />}</button>
    <button type="button" className="btn ghost small" onClick={() => { onChange(makePassword()); setShow(true); }}><RefreshCw size={14} /> ولّد</button></div>;
}

function AddMember({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ name: '', email: '', password: makePassword(), role: 'editor' });
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  return <div className="modal-bg" onClick={onClose}><div className="modal" role="dialog" aria-modal="true" aria-label="أضف شخص للفريق" onClick={(e) => e.stopPropagation()}>
    <header><h3>{done ? 'انضاف للفريق' : 'أضف شخص للفريق'}</h3><button type="button" className="icon-btn" aria-label="إغلاق" onClick={onClose}><X size={18} /></button></header>
    {done ? <div className="modal-b"><Credentials email={f.email} password={f.password} /></div> : <form className="modal-b" onSubmit={async (e) => {
      e.preventDefault(); setBusy(true); setErr('');
      try { await api('/users', 'POST', f); setDone(true); onDone(); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
    }}>
      <label className="field"><span>الاسم</span><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="مثلًا: سارة" maxLength={60} /></label>
      <label className="field"><span>البريد</span><input dir="ltr" type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} placeholder="name@example.com" /></label>
      <div className="field"><span className="lbl">كلمة السر</span><PasswordField value={f.password} onChange={(v) => setF({ ...f, password: v })} /></div>
      <div className="field"><span className="lbl">الدور</span><div className="role-pick">{ROLE_ORDER.map((r) => <button type="button" key={r} className={f.role === r ? 'on' : ''} onClick={() => setF({ ...f, role: r })}><b>{ROLE_NAME[r]}</b><small>{ROLE_TEXT[r]}</small></button>)}</div></div>
      {err && <p className="err-text">{err}</p>}
      <footer><button type="button" className="btn ghost" onClick={onClose}>إلغاء</button><button className="btn primary" disabled={busy}><Plus size={15} /> أضف</button></footer>
    </form>}
  </div></div>;
}

function ResetPassword({ who, onClose }: { who: Member; onClose: () => void }) {
  const [pw, setPw] = useState(makePassword());
  const [err, setErr] = useState(''); const [done, setDone] = useState(false);
  return <div className="modal-bg" onClick={onClose}><div className="modal" role="dialog" aria-modal="true" aria-label="كلمة سر جديدة" onClick={(e) => e.stopPropagation()}>
    <header><h3>كلمة سر جديدة لـ {who.name || who.email}</h3><button type="button" className="icon-btn" aria-label="إغلاق" onClick={onClose}><X size={18} /></button></header>
    <div className="modal-b">{done ? <Credentials email={who.email} password={pw} /> : <>
      <p className="muted">كلمة السر القديمة بتوقف، وبيطلع من كل الأجهزة.</p>
      <PasswordField value={pw} onChange={setPw} />
      {err && <p className="err-text">{err}</p>}
      <footer><button type="button" className="btn ghost" onClick={onClose}>إلغاء</button><button type="button" className="btn primary" onClick={async () => { setErr(''); try { await api(`/users/${who.id}`, 'PATCH', { password: pw }); setDone(true); } catch (e) { setErr((e as Error).message); } }}>غيّرها</button></footer>
    </>}</div>
  </div></div>;
}

// ── my account and the look ──
const HEADER_BG: Record<Look['header'], (accent: string) => string> = { dark: () => '#141414', light: () => '#ffffff', brand: (a) => a };

export function Account({ me, look, onMe, onLook }: { me: { email: string; name: string; role: string }; look: Look; onMe: (m: any) => void; onLook: (l: Look) => void }) {
  const [name, setName] = useState(me.name);
  const [saved, setSaved] = useState('');
  const [pw, setPw] = useState({ current: '', next: '' }); const [pwMsg, setPwMsg] = useState(''); const [pwErr, setPwErr] = useState('');
  const timer = useRef<number>(0);
  const set = (l: Partial<Look>, keepPreset = false) => {
    const next = { ...look, ...l, preset: keepPreset ? l.preset : undefined } as Look;
    applyLook(next); onLook(next);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => api('/me', 'PUT', { prefs: next }).then(onMe).catch(() => {}), 500);
  };
  return <div className="screen narrow">
    <header className="screen-h"><div><h1>حسابي والمظهر</h1><p>المظهر لإلك إنت بس، وبيلحقك على أي جهاز بتدخل منه.</p></div></header>

    <section className="card"><h3>أنماط جاهزة</h3>
      <div className="presets">{PRESETS.map((p) => <button type="button" key={p.id} className={`preset ${look.preset === p.id ? 'on' : ''}`} onClick={() => set({ ...p.look, preset: p.id }, true)}>
        <span className={`pv ${p.look.mode}`}><span className="pv-top" style={{ background: HEADER_BG[p.look.header](p.look.accent) }} /><span className="pv-body"><span className="pv-side" /><span className="pv-main"><i style={{ background: p.look.accent }} /><i /><i /></span></span></span>
        <b>{p.name}{look.preset === p.id && <Check size={14} />}</b>
      </button>)}</div>
    </section>

    <section className="card"><h3>خصّصه على ذوقك</h3>
      <div className="field"><span className="lbl">اللون الأساسي</span><div className="swatches">{ACCENTS.map((a) => <button type="button" key={a.hex} title={a.name} aria-label={a.name} aria-pressed={look.accent === a.hex} className={look.accent === a.hex ? 'on' : ''} style={{ background: a.hex }} onClick={() => set({ accent: a.hex })}>{look.accent === a.hex && <Check size={14} />}</button>)}
        <label className="swatch-custom" title="لون من اختيارك"><input type="color" value={look.accent} onChange={(e) => set({ accent: e.target.value })} aria-label="لون من اختيارك" /></label></div></div>
      <div className="grid2">
        <div className="field"><span className="lbl">الوضع</span><div className="seg wide">{([['light', 'فاتح'], ['dark', 'داكن'], ['auto', 'حسب الجهاز']] as const).map(([k, l]) => <button type="button" key={k} className={look.mode === k ? 'on' : ''} onClick={() => set({ mode: k })}>{l}</button>)}</div></div>
        <div className="field"><span className="lbl">الشريط العلوي</span><div className="seg wide">{([['dark', 'غامق'], ['light', 'فاتح'], ['brand', 'بلون الأساسي']] as const).map(([k, l]) => <button type="button" key={k} className={look.header === k ? 'on' : ''} onClick={() => set({ header: k })}>{l}</button>)}</div></div>
      </div>
      <div className="field"><span className="lbl">الخط</span><div className="fonts">{FONTS.map((f) => <button type="button" key={f.key} className={look.font === f.key ? 'on' : ''} style={{ fontFamily: f.stack }} onClick={() => set({ font: f.key })}><b>{f.label}</b><span>أهلًا، عندك 24 طلب جديد</span></button>)}</div>
        <small className="hint">«خط آيفون» هو خط آبل نفسه على الآيفون والماك. على ويندوز وأندرويد بيطلع أقرب خط مفتوح إلو.</small></div>
      <div className="field"><span className="lbl">حجم الخط</span><div className="seg">{SIZES.map((s) => <button type="button" key={s.key} className={look.size === s.key ? 'on' : ''} onClick={() => set({ size: s.key })} style={{ fontSize: 13 * s.scale }}>{s.label}</button>)}</div></div>
    </section>

    <section className="card"><h3>معلوماتي</h3>
      <div className="grid2"><label className="field"><span className="lbl">الاسم</span><input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="بيطلع بالترحيب" /></label>
        <label className="field"><span className="lbl">البريد</span><input dir="ltr" value={me.email} disabled /></label></div>
      <button type="button" className="btn primary" onClick={async () => { onMe(await api('/me', 'PUT', { name })); setSaved('انحفظ'); setTimeout(() => setSaved(''), 2000); }}>حفظ</button> {saved && <span className="muted">{saved}</span>}
    </section>

    <section className="card"><h3>تغيير كلمة السر</h3>
      <div className="grid2"><label className="field"><span className="lbl">الحالية</span><input dir="ltr" type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></label>
        <label className="field"><span className="lbl">الجديدة</span><input dir="ltr" type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} placeholder="10 أحرف على الأقل" /></label></div>
      <button type="button" className="btn ghost" disabled={!pw.current || !pw.next} onClick={async () => { setPwErr(''); setPwMsg(''); try { await api('/me/password', 'PUT', pw); setPw({ current: '', next: '' }); setPwMsg('تغيّرت، والأجهزة التانية طلعت'); } catch (e) { setPwErr((e as Error).message); } }}>غيّر كلمة السر</button> {pwMsg && <span className="muted">{pwMsg}</span>}{pwErr && <p className="err-text">{pwErr}</p>}
    </section>
  </div>;
}

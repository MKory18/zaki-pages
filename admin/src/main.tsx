import './zod-config.ts';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BarChart3, Code2, Files, Globe, Image as ImageIcon, LogOut, PhoneMissed, Radar, ReceiptText, Settings as Cog } from 'lucide-react';
import { api, navigate } from './api.ts';
import { Editor } from './Editor.tsx';
import { Analytics, Domains, Pages, Pixels, Settings } from './Screens.tsx';
import { CustomCode, Leads, MediaLibrary, Orders } from './Ops.tsx';
import './styles.css';

const path = () => location.pathname.replace(/^\/admin/, '') || '/';

function Login({ onDone }: { onDone: (u: any) => void }) {
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  return <div className="login"><form onSubmit={async (e) => { e.preventDefault(); setBusy(true); setErr(''); try { onDone(await api('/login', 'POST', { email, password })); } catch (x) { setErr((x as Error).message); setBusy(false); } }}>
    <div className="logo">ز</div><h1>زكي صفحات</h1><p>صفحات هبوط مربوطة بنظام طلباتك</p>
    <label>البريد<input dir="ltr" type="email" autoComplete="username" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
    <label>كلمة المرور<input dir="ltr" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
    {err && <p className="err-text">{err}</p>}
    <button className="btn primary full" disabled={busy}>{busy ? '…' : 'دخول'}</button>
  </form></div>;
}

const NAV = [['/', 'الصفحات', Files, 0], ['/orders', 'الطلبات', ReceiptText, 0], ['/leads', 'السلات المهجورة', PhoneMissed, 0], ['/analytics', 'التحليلات', BarChart3, 0], ['/media', 'مكتبة الصور', ImageIcon, 0], ['/pixels', 'البكسل', Radar, 0], ['/domains', 'النطاقات', Globe, 0], ['/code', 'الكود المخصص', Code2, 1], ['/settings', 'الإعدادات', Cog, 0]] as const;

function App() {
  const [user, setUser] = useState<any | undefined>(undefined);
  const [route, setRoute] = useState(path());
  useEffect(() => { api('/me').then(setUser).catch(() => setUser(null)); const f = () => setRoute(path()); addEventListener('popstate', f); return () => removeEventListener('popstate', f); }, []);
  if (user === undefined) return <div className="center-msg"><div className="spinner" /></div>;
  if (!user) return <Login onDone={setUser} />;
  const edit = /^\/edit\/([\w-]+)/.exec(route);
  if (edit) return <Editor key={edit[1]} id={edit[1]} canPublish={user.role === 'owner' || user.role === 'publisher'} />;
  return <div className="shell">
    <nav className="side"><div className="brand"><span className="logo sm">ز</span><b>زكي صفحات</b></div>
      {NAV.filter(([, , , ownerOnly]) => !ownerOnly || user.role === 'owner').map(([to, label, Icon]) => <a key={to} href={`/admin${to}`} className={route === to ? 'on' : ''} aria-current={route === to ? 'page' : undefined} onClick={(e) => { e.preventDefault(); navigate(to); }}><Icon size={17} />{label}</a>)}
      <div className="side-end"><small dir="ltr">{user.email}</small><button type="button" className="link-btn" onClick={async () => { await api('/logout', 'POST'); setUser(null); }}><LogOut size={14} /> خروج</button></div></nav>
    <div className="content">{route === '/orders' ? <Orders /> : route === '/leads' ? <Leads /> : route === '/media' ? <MediaLibrary /> : route === '/code' ? <CustomCode /> : route === '/analytics' ? <Analytics /> : route === '/pixels' ? <Pixels /> : route === '/domains' ? <Domains /> : route === '/settings' ? <Settings /> : <Pages />}</div>
  </div>;
}

createRoot(document.getElementById('app')!).render(<StrictMode><App /></StrictMode>);

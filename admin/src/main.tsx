import './zod-config.ts';
import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BarChart3, Bell, Bot, Package, ShoppingBag, Moon, Sun, Wand2, Code2, Files, Globe, Image as ImageIcon, LayoutDashboard, LogOut, Menu, Palette, PhoneMissed, Plug, Radar, ReceiptText, Settings as Cog, Sparkles, UserRound, Users, X } from 'lucide-react';
import { api, fmt, navigate } from './api.ts';
import { Editor } from './Editor.tsx';
import { Domains, Pages, Pixels, Settings } from './Screens.tsx';
import { Analytics } from './Analytics.tsx';
import { Account, ROLE_NAME, Team } from './People.tsx';
import { applyLook, bootLook, normalizeLook, type Look } from './look.ts';
import { CustomCode, Leads, MediaLibrary } from './Ops.tsx';
import { Orders } from './OrdersView.tsx';
import { Home, Notifications, type HomeData } from './Home.tsx';
import { ComingSoon } from './ComingSoon.tsx';
import { TopPages } from './TopPages.tsx';
import { Assistant } from './Assistant.tsx';
import { Products } from './Products.tsx';
import { Store } from './Store.tsx';
import { Apps } from './Apps.tsx';
import { CountrySwitcher, StoreSwitcher } from './Country.tsx';
import './styles.css';
import logo from './brand/zaki-pages-logo.webp';
import { BRAND } from './brand.ts';

bootLook();
const path = () => location.pathname.replace(/^\/admin/, '') || '/';

/** The name with its one-line description under it, next to the logo (top bar and side menu). */
function BrandText() { return <span className="brand-text"><b dir="ltr">{BRAND.name}</b><small>{BRAND.tagline}</small></span>; }

function Login({ onDone }: { onDone: (u: any) => void }) {
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  return <div className="login"><form onSubmit={async (e) => { e.preventDefault(); setBusy(true); setErr(''); try { onDone(await api('/login', 'POST', { email, password })); } catch (x) { setErr((x as Error).message); setBusy(false); } }}>
    <img className="brand-logo" src={logo} alt="" width={96} height={96} /><h1 className="brand-name" dir="ltr">{BRAND.name}</h1><p>{BRAND.tagline}</p>
    <label>البريد<input dir="ltr" type="email" autoComplete="username" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
    <label>كلمة المرور<input dir="ltr" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
    {err && <p className="err-text">{err}</p>}
    <button className="btn primary full" disabled={busy}>{busy ? '…' : 'دخول'}</button>
  </form></div>;
}

/** 30000 → 30K, the way a sidebar badge has room for it. */
const compact = (n: number) => (n >= 1e6 ? `${Math.round(n / 1e5) / 10}M` : n >= 1e4 ? `${Math.round(n / 1e3)}K` : n >= 1e3 ? `${Math.round(n / 100) / 10}K` : String(n));

type Badge = 'pages' | 'orders' | 'leads' | 'soon' | '';
const NAV: [string, string, typeof Files, Badge, boolean][] = [
  ['/', 'لوحة التحكم', LayoutDashboard, '', false],
  ['/pages', 'الصفحات', Files, 'pages', false],
  ['/products', 'المنتجات', Package, '', false],
  ['/generate', 'توليد اللاندينج', Wand2, 'soon', false],
  ['/orders', 'الطلبات', ReceiptText, 'orders', false],
  ['/store', 'طلبات المتجر', ShoppingBag, '', false],
  ['/assistant', 'المساعد الذكي', Bot, '', false],
  ['/leads', 'السلات المهجورة', PhoneMissed, 'leads', false],
  ['/analytics', 'التحليلات', BarChart3, '', false],
  ['/media', 'مكتبة الصور', ImageIcon, '', false],
  ['/pixels', 'البكسل', Radar, '', false],
  ['/domains', 'النطاقات', Globe, '', false],
  ['/code', 'الكود المخصص', Code2, '', true],
  ['/team', 'الفريق', Users, '', true],
  ['/apps', 'التطبيقات المربوطة', Plug, '', true],
  ['/settings', 'الإعدادات', Cog, '', false],
  ['/account', 'حسابي والمظهر', Palette, '', false],
];

function App() {
  const [user, setUser] = useState<any | undefined>(undefined);
  const [route, setRoute] = useState(path());
  const [home, setHome] = useState<HomeData | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [menu, setMenu] = useState(false);
  // The side menu is a drawer on a phone (styles.css, ≤720px); on a wide screen `nav` has no effect.
  const [nav, setNav] = useState(false);
  const [look, setLook] = useState<Look>(() => { try { return normalizeLook(JSON.parse(localStorage.getItem('zp_look') ?? 'null')); } catch { return normalizeLook(null); } });
  const loadHome = useCallback(() => api('/home').then(setHome).catch(() => {}), []);
  // The account's look wins over what this browser remembered.
  const signedIn = (u: any) => {
    // Sent here by «اربط ← اسمح» to sign in first: back to that consent screen, and nowhere else.
    const next = new URLSearchParams(location.search).get('next') ?? '';
    if (u && /^\/oauth\/authorize\?[^\\]*$/.test(next)) { location.assign(next); return; }
    setUser(u); if (u?.prefs && Object.keys(u.prefs).length) { const l = normalizeLook(u.prefs); applyLook(l); setLook(l); } };
  useEffect(() => { api('/me').then(signedIn).catch(() => setUser(null)); const f = () => setRoute(path()); addEventListener('popstate', f); return () => removeEventListener('popstate', f); }, []);
  useEffect(() => { setNav(false); }, [route]);
  useEffect(() => { if (!nav) return; const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setNav(false); }; addEventListener('keydown', esc); return () => removeEventListener('keydown', esc); }, [nav]);
  useEffect(() => { if (!user) return; loadHome(); const t = setInterval(loadHome, 60_000); return () => clearInterval(t); }, [user?.id, user?.country, loadHome]);
  if (user === undefined) return <div className="center-msg"><div className="spinner" /></div>;
  if (!user) return <Login onDone={signedIn} />;
  const edit = /^\/edit\/([\w-]+)/.exec(route);
  if (edit) return <Editor key={edit[1]} id={edit[1]} canPublish={user.role === 'owner' || user.role === 'publisher'} />;
  // One click between day and night; kept on the account like the rest of the look.
  const isDark = document.documentElement.dataset.mode === 'dark';
  const flip = () => { const next = { ...look, mode: isDark ? 'light' : 'dark', preset: undefined } as Look; applyLook(next); setLook(next); api('/me', 'PUT', { prefs: next }).catch(() => {}); };
  const badge = (b: Badge) => (b && b !== 'soon' && home ? home.counts[b] : 0);
  return <div className={`app${nav ? ' nav-open' : ''}`}>
    <header className="topbar">
      <button type="button" className="tb-btn tb-nav-btn" aria-label="القائمة" aria-expanded={nav} aria-controls="side-nav" onClick={() => setNav(true)}><Menu size={20} /></button>
      <button type="button" className="tb-brand" aria-label={`${BRAND.name}، لوحة التحكم`} onClick={() => navigate('/')}><img className="tb-logo" src={logo} alt="" width={40} height={40} /><BrandText /></button>
      {user.countries?.length > 0 && <CountrySwitcher country={user.country} countries={user.countries} owner={user.role === 'owner'} onChange={(m) => { setUser({ ...user, ...m }); setHome(null); }} />}
      {user.stores?.length > 0 && <StoreSwitcher store={user.store} stores={user.stores} owner={user.role === 'owner'} onChange={(m) => { setUser({ ...user, ...m }); setHome(null); }} />}
      <div className="tb-stats">
        <div><small>طلبات اليوم</small><b>{fmt(home?.today.orders ?? 0)}</b></div>
        <div><small>قيمة طلبات اليوم</small><b dir="ltr">{fmt(Math.round((home?.today.revenue ?? 0) * 100) / 100)}</b></div>
        <div className={`tb-oms ${home?.oms ? 'ok' : 'bad'}`}><i />{home ? (home.oms ? 'نظام الطلبات متصل' : 'نظام الطلبات غير متصل') : '…'}</div>
      </div>
      <div className="tb-actions">
        <TopPages top={home?.top} />
        <button type="button" className="tb-btn" aria-label={isDark ? 'الوضع النهاري' : 'الوضع الليلي'} title={isDark ? 'الوضع النهاري' : 'الوضع الليلي'} onClick={flip}>{isDark ? <Sun size={19} /> : <Moon size={19} />}</button>
        <button type="button" className="tb-btn" aria-label="الإشعارات" onClick={() => setDrawer(true)}><Bell size={19} />{!!home?.unread && <span className="tb-count">{home.unread > 99 ? '+99' : home.unread}</span>}</button>
        <div className="tb-user"><button type="button" className="tb-btn" aria-label="الحساب" aria-expanded={menu} onClick={() => setMenu((m) => !m)}><UserRound size={19} /></button>
          {menu && <div className="tb-menu" role="menu"><b>{user.name || user.email.split('@')[0]}</b><small dir="ltr">{user.email} · {ROLE_NAME[user.role]}</small><button type="button" onClick={() => { setMenu(false); navigate('/account'); }}><Palette size={14} /> حسابي والمظهر</button><button type="button" onClick={async () => { await api('/logout', 'POST'); setUser(null); }}><LogOut size={14} /> خروج</button></div>}
        </div>
      </div>
    </header>
    <div className="shell">
      <nav className="side" id="side-nav" aria-label="القائمة الرئيسية">
        <div className="side-head"><img className="tb-logo" src={logo} alt="" width={40} height={40} /><BrandText /><button type="button" className="icon-btn" aria-label="أغلق القائمة" onClick={() => setNav(false)}><X size={20} /></button></div>
        {NAV.filter(([, , , , ownerOnly]) => !ownerOnly || user.role === 'owner').map(([to, label, Icon, b]) => {
          const on = route === to;
          const n = badge(b);
          return <a key={to} href={`/admin${to}`} className={on ? 'on' : ''} aria-current={on ? 'page' : undefined} onClick={(e) => { e.preventDefault(); setMenu(false); navigate(to); }}>
            <Icon size={18} /><span>{label}</span>{b === 'soon' ? <em className="soon">قريبًا</em> : n > 0 && <em className={b === 'leads' ? 'hot' : ''}>{compact(n)}</em>}
          </a>;
        })}
        <div className="promo"><Sparkles size={18} /><b>نظام تصميم جديد</b><p>24 خط عربي، و38 تصميم، وصفحات خفيفة حتى على النت الضعيف.</p><button type="button" onClick={() => navigate('/pages')}>جرّبه بصفحة</button></div>
      </nav>
      <main className="content" key={`${user.country}:${user.store ?? ""}`}>{route === '/' ? <Home data={home} reload={loadHome} /> : route === '/pages' ? <Pages /> : route === '/products' ? <Products canEdit={user.role === 'owner' || user.role === 'publisher'} /> : route === '/orders' ? <Orders /> : route === '/store' ? <Store canEdit={user.role === 'owner' || user.role === 'publisher'} /> : route === '/assistant' ? <Assistant canEdit={user.role === 'owner' || user.role === 'publisher'} /> : route === '/leads' ? <Leads /> : route === '/media' ? <MediaLibrary /> : route === '/code' ? <CustomCode /> : route === '/analytics' ? <Analytics /> : route === '/pixels' ? <Pixels /> : route === '/domains' ? <Domains /> : route === '/settings' ? <Settings owner={user.role === 'owner'} /> : route === '/generate' ? <ComingSoon /> : route === '/team' && user.role === 'owner' ? <Team me={user} /> : route === '/apps' && user.role === 'owner' ? <Apps /> : route === '/account' ? <Account me={user} look={look} onMe={(m) => setUser({ ...user, ...m })} onLook={setLook} /> : <Home data={home} reload={loadHome} />}</main>
    </div>
    {nav && <button type="button" className="scrim" aria-label="أغلق القائمة" tabIndex={-1} onClick={() => setNav(false)} />}
    {drawer && <Notifications onClose={() => setDrawer(false)} onRead={loadHome} />}
  </div>;
}

// The installable app: the worker keeps only the admin shell (see src/pwa/sw.js). A failure to register never breaks the admin.
if ('serviceWorker' in navigator) addEventListener('load', () => { navigator.serviceWorker.register('/admin/sw.js', { scope: '/admin/' }).catch(() => {}); });

createRoot(document.getElementById('app')!).render(<StrictMode><App /></StrictMode>);

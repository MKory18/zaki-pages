import { useEffect, useState } from 'react';
import { Check, CheckCheck, ChevronDown, ChevronLeft, PackageCheck, PhoneMissed, ShieldAlert, Timer, TriangleAlert, X } from 'lucide-react';
import { api, fmt, navigate } from './api.ts';

export interface HomeData {
  name: string; store: string; logo: string; role: string; oms: boolean;
  steps: { key: string; done: boolean; recommended?: boolean }[];
  week: { views: number; orders: number; revenue: number; confirmed: number; delivered: number };
  today: { orders: number; revenue: number };
  counts: { pages: number; orders: number; leads: number; held: number };
  unread: number;
  /** Pixels whose server side is off or failing (same words as «البكسل»). */
  pixelWarnings?: { pixel: string; level: 'error' | 'warn'; code: string; text: string }[];
  top?: { today: import('./TopPages.tsx').TopPage[]; week: import('./TopPages.tsx').TopPage[] };
}

const STEP: Record<string, { title: string; text: string; cta: string; to: string }> = {
  oms: { title: 'اربط نظام الطلبات', text: 'المفتاح والسر من OMS بيخلوا المنتجات تطلع هون والطلبات توصل لفريق التأكيد.', cta: 'شوف حالة الربط', to: '/settings' },
  page: { title: 'أنشئ أول صفحة', text: 'اختر منتج من OMS، وبنية بيع، وتصميم حسب نوع المنتج. الصفحة بتطلع جاهزة وبتعدّلها بعدين.', cta: 'صفحة جديدة', to: '/pages' },
  publish: { title: 'انشر الصفحة', text: 'وقت النشر الصور بتنضغط والخطوط بتنقص، وعدّاد الوزن فوق المحرر بيقلك قديش أول شاشة.', cta: 'الصفحات', to: '/pages' },
  pixel: { title: 'أضف البكسل', text: 'ميتا وتيك توك وسناب وجوجل، مع التحويلات من الخادم حتى ينحسب كل طلب مرة وحدة.', cta: 'البكسل', to: '/pixels' },
  contact: { title: 'زر واتساب وماسنجر', text: 'بيطلعوا بصفحة الشكر برسالة جاهزة فيها رقم الطلب.', cta: 'الإعدادات', to: '/settings' },
  test: { title: 'أرقام الطلبات التجريبية', text: 'طلبات هالأرقام ما بتوصل للبنات ولا بتنحسب بالبكسل، حتى تجرّب براحتك.', cta: 'الإعدادات', to: '/settings' },
  domain: { title: 'اربط دومين خاص', text: 'الصفحة بتشتغل على دومينك بعد ما تثبت ملكيته بسجل TXT.', cta: 'النطاقات', to: '/domains' },
};

const money = (n: number) => fmt(Math.round(n * 100) / 100);

export function Home({ data, reload }: { data: HomeData | null; reload: () => void }) {
  const firstOpen = data?.steps.find((s) => !s.done)?.key ?? '';
  const [open, setOpen] = useState(firstOpen);
  const [show, setShow] = useState(true);
  useEffect(() => { setOpen(firstOpen); }, [firstOpen]);
  useEffect(() => { reload(); }, []);
  if (!data) return <div className="spinner" />;
  const done = data.steps.filter((s) => s.done).length;
  const conv = data.week.views ? (data.week.orders / data.week.views) * 100 : 0;
  return <div className="screen home">
    <h1 className="welcome">مرحبا بعودتك <span>{data.name}</span></h1>

    <section className="start">
      <button type="button" className="start-h" onClick={() => setShow((v) => !v)} aria-expanded={show}>
        <div><h2>ابدأ الآن</h2><p>خلّصت {done} من {data.steps.length} خطوات. كل خطوة بتتعلّم لحالها أول ما تخلص.</p></div>
        <div className="start-meter"><span style={{ width: `${(done / data.steps.length) * 100}%` }} /></div>
        <ChevronDown size={20} className={show ? 'rot' : ''} />
      </button>
      {show && <div className="steps">{data.steps.map((s) => {
        const m = STEP[s.key];
        const isOpen = open === s.key;
        return <div key={s.key} className={`step ${s.done ? 'done' : ''} ${isOpen ? 'open' : ''}`}>
          <button type="button" className="step-h" onClick={() => setOpen(isOpen ? '' : s.key)} aria-expanded={isOpen}>
            <span className="tick">{s.done && <Check size={14} strokeWidth={3} />}</span>
            <b>{m.title}</b>
            {s.recommended && <span className="rec">موصى به</span>}
            <ChevronLeft size={18} className={`chev ${isOpen ? 'rot' : ''}`} />
          </button>
          {isOpen && <div className="step-b"><p>{m.text}</p><button type="button" className="btn primary" onClick={() => navigate(m.to)}>{m.cta}</button></div>}
        </div>;
      })}</div>}
    </section>

    <div className="kpis">
      <div><small>طلبات اليوم</small><b>{fmt(data.today.orders)}</b><span>{money(data.today.revenue)} قيمة الطلبات</span></div>
      <div><small>زيارات 7 أيام</small><b>{fmt(data.week.views)}</b><span>{fmt(data.counts.pages)} صفحات</span></div>
      <div><small>طلبات 7 أيام</small><b>{fmt(data.week.orders)}</b><span>نسبة التحويل {conv.toFixed(1)}%</span></div>
      <div><small>تأكيد وتسليم</small><b>{fmt(data.week.confirmed)} / {fmt(data.week.delivered)}</b><span>من OMS خلال 7 أيام</span></div>
    </div>
    {(data.counts.leads > 0 || data.counts.held > 0 || !!data.pixelWarnings?.length) && <div className="alerts">
      {data.pixelWarnings?.map((w) => <button type="button" key={`${w.pixel}:${w.code}`} title={w.text} onClick={() => navigate('/pixels')}><TriangleAlert size={16} /> البكسل «{w.pixel}»: {w.level === 'error' ? 'التحويلات من الخادم عم تفشل' : w.code === 'no_token' ? 'التحويلات من الخادم مش شغالة' : 'آخر إرسال لميتا فشل'}</button>)}
      {data.counts.leads > 0 && <button type="button" onClick={() => navigate('/leads')}><PhoneMissed size={16} /> {fmt(data.counts.leads)} سلات مهجورة بانتظار اتصال</button>}
      {data.counts.held > 0 && <button type="button" onClick={() => navigate('/orders')}><ShieldAlert size={16} /> {fmt(data.counts.held)} طلبات محجوزة بدها قرار</button>}
    </div>}
  </div>;
}

// ── notifications ──
interface Note { id: string; kind: 'order' | 'queued' | 'failed' | 'lead' | 'held'; title: string; sub: string; at: number; link: string; unread: boolean }
const ICONS = { order: PackageCheck, queued: Timer, failed: TriangleAlert, lead: PhoneMissed, held: ShieldAlert } as const;

/** "قبل دقيقة"، "قبل ساعتين"، "قبل 5 أيام": Arabic counts, one and two have their own words. */
const count = (n: number, one: string, two: string, few: string, many: string) => (n === 1 ? one : n === 2 ? two : n <= 10 ? `${n} ${few}` : `${n} ${many}`);
export function ago(t: number): string {
  const s = Math.max(1, Math.round((Date.now() - t) / 1000));
  if (s < 60) return 'هلأ';
  const m = Math.round(s / 60); if (m < 60) return `قبل ${count(m, 'دقيقة', 'دقيقتين', 'دقائق', 'دقيقة')}`;
  const h = Math.round(m / 60); if (h < 24) return `قبل ${count(h, 'ساعة', 'ساعتين', 'ساعات', 'ساعة')}`;
  const d = Math.round(h / 24); return `قبل ${count(d, 'يوم', 'يومين', 'أيام', 'يوم')}`;
}

export function Notifications({ onClose, onRead }: { onClose: () => void; onRead: () => void }) {
  const [items, setItems] = useState<Note[] | null>(null);
  const [tab, setTab] = useState<'all' | 'unread'>('all');
  const load = () => api('/notifications').then((r) => setItems(r.items));
  useEffect(() => { load(); const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); addEventListener('keydown', onKey); return () => removeEventListener('keydown', onKey); }, []);
  const unread = items?.filter((n) => n.unread).length ?? 0;
  const markAll = async () => { await api('/notifications/seen', 'POST'); await load(); onRead(); };
  const list = (items ?? []).filter((n) => tab === 'all' || n.unread);
  return <>
    <div className="drawer-bg" onClick={onClose} />
    <aside className="drawer" role="dialog" aria-label="الإشعارات">
      <header><h2>الإشعارات {unread > 0 && <span className="count">{fmt(unread)}</span>}</h2>
        <div><button type="button" className="icon-btn" title="علّم الكل كمقروء" aria-label="علّم الكل كمقروء" onClick={markAll}><CheckCheck size={18} /></button><button type="button" className="icon-btn" aria-label="إغلاق" onClick={onClose}><X size={18} /></button></div></header>
      <div className="drawer-tabs"><button type="button" className={tab === 'all' ? 'on' : ''} onClick={() => setTab('all')}>الكل</button><button type="button" className={tab === 'unread' ? 'on' : ''} onClick={() => setTab('unread')}>غير المقروءة</button></div>
      {!items ? <div className="spinner" /> : list.length === 0 ? <p className="empty">ما في إشعارات {tab === 'unread' ? 'جديدة' : 'بعد'}.</p> :
        <ul className="notes">{list.map((n) => { const Icon = ICONS[n.kind]; return <li key={n.id}><button type="button" onClick={() => { onClose(); navigate(n.link); }}>
          <span className={`n-ic ${n.kind}`}><Icon size={18} />{n.unread && <i />}</span>
          <span className="n-tx"><b>{n.title}</b><small>{n.sub}</small></span>
          <time>{ago(n.at)}</time>
        </button></li>; })}</ul>}
    </aside>
  </>;
}

import { Fragment, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, Clock, Download, Monitor, PackageCheck, Search, Send, ShieldAlert, Smartphone, Tablet, Trash2, Truck, Undo2, XCircle } from 'lucide-react';
import { api, fmt, when } from './api.ts';
import { ago } from './Home.tsx';

interface Order {
  id: string; order_number: string | null; status: string; oms_state: string; total: number | null; currency: string | null; country: string | null;
  variant: string; attempts: number; last_error: string | null; created_at: number; page_id: string; page: string; slug: string;
  attribution: Record<string, string>; visitor: { country?: string; device?: string; os?: string; app?: string };
}
interface Held { id: string; kind: 'test' | 'duplicate'; page: string; name: string; phone: string; city: string; at: number }

// Where the order is in its life: first our delivery to the OMS, then the OMS's own steps.
const STAGE: Record<string, { label: string; tone: string; Icon: typeof Clock }> = {
  queued: { label: 'بالطابور', tone: 'warn', Icon: Clock },
  sending: { label: 'عم ينبعت', tone: 'warn', Icon: Clock },
  dead: { label: 'ما وصل', tone: 'bad', Icon: AlertTriangle },
  rejected: { label: 'مرفوض', tone: 'bad', Icon: XCircle },
  new: { label: 'جديد', tone: 'info', Icon: PackageCheck },
  confirmed: { label: 'مؤكّد', tone: 'good', Icon: CheckCircle2 },
  shipped: { label: 'بالشحن', tone: 'info', Icon: Truck },
  delivered: { label: 'مسلّم', tone: 'good', Icon: PackageCheck },
  cancelled: { label: 'ملغي', tone: 'bad', Icon: XCircle },
  returned: { label: 'مرتجع', tone: 'bad', Icon: Undo2 },
};
const stageOf = (o: Order) => (o.status === 'sent' ? o.oms_state || 'new' : o.status);
const SOURCE: Record<string, string> = { facebook: 'فيسبوك', fb: 'فيسبوك', instagram: 'إنستغرام', ig: 'إنستغرام', tiktok: 'تيك توك', snapchat: 'سناب شات', google: 'جوجل', messenger: 'ماسنجر', whatsapp: 'واتساب' };
const sourceOf = (o: Order) => {
  const s = (o.attribution.utm_source || '').toLowerCase();
  if (s) return SOURCE[s] ?? o.attribution.utm_source;
  if (o.attribution.fbclid || o.attribution.fbc) return 'فيسبوك';
  if (o.attribution.ttclid) return 'تيك توك';
  if (o.attribution.sccid) return 'سناب شات';
  if (o.attribution.gclid) return 'جوجل';
  return o.visitor.app && SOURCE[o.visitor.app] ? SOURCE[o.visitor.app] : 'مباشر';
};
const SRC_COLOR: Record<string, string> = Object.fromEntries(Object.entries({ facebook: '#1877f2', instagram: '#d62976', tiktok: '#111111', snapchat: '#f7d300', google: '#34a853', messenger: '#0084ff', whatsapp: '#25d366' }).map(([k, v]) => [SOURCE[k], v]));
const regionNames = (() => { try { return new Intl.DisplayNames(['ar'], { type: 'region' }); } catch { return null; } })();
const DEVICE_ICON = { mobile: Smartphone, tablet: Tablet, desktop: Monitor } as const;
const dayLabel = (t: number) => {
  const d = new Date(t), today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((today.getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 864e5);
  return diff === 0 ? 'اليوم' : diff === 1 ? 'مبارح' : d.toLocaleDateString('ar', { weekday: 'long', day: 'numeric', month: 'long', numberingSystem: 'latn' } as Intl.DateTimeFormatOptions);
};
const money = (n: number, c?: string | null) => `${fmt(Math.round(n * 100) / 100)}${c ? ` ${c}` : ''}`;

type Tab = 'all' | 'active' | 'problem' | 'done' | 'held';

export function Orders() {
  const [data, setData] = useState<{ orders: Order[]; held: Held[] } | null>(null);
  const [tab, setTab] = useState<Tab>('all');
  const [q, setQ] = useState('');
  const [page, setPage] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const load = () => api('/orders').then(setData).catch((e) => setErr(e.message));
  useEffect(() => { load(); const t = setInterval(load, 60_000); return () => clearInterval(t); }, []);
  const act = async (fn: () => Promise<unknown>) => { setErr(''); try { await fn(); await load(); } catch (e) { setErr((e as Error).message); } };

  const orders = data?.orders ?? [];
  const inTab = (o: Order, t: Tab) => {
    const s = stageOf(o);
    return t === 'all' || (t === 'active' && ['new', 'confirmed', 'shipped'].includes(s)) || (t === 'problem' && ['queued', 'sending', 'dead', 'rejected'].includes(s)) || (t === 'done' && ['delivered', 'cancelled', 'returned'].includes(s));
  };
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return orders.filter((o) => inTab(o, tab) && (!page || o.page_id === page) && (!s || `${o.order_number ?? ''} ${o.page} ${sourceOf(o)} ${o.attribution.utm_campaign ?? ''} ${o.attribution.c ?? ''}`.toLowerCase().includes(s)));
  }, [orders, tab, q, page]);
  const kpi = useMemo(() => {
    const now = Date.now(), d0 = new Date(); d0.setHours(0, 0, 0, 0);
    const counted = orders.filter((o) => o.status === 'sent' || o.status === 'queued');
    const today = counted.filter((o) => o.created_at >= d0.getTime());
    const week = counted.filter((o) => o.created_at >= now - 7 * 864e5);
    const sent = week.filter((o) => o.status === 'sent');
    const conf = sent.filter((o) => ['confirmed', 'shipped', 'delivered'].includes(o.oms_state)).length;
    const cur = orders.find((o) => o.currency)?.currency ?? '';
    return { today: today.length, todayValue: today.reduce((s, o) => s + (o.total ?? 0), 0), week: week.length, weekValue: week.reduce((s, o) => s + (o.total ?? 0), 0), avg: week.length ? week.reduce((s, o) => s + (o.total ?? 0), 0) / Math.max(1, sent.length) : 0, confirm: sent.length ? Math.round((conf / sent.length) * 100) : 0, problems: orders.filter((o) => inTab(o, 'problem')).length, cur };
  }, [orders]);
  const pages = useMemo(() => [...new Map(orders.map((o) => [o.page_id, o.page])).entries()], [orders]);

  const exportCsv = () => {
    const rows = [['الرقم', 'الوقت', 'الصفحة', 'القيمة', 'العملة', 'الحالة', 'المصدر', 'الحملة', 'البلد', 'الجهاز']];
    for (const o of shown) rows.push([o.order_number ?? '', new Date(o.created_at).toISOString(), o.page, String(o.total ?? ''), o.currency ?? '', STAGE[stageOf(o)]?.label ?? '', sourceOf(o), o.attribution.utm_campaign ?? o.attribution.c ?? '', o.visitor.country ?? '', o.visitor.device ?? '']);
    const csv = '﻿' + rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `orders-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  if (!data) return <div className="screen">{err ? <p className="err-text">{err}</p> : <div className="spinner" />}</div>;
  let lastDay = '';
  return <div className="screen orders-screen">
    <header className="screen-h"><div><h1>الطلبات</h1><p>كل طلب مرّ من صفحاتك مع مصدره الإعلاني وحالته بنظام الطلبات. بيانات الزبون بتنحذف من هون أول ما توصل لنظام الطلبات.</p></div>
      <button type="button" className="btn ghost" onClick={exportCsv} disabled={!shown.length}><Download size={16} /> تصدير CSV</button></header>

    <div className="o-kpis">
      <div><small>طلبات اليوم</small><b>{fmt(kpi.today)}</b><span dir="ltr">{money(kpi.todayValue, kpi.cur)}</span></div>
      <div><small>آخر 7 أيام</small><b>{fmt(kpi.week)}</b><span dir="ltr">{money(kpi.weekValue, kpi.cur)}</span></div>
      <div><small>متوسط الطلب</small><b dir="ltr">{money(kpi.avg)}</b><span>{kpi.cur}</span></div>
      <div><small>نسبة التأكيد</small><b>{kpi.confirm}%</b><span>من طلبات الأسبوع</span></div>
      <div className={kpi.problems ? 'warn' : ''}><small>بدها انتباه</small><b>{fmt(kpi.problems)}</b><span>{kpi.problems ? 'بالطابور أو ما وصلت' : 'كله تمام'}</span></div>
    </div>

    {err && <div className="banner err"><span>{err}</span></div>}

    <div className="o-bar">
      <div className="o-tabs" role="tablist">
        {([['all', 'الكل', orders.length], ['active', 'شغّالة', orders.filter((o) => inTab(o, 'active')).length], ['problem', 'بدها انتباه', kpi.problems], ['done', 'انتهت', orders.filter((o) => inTab(o, 'done')).length], ['held', 'محجوزة', data.held.length]] as [Tab, string, number][])
          .map(([k, l, n]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={`${tab === k ? 'on' : ''} ${k === 'problem' && n ? 'alert' : ''}`} onClick={() => setTab(k)}>{l}<em>{fmt(n)}</em></button>)}
      </div>
      {tab !== 'held' && <div className="o-tools">
        <div className="pv-search"><Search size={16} /><input type="search" placeholder="رقم الطلب، الصفحة، الحملة" value={q} onChange={(e) => setQ(e.target.value)} aria-label="بحث بالطلبات" /></div>
        <select value={page} onChange={(e) => setPage(e.target.value)} aria-label="الصفحة"><option value="">كل الصفحات</option>{pages.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>
      </div>}
    </div>

    {tab === 'held' ? (data.held.length === 0 ? <div className="o-empty"><ShieldAlert size={28} /><b>ما في طلبات محجوزة</b><p>هون بيوصل الطلب المكرر وطلبات أرقام التجربة، بدل ما توصل لفريق التأكيد.</p></div> :
      <div className="held-list">{data.held.map((h) => <div key={h.id} className="held">
        <span className={`h-kind ${h.kind}`}>{h.kind === 'test' ? 'تجريبي' : 'مكرر'}</span>
        <div className="h-who"><b>{h.name}</b><small dir="ltr">{h.phone}</small></div>
        <div className="h-meta"><span>{h.page}</span><small>{h.city} · {ago(h.at)}</small></div>
        <div className="h-acts">{h.kind === 'duplicate' && <button type="button" className="btn primary small" onClick={() => act(() => api(`/held/${h.id}/release`, 'POST'))}><Send size={14} /> أرسل للتأكيد</button>}
          <button type="button" className="icon-btn" aria-label="حذف الطلب المحجوز" title="حذف" onClick={() => act(() => api(`/held/${h.id}`, 'DELETE'))}><Trash2 size={15} /></button></div>
      </div>)}</div>)
      : shown.length === 0 ? <div className="o-empty"><PackageCheck size={28} /><b>{orders.length ? 'ما في طلبات بهالفلتر' : 'ما في طلبات بعد'}</b><p>{orders.length ? 'جرّب تبويب تاني أو امسح البحث.' : 'أول ما يطلب حدا من صفحاتك بيطلع هون.'}</p></div>
      : <div className="o-table" role="table" aria-label="الطلبات">
        <div className="o-head" role="row"><span>الطلب</span><span>الصفحة</span><span>المصدر</span><span>الزائر</span><span className="num">القيمة</span><span>الحالة</span><span /></div>
        {shown.map((o) => {
          const st = STAGE[stageOf(o)] ?? { label: stageOf(o), tone: 'info', Icon: Clock };
          const DevIcon = DEVICE_ICON[o.visitor.device as keyof typeof DEVICE_ICON];
          const day = dayLabel(o.created_at);
          const header = day !== lastDay ? (lastDay = day, <div className="o-day" role="row">{day}</div>) : null;
          const isOpen = open === o.id;
          return <Fragment key={o.id}>{header}
            <div className={`o-row ${isOpen ? 'open' : ''}`} role="row" onClick={() => setOpen(isOpen ? null : o.id)}>
              <span className="o-num"><b dir="ltr">{o.order_number ?? '—'}</b><small>{ago(o.created_at)}</small></span>
              <span className="o-page">{o.page}{o.variant === 'b' && <em className="ab">ب</em>}</span>
              <span className="o-src"><i className="src-dot" style={{ background: SRC_COLOR[sourceOf(o)] }} />{sourceOf(o)}{(o.attribution.utm_campaign || o.attribution.c) && <small title={o.attribution.utm_campaign ?? o.attribution.c}>{o.attribution.utm_campaign ?? o.attribution.c}</small>}</span>
              <span className="o-vis">{o.visitor.country && <em className="cc" dir="ltr" title={regionNames?.of(o.visitor.country) ?? o.visitor.country}>{o.visitor.country}</em>}{DevIcon && <DevIcon size={15} aria-label={o.visitor.device} />}{!o.visitor.device && <small className="muted">—</small>}</span>
              <span className="num o-val" dir="ltr">{o.total != null ? money(o.total, o.currency) : '—'}</span>
              <span><span className={`stage t-${st.tone}`}><st.Icon size={13} />{st.label}</span></span>
              <span className="o-chev"><ChevronDown size={16} /></span>
            </div>
            {isOpen && <div className="o-detail" role="row">
              <dl>
                <div><dt>وقت الطلب</dt><dd>{when(o.created_at)}</dd></div>
                <div><dt>الصفحة</dt><dd><a href={`/lp/${o.slug}`} target="_blank" rel="noreferrer" dir="ltr">/lp/{o.slug}</a>{o.variant === 'b' ? ' · النسخة ب' : ''}</dd></div>
                {o.visitor.country && <div><dt>بلد الزائر</dt><dd>{regionNames?.of(o.visitor.country) ?? o.visitor.country}</dd></div>}
                {o.visitor.device && <div><dt>الجهاز</dt><dd>{[o.visitor.device, o.visitor.os, o.visitor.app].filter(Boolean).join(' · ')}</dd></div>}
                {Object.entries(o.attribution).filter(([k]) => k.startsWith('utm_') || k === 'c').map(([k, v]) => <div key={k}><dt dir="ltr">{k}</dt><dd dir="ltr">{v}</dd></div>)}
                {['fbclid', 'fbc', 'fbp', 'ttclid', 'sccid', 'gclid'].some((k) => o.attribution[k]) && <div><dt>معرّفات الإعلان</dt><dd>{['fbclid', 'fbc', 'fbp', 'ttclid', 'sccid', 'gclid'].filter((k) => o.attribution[k]).map((k) => <span key={k} className="pill" dir="ltr" title={o.attribution[k]}>{k}</span>)}</dd></div>}
                {o.status !== 'sent' && <div><dt>محاولات الإرسال</dt><dd>{fmt(o.attempts)}{o.last_error ? ` · ${o.last_error}` : ''}</dd></div>}
              </dl>
            </div>}
          </Fragment>;
        })}
      </div>}
  </div>;
}

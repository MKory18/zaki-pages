import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowDownRight, ArrowUpRight, Clock, Globe2, Lightbulb, Minus, MonitorSmartphone, Smartphone } from 'lucide-react';
import { api, fmt } from './api.ts';

// ── names ──
const regionNames = (() => { try { return new Intl.DisplayNames(['ar'], { type: 'region' }); } catch { return null; } })();
const countryName = (k: string) => (k === '??' || !k ? 'غير معروف' : (() => { try { return regionNames?.of(k) ?? k; } catch { return k; } })());
const DEVICE: Record<string, string> = { mobile: 'موبايل', desktop: 'كمبيوتر', tablet: 'تابلت', '??': 'غير معروف' };
const OS: Record<string, string> = { ios: 'آيفون وآيباد', android: 'أندرويد', windows: 'ويندوز', macos: 'ماك', linux: 'لينكس', chromeos: 'كروم بوك', other: 'أخرى', '??': 'غير معروف' };
const APP: Record<string, string> = { facebook: 'فيسبوك', instagram: 'إنستغرام', messenger: 'ماسنجر', tiktok: 'تيك توك', snapchat: 'سناب شات', whatsapp: 'واتساب', telegram: 'تيليجرام', x: 'إكس', chrome: 'كروم', safari: 'سفاري', samsung: 'متصفح سامسونج', edge: 'إيدج', opera: 'أوبرا', firefox: 'فايرفوكس', other: 'أخرى', '??': 'غير معروف' };
const IN_APP = new Set(['facebook', 'instagram', 'messenger', 'tiktok', 'snapchat', 'whatsapp', 'telegram', 'x']);
const WEEKDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const hourName = (h: number) => (h === 0 ? '12 بالليل' : h < 12 ? `${h} صباحًا` : h === 12 ? '12 الظهر' : `${h - 12} ${h < 17 ? 'العصر' : 'مساءً'}`);

const pct = (a: number, b: number) => (b ? (a / b) * 100 : 0);
const p1 = (v: number) => `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10}%`;
const compact = (n: number) => (Math.abs(n) >= 1e6 ? `${Math.round(n / 1e5) / 10}M` : Math.abs(n) >= 1e4 ? `${Math.round(n / 1e3)}K` : Math.abs(n) >= 1e3 ? `${Math.round(n / 100) / 10}K` : fmt(Math.round(n * 10) / 10));

// ── metrics the tiles and the main chart share ──
type Row = Record<string, number>;
interface Metric { key: string; label: string; of: (r: Row) => number; show: (v: number, cur?: string) => string; ratio?: boolean; hint: string }
const METRICS: Metric[] = [
  { key: 'visitors', label: 'الزوار', of: (r) => r.visitors, show: (v) => fmt(v), hint: 'أشخاص مختلفين، كل جهاز مرة باليوم' },
  { key: 'views', label: 'الزيارات', of: (r) => r.views, show: (v) => fmt(v), hint: 'كل فتحة للصفحة' },
  { key: 'ics', label: 'بدأوا الطلب', of: (r) => r.ics, show: (v) => fmt(v), hint: 'لمسوا الفورم' },
  { key: 'orders', label: 'الطلبات', of: (r) => r.orders, show: (v) => fmt(v), hint: 'وصلت لنظام الطلبات' },
  { key: 'conv', label: 'نسبة التحويل', of: (r) => pct(r.orders, r.views), show: p1, ratio: true, hint: 'الطلبات من الزيارات' },
  { key: 'revenue', label: 'قيمة الطلبات', of: (r) => r.revenue, show: (v, c) => `${compact(v)}${c ? ` ${c}` : ''}`, hint: 'قبل التأكيد' },
  { key: 'confirm', label: 'نسبة التأكيد', of: (r) => pct(r.confirmed, r.orders), show: p1, ratio: true, hint: 'من نظام الطلبات' },
  { key: 'deliver', label: 'نسبة التسليم', of: (r) => pct(r.delivered, r.orders), show: p1, ratio: true, hint: 'من نظام الطلبات' },
];

interface Data {
  days: number; currency: string; leads: number;
  series: (Row & { day: string })[]; prevSeries: (Row & { day: string })[]; totals: Row; prev: Row;
  dims: Record<'country' | 'device' | 'os' | 'app', { key: string; views: number; ics: number; orders: number; revenue: number }[]>;
  heat: { key: string; views: number }[];
  autoFocus?: { now: boolean | null; rows: { key: string; views: number; orders: number; revenue: number }[] };
  pages: (Row & { id: string; name: string; slug: string })[]; sources: { source: string; views: number; orders: number }[];
}

const dayList = (days: number, offset = 0) => Array.from({ length: days }, (_, i) => new Date(Date.now() - (days - 1 - i + offset) * 864e5).toISOString().slice(0, 10));
const ZERO: Row = { visitors: 0, views: 0, ics: 0, orders: 0, revenue: 0, confirmed: 0, delivered: 0, cancelled: 0, returned: 0 };

export function Analytics() {
  const [days, setDays] = useState(30);
  const [pageId, setPageId] = useState('');
  const [a, setA] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [pages, setPages] = useState<{ id: string; name: string }[]>([]);
  const [metric, setMetric] = useState('views');
  useEffect(() => { api('/pages').then((r) => setPages(r.pages)).catch(() => {}); }, []);
  useEffect(() => {
    setLoading(true);
    api<Data>(`/analytics?days=${days}${pageId ? `&pageId=${pageId}` : ''}`).then((r) => { setA(r); setLoading(false); }).catch(() => setLoading(false));
  }, [days, pageId]);

  const m = METRICS.find((x) => x.key === metric)!;
  const points = useMemo(() => {
    if (!a) return [];
    const cur = new Map(a.series.map((r) => [r.day, r]));
    const prev = new Map(a.prevSeries.map((r) => [r.day, r]));
    const prevDays = dayList(a.days, a.days);
    return dayList(a.days).map((day, i) => ({ day, v: m.of({ ...ZERO, ...(cur.get(day) ?? {}) }), pv: m.of({ ...ZERO, ...(prev.get(prevDays[i]) ?? {}) }) }));
  }, [a, m]);

  return <div className="screen analytics">
    <header className="screen-h"><div><h1>التحليلات</h1><p>من وين إجوا زوارك، على شو فتحوا، وقديش منهم طلب.</p></div></header>
    <div className="an-filters">
      <div className="seg">{[7, 14, 30, 90].map((d) => <button key={d} type="button" className={days === d ? 'on' : ''} onClick={() => setDays(d)}>آخر {d} يوم</button>)}</div>
      <select value={pageId} onChange={(e) => setPageId(e.target.value)} aria-label="الصفحة"><option value="">كل الصفحات</option>{pages.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
    </div>
    {!a ? <div className="spinner" /> : <div className={`viz ${loading ? 'stale' : ''}`}>
      <div className="kpi-grid" role="tablist" aria-label="المؤشر بالرسم">
        {METRICS.map((x) => {
          const v = x.of({ ...ZERO, ...a.totals }), pv = x.of({ ...ZERO, ...a.prev });
          return <button key={x.key} type="button" role="tab" aria-selected={metric === x.key} className={`kpi ${metric === x.key ? 'on' : ''}`} onClick={() => setMetric(x.key)}>
            <span className="kpi-l">{x.label}</span>
            <b className="kpi-v" dir="ltr">{x.show(v, a.currency)}</b>
            <Delta v={v} pv={pv} ratio={x.ratio} />
          </button>;
        })}
      </div>

      <section className="an-card">
        <div className="an-h"><div><h3>{m.label} يوم بيوم</h3><small>{m.hint}</small></div>
          <div className="legend"><span><i className="lk s1" />آخر {a.days} يوم</span><span><i className="lk prev" />الفترة اللي قبلها</span></div></div>
        <Trend points={points} show={(v) => m.show(v, a.currency)} />
      </section>

      <div className="an-two">
        <section className="an-card"><div className="an-h"><h3>رحلة الزائر</h3><small>{fmt(a.leads)} سلة مهجورة بنفس الفترة</small></div><Funnel t={{ ...ZERO, ...a.totals }} /></section>
        <section className="an-card"><div className="an-h"><h3><Lightbulb size={16} /> ملاحظات سريعة</h3></div><Insights a={a} /></section>
      </div>

      {a.autoFocus && <AutoFocusCard af={a.autoFocus} currency={a.currency} paged={!!pageId} />}

      <section className="an-card"><div className="an-h"><h3><Globe2 size={16} /> البلدان</h3><small>من عنوان الزائر، والعنوان نفسه ما بينحفظ</small></div>
        <BarList rows={a.dims.country} name={countryName} code currency={a.currency} empty="لسا ما في زيارات مسجّلة بالبلد." /></section>

      <div className="an-two">
        <section className="an-card"><div className="an-h"><h3><MonitorSmartphone size={16} /> نوع الجهاز</h3></div><Split rows={a.dims.device} names={DEVICE} /></section>
        <section className="an-card"><div className="an-h"><h3><Smartphone size={16} /> نظام التشغيل</h3></div><Split rows={a.dims.os} names={OS} /></section>
      </div>

      <section className="an-card"><div className="an-h"><h3>التطبيق أو المتصفح</h3><small>فيسبوك وإنستغرام وتيك توك يعني الزائر فتح من الإعلان جوّا التطبيق</small></div>
        <BarList rows={a.dims.app} name={(k) => APP[k] ?? k} tag={(k) => (IN_APP.has(k) ? 'داخل التطبيق' : '')} currency={a.currency} empty="لسا ما في بيانات." /></section>

      <section className="an-card"><div className="an-h"><h3><Clock size={16} /> أوقات الزيارات</h3><small>بساعة الزائر نفسه</small></div><Heat cells={a.heat} /></section>

      <div className="an-two">
        <section className="an-card"><div className="an-h"><h3>الصفحات</h3></div><PagesTable rows={a.pages} currency={a.currency} /></section>
        <section className="an-card"><div className="an-h"><h3>المصادر</h3><small>utm_source بالرابط</small></div>
          {a.sources.length === 0 ? <p className="muted">لا توجد بيانات بعد.</p> : <table className="tbl"><thead><tr><th>المصدر</th><th className="num">زيارات</th><th className="num">طلبات</th><th className="num">تحويل</th></tr></thead>
            <tbody>{a.sources.map((s) => <tr key={s.source}><td dir="ltr" style={{ textAlign: 'right' }}>{s.source === 'direct' ? 'مباشر' : s.source}</td><td className="num">{fmt(s.views)}</td><td className="num">{fmt(s.orders)}</td><td className="num">{s.views ? p1(pct(s.orders, s.views)) : '—'}</td></tr>)}</tbody></table>}</section>
      </div>

      <details className="an-card"><summary>جدول الأرقام اليومية</summary>
        <table className="tbl"><thead><tr><th>اليوم</th><th className="num">زوار</th><th className="num">زيارات</th><th className="num">بدأوا الطلب</th><th className="num">طلبات</th><th className="num">مؤكّدة</th><th className="num">مسلّمة</th></tr></thead>
          <tbody>{[...a.series].reverse().map((r) => <tr key={r.day}><td dir="ltr" style={{ textAlign: 'right' }}>{r.day}</td><td className="num">{fmt(r.visitors)}</td><td className="num">{fmt(r.views)}</td><td className="num">{fmt(r.ics)}</td><td className="num">{fmt(r.orders)}</td><td className="num">{fmt(r.confirmed)}</td><td className="num">{fmt(r.delivered)}</td></tr>)}</tbody></table></details>
    </div>}
  </div>;
}

const AF_NAMES: Record<string, string> = { on: 'الكيبورد بيفتح (شغّال)', off: 'بدون كيبورد (مطفي)', unknown: 'غير معروف' };
/** «فتح الكيبورد عند الضغط على اطلب»: visits, orders and conversion for each setting; «غير معروف» is what was counted without the mark. */
function AutoFocusCard({ af, currency, paged }: { af: NonNullable<Data['autoFocus']>; currency: string; paged: boolean }) {
  const now = af.now === null ? '' : af.now ? 'شغّال' : 'مطفي';
  return <section className="an-card af-cmp"><div className="an-h"><div><h3>فتح الكيبورد عند الضغط على اطلب</h3>
    <small>{paged && now ? `الإعداد هلق: ${now}. ` : ''}كل زيارة وكل طلب محسوبين على الإعداد اللي كان شغّال وقتها. «غير معروف»: قبل ما نبلّش نسجّل، أو طلب من المحادثة.</small></div></div>
    <table className="tbl"><thead><tr><th>الإعداد</th><th className="num">زيارات</th><th className="num">طلبات</th><th className="num">نسبة التحويل</th><th className="num">قيمة الطلبات</th></tr></thead>
      <tbody>{af.rows.map((r) => <tr key={r.key} data-af={r.key}><td>{AF_NAMES[r.key] ?? r.key}</td><td className="num">{fmt(r.views)}</td><td className="num">{fmt(r.orders)}</td><td className="num">{r.views ? p1(pct(r.orders, r.views)) : '—'}</td><td className="num">{compact(r.revenue)}{currency ? ` ${currency}` : ''}</td></tr>)}</tbody></table>
  </section>;
}

function Delta({ v, pv, ratio }: { v: number; pv: number; ratio?: boolean }) {
  if (!pv && !v) return <span className="delta flat"><Minus size={13} />ما في بيانات قبل</span>;
  if (!pv) return <span className="delta up"><ArrowUpRight size={13} />جديد</span>;
  const d = ratio ? v - pv : ((v - pv) / pv) * 100;
  if (Math.abs(d) < 0.05) return <span className="delta flat"><Minus size={13} />متل قبل</span>;
  const up = d > 0;
  return <span className={`delta ${up ? 'up' : 'down'}`}>{up ? <ArrowUpRight size={13} /> : <ArrowDownRight size={13} />}{ratio ? `${up ? '+' : '−'}${Math.abs(Math.round(d * 10) / 10)} نقطة` : `${up ? '+' : '−'}${p1(Math.abs(d))}`}<small> عن قبل</small></span>;
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(700);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.round(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

const nice = (max: number) => { if (max <= 0) return 1; const m = 10 ** Math.floor(Math.log10(max)); const n = max / m; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * m; };

/** One series against the period before it: area wash, 2px line, crosshair that snaps to the day. Time runs right to left. */
function Trend({ points, show }: { points: { day: string; v: number; pv: number }[]; show: (v: number) => string }) {
  const [ref, W] = useWidth<HTMLDivElement>();
  const [i, setI] = useState<number | null>(null);
  const H = 250, P = { t: 14, b: 28, l: 12, r: 56 };
  const top = nice(Math.max(...points.map((p) => Math.max(p.v, p.pv)), 0));
  const n = points.length;
  const x = (k: number) => W - P.r - (n <= 1 ? 0 : (k / (n - 1)) * (W - P.r - P.l));
  const y = (v: number) => P.t + (H - P.t - P.b) * (1 - v / top);
  const line = (key: 'v' | 'pv') => points.map((p, k) => `${k ? 'L' : 'M'}${x(k).toFixed(1)},${y(p[key]).toFixed(1)}`).join('');
  const area = n ? `${line('v')}L${x(n - 1).toFixed(1)},${y(0)}L${x(0).toFixed(1)},${y(0)}Z` : '';
  const pick = (clientX: number, box: DOMRect) => {
    const px = clientX - box.left;
    let best = 0, bd = Infinity;
    for (let k = 0; k < n; k++) { const d = Math.abs(x(k) - px); if (d < bd) { bd = d; best = k; } }
    setI(best);
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'ArrowLeft') { setI((v) => Math.min(n - 1, (v ?? -1) + 1)); e.preventDefault(); }
    if (e.key === 'ArrowRight') { setI((v) => Math.max(0, (v ?? n) - 1)); e.preventDefault(); }
  };
  const labels = n ? [0, Math.floor((n - 1) / 2), n - 1].filter((v, k, s) => s.indexOf(v) === k) : [];
  const dm = (d: string) => `${Number(d.slice(8))}/${Number(d.slice(5, 7))}`;
  const hp = i != null ? points[i] : null;
  return <div className="trend" ref={ref}>
    <svg width={W} height={H} role="img" aria-label="الرسم اليومي، استعمل الأسهم للتنقل بين الأيام" tabIndex={0} onKeyDown={key}
      onPointerMove={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())} onPointerLeave={() => setI(null)} onBlur={() => setI(null)}>
      {[0, 0.25, 0.5, 0.75, 1].map((t) => <g key={t}>
        <line x1={P.l} x2={W - P.r} y1={y(top * t)} y2={y(top * t)} className={t === 0 ? 'axis' : 'grid'} />
        <text x={W - P.r + 8} y={y(top * t) + 4} className="tk" textAnchor="start">{compact(top * t)}</text>
      </g>)}
      {labels.map((k) => <text key={k} x={x(k)} y={H - 8} className="tk" textAnchor="middle">{dm(points[k].day)}</text>)}
      <path d={line('pv')} className="ln-prev" />
      <path d={area} className="ar-s1" />
      <path d={line('v')} className="ln-s1" />
      {hp && <g>
        <line x1={x(i!)} x2={x(i!)} y1={P.t} y2={y(0)} className="xh" />
        <circle cx={x(i!)} cy={y(hp.pv)} r={3.5} className="dot-prev" />
        <circle cx={x(i!)} cy={y(hp.v)} r={4.5} className="dot-s1" />
      </g>}
    </svg>
    {hp && <div className="tt" style={{ left: Math.min(W - 170, Math.max(4, x(i!) - 85)) }}>
      <small dir="ltr">{hp.day}</small>
      <div><i className="lk s1" /><b dir="ltr">{show(hp.v)}</b></div>
      <div className="muted"><i className="lk prev" />{show(hp.pv)} <small>قبلها</small></div>
    </div>}
  </div>;
}

function Funnel({ t }: { t: Row }) {
  const steps = [
    { l: 'زاروا الصفحة', v: t.views }, { l: 'بدأوا الطلب', v: t.ics }, { l: 'طلبوا', v: t.orders },
    { l: 'تأكّد الطلب', v: t.confirmed }, { l: 'استلموا', v: t.delivered },
  ];
  const max = Math.max(1, t.views);
  return <ol className="funnel">{steps.map((s, k) => {
    const prev = k ? steps[k - 1].v : 0;
    return <li key={s.l}>
      <div className="f-top"><span>{s.l}</span><b>{fmt(s.v)}</b><small>{k ? `${p1(pct(s.v, prev))} من اللي قبل` : '100%'}</small></div>
      <div className="f-track"><span className={`f-bar o${k}`} style={{ width: `${Math.max(s.v ? 1.5 : 0, pct(s.v, max))}%` }} /></div>
    </li>;
  })}</ol>;
}

function BarList({ rows, name, code, tag, currency, empty }: { rows: Data['dims']['country']; name: (k: string) => string; code?: boolean; tag?: (k: string) => string; currency: string; empty: string }) {
  const [all, setAll] = useState(false);
  if (!rows.length) return <p className="muted">{empty}</p>;
  const total = rows.reduce((s, r) => s + r.views, 0) || 1;
  const max = Math.max(1, ...rows.map((r) => r.views));
  const shown = all ? rows : rows.slice(0, 8);
  return <div className="blist">
    <div className="bl-h"><span /><span className="num">زيارات</span><span className="num">طلبات</span><span className="num">تحويل</span><span className="num">القيمة</span></div>
    {shown.map((r) => <div className="bl-row" key={r.key}>
      <div className="bl-name"><span className="bl-t">{code && r.key !== '??' && <em className="cc" dir="ltr">{r.key}</em>}{name(r.key)}{tag?.(r.key) && <span className="bl-tag">{tag(r.key)}</span>}</span>
        <span className="bl-track"><span style={{ width: `${(r.views / max) * 100}%` }} /></span></div>
      <span className="num"><b>{fmt(r.views)}</b><small>{p1(pct(r.views, total))}</small></span>
      <span className="num">{fmt(r.orders)}</span>
      <span className="num">{r.views ? p1(pct(r.orders, r.views)) : '—'}</span>
      <span className="num muted" dir="ltr">{r.revenue ? `${compact(r.revenue)} ${currency}` : '—'}</span>
    </div>)}
    {rows.length > 8 && <button type="button" className="link-btn" onClick={() => setAll(!all)}>{all ? 'أقل' : `عرض الكل (${rows.length})`}</button>}
  </div>;
}

/** One whole split into parts: a tall segmented bar, then the legend with each part's numbers. */
function Split({ rows, names }: { rows: Data['dims']['device']; names: Record<string, string> }) {
  const [hover, setHover] = useState<string | null>(null);
  if (!rows.length) return <p className="muted">لسا ما في بيانات.</p>;
  const total = rows.reduce((s, r) => s + r.views, 0) || 1;
  return <div className="split">
    <div className="seg-bar" role="img" aria-label={rows.map((r) => `${names[r.key] ?? r.key} ${p1(pct(r.views, total))}`).join('، ')}>
      {rows.map((r, k) => { const share = pct(r.views, total); return share > 0 && <span key={r.key} className={`sg c${k + 1} ${hover && hover !== r.key ? 'dim' : ''}`} style={{ width: `${share}%` }} onPointerEnter={() => setHover(r.key)} onPointerLeave={() => setHover(null)} title={`${names[r.key] ?? r.key}: ${fmt(r.views)} زيارة`}>{share >= 12 && p1(share)}</span>; })}
    </div>
    <ul className="split-legend">{rows.map((r, k) => <li key={r.key} className={hover === r.key ? 'on' : ''} onPointerEnter={() => setHover(r.key)} onPointerLeave={() => setHover(null)}>
      <i className={`sw c${k + 1}`} /><span>{names[r.key] ?? r.key}</span><b>{fmt(r.views)}</b><small>{p1(pct(r.views, total))}</small><small className="conv">{r.views ? `تحويل ${p1(pct(r.orders, r.views))}` : ''}</small>
    </li>)}</ul>
  </div>;
}

/** Weekday × hour of the visitor's own clock; one hue, light for few visits, deep for many. */
function Heat({ cells }: { cells: { key: string; views: number }[] }) {
  const [tip, setTip] = useState<{ w: number; h: number; v: number; x: number; y: number } | null>(null);
  const grid = useMemo(() => {
    const g = Array.from({ length: 7 }, () => Array(24).fill(0) as number[]);
    for (const c of cells) { const [w, h] = c.key.split('-').map(Number); if (g[w] && h >= 0 && h < 24) g[w][h] += c.views; }
    return g;
  }, [cells]);
  const max = Math.max(0, ...grid.flat());
  if (!max) return <p className="muted">لسا ما في زيارات كافية.</p>;
  let peak = { w: 0, h: 0, v: 0 };
  grid.forEach((r, w) => r.forEach((v, h) => { if (v > peak.v) peak = { w, h, v }; }));
  const byHour = Array.from({ length: 24 }, (_, h) => grid.reduce((s, r) => s + r[h], 0));
  const bestHour = byHour.indexOf(Math.max(...byHour));
  const level = (v: number) => (v ? Math.min(6, Math.ceil((v / max) * 6)) : 0);
  return <div className="heat-wrap">
    <p className="heat-sum">أكثر وقت: <b>{WEEKDAYS[peak.w]} {hourName(peak.h)}</b> · وأقوى ساعة بكل الأسبوع: <b>{hourName(bestHour)}</b>. أحسن وقت تزيد فيه ميزانية الإعلان.</p>
    <div className="heat" onPointerLeave={() => setTip(null)}>
      <span />{Array.from({ length: 24 }, (_, h) => <span key={h} className="hh">{h % 3 === 0 ? h : ''}</span>)}
      {grid.map((r, w) => [<span key={`d${w}`} className="hd">{WEEKDAYS[w]}</span>, ...r.map((v, h) =>
        <span key={`${w}-${h}`} className={`hc l${level(v)}`} tabIndex={-1} aria-label={`${WEEKDAYS[w]} ${hourName(h)}: ${fmt(v)} زيارة`}
          onPointerEnter={(e) => { const b = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect(), c = e.currentTarget.getBoundingClientRect(); setTip({ w, h, v, x: c.left - b.left + c.width / 2, y: c.top - b.top }); }} />)])}
      {tip && <div className="tt heat-tt" style={{ left: tip.x, top: tip.y }}><b>{fmt(tip.v)} زيارة</b><small>{WEEKDAYS[tip.w]} · {hourName(tip.h)}</small></div>}
    </div>
    <div className="heat-key"><small>أقل</small>{[1, 2, 3, 4, 5, 6].map((l) => <span key={l} className={`hc l${l}`} />)}<small>أكثر</small></div>
  </div>;
}

function PagesTable({ rows, currency }: { rows: Data['pages']; currency: string }) {
  const [sort, setSort] = useState<'orders' | 'views' | 'conv' | 'revenue'>('orders');
  if (!rows.length) return <p className="muted">لا توجد بيانات بعد.</p>;
  const val = (r: Row) => (sort === 'conv' ? pct(r.orders, r.views) : r[sort]);
  const sorted = [...rows].sort((a, b) => val(b) - val(a));
  const th = (k: typeof sort, l: string) => <th className="num"><button type="button" className={`th-sort ${sort === k ? 'on' : ''}`} onClick={() => setSort(k)}>{l}</button></th>;
  return <div className="table-scroll"><table className="tbl"><thead><tr><th>الصفحة</th>{th('views', 'زيارات')}{th('orders', 'طلبات')}{th('conv', 'تحويل')}{th('revenue', 'القيمة')}</tr></thead>
    <tbody>{sorted.map((p) => <tr key={p.id}><td>{p.name}</td><td className="num">{fmt(p.views)}</td><td className="num">{fmt(p.orders)}</td><td className="num">{p.views ? p1(pct(p.orders, p.views)) : '—'}</td><td className="num" dir="ltr">{p.revenue ? `${compact(p.revenue)} ${currency}` : '—'}</td></tr>)}</tbody></table></div>;
}

/** A few plain sentences a seller can act on, from the same numbers. */
function Insights({ a }: { a: Data }) {
  const out: ReactNode[] = [];
  const t = { ...ZERO, ...a.totals };
  const sum = (rows: { views: number }[]) => rows.reduce((s, r) => s + r.views, 0) || 1;
  const mob = a.dims.device.find((r) => r.key === 'mobile');
  if (mob) out.push(<>{p1(pct(mob.views, sum(a.dims.device)))} من الزيارات من <b>الموبايل</b>، فصمّم وجرّب الصفحة على الموبايل أول.</>);
  const inApp = a.dims.app.filter((r) => IN_APP.has(r.key)).reduce((s, r) => s + r.views, 0);
  if (inApp) out.push(<><b>{p1(pct(inApp, sum(a.dims.app)))}</b> فتحوا من جوّا تطبيقات التواصل، يعني من الإعلانات غالبًا.</>);
  const best = [...a.dims.country].filter((r) => r.views >= 20).sort((x, y) => pct(y.orders, y.views) - pct(x.orders, x.views))[0];
  if (best && best.orders) out.push(<>أعلى تحويل من <b>{countryName(best.key)}</b>: {p1(pct(best.orders, best.views))}.</>);
  const bestApp = [...a.dims.app].filter((r) => r.views >= 20).sort((x, y) => pct(y.orders, y.views) - pct(x.orders, x.views))[0];
  if (bestApp && bestApp.orders) out.push(<>أحسن مصدر بالتحويل: <b>{APP[bestApp.key] ?? bestApp.key}</b> ({p1(pct(bestApp.orders, bestApp.views))}).</>);
  if (t.views >= 50 && t.ics && pct(t.orders, t.ics) < 40) out.push(<>{fmt(t.ics - t.orders)} شخص بدأوا الطلب وما كمّلوا. جرّب تقصّر الفورم أو وضّح سعر التوصيل.</>);
  if (a.leads) out.push(<>عندك <b>{fmt(a.leads)}</b> سلة مهجورة، اتصل فيهم من شاشة السلات.</>);
  if (!out.length) return <p className="muted">بس تتجمّع زيارات كافية بتطلع هون ملاحظات.</p>;
  return <ul className="insights">{out.map((x, k) => <li key={k}>{x}</li>)}</ul>;
}

import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Trophy } from 'lucide-react';
import { fmt, navigate } from './api.ts';

export interface TopPage { id: string; name: string; slug: string; status: string; views: number; orders: number; revenue: number; thumb: string }

const rate = (o: number, v: number) => (v ? `${Math.round((o / v) * 1000) / 10}%` : '—');

/** The header's leaderboard: the best landing pages today or this week, the leader always in view. */
export function TopPages({ top }: { top?: { today: TopPage[]; week: TopPage[] } }) {
  const [open, setOpen] = useState(false);
  const [range, setRange] = useState<'today' | 'week'>('today');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    addEventListener('mousedown', away); addEventListener('keydown', esc);
    return () => { removeEventListener('mousedown', away); removeEventListener('keydown', esc); };
  }, [open]);
  // Today's leader, or this week's when today is still quiet.
  const lead = top?.today[0] ?? top?.week[0];
  const leadLabel = top?.today[0] ? 'الأفضل اليوم' : 'الأفضل بالأسبوع';
  const list = (top?.[range] ?? []);
  return <div className="tb-top" ref={ref}>
    <button type="button" className="tb-top-btn" aria-expanded={open} aria-label="أفضل صفحات الهبوط" onClick={() => setOpen(!open)}>
      <Trophy size={16} />
      {lead ? <><span className="tt-thumb">{lead.thumb ? <img src={lead.thumb} alt="" /> : lead.name.slice(0, 1)}</span>
        <span className="tt-txt"><small>{leadLabel}</small><b>{lead.name}</b></span><em>{fmt(lead.orders)} طلب</em></>
        : <span className="tt-txt"><small>أفضل الصفحات</small><b>لسا ما في زيارات</b></span>}
      <ChevronDown size={14} />
    </button>
    {open && <div className="tb-top-pop" role="dialog" aria-label="أفضل صفحات الهبوط">
      <div className="tt-head"><b><Trophy size={15} /> أفضل الصفحات</b>
        <div className="seg">{([['today', 'اليوم'], ['week', 'آخر 7 أيام']] as const).map(([k, l]) => <button key={k} type="button" className={range === k ? 'on' : ''} onClick={() => setRange(k)}>{l}</button>)}</div></div>
      {list.length === 0 ? <p className="tt-empty">{range === 'today' ? 'لسا ما في زيارات اليوم.' : 'ما في زيارات بآخر 7 أيام.'}</p> :
        <ol className="tt-list">{list.map((p, i) => <li key={p.id}><button type="button" onClick={() => { setOpen(false); navigate(`/edit/${p.id}`); }}>
          <span className={`tt-rank r${i + 1}`}>{i + 1}</span>
          <span className="tt-thumb">{p.thumb ? <img src={p.thumb} alt="" /> : p.name.slice(0, 1)}</span>
          <span className="tt-name"><b>{p.name}</b><small dir="ltr">/lp/{p.slug}</small></span>
          <span className="tt-num"><b>{fmt(p.orders)}</b><small>طلب</small></span>
          <span className="tt-num"><b>{fmt(p.views)}</b><small>زيارة</small></span>
          <span className="tt-num"><b>{rate(p.orders, p.views)}</b><small>تحويل</small></span>
        </button></li>)}</ol>}
      <button type="button" className="link-btn tt-more" onClick={() => { setOpen(false); navigate('/analytics'); }}>كل التحليلات</button>
    </div>}
  </div>;
}

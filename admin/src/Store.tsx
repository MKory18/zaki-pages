import { useEffect, useState } from 'react';
import { Copy, ExternalLink, MessagesSquare, Package, PencilLine, Plus, ShoppingBag, Sparkles, Wrench, X } from 'lucide-react';
import { api, fmt, navigate, when } from './api.ts';
import { BLOCKED_AR, STATE_AR, UnblockButton } from './Assistant.tsx';

interface StorePage { id: string; name: string; slug: string; status: string; productId: string; image: string; url: string; views: number; chats: number; orders: number; confirmed: number }
interface StoreOrder { chatId: string; orderNumber: string; state: string; page: string; customer: string; city: string; cod: number; currency: string; details: string; blocked: boolean; at: number }
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');

/** Product pages for ad traffic: «اطلب الآن» opens the assistant, which takes the order in the chat. */
export function Store({ canEdit }: { canEdit: boolean }) {
  const [tab, setTab] = useState<'pages' | 'orders'>('pages');
  const [data, setData] = useState<{ pages: StorePage[]; orders: StoreOrder[]; openChats: number } | null>(null);
  const [picking, setPicking] = useState(false);
  const [chat, setChat] = useState<any>(null);
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const load = () => api('/store').then(setData).catch((e) => setErr(e.message));
  useEffect(() => { void load(); }, []);
  const copy = async (url: string) => { try { await navigator.clipboard.writeText(url); setMsg('انسخ الرابط، حطه بالإعلان'); setTimeout(() => setMsg(''), 2500); } catch { prompt('انسخ الرابط', url); } };
  const totals = data ? data.pages.reduce((a, p) => ({ views: a.views + p.views, chats: a.chats + p.chats, orders: a.orders + p.orders }), { views: 0, chats: 0, orders: 0 }) : null;

  return <div className="screen st">
    <header className="screen-h"><div><h1>طلبات المتجر</h1><p>صفحة منتج خفيفة لإعلانات فيسبوك: صور المنتج وعروضه، ولما الزبون يضغط «اطلب الآن» بتفتح محادثة المساعد وبياخد طلبه وبيأكده.</p></div>
      {canEdit && <button type="button" className="btn primary" onClick={() => setPicking(true)}><Plus size={16} /> صفحة منتج جديدة</button>}</header>
    {totals && <div className="as-stats">
      <div><small>زيارات (30 يوم)</small><b>{fmt(totals.views)}</b></div>
      <div><small>محادثات «اطلب الآن»</small><b>{fmt(totals.chats)}</b></div>
      <div className="ok"><small>طلبات من المحادثة</small><b>{fmt(totals.orders)}</b></div>
      <div><small>من المحادثة لطلب</small><b>{pct(totals.orders, totals.chats)}</b></div>
    </div>}
    <div className="as-tabs" role="tablist">
      <button type="button" role="tab" aria-selected={tab === 'pages'} className={tab === 'pages' ? 'on' : ''} onClick={() => setTab('pages')}><Package size={16} /> صفحات المنتجات</button>
      <button type="button" role="tab" aria-selected={tab === 'orders'} className={tab === 'orders' ? 'on' : ''} onClick={() => setTab('orders')}><ShoppingBag size={16} /> الطلبات{data?.orders.length ? <em className="st-count">{data.orders.length}</em> : null}</button>
    </div>
    {msg && <p className="as-ok">{msg}</p>}{err && <p className="err-text">{err}</p>}
    {!data ? !err && <div className="spinner" /> : tab === 'pages' ? (!data.pages.length
      ? <div className="empty"><Package size={28} /><b>ما في صفحات منتجات لسا</b><p>اعمل صفحة لمنتج، وحط رابطها بإعلان فيسبوك.</p>{canEdit && <button type="button" className="btn primary" onClick={() => setPicking(true)}><Plus size={15} /> صفحة منتج جديدة</button>}</div>
      : <div className="st-grid">{data.pages.map((p) => <article key={p.id} className="st-page">
        <div className="st-top"><span className="pr-img">{p.image ? <img src={p.image} alt="" loading="lazy" /> : <Package size={26} />}</span>
          <div><b>{p.name}</b><span className={`pill ${p.status}`}>{p.status === 'published' ? 'منشورة' : 'مسودة'}</span></div></div>
        <div className="st-link"><code dir="ltr">{p.url.replace(/^https?:\/\//, '')}</code><button type="button" className="icon-btn" aria-label="انسخ الرابط" onClick={() => copy(p.url)}><Copy size={14} /></button><a className="icon-btn" href={p.url} target="_blank" rel="noopener" aria-label="افتح الصفحة"><ExternalLink size={14} /></a></div>
        <dl className="st-nums"><div><dt>زيارات</dt><dd>{fmt(p.views)}</dd></div><div><dt>محادثات</dt><dd>{fmt(p.chats)}</dd></div><div><dt>طلبات</dt><dd>{fmt(p.orders)}</dd></div><div><dt>تحويل</dt><dd>{pct(p.orders, p.views)}</dd></div></dl>
        <div className="row wrap"><button type="button" className="btn ghost small" onClick={() => navigate(`/edit/${p.id}`)}><PencilLine size={14} /> تعديل الصفحة</button>
          <button type="button" className="btn ghost small" onClick={() => navigate(`/assistant?test=${p.id}`)}><Sparkles size={14} /> جرّب الطلب بالمحادثة</button></div>
      </article>)}</div>)
    : !data.orders.length ? <div className="empty"><ShoppingBag size={28} /><b>ما في طلبات من المحادثة لسا</b><p>{data.openChats ? `في ${data.openChats} محادثة مفتوحة لسا ما صارت طلب.` : 'أول ما زبون يطلب من صفحة منتج بيطلع هون.'}</p></div>
      : <table className="tbl as-tbl"><thead><tr><th>الوقت</th><th>الطلب</th><th>الزبون</th><th>المدينة</th><th>المبلغ</th><th>الصفحة</th><th>الحالة</th></tr></thead><tbody>
        {data.orders.map((o) => <tr key={o.chatId} tabIndex={0} onClick={async () => setChat(await api(`/chats/${o.chatId}`))}>
          <td>{when(o.at)}</td><td dir="ltr">{o.orderNumber}</td><td>{o.customer}{o.details && <small className="as-details">📝 {o.details}</small>}</td><td>{o.city}</td>
          <td>{fmt(o.cod)} {o.currency}</td><td>{o.page}</td><td><span className={`as-state ${o.state === 'CONFIRMED' ? 'ok' : ''}`}>{STATE_AR[o.state] ?? o.state}</span>{o.blocked && <> <span className="as-state bad">{BLOCKED_AR}</span></>}</td></tr>)}
      </tbody></table>}
    {picking && <ProductPicker onClose={() => setPicking(false)} onCreated={(r) => { setPicking(false); void load(); setMsg('انعملت الصفحة وانشرت. انسخ رابطها وحطه بالإعلان.'); void copy(r.url); }} />}
    {chat && <div className="as-drawer" role="dialog" aria-modal="true" aria-label={`محادثة الطلب ${chat.orderNumber}`} onClick={(e) => e.target === e.currentTarget && setChat(null)}>
      <div className="as-drawer-p">
        <div className="as-drawer-h"><div><b dir="ltr">{chat.orderNumber}</b> <small className="muted">{chat.order?.customer?.name} · {chat.order?.customer?.city}</small>
          {chat.blocked && <> <span className="as-state bad">{BLOCKED_AR}</span>{canEdit && <UnblockButton chatId={chat.id} onDone={async () => { setChat(await api(`/chats/${chat.id}`)); void load(); }} />}</>}</div>
          <button type="button" className="tb-btn" aria-label="إغلاق" onClick={() => setChat(null)}><X size={18} /></button></div>
        <div className="as-log">{chat.messages.map((m: any, i: number) => m.kind === 'tool' ? <div key={i} className="as-tool flat"><Wrench size={13} /> <span dir="ltr">{m.text.slice(0, 160)}</span></div>
          : m.kind === 'result' || m.kind === 'note' ? null : <div key={i} className={`as-b ${m.kind === 'user' ? 'u' : 'a'}`}><p>{m.text}</p></div>)}</div>
      </div></div>}
  </div>;
}

function ProductPicker({ onClose, onCreated }: { onClose: () => void; onCreated: (r: { id: string; url: string }) => void }) {
  const [list, setList] = useState<any[] | null>(null);
  const [q, setQ] = useState(''); const [busy, setBusy] = useState(''); const [err, setErr] = useState('');
  useEffect(() => { api('/products').then((r) => setList(r.products.filter((p: any) => p.status === 'ACTIVE'))).catch((e) => setErr(e.message)); }, []);
  const make = async (id: string) => { setBusy(id); setErr(''); try { onCreated(await api('/store', 'POST', { productId: id })); } catch (e) { setErr((e as Error).message); setBusy(''); } };
  return <div className="modal-bg" onClick={onClose}><div className="modal st-picker" role="dialog" aria-modal="true" aria-label="اختار منتج" onClick={(e) => e.stopPropagation()}>
    <header><h3><MessagesSquare size={17} /> صفحة منتج جديدة</h3><button type="button" className="icon-btn" aria-label="إغلاق" onClick={onClose}><X size={16} /></button></header>
    <p className="hint">بنعمل الصفحة من المنتج نفسه: صوره وعروضه، ووصفه ومميزاته وأسئلته من قائمة «المنتجات». بتنشر فورًا، وبتقدر تعدّلها بعدين.</p>
    <input placeholder="دوّر على منتج…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
    {err && <p className="err-text">{err}</p>}
    {!list ? <div className="spinner" /> : <div className="st-list">{list.filter((p) => !q || p.name.includes(q.trim())).map((p) => <button key={p.id} type="button" disabled={!!busy} onClick={() => make(p.id)}>
      <span className="pr-img">{p.images?.[0] ? <img src={p.images[0]} alt="" loading="lazy" /> : <Package size={20} />}</span><span><b>{p.name}</b><small className="muted">{p.storeName}</small></span>{busy === p.id && <span className="spinner sm" />}</button>)}</div>}
  </div></div>;
}

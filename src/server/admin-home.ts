// The dashboard's first screen, the setup checklist and the notification drawer.
import { adminApp, hereStore, thumbOf } from './admin.ts';
import { all, get, run, type Row } from './db.ts';
import { omsFor } from './oms.ts';
import { decrypt } from './secrets.ts';
import { workspaceSettings } from './public.ts';
import { pixelHealth } from './capi.ts';

const quietMs = () => Number(process.env.ZP_LEAD_QUIET_MS ?? 15 * 60_000);
const count = (sql: string, ...a: unknown[]) => Number(get(sql, ...a)?.n ?? 0);
/** The pages that sold most (then were seen most) since a day, for the header's leaderboard. */
function topPages(ws: string, cc: string, since: string, limit = 4) {
  return all(`SELECT p.id, p.name, p.slug, p.status, COALESCE(NULLIF(p.live,''), p.draft) json, SUM(s.views) views, SUM(s.orders) orders, SUM(s.revenue) revenue
    FROM stats_daily s JOIN pages p ON p.id=s.page_id WHERE p.workspace_id=? AND p.store_id=? AND s.day>=${since} GROUP BY p.id HAVING SUM(s.views)+SUM(s.orders)>0
    ORDER BY orders DESC, views DESC LIMIT ${limit}`, ws, cc)
    .map(({ json, ...p }) => ({ ...p, views: Number(p.views), orders: Number(p.orders), revenue: Number(p.revenue), thumb: thumbOf(json) }));
}
const dayStart = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };

export interface Note { id: string; kind: 'order' | 'queued' | 'failed' | 'lead' | 'held'; title: string; sub: string; at: number; link: string }

/** What happened lately that someone should look at: new and stuck orders, abandoned carts, held orders. */
export function notifications(ws: string, cc: string, limit = 60): Note[] {
  const out: Note[] = [];
  for (const o of all(`SELECT o.id,o.order_number,o.total,o.currency,o.status,o.created_at,p.name page FROM orders o JOIN pages p ON p.id=o.page_id WHERE o.workspace_id=? AND p.store_id=? AND o.status IN ('sent','queued','dead') ORDER BY o.created_at DESC LIMIT ?`, ws, cc, limit)) {
    const money = o.total != null ? ` · ${Number(o.total).toLocaleString('en-US', { maximumFractionDigits: 3 })} ${o.currency ?? ''}` : '';
    if (o.status === 'sent') out.push({ id: `o:${o.id}`, kind: 'order', title: 'طلب جديد', sub: `${o.order_number ?? ''} من صفحة ${o.page}${money}`, at: o.created_at, link: '/orders' });
    else if (o.status === 'queued') out.push({ id: `o:${o.id}`, kind: 'queued', title: 'طلب بالطابور', sub: `من صفحة ${o.page}، رح ينبعت لما يرجع نظام الطلبات`, at: o.created_at, link: '/orders' });
    else out.push({ id: `o:${o.id}`, kind: 'failed', title: 'طلب ما وصل لنظام الطلبات', sub: `من صفحة ${o.page}، شوف شاشة الطلبات`, at: o.created_at, link: '/orders' });
  }
  for (const l of all(`SELECT l.id,l.name_enc,l.city,l.updated_at,p.name page FROM leads l JOIN pages p ON p.id=l.page_id WHERE l.workspace_id=? AND p.store_id=? AND l.status='new' AND l.updated_at<? ORDER BY l.updated_at DESC LIMIT ?`, ws, cc, Date.now() - quietMs(), limit)) {
    let name = ''; try { name = decrypt(l.name_enc); } catch { /* shown without a name */ }
    out.push({ id: `l:${l.id}`, kind: 'lead', title: 'سلة مهجورة', sub: `${name || 'زبون'} كتب رقمه بصفحة ${l.page} وما كمّل${l.city ? ` · ${l.city}` : ''}`, at: l.updated_at, link: '/leads' });
  }
  for (const h of all(`SELECT h.id,h.kind,h.created_at,p.name page FROM held_orders h JOIN pages p ON p.id=h.page_id WHERE h.workspace_id=? AND p.store_id=? ORDER BY h.created_at DESC LIMIT ?`, ws, cc, limit)) {
    out.push({ id: `h:${h.id}`, kind: 'held', title: h.kind === 'test' ? 'طلب تجريبي' : 'طلب مكرر محجوز', sub: `من صفحة ${h.page}${h.kind === 'test' ? '' : '، قرّر إذا بينبعت للتأكيد'}`, at: h.created_at, link: '/orders' });
  }
  return out.sort((a, b) => b.at - a.at).slice(0, limit);
}

adminApp.get('/home', async (c) => {
  const u = c.get('user') as Row, ws = u.workspace_id, cc = hereStore(c);
  const s = workspaceSettings(ws);
  let omsOk = false; try { omsOk = (await omsFor(cc).health()).ok; } catch { /* shown as not connected */ }
  const pages = count('SELECT COUNT(*) n FROM pages WHERE workspace_id=? AND store_id=?', ws, cc);
  const published = count(`SELECT COUNT(*) n FROM pages WHERE workspace_id=? AND store_id=? AND status='published'`, ws, cc);
  const steps = [
    { key: 'oms', done: omsOk },
    { key: 'page', done: pages > 0 },
    { key: 'publish', done: published > 0 },
    { key: 'pixel', done: count('SELECT COUNT(*) n FROM pixels WHERE workspace_id=? AND enabled=1', ws) > 0 },
    { key: 'contact', done: !!(s.whatsapp || s.messenger) },
    { key: 'test', done: Array.isArray(s.testPhones) && s.testPhones.length > 0 },
    { key: 'domain', done: count('SELECT COUNT(*) n FROM domains WHERE workspace_id=? AND verified_at IS NOT NULL', ws) > 0, recommended: true },
  ];
  const week = get(`SELECT COALESCE(SUM(s.views),0) views, COALESCE(SUM(s.orders),0) orders, COALESCE(SUM(s.revenue),0) revenue, COALESCE(SUM(s.confirmed),0) confirmed, COALESCE(SUM(s.delivered),0) delivered FROM stats_daily s JOIN pages p ON p.id=s.page_id WHERE p.workspace_id=? AND p.store_id=? AND s.day>=date('now','-6 day')`, ws, cc)!;
  const today = get(`SELECT COUNT(*) n, COALESCE(SUM(o.total),0) revenue FROM orders o JOIN pages p ON p.id=o.page_id WHERE o.workspace_id=? AND p.store_id=? AND o.status IN ('sent','queued') AND o.created_at>=?`, ws, cc, dayStart())!;
  const seen = Number(u.notif_seen_at ?? 0);
  return c.json({
    name: u.name || String(u.email).split('@')[0], store: s.name || '', logo: s.logo || '', role: u.role,
    oms: omsOk, steps, week, today: { orders: Number(today.n), revenue: Number(today.revenue) },
    counts: {
      pages, orders: count(`SELECT COUNT(*) n FROM orders o JOIN pages p ON p.id=o.page_id WHERE o.workspace_id=? AND p.store_id=? AND o.status IN ('sent','queued')`, ws, cc),
      leads: count(`SELECT COUNT(*) n FROM leads l JOIN pages p ON p.id=l.page_id WHERE l.workspace_id=? AND p.store_id=? AND l.status='new' AND l.updated_at<?`, ws, cc, Date.now() - quietMs()),
      held: count('SELECT COUNT(*) n FROM held_orders h JOIN pages p ON p.id=h.page_id WHERE h.workspace_id=? AND p.store_id=?', ws, cc),
    },
    unread: notifications(ws, cc).filter((n) => n.at > seen).length,
    // A pixel whose server side is off or failing: the same words as on آ«ط§ظ„ط¨ظƒط³ظ„آ».
    pixelWarnings: all('SELECT * FROM pixels WHERE workspace_id=? ORDER BY created_at', ws).flatMap((p) => pixelHealth(p).filter((w) => w.level !== 'info').map((w) => ({ pixel: p.name || p.pixel_id, ...w }))),
    top: { today: topPages(ws, cc, `date('now')`), week: topPages(ws, cc, `date('now','-6 day')`) },
  });
});

adminApp.get('/notifications', (c) => {
  const u = c.get('user') as Row;
  const seen = Number(u.notif_seen_at ?? 0);
  const items = notifications(u.workspace_id, hereStore(c)).map((n) => ({ ...n, unread: n.at > seen }));
  return c.json({ items, unread: items.filter((n) => n.unread).length });
});

adminApp.post('/notifications/seen', (c) => {
  run('UPDATE users SET notif_seen_at=? WHERE id=?', Date.now(), (c.get('user') as Row).id);
  return c.json({ ok: true });
});

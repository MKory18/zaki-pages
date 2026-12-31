import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from './config.ts';
import { SCOPE_MIGRATION_SQL } from '../shared/pixel-scope.ts';

mkdirSync(config.dataDir, { recursive: true });
mkdirSync(join(config.dataDir, 'media'), { recursive: true });

export const db = new DatabaseSync(join(config.dataDir, 'zaki-pages.db'));
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000;`);

db.exec(`
CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, settings TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), email TEXT NOT NULL UNIQUE, pass TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('owner','publisher','editor','viewer')), created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pages (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  product_id TEXT, status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','paused')),
  schema_version INTEGER NOT NULL DEFAULT 1, live TEXT, draft TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1,
  published_at INTEGER, publish_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS pages_ws ON pages(workspace_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS slug_history (old_slug TEXT PRIMARY KEY, page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS page_versions (id TEXT PRIMARY KEY, page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE, n INTEGER NOT NULL, content TEXT NOT NULL, by_email TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS pv_page ON page_versions(page_id, n DESC);
CREATE TABLE IF NOT EXISTS experiments (id TEXT PRIMARY KEY, page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE, status TEXT NOT NULL CHECK(status IN ('running','ended')), split INTEGER NOT NULL DEFAULT 50, content TEXT NOT NULL, winner TEXT, created_at INTEGER NOT NULL, ended_at INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS exp_running ON experiments(page_id) WHERE status='running';
CREATE TABLE IF NOT EXISTS domains (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE, host TEXT NOT NULL UNIQUE, verified_at INTEGER, last_checked_at INTEGER, last_result TEXT, fail_count INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pixels (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, platform TEXT NOT NULL, pixel_id TEXT NOT NULL, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, page_ids TEXT, order_event TEXT NOT NULL DEFAULT 'Purchase', send_view INTEGER NOT NULL DEFAULT 1, send_ic INTEGER NOT NULL DEFAULT 1, capi_token TEXT, capi_test_code TEXT, capi_on TEXT NOT NULL DEFAULT 'created', created_at INTEGER NOT NULL, UNIQUE(workspace_id, platform, pixel_id));
CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, page_id TEXT NOT NULL, variant TEXT NOT NULL DEFAULT 'a', idem TEXT NOT NULL UNIQUE, status TEXT NOT NULL CHECK(status IN ('sending','sent','queued','dead','rejected')), payload TEXT, receipt TEXT, order_number TEXT UNIQUE, total REAL, currency TEXT, country TEXT, oms_state TEXT NOT NULL DEFAULT 'new', match TEXT, attribution TEXT, attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER, last_error TEXT, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS orders_due ON orders(status, next_at);
CREATE TABLE IF NOT EXISTS conversions (id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE, pixel_row TEXT NOT NULL, event_name TEXT NOT NULL, event_id TEXT NOT NULL, event_time INTEGER NOT NULL, value REAL NOT NULL, currency TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, last_error TEXT, UNIQUE(pixel_row, event_id));
CREATE INDEX IF NOT EXISTS conv_due ON conversions(status, next_at);
CREATE TABLE IF NOT EXISTS stats_daily (page_id TEXT NOT NULL, day TEXT NOT NULL, variant TEXT NOT NULL DEFAULT 'a', views INTEGER NOT NULL DEFAULT 0, views_server INTEGER NOT NULL DEFAULT 0, ics INTEGER NOT NULL DEFAULT 0, orders INTEGER NOT NULL DEFAULT 0, revenue REAL NOT NULL DEFAULT 0, confirmed INTEGER NOT NULL DEFAULT 0, delivered INTEGER NOT NULL DEFAULT 0, cancelled INTEGER NOT NULL DEFAULT 0, returned INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(page_id, day, variant));
CREATE TABLE IF NOT EXISTS stats_source (page_id TEXT NOT NULL, day TEXT NOT NULL, source TEXT NOT NULL, views INTEGER NOT NULL DEFAULT 0, orders INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(page_id, day, source));
CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY, reset_at INTEGER NOT NULL, count INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS oms_cache (key TEXT PRIMARY KEY, json TEXT NOT NULL, fetched_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS inbox (delivery_id TEXT PRIMARY KEY, received_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT, detail TEXT, at INTEGER NOT NULL);
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT,'audit log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT,'audit log is append-only'); END;
`);

export type Row = Record<string, any>;
export const get = (sql: string, ...p: any[]) => db.prepare(sql).get(...p) as Row | undefined;
export const all = (sql: string, ...p: any[]) => db.prepare(sql).all(...p) as Row[];
export const run = (sql: string, ...p: any[]) => db.prepare(sql).run(...p);
export const uid = () => randomUUID();

// ── additive changes: an existing database keeps everything it holds ──
const addColumn = (table: string, column: string, definition: string) => {
  if (!all(`PRAGMA table_info(${table})`).some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
};
addColumn('pixels', 'send_atc', 'INTEGER NOT NULL DEFAULT 1');
addColumn('pages', 'custom_code', `TEXT NOT NULL DEFAULT ''`);
addColumn('workspaces', 'code_head', `TEXT NOT NULL DEFAULT ''`);
addColumn('workspaces', 'code_foot', `TEXT NOT NULL DEFAULT ''`);
addColumn('orders', 'dedupe', 'TEXT');
db.exec(`
CREATE INDEX IF NOT EXISTS orders_dedupe ON orders(dedupe, created_at);
CREATE TABLE IF NOT EXISTS code_versions (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, scope TEXT NOT NULL, head TEXT NOT NULL, foot TEXT NOT NULL, by_email TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS code_scope ON code_versions(workspace_id, scope, created_at DESC);
CREATE TABLE IF NOT EXISTS media (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, url TEXT NOT NULL, name TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, bytes INTEGER NOT NULL, original_bytes INTEGER NOT NULL, by_email TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS media_ws ON media(workspace_id, created_at DESC);
CREATE TABLE IF NOT EXISTS image_cache (src TEXT PRIMARY KEY, url TEXT, bytes INTEGER, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS leads (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE, session_key TEXT NOT NULL, name_enc TEXT NOT NULL, phone_enc TEXT NOT NULL, phone_hash TEXT NOT NULL, city TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new','contacted','closed')), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(page_id, session_key));
CREATE INDEX IF NOT EXISTS leads_ws ON leads(workspace_id, status, updated_at DESC);
CREATE TABLE IF NOT EXISTS held_orders (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE, variant TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('test','duplicate')), idem TEXT NOT NULL UNIQUE, payload TEXT NOT NULL, country TEXT NOT NULL, match TEXT NOT NULL, attribution TEXT NOT NULL, dedupe TEXT, created_at INTEGER NOT NULL);
`);
addColumn('image_cache', 'url480', 'TEXT');
addColumn('image_cache', 'bytes480', 'INTEGER');
addColumn('image_cache', 'width', 'INTEGER');
addColumn('image_cache', 'height', 'INTEGER');
// Every width as AVIF + WebP (JSON, images.ts `Variant[]`), and whether the picture was made without its original.
addColumn('image_cache', 'variants', 'TEXT');
addColumn('image_cache', 'no_original', 'INTEGER NOT NULL DEFAULT 0');
// Made again once with the widths, from the original where one is kept; the old copies keep serving until then.
run(`UPDATE image_cache SET status='pending', attempts=0, next_at=0 WHERE status IN ('done','failed') AND variants IS NULL`);
// Copies made before the phone size existed are made again, once.
run(`UPDATE image_cache SET status='pending', attempts=0, next_at=0 WHERE status='done' AND url480 IS NULL`);
if (!(get(`SELECT sql FROM sqlite_master WHERE type='table' AND name='users'`)!.sql as string).includes('publisher')) {
  db.exec(`PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE;
CREATE TABLE users_new (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), email TEXT NOT NULL UNIQUE, pass TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('owner','publisher','editor','viewer')), created_at INTEGER NOT NULL);
INSERT INTO users_new SELECT id,workspace_id,email,pass,role,created_at FROM users;
DROP TABLE users; ALTER TABLE users_new RENAME TO users; COMMIT; PRAGMA foreign_keys=ON;`);
}
// After the rebuild above, which copies only the original columns.
addColumn('users', 'notif_seen_at', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'name', `TEXT NOT NULL DEFAULT ''`);
addColumn('users', 'prefs', `TEXT NOT NULL DEFAULT '{}'`);
addColumn('users', 'last_seen_at', 'INTEGER');
addColumn('stats_daily', 'visitors', 'INTEGER NOT NULL DEFAULT 0');
addColumn('orders', 'visitor', 'TEXT');
// The Purchase event id, chosen before the OMS push so the OMS is told it (contract §4). NULL on older orders: theirs is `<orderNumber>:Purchase`.
addColumn('orders', 'event_id', 'TEXT');
// «فتح الكيبورد عند الضغط على اطلب» as the visitor's page ran it: 1 on, 0 off. NULL on older orders and chat orders: unknown, never guessed.
addColumn('orders', 'autofocus', 'INTEGER');
// Visits and orders split by one coarse fact at a time: country, device, system, app, weekday-hour.
db.exec(`CREATE TABLE IF NOT EXISTS stats_dim (page_id TEXT NOT NULL, day TEXT NOT NULL, dim TEXT NOT NULL, key TEXT NOT NULL, views INTEGER NOT NULL DEFAULT 0, ics INTEGER NOT NULL DEFAULT 0, orders INTEGER NOT NULL DEFAULT 0, revenue REAL NOT NULL DEFAULT 0, PRIMARY KEY(page_id, day, dim, key));`);

// The order-confirmation chat: one conversation per order, every turn kept as the model saw it.
// Messages written for the first provider are set aside, not deleted: the new rows hold OpenAI-style messages.
const oldChat = get(`SELECT sql FROM sqlite_master WHERE type='table' AND name='chat_messages'`)?.sql as string | undefined;
if (oldChat && !oldChat.includes(`'tool'`)) db.exec(`DROP INDEX IF EXISTS chat_msgs; ALTER TABLE chat_messages RENAME TO chat_messages_v1;`);
db.exec(`
CREATE TABLE IF NOT EXISTS chat_sessions (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, page_id TEXT NOT NULL, order_id TEXT NOT NULL, order_number TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL, order_json TEXT NOT NULL, user_msgs INTEGER NOT NULL DEFAULT 0, details_at INTEGER, changed_msg INTEGER NOT NULL DEFAULT 0,
  busy_until INTEGER NOT NULL DEFAULT 0, outcome TEXT, confirmed_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS chat_ws ON chat_sessions(workspace_id, created_at DESC);
CREATE TABLE IF NOT EXISTS chat_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('user','assistant','system','tool')), api TEXT NOT NULL, shown TEXT, quick TEXT, cid TEXT, at INTEGER NOT NULL, UNIQUE(session_id, cid));
CREATE INDEX IF NOT EXISTS chat_msgs ON chat_messages(session_id, id);
CREATE TABLE IF NOT EXISTS assistant (workspace_id TEXT PRIMARY KEY, profile TEXT NOT NULL, updated_at INTEGER NOT NULL);
`);
// A test chat from the owner's screen: same engine, a practice order, nothing sent anywhere.
addColumn('chat_sessions', 'sandbox', 'INTEGER NOT NULL DEFAULT 0');
// What the customer chose that the order has no field for (size, colour, model), as the assistant recorded it.
addColumn('chat_sessions', 'details', 'TEXT');
// Off-topic customer messages in a row (an on-topic one resets it); at the limit the chat is blocked until an admin lifts it.
addColumn('chat_sessions', 'offtopic', 'INTEGER NOT NULL DEFAULT 0');
addColumn('chat_sessions', 'blocked_at', 'INTEGER NOT NULL DEFAULT 0');
// Deployment-wide secrets the owner sets from «الإعدادات» (encrypted with the app key), e.g. the model's API key.
db.exec(`CREATE TABLE IF NOT EXISTS app_secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)`);
// A store product page (for ad traffic): a page whose «اطلب الآن» opens the assistant, which takes the order in the chat.
addColumn('pages', 'kind', `TEXT NOT NULL DEFAULT 'landing'`);
// intake: the assistant is still taking the order; confirm: it reviews an order that exists.
addColumn('chat_sessions', 'mode', `TEXT NOT NULL DEFAULT 'confirm'`);
addColumn('chat_sessions', 'attr', 'TEXT');
addColumn('chat_sessions', 'quote', 'TEXT');
// Abandoned carts handed to the OMS (contract §9): when it was last sent, retries, and the order that came after.
addColumn('leads', 'oms_synced_at', 'INTEGER');
addColumn('leads', 'oms_attempts', 'INTEGER NOT NULL DEFAULT 0');
addColumn('leads', 'oms_next_at', 'INTEGER NOT NULL DEFAULT 0');
addColumn('leads', 'oms_error', 'TEXT');
addColumn('leads', 'recovered_at', 'INTEGER');
addColumn('leads', 'recovered_order', 'TEXT');
addColumn('leads', 'oms_recovered_at', 'INTEGER');
// The ad the cart came from (the OMS-shaped attribution object, no customer data), sent with the cart (section 9).
addColumn('leads', 'attribution', 'TEXT');
// The owner's own description of each product, for the assistant, whatever page sells it.
db.exec(`CREATE TABLE IF NOT EXISTS product_info (workspace_id TEXT NOT NULL, product_id TEXT NOT NULL, info TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(workspace_id, product_id));`);
// «رسائل اللاندينج» (contract §11): every conversation relayed to the OMS line by line, and the staff's replies back.
// relay_upto: the last chat_messages.id the OMS has; relay_*: the retry of a failed relay. staff_paused: a person in the
// OMS holds this conversation, so the assistant stays silent (mirrored from the OMS, which owns it).
addColumn('chat_sessions', 'relay_upto', 'INTEGER NOT NULL DEFAULT 0');
addColumn('chat_sessions', 'relay_attempts', 'INTEGER NOT NULL DEFAULT 0');
addColumn('chat_sessions', 'relay_next_at', 'INTEGER NOT NULL DEFAULT 0');
addColumn('chat_sessions', 'relay_error', 'TEXT');
addColumn('chat_sessions', 'staff_paused', 'INTEGER NOT NULL DEFAULT 0');
// 'staff' on a line a person wrote from the OMS (kept as a system note for the model, shown to the customer as «فريق الدعم»).
addColumn('chat_messages', 'author', 'TEXT');
// The cursor of the staff's updates read from the OMS, and when the OMS last said it has no such door (an older OMS).
db.exec(`CREATE TABLE IF NOT EXISTS chat_inbox (k TEXT PRIMARY KEY, v TEXT NOT NULL)`);
// Every server conversion call and what the platform answered (proof the events reach Meta). No customer data:
// ids, the HTTP status, Meta's events_received and fbtrace_id, and an error with any token scrubbed out.
db.exec(`
CREATE TABLE IF NOT EXISTS capi_log (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id TEXT NOT NULL, pixel_row TEXT NOT NULL, platform TEXT NOT NULL, pixel_id TEXT NOT NULL,
  event_name TEXT NOT NULL, event_id TEXT NOT NULL, order_id TEXT, order_number TEXT, sent_at INTEGER NOT NULL, day TEXT NOT NULL, http_status INTEGER NOT NULL DEFAULT 0,
  events_received INTEGER, fbtrace_id TEXT, error_code INTEGER, error_subcode INTEGER, error_message TEXT, ok INTEGER NOT NULL DEFAULT 0, test INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS capi_log_px ON capi_log(pixel_row, sent_at DESC);
CREATE INDEX IF NOT EXISTS capi_log_ev ON capi_log(event_id, pixel_row);
CREATE TABLE IF NOT EXISTS pixel_daily (pixel_row TEXT NOT NULL, day TEXT NOT NULL, event_name TEXT NOT NULL, browser INTEGER NOT NULL DEFAULT 0, browser_blocked INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(pixel_row, day, event_name));
`);
// The pixels whose browser Purchase for this order was already counted in pixel_daily (a repeat beacon counts once).
addColumn('orders', 'px_seen', 'TEXT');
// «البكسل» like the OMS screen: where a pixel runs (ALL / LANDING / PAGES / COUNTRY, see shared/pixel-scope.ts) and the
// Dataset its server events go to. page_ids is kept as it was; a row's scope is read from it, so nothing fires differently.
addColumn('pixels', 'scope', 'TEXT');
addColumn('pixels', 'country', 'TEXT');
addColumn('pixels', 'capi_dataset', 'TEXT');
run(SCOPE_MIGRATION_SQL);
// «التحويلات المخصّصة»: a server event under the seller's own name at a moment of the order, and what was sent for
// each order — once per (order, moment, pixel). status: pending | sent | failed | late (older than 7 days: not sent).
db.exec(`
CREATE TABLE IF NOT EXISTS custom_conversions (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, pixel_row TEXT NOT NULL, name TEXT NOT NULL, event_name TEXT NOT NULL,
  moment TEXT NOT NULL CHECK(moment IN ('submit','confirmed','delivered_paid')), enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, UNIQUE(pixel_row, moment));
CREATE TABLE IF NOT EXISTS cc_sends (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, conversion_id TEXT NOT NULL, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  moment TEXT NOT NULL, pixel_row TEXT NOT NULL, event_name TEXT NOT NULL, event_id TEXT NOT NULL, event_time INTEGER NOT NULL, value REAL, currency TEXT,
  status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, last_error TEXT, created_at INTEGER NOT NULL, sent_at INTEGER,
  UNIQUE(order_id, moment, pixel_row));
CREATE INDEX IF NOT EXISTS cc_due ON cc_sends(status, next_at);
CREATE INDEX IF NOT EXISTS cc_conv ON cc_sends(conversion_id, status);
CREATE TABLE IF NOT EXISTS status_inbox (idem TEXT PRIMARY KEY, order_number TEXT, status TEXT NOT NULL, status_at INTEGER, matched INTEGER NOT NULL DEFAULT 0, received_at INTEGER NOT NULL);
`);
// «مكتبة الصور» for the assistant: an image may be linked to ONE product of the OMS, as a photo of the product or a
// customer's review, with a short caption the assistant may say with it. NULL product_id: an untagged image, as before.
addColumn('media', 'product_id', 'TEXT');
addColumn('media', 'kind', 'TEXT');
addColumn('media', 'caption', `TEXT NOT NULL DEFAULT ''`);
db.exec(`CREATE INDEX IF NOT EXISTS media_product ON media(workspace_id, product_id, kind, created_at)`);
// Pictures the assistant sent in a chat line (JSON: [{id,url,caption,kind,w,h}]); NULL on every other line.
addColumn('chat_messages', 'images', 'TEXT');
// Several countries, like the OMS: each country Pages sells in has its own OMS token (oms-token.ts) and its own pages.
// A page belongs to one country; its orders, carts and chats belong to it with it. '' on an older row until countries.ts
// stamps it at start (the existing country, so a one-country install keeps working exactly as before).
db.exec(`CREATE TABLE IF NOT EXISTS countries (code TEXT PRIMARY KEY, position INTEGER NOT NULL, legacy INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`);
addColumn('pages', 'country', `TEXT NOT NULL DEFAULT ''`);
addColumn('leads', 'country', `TEXT NOT NULL DEFAULT ''`);
addColumn('chat_sessions', 'country', `TEXT NOT NULL DEFAULT ''`);
// The country each person works in on the dashboard (the switcher at the top). '' = the first one.
addColumn('users', 'country', `TEXT NOT NULL DEFAULT ''`);
// Which token (a short fingerprint, never the token) first sent this order / opened this thread in the OMS: a retry goes
// with the same one while it is still held (the OMS keeps idempotency and threads apart per key's country).
addColumn('orders', 'oms_key', 'TEXT');
addColumn('chat_sessions', 'oms_key', 'TEXT');
db.exec(`CREATE INDEX IF NOT EXISTS pages_country ON pages(workspace_id, country)`);
// Several independent stores in one country, like the OMS (stores.ts): each store has its own OMS token, pages, pixels,
// assistant, orders, carts, chats and numbers. A country's first store has the country's code as its id, so the token
// saved for that country, its cursors and its caches are that store's with nothing moved. '' on an older row until
// stores.ts stamps it at start (the page's country = its main store).
db.exec(`CREATE TABLE IF NOT EXISTS stores (id TEXT PRIMARY KEY, country TEXT NOT NULL, name TEXT NOT NULL, position INTEGER NOT NULL, created_at INTEGER NOT NULL)`);
addColumn('pages', 'store_id', `TEXT NOT NULL DEFAULT ''`);
addColumn('leads', 'store_id', `TEXT NOT NULL DEFAULT ''`);
addColumn('chat_sessions', 'store_id', `TEXT NOT NULL DEFAULT ''`);
// The store each person works in on the dashboard (the switcher beside the country). '' = the country's main store.
addColumn('users', 'store', `TEXT NOT NULL DEFAULT ''`);
// The one store a pixel (and its custom conversions) fires in. NULL: every store, as every pixel before stores did.
addColumn('pixels', 'store_id', 'TEXT');
// The assistant of one store (name, photo, welcome, personality); a store with none speaks with the workspace's.
db.exec(`CREATE TABLE IF NOT EXISTS assistant_store (store_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, profile TEXT NOT NULL, updated_at INTEGER NOT NULL)`);
db.exec(`CREATE INDEX IF NOT EXISTS pages_store ON pages(workspace_id, store_id)`);
// The OMS store a store here stands for (chosen from the OMS's own list when it was added). NULL: a country's main store,
// whose key sees the whole country, or a store added by name before the list existed.
addColumn('stores', 'oms_store_id', 'TEXT');
// «إظهار العرض المخفي»: 1 = this page reads its product with the OMS's hidden offers (oms.ts `showsHidden`). 0 on every
// page saved before and every new page: hidden offers stay off a page until the owner turns this on for it.
addColumn('pages', 'show_hidden_offers', 'INTEGER NOT NULL DEFAULT 0');
// «مكالمة سارة»: how many voice calls a conversation started (chat.ts `MAX_CALLS`). 0 on every conversation before.
addColumn('chat_sessions', 'calls', 'INTEGER NOT NULL DEFAULT 0');

export function tx<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

export function audit(workspaceId: string, actor: string, action: string, target?: string, detail?: unknown) {
  run('INSERT INTO audit_log(workspace_id,actor,action,target,detail,at) VALUES(?,?,?,?,?,?)', workspaceId, actor, action, target ?? null, detail === undefined ? null : JSON.stringify(detail), Date.now());
}

export const today = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);

/** af: the «فتح الكيبورد» setting the visit or order ran with ('on'/'off'); absent when unknown. */
export type Dims = Partial<Record<'country' | 'device' | 'os' | 'app' | 'hw' | 'af', string>>;
/** One visit, form start or order counted under each of its facts. */
export function bumpDims(pageId: string, dims: Dims, field: 'views' | 'ics' | 'orders', revenue = 0, day = today()) {
  for (const [dim, raw] of Object.entries(dims)) {
    const key = (raw || '??').slice(0, 24);
    run(`INSERT INTO stats_dim(page_id,day,dim,key,${field},revenue) VALUES(?,?,?,?,1,?)
         ON CONFLICT(page_id,day,dim,key) DO UPDATE SET ${field}=${field}+1, revenue=revenue+excluded.revenue`, pageId, day, dim, key, revenue);
  }
}

export function bumpStats(pageId: string, variant: string, field: 'views' | 'visitors' | 'views_server' | 'ics' | 'orders' | 'confirmed' | 'delivered' | 'cancelled' | 'returned', extraRevenue = 0, day = today()) {
  run(`INSERT INTO stats_daily(page_id,day,variant,${field},revenue) VALUES(?,?,?,1,?)
       ON CONFLICT(page_id,day,variant) DO UPDATE SET ${field}=${field}+1, revenue=revenue+excluded.revenue`, pageId, day, variant, extraRevenue);
}

export function bumpSource(pageId: string, source: string, field: 'views' | 'orders') {
  const s = (source || 'direct').slice(0, 40);
  run(`INSERT INTO stats_source(page_id,day,source,${field}) VALUES(?,?,?,1) ON CONFLICT(page_id,day,source) DO UPDATE SET ${field}=${field}+1`, pageId, today(), s);
}

/** Atomic fixed-window counter in the shared store: survives restarts. */
export function rateLimit(key: string, limit: number, windowMs: number): { ok: boolean; retryAfter: number } {
  const now = Date.now();
  const row = get(`INSERT INTO rate_limits(key,reset_at,count) VALUES(?,?,1)
    ON CONFLICT(key) DO UPDATE SET count=CASE WHEN reset_at<=? THEN 1 ELSE count+1 END, reset_at=CASE WHEN reset_at<=? THEN excluded.reset_at ELSE reset_at END
    RETURNING count, reset_at`, key, now + windowMs, now, now)!;
  return { ok: row.count <= limit, retryAfter: Math.max(1, Math.ceil((row.reset_at - now) / 1000)) };
}

/**
 * «إرشادات الخانات» became a form setting. The script that wrote them by hand into a page's own code (kamaa-water and
 * albetchu-scars) would now draw every line twice, so that one script is taken out — only it: the page's other snippets
 * (governorate buttons, Arabic digits, the button above the keyboard) stay as they are. The code before and after are both
 * kept as versions in «الكود المخصص», so the owner can bring the old one back.
 */
export const HAND_HINTS = /<script>\(function\(\)\{function run\(\)\{var f=document\.querySelector\('form'\);if\(!f\|\|f\.dataset\.zk\)return;f\.dataset\.zk=1;\s*function hint\(n,ph,tx\)\{[\s\S]*?<\/script>\n?/g;
export function dropHandHints(): number {
  let n = 0;
  for (const p of all(`SELECT id, workspace_id, custom_code FROM pages WHERE custom_code LIKE '%function hint(n,ph,tx)%'`)) {
    const foot = String(p.custom_code).replace(HAND_HINTS, '');
    if (foot === p.custom_code) continue;
    const at = Date.now();
    tx(() => {
      run('INSERT INTO code_versions(id,workspace_id,scope,head,foot,by_email,created_at) VALUES(?,?,?,?,?,?,?)', uid(), p.workspace_id, p.id, '', p.custom_code, 'system', at - 1);
      run('UPDATE pages SET custom_code=? WHERE id=?', foot, p.id);
      run('INSERT INTO code_versions(id,workspace_id,scope,head,foot,by_email,created_at) VALUES(?,?,?,?,?,?,?)', uid(), p.workspace_id, p.id, '', foot, 'system', at);
      audit(p.workspace_id, 'system', 'code.hints_to_setting', p.id, { before: p.custom_code.length, after: foot.length });
    });
    n++;
  }
  return n;
}
dropHandHints();

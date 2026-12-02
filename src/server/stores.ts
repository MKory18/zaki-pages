// Several independent stores in one country, like the OMS: each store has its own OMS token (oms-token.ts, a key bound to
// that store on «توكنات الأنظمة»), its own pages and, through them, its own orders, carts, chats and numbers — and its own
// pixels and custom conversions (pixels.store_id) and assistant (assistant_store). The country stays what it was: the
// currency, phone rules and cities the OMS gives its products.
//
// A country's FIRST store («المتجر الرئيسي») has the country's code as its id. So everything kept per country before
// stores — the token saved for it, the environment key of the legacy country, retired keys, the staff-replies cursor,
// the cached products — is that store's under the very same name, and an install that never adds a store changes
// nothing at all. Every other store gets a random id (`st_…`), never two capital letters, so it can never collide.
//
// A page belongs to ONE store for good; its orders, carts and chats are that store's. Every OMS call goes with that
// store's token and no other (oms.ts `omsFor`); a store with no token has none: it never borrows another's.
import { randomBytes } from 'node:crypto';
import { all, get, run, type Row } from './db.ts';
import { COUNTRY_RE, countries, defaultCountry, isCountry, orDefault } from './countries.ts';

export const MAIN_STORE_NAME = 'المتجر الرئيسي';
const STORE_ID_RE = /^(?:[A-Z]{2}|st_[a-z0-9]{10})$/;

export interface StoreRef { id: string; country: string; name: string; main: boolean; omsStoreId: string | null }
const ref = (r: Row): StoreRef => ({ id: String(r.id), country: String(r.country), name: String(r.name), main: String(r.id) === String(r.country), omsStoreId: r.oms_store_id ? String(r.oms_store_id) : null });

/** Every store, by country (in the countries' order) then in the order they were added (the main store first). */
export function allStores(): StoreRef[] {
  const order = countries();
  return all('SELECT * FROM stores ORDER BY position, created_at').map(ref)
    .sort((a, b) => order.indexOf(a.country) - order.indexOf(b.country) || Number(b.main) - Number(a.main));
}
/** The stores of one country, the main one first. */
export const storesOf = (country: string): StoreRef[] => allStores().filter((s) => s.country === country);
export const storeById = (id: unknown): StoreRef | null => {
  if (typeof id !== 'string' || !STORE_ID_RE.test(id)) return null;
  const r = get('SELECT * FROM stores WHERE id=?', id);
  return r ? ref(r) : null;
};
export const isStore = (id: unknown): id is string => !!storeById(id);

/**
 * The country a store sells in. A store id that is a country code is that country's main store even before its row
 * exists (start-up order), and anything unknown reads as the default country — what a one-store install always meant.
 */
export function storeCountry(id: string | null | undefined): string {
  const s = id ? storeById(id) : null;
  if (s) return s.country;
  return id && COUNTRY_RE.test(id) ? id : defaultCountry();
}
/** A '' left on a row reads as the default country's main store. */
export const storeOrDefault = (id: unknown): string => (typeof id === 'string' && id ? id : defaultCountry());

/** The store of a page row (any row carrying `store_id` and `country`): its own, else its country's main store. */
export const storeOfPage = (page: Row | null | undefined): string => (page?.store_id ? String(page.store_id) : orDefault(page?.country));
/** The store of a page, by id. */
export const pageStore = (pageId: string | null | undefined): string => storeOfPage(pageId ? get('SELECT store_id, country FROM pages WHERE id=?', pageId) : null);
/** A cart or chat row: its own stamp, else its page's. */
export const rowStore = (row: Row): string => (row.store_id ? String(row.store_id) : row.page_id ? pageStore(row.page_id) : orDefault(row.country));

/** The store a person works in on the dashboard: theirs if it is still a store of their country, else the country's main one. */
export function activeStore(user: Row, country: string): string {
  const mine = typeof user.store === 'string' ? storeById(user.store) : null;
  return mine && mine.country === country ? mine.id : country;
}

export function addStore(country: string, name: string, omsStoreId: string | null = null): StoreRef {
  const id = `st_${randomBytes(8).toString('hex').slice(0, 10)}`;
  const pos = Number(get('SELECT COALESCE(MAX(position),0) n FROM stores')?.n ?? 0) + 1;
  run('INSERT INTO stores(id,country,name,position,created_at,oms_store_id) VALUES(?,?,?,?,?,?)', id, country, name, pos, Date.now(), omsStoreId);
  return storeById(id)!;
}
export const renameStore = (id: string, name: string) => run('UPDATE stores SET name=? WHERE id=?', name, id);
/** Ties a store to the OMS store its token is bound to (`oms_store_id`). */
export const linkOmsStore = (id: string, omsStoreId: string) => run('UPDATE stores SET oms_store_id=? WHERE id=?', omsStoreId, id);

/** A store's name as typed: one line, 2–40 characters. */
export const storeNameProblem = (name: unknown): string =>
  typeof name !== 'string' || name.trim().length < 2 ? 'اكتب اسم المتجر' : name.trim().length > 40 ? 'اسم المتجر طويل (40 حرف بالكتير)' : /[\r\n]/.test(name) ? 'اسم المتجر سطر واحد' : '';

/** Only a store with nothing in it, and never a country's main store (it goes with its country). */
export function removeStoreProblem(id: string): string {
  const s = storeById(id);
  if (!s) return 'المتجر غير موجود';
  if (s.main) return 'المتجر الرئيسي بيضل مع بلده';
  if (get('SELECT 1 x FROM pages WHERE store_id=? LIMIT 1', id)) return 'في صفحات بهالمتجر: انقلها أو احذفها أولاً';
  return '';
}
export function removeStore(id: string): void {
  run('DELETE FROM stores WHERE id=?', id);
  run(`UPDATE users SET store='' WHERE store=?`, id);
  run('DELETE FROM pixels WHERE store_id=?', id);
  run('DELETE FROM assistant_store WHERE store_id=?', id);
}

/** Start-up (additive, idempotent): every country has its main store; every page, cart and chat is stamped with one. */
export function migrateStores(): void {
  for (const cc of countries()) {
    if (!get('SELECT 1 x FROM stores WHERE id=?', cc)) run('INSERT INTO stores(id,country,name,position,created_at) VALUES(?,?,?,0,?)', cc, cc, MAIN_STORE_NAME, Date.now());
  }
  // A country removed since: its main store goes with it (a store of it with pages keeps the country from being removed).
  run(`DELETE FROM stores WHERE id=country AND country NOT IN (SELECT code FROM countries)`);
  run(`UPDATE pages SET store_id=country WHERE store_id='' AND country<>''`);
  run(`UPDATE leads SET store_id=COALESCE(NULLIF((SELECT p.store_id FROM pages p WHERE p.id=leads.page_id),''),country) WHERE store_id=''`);
  run(`UPDATE chat_sessions SET store_id=COALESCE(NULLIF((SELECT p.store_id FROM pages p WHERE p.id=chat_sessions.page_id),''),country) WHERE store_id=''`);
  // Pixels from before stores fire on every store, as they always did — unless there is only one store, which is theirs,
  // or a pixel kept to one country, which is that country's main store's (the only store that country had).
  const stores = all('SELECT id FROM stores');
  if (stores.length === 1) run('UPDATE pixels SET store_id=? WHERE store_id IS NULL', stores[0].id);
  else run(`UPDATE pixels SET store_id=country WHERE store_id IS NULL AND scope='COUNTRY' AND country IN (SELECT id FROM stores)`);
}
migrateStores();

/** Is this a country the install sells in (for a store being added)? */
export const storeCountryOk = (cc: unknown): cc is string => isCountry(cc);

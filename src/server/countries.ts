// The countries Pages sells in, like the OMS: each one has its own OMS token (oms-token.ts), its own pages and, through
// them, its own orders, carts, chats and numbers. Everything else (pixels, the assistant, the image library, product
// info, the team, domains, custom code, settings) is shared by all of them.
//
// A page belongs to ONE country for good; its orders, carts and chats are that page's country. Every OMS call goes with
// the token of that country and no other (oms.ts `omsFor`). A country with no token simply has no token: it never
// borrows another country's.
//
// Start-up migration (additive, idempotent): an install from before countries gets ONE country — the one its orders were
// placed in (else the products it cached, else Syria) — marked `legacy`: the deployment's OMS_API_KEY and the token saved
// before countries are that country's. Every existing page, cart and chat is stamped with it. With one country nothing
// changes: same token, same lists, same pages.
import { all, get, run, type Row } from './db.ts';
import { COUNTRIES } from '../shared/pixel-scope.ts';

export const DEFAULT_COUNTRY = 'SY';
export const COUNTRY_RE = /^[A-Z]{2}$/;

/** The Arabic name a screen shows ('' for a code the list does not know). */
export const countryName = (code: string): string => COUNTRIES.find((c) => c.code === code)?.name ?? code;

/** The country codes, in the order they were added (the first is the default). */
export const countries = (): string[] => all('SELECT code FROM countries ORDER BY position, created_at').map((r) => r.code as string);
export const isCountry = (code: unknown): code is string => typeof code === 'string' && COUNTRY_RE.test(code) && !!get('SELECT 1 x FROM countries WHERE code=?', code);
export const defaultCountry = (): string => (get('SELECT code FROM countries ORDER BY position, created_at LIMIT 1')?.code as string | undefined) ?? DEFAULT_COUNTRY;
/** The country the deployment's environment key (OMS_API_KEY) and the pre-countries saved token belong to. */
export const legacyCountry = (): string => (get('SELECT code FROM countries WHERE legacy=1 LIMIT 1')?.code as string | undefined) ?? defaultCountry();

export function addCountry(code: string): void {
  const pos = Number(get('SELECT COALESCE(MAX(position),0) n FROM countries')?.n ?? 0) + 1;
  run('INSERT OR IGNORE INTO countries(code,position,legacy,created_at) VALUES(?,?,0,?)', code, pos, Date.now());
  // Its main store (stores.ts): the country's code is its id, so the token saved for the country is that store's.
  run(`INSERT OR IGNORE INTO stores(id,country,name,position,created_at) VALUES(?,?,'المتجر الرئيسي',0,?)`, code, code, Date.now());
}
/** Only a country with nothing in it, and never the last one. */
export function removeCountryProblem(code: string): string {
  if (!isCountry(code)) return 'البلد غير موجود';
  if (countries().length <= 1) return 'لازم يضل بلد واحد على الأقل';
  if (get('SELECT 1 x FROM pages WHERE country=? LIMIT 1', code)) return 'في صفحات بهالبلد: انقلها أو احذفها أولاً';
  if (get('SELECT 1 x FROM stores WHERE country=? AND id<>? LIMIT 1', code, code)) return 'في متاجر تانية بهالبلد: شيلها أولاً';
  return '';
}
export function removeCountry(code: string): void {
  const wasLegacy = get('SELECT legacy FROM countries WHERE code=?', code)?.legacy;
  run('DELETE FROM countries WHERE code=?', code);
  run('DELETE FROM stores WHERE id=?', code);
  run(`UPDATE users SET country='' WHERE country=?`, code);
  if (wasLegacy) run('UPDATE countries SET legacy=1 WHERE code=(SELECT code FROM countries ORDER BY position, created_at LIMIT 1)');
}

/** A '' left on a row (never expected after the migration) reads as the default country: what a one-country install always meant. */
export const orDefault = (code: unknown): string => (typeof code === 'string' && code ? code : defaultCountry());
/** The country of a page (by id). */
export const pageCountry = (pageId: string | null | undefined): string => orDefault(pageId ? get('SELECT country FROM pages WHERE id=?', pageId)?.country : '');
/** A cart or chat row: its own stamp, else its page's. */
export const rowCountry = (row: Row): string => (row.country ? String(row.country) : pageCountry(row.page_id));

/** The country a person works in on the dashboard: theirs if it still exists, else the first. */
export function activeCountry(user: Row): string {
  const mine = typeof user.country === 'string' ? user.country : '';
  return mine && isCountry(mine) ? mine : defaultCountry();
}

/** The country an install from before countries sold in: where its orders went, else what it cached, else Syria. */
function guessLegacy(): string {
  const fromOrders = get(`SELECT country, COUNT(*) n FROM orders WHERE country IS NOT NULL AND country<>'' GROUP BY country ORDER BY n DESC LIMIT 1`)?.country as string | undefined;
  if (fromOrders && COUNTRY_RE.test(fromOrders)) return fromOrders;
  const seen = new Map<string, number>();
  for (const r of all(`SELECT json FROM oms_cache WHERE key LIKE 'p:%' LIMIT 500`)) {
    try { const c = (JSON.parse(r.json) as { country?: unknown }).country; if (typeof c === 'string' && COUNTRY_RE.test(c)) seen.set(c, (seen.get(c) ?? 0) + 1); } catch { /* skip */ }
  }
  const best = [...seen.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  return best ?? DEFAULT_COUNTRY;
}

export function migrateCountries(): void {
  if (!get('SELECT 1 x FROM countries LIMIT 1')) run('INSERT INTO countries(code,position,legacy,created_at) VALUES(?,1,1,?)', guessLegacy(), Date.now());
  const first = defaultCountry();
  run(`UPDATE pages SET country=? WHERE country=''`, first);
  run(`UPDATE leads SET country=COALESCE((SELECT p.country FROM pages p WHERE p.id=leads.page_id),?) WHERE country=''`, first);
  run(`UPDATE chat_sessions SET country=COALESCE(NULLIF((SELECT p.country FROM pages p WHERE p.id=chat_sessions.page_id),''),?) WHERE country=''`, first);
}
migrateCountries();

// The OMS tokens, one per store (stores.ts; a country's main store has the country's code as its id, so the token saved
// per country before stores is that main store's, under the same name). Each is the system token the owner minted on the OMS («الإعدادات ←
// توكنات الأنظمة», system «نظام صفحات الهبوط», scopes products.read + orders.create, and «البلد» for a key bound to one
// country) and pasted on «الربط بنظام الطلبات» here — stored encrypted (AES-256-GCM, secrets.ts) under its country.
// The deployment's OMS_API_KEY and the token saved before countries existed belong to the legacy country only (the
// first one, countries.ts): a stored token for it wins over the environment, as before. No token ever leaves the
// server, is logged or audited, and a country never borrows another country's token.
//
// A token that is replaced (or removed) is kept, encrypted, for RETIRE_MS as a «retired» key: chat threads it opened
// stay invisible to a new country-bound key, so their staff replies are still read with it (chat-inbox.ts), and an
// order or a thread first sent with it is retried with it (the OMS keeps idempotency per key). The OMS refusing it
// (401) drops it at once.
import { createHash } from 'node:crypto';
import { config } from './config.ts';
import { all, get, run } from './db.ts';
import { decrypt, encrypt } from './secrets.ts';
import { legacyCountry, orDefault } from './countries.ts';

export type OmsTokenSource = 'settings' | 'env' | 'none';
const LEGACY_NAME = 'oms_api_token';
const nameOf = (country: string) => `${LEGACY_NAME}:${country}`;
const RETIRED = 'oms_retired:';
/** Longer than a conversation is relayed (chat-inbox RECENT_MS, 48 h) and than an order's whole retry ladder. */
export const RETIRE_MS = 3 * 864e5;

/** A short fingerprint of a token: names it in the database (pins, cursors) without holding it. Never shown. */
export const fingerprint = (token: string): string => (token ? createHash('sha256').update(`zp-oms:${token}`).digest('hex').slice(0, 16) : '');

const open = (sealed: string | undefined): string => { if (!sealed) return ''; try { return decrypt(sealed); } catch { return ''; } };
/** The token saved for this country, or '' when none is saved or it can no longer be opened. */
const stored = (country: string): string => open(get('SELECT value FROM app_secrets WHERE name=?', nameOf(country))?.value);

/** The token every OMS call for this country uses, and where it came from. */
export function omsToken(country: string): { token: string; source: OmsTokenSource } {
  const cc = orDefault(country);
  const saved = stored(cc);
  if (saved) return { token: saved, source: 'settings' };
  return cc === legacyCountry() && config.omsKey ? { token: config.omsKey, source: 'env' } : { token: '', source: 'none' };
}

/**
 * What a screen may know: whether one is saved, where the token in use comes from, and — as the contract allows
 * («محفوظ ✓ · آخر 4 خانات») — the last four characters of the SAVED token, so the owner can tell which one it is.
 */
export function omsTokenView(country: string): { set: boolean; source: OmsTokenSource; envSet: boolean; last4?: string } {
  const cc = orDefault(country);
  const saved = stored(cc);
  const envHere = cc === legacyCountry() && !!config.omsKey;
  const source: OmsTokenSource = saved ? 'settings' : envHere ? 'env' : 'none';
  return { set: !!saved, source, envSet: envHere, ...(saved.length >= 12 ? { last4: saved.slice(-4) } : {}) };
}

/** The token in use is set aside as retired before another takes its place. */
function retire(country: string) {
  const { token } = omsToken(country);
  if (!token) return;
  run(`INSERT INTO app_secrets(name,value,updated_at) VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
    `${RETIRED}${country}:${fingerprint(token)}`, encrypt(token), Date.now());
}

export function saveOmsToken(country: string, token: string) {
  const cc = orDefault(country);
  if (omsToken(cc).token !== token) retire(cc);
  run(`INSERT INTO app_secrets(name,value,updated_at) VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`, nameOf(cc), encrypt(token), Date.now());
  // The same token is no longer «retired» once it is in use again.
  run('DELETE FROM app_secrets WHERE name=?', `${RETIRED}${cc}:${fingerprint(token)}`);
}
export function clearOmsToken(country: string) {
  const cc = orDefault(country);
  if (stored(cc)) retire(cc);
  run('DELETE FROM app_secrets WHERE name=?', nameOf(cc));
}

/** Retired keys still held, newest first. `country` narrows to one country. Expired ones are dropped here. */
export function retiredTokens(country?: string): { country: string; token: string; fp: string }[] {
  run('DELETE FROM app_secrets WHERE name LIKE ? AND updated_at<?', `${RETIRED}%`, Date.now() - RETIRE_MS);
  return all('SELECT name, value FROM app_secrets WHERE name LIKE ? ORDER BY updated_at DESC', `${RETIRED}${country ? `${country}:` : ''}%`)
    .map((r) => { const [, cc, fp] = String(r.name).split(':'); return { country: cc, fp, token: open(r.value) }; })
    .filter((r) => r.token);
}
/** The OMS refused a retired key (401): it is never tried again. */
export function dropRetired(token: string) { run('DELETE FROM app_secrets WHERE name LIKE ?', `${RETIRED}%:${fingerprint(token)}`); }

/**
 * The token for one OMS call of this country. `pin`: the fingerprint of the token an order or thread was first sent
 * with; while that key is still held (in use, or retired for this same country) the call goes with it.
 */
export function tokenFor(country: string, pin?: string | null): { token: string; fp: string; retired: boolean } {
  const cc = orDefault(country);
  const { token } = omsToken(cc);
  const fp = fingerprint(token);
  if (pin && pin !== fp) {
    const old = retiredTokens(cc).find((r) => r.fp === pin);
    if (old) return { token: old.token, fp: old.fp, retired: true };
  }
  return { token, fp, retired: false };
}

/** Start-up, once: the token saved before countries becomes the legacy country's. */
export function migrateOmsToken() {
  const old = get('SELECT value, updated_at FROM app_secrets WHERE name=?', LEGACY_NAME);
  if (!old) return;
  const cc = legacyCountry();
  if (!get('SELECT 1 x FROM app_secrets WHERE name=?', nameOf(cc))) run('INSERT INTO app_secrets(name,value,updated_at) VALUES(?,?,?)', nameOf(cc), old.value, old.updated_at);
  run('DELETE FROM app_secrets WHERE name=?', LEGACY_NAME);
}
migrateOmsToken();
// Threads and queued orders from before countries were sent with the legacy country's key: pinned to it (by fingerprint).
{
  const fp = fingerprint(omsToken(legacyCountry()).token);
  if (fp) {
    run('UPDATE chat_sessions SET oms_key=? WHERE oms_key IS NULL AND relay_upto>0', fp);
    run(`UPDATE orders SET oms_key=? WHERE oms_key IS NULL AND status IN ('queued','sending')`, fp);
  }
}

/** A token as pasted: one string, no spaces, of a sane length (the OMS mints `zk1_` + 43 characters). */
export const omsTokenProblem = (token: string): string =>
  !token ? 'الصق التوكن' : token.length < 16 || token.length > 400 ? 'طول التوكن مش مزبوط: انسخه كامل من نظام الطلبات' : /\s/.test(token) ? 'التوكن ما فيه مسافات: انسخه كامل بلا فراغات' : '';

/** Any text that might quote the token back never carries it further. */
export const scrubToken = (text: string, token: string): string => (token && token.length >= 4 ? text.split(token).join('••••') : text);

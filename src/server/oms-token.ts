// The OMS token, from one place: the system token the owner minted on the OMS («الإعدادات ← توكنات الأنظمة»,
// system «نظام صفحات الهبوط», scopes products.read + orders.create) and pasted into «الإعدادات» here wins —
// stored encrypted (AES-256-GCM, secrets.ts); otherwise OMS_API_KEY from the app's environment, which is the
// same kind of token (`Authorization: Bearer <token>`). It never leaves the server and is never logged.
import { config } from './config.ts';
import { get, run } from './db.ts';
import { decrypt, encrypt } from './secrets.ts';

export type OmsTokenSource = 'settings' | 'env' | 'none';
const NAME = 'oms_api_token';

/** The saved token, or '' when none is saved or it can no longer be opened (then the environment's key applies). */
function stored(): string {
  const row = get('SELECT value FROM app_secrets WHERE name=?', NAME);
  if (!row) return '';
  try { return decrypt(row.value); } catch { return ''; }
}

/** The token every OMS call uses, and where it came from. */
export function omsToken(): { token: string; source: OmsTokenSource } {
  const saved = stored();
  if (saved) return { token: saved, source: 'settings' };
  return config.omsKey ? { token: config.omsKey, source: 'env' } : { token: '', source: 'none' };
}

/**
 * What a screen may know: whether one is saved, where the token in use comes from, and — as the contract allows
 * («محفوظ ✓ · آخر 4 خانات») — the last four characters of the SAVED token, so the owner can tell which one it is.
 */
export function omsTokenView(): { set: boolean; source: OmsTokenSource; envSet: boolean; last4?: string } {
  const saved = stored();
  const source: OmsTokenSource = saved ? 'settings' : config.omsKey ? 'env' : 'none';
  return { set: !!saved, source, envSet: !!config.omsKey, ...(saved.length >= 12 ? { last4: saved.slice(-4) } : {}) };
}

export function saveOmsToken(token: string) {
  run(`INSERT INTO app_secrets(name,value,updated_at) VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`, NAME, encrypt(token), Date.now());
}
export function clearOmsToken() { run('DELETE FROM app_secrets WHERE name=?', NAME); }

/** A token as pasted: one string, no spaces, of a sane length (the OMS mints `zk1_` + 43 characters). */
export const omsTokenProblem = (token: string): string =>
  !token ? 'الصق التوكن' : token.length < 16 || token.length > 400 ? 'طول التوكن مش مزبوط: انسخه كامل من نظام الطلبات' : /\s/.test(token) ? 'التوكن ما فيه مسافات: انسخه كامل بلا فراغات' : '';

/** Any text that might quote the token back never carries it further. */
export const scrubToken = (text: string, token: string): string => (token && token.length >= 4 ? text.split(token).join('••••') : text);

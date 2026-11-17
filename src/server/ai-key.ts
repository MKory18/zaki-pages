// The model key, from one place: the key the owner saved in «الإعدادات» (encrypted at rest) wins;
// otherwise AI_API_KEY from the app's environment (Coolify). It never leaves the server, and is never logged.
import { config } from './config.ts';
import { get, run } from './db.ts';
import { decrypt, encrypt } from './secrets.ts';

export type AiKeySource = 'settings' | 'env' | 'none';
const NAME = 'ai_api_key';

/** The saved key, or '' when none is saved or it can no longer be opened (then the environment's key applies). */
function stored(): string {
  const row = get('SELECT value FROM app_secrets WHERE name=?', NAME);
  if (!row) return '';
  try { return decrypt(row.value); } catch { return ''; }
}

/** The key every model request uses, and where it came from. */
export function aiKey(): { key: string; source: AiKeySource } {
  const saved = stored();
  if (saved) return { key: saved, source: 'settings' };
  return config.aiKey ? { key: config.aiKey, source: 'env' } : { key: '', source: 'none' };
}
export const hasAiKey = (): boolean => !!aiKey().key;
export const envAiKeySet = (): boolean => !!config.aiKey;

export function saveAiKey(key: string) {
  run(`INSERT INTO app_secrets(name,value,updated_at) VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`, NAME, encrypt(key), Date.now());
}
export function clearAiKey() { run('DELETE FROM app_secrets WHERE name=?', NAME); }

/** A key as pasted: one token, no spaces, of a sane length. */
export const aiKeyProblem = (key: string): string =>
  !key ? 'الصق المفتاح' : key.length < 8 || key.length > 400 ? 'طول المفتاح مش مزبوط' : /\s/.test(key) ? 'المفتاح ما فيه مسافات: انسخه كامل بلا فراغات' : '';

/** An error that might echo the key back (some servers do) never carries it further. */
export const scrubKey = (text: string, key: string): string => (key && key.length >= 4 ? text.split(key).join('••••') : text);

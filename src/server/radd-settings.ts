// «مكالمة سارة» (رَدّ RADD): where the voice service is and the key it gave this app, from one place — the owner's
// «الإعدادات», encrypted at rest like the model key. The key never leaves the server and is never logged.
import { config } from './config.ts';
import { get, run } from './db.ts';
import { decrypt, encrypt } from './secrets.ts';

const NAME = 'radd';
export interface RaddSettings { url: string; key: string; enabled: boolean; voice: string; model: string }
const EMPTY: RaddSettings = { url: '', key: '', enabled: false, voice: '', model: '' };
/** RADD's live voice models (its LIVE_MODELS); empty = RADD's first, the fastest. */
export const RADD_MODELS = ['gemini-live-1', 'gemini-3.8-live', 'gpt-realtime-2.1', 'gpt-realtime-mini'];

export function raddSettings(): RaddSettings {
  const row = get('SELECT value FROM app_secrets WHERE name=?', NAME);
  if (!row) return { ...EMPTY };
  try {
    const v = JSON.parse(decrypt(row.value)) as Partial<RaddSettings>;
    return { url: typeof v.url === 'string' ? v.url : '', key: typeof v.key === 'string' ? v.key : '', enabled: !!v.enabled, voice: typeof v.voice === 'string' ? v.voice : '', model: typeof v.model === 'string' && RADD_MODELS.includes(v.model) ? v.model : '' };
  } catch { return { ...EMPTY }; }
}

export function saveRadd(s: RaddSettings) {
  run(`INSERT INTO app_secrets(name,value,updated_at) VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`, NAME, encrypt(JSON.stringify(s)), Date.now());
}
export function clearRadd() { run('DELETE FROM app_secrets WHERE name=?', NAME); }

/** Calls can be offered: switched on, with an address and a key. */
export function raddOn(): boolean {
  const s = raddSettings();
  return s.enabled && !!s.url && !!s.key;
}

/** What the settings screen may show: never the key, only its last 4 characters. */
export function raddView() {
  const s = raddSettings();
  return { url: s.url, enabled: s.enabled, voice: s.voice, model: s.model, models: RADD_MODELS, keySet: !!s.key, last4: s.key ? s.key.slice(-4) : '' };
}

/** RADD's address as typed: https (http only on this machine while developing), no path. */
export function raddUrlProblem(u: string): string {
  if (!u) return 'حط عنوان رَدّ';
  let p: URL;
  try { p = new URL(u); } catch { return 'العنوان مش مزبوط: لازم يبلّش بـ https://'; }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(p.hostname);
  if (p.protocol !== 'https:' && !(p.protocol === 'http:' && local && !config.production)) return 'العنوان لازم يبلّش بـ https://';
  if (p.username || p.password || p.search || p.hash) return 'حط العنوان بس، بلا شي بعده';
  return '';
}
export const normRaddUrl = (u: string) => u.trim().replace(/\/+$/, '');

/** The key RADD showed once: one token of its own shape. */
export const raddKeyProblem = (k: string): string =>
  !k ? 'الصق المفتاح' : /\s/.test(k) ? 'المفتاح ما فيه مسافات: انسخه كامل' : !/^radd_[\w-]{20,120}$/.test(k) ? 'هاد مش مفتاح رَدّ: بيبلّش بـ radd_ (من «ربط التطبيقات» بإعدادات رَدّ)' : '';

/** A voice name as RADD takes it (letters, digits, _ and -), or empty for RADD's own. */
export const raddVoiceProblem = (v: string): string => (!v || /^[A-Za-z][A-Za-z0-9_-]{1,39}$/.test(v) ? '' : 'اسم الصوت بالإنجليزي، متل Kore أو Puck');

/** The live-call address on RADD's side. */
export const raddLiveUrl = (base: string) => `${normRaddUrl(base).replace(/^http/, 'ws')}/api/live`;

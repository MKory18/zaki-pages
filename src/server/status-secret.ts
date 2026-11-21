// The secret the OMS signs its «صفحات ذكي» order-status events with (POST /webhooks/oms/order-status). Pages makes
// it, keeps it encrypted (app_secrets, AES-256-GCM), and shows it once, when made, so the owner pastes it into the OMS.
// It is never returned again, never logged and never audited.
import { randomBytes } from 'node:crypto';
import { get, run } from './db.ts';
import { decrypt, encrypt } from './secrets.ts';

const NAME = 'oms_status_secret';

export function statusSecret(): string {
  const row = get('SELECT value FROM app_secrets WHERE name=?', NAME);
  if (!row) return '';
  try { return decrypt(row.value); } catch { return ''; }
}

export const statusSecretSet = (): { set: boolean; updatedAt: number | null } => {
  const row = get('SELECT updated_at FROM app_secrets WHERE name=?', NAME);
  return { set: !!row && !!statusSecret(), updatedAt: row ? Number(row.updated_at) : null };
};

/** A new random secret (48 hex characters), replacing any old one; returned this once. */
export function newStatusSecret(): string {
  const s = `zps_${randomBytes(24).toString('hex')}`;
  run(`INSERT INTO app_secrets(name,value,updated_at) VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`, NAME, encrypt(s), Date.now());
  return s;
}

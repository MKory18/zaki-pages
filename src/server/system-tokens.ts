// System tokens: a long-lived read token the OWNER mints on «الإعدادات ← توكنات الأنظمة» for one consuming Zaki system
// (the OMS model in contracts/pages-mediabuyer.v1.json: named scope, expiry, shown once, pasted once into the other
// system). Two scopes: `command.read`, the door of «مركز القيادة» (contracts/command-snapshot.v1.json), and
// `catalog.read`, the products, prices and offers «رَدّ»'s call agent answers from (contracts/catalog.v1.json).
//
// Only the SHA-256 of a token is stored (plus its last 4 characters, to tell tokens apart on the screen). Nothing here is
// read from an environment variable, and no token is ever logged or audited. These tokens are a separate family from the
// OAuth ones (oauth.ts): they carry the `zpk_` prefix and can open only the scopes listed here, so an OAuth token can never
// read the command door and a system token can never read orders, analytics or carts.
import { randomBytes } from 'node:crypto';
import { all, audit, db, get, run, uid, type Row } from './db.ts';
import { sha256 } from './secrets.ts';

db.exec(`
CREATE TABLE IF NOT EXISTS system_tokens (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, name TEXT NOT NULL, scopes TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, last4 TEXT NOT NULL,
  created_by TEXT NOT NULL, created_by_email TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, last_used_at INTEGER, revoked_at INTEGER);
CREATE INDEX IF NOT EXISTS system_tokens_ws ON system_tokens(workspace_id, created_at DESC);
`);

/** What a system token may read, in the words the settings screen uses. */
export const SYSTEM_SCOPES = {
  'command.read': 'مركز القيادة: أرقام يومية مجمّعة لكل صفحة (زيارات، طلبات، سلات مهجورة). ولا مرة اسم الزبون أو رقمه أو عنوانه',
  'catalog.read': 'رَدّ (وكيل المكالمات): المنتجات والأسعار والعروض، المقاسات والألوان، المخزون، ومعلوماتك عن كل منتج. ولا مرة زبون، ولا عرض مخفي',
} as const;
export type SystemScope = keyof typeof SYSTEM_SCOPES;
const SCOPE_NAMES = Object.keys(SYSTEM_SCOPES) as SystemScope[];

export const SYSTEM_TOKEN_FORMAT = /^zpk_[A-Za-z0-9_-]{43}$/;
export const DEFAULT_TTL_DAYS = 90;
export const MAX_TTL_DAYS = 365;
export const MAX_LIVE_TOKENS = 20;

export type SystemCaller = { tokenId: string; workspaceId: string; scopes: SystemScope[] };

export const isSystemToken = (token: string): boolean => token.startsWith('zpk_');

/** The token behind `Authorization: Bearer zpk_…`, or null. It counts only while unexpired, unrevoked, and its minter is still an owner. */
export function verifySystemToken(token: string): SystemCaller | null {
  if (!SYSTEM_TOKEN_FORMAT.test(token)) return null;
  const now = Date.now();
  const r = get(`SELECT t.id, t.workspace_id, t.scopes, t.last_used_at FROM system_tokens t
    JOIN users u ON u.id=t.created_by AND u.workspace_id=t.workspace_id AND u.role='owner'
    WHERE t.token_hash=? AND t.revoked_at IS NULL AND t.expires_at>?`, sha256(token), now);
  if (!r) return null;
  // «آخر استعمال» for the settings screen, written at most once a minute.
  if (!r.last_used_at || now - r.last_used_at > 60_000) run('UPDATE system_tokens SET last_used_at=? WHERE id=?', now, r.id);
  return { tokenId: r.id, workspaceId: r.workspace_id, scopes: (r.scopes as string).split(' ').filter((s): s is SystemScope => (SCOPE_NAMES as string[]).includes(s)) };
}

export type SystemTokenView = { id: string; name: string; scopes: SystemScope[]; last4: string; createdAt: number; createdBy: string; expiresAt: number; lastUsedAt: number | null; status: 'active' | 'expired' | 'revoked' };

const view = (r: Row): SystemTokenView => ({
  id: r.id, name: r.name, scopes: (r.scopes as string).split(' ') as SystemScope[], last4: r.last4, createdAt: r.created_at, createdBy: r.created_by_email,
  expiresAt: r.expires_at, lastUsedAt: r.last_used_at ?? null, status: r.revoked_at ? 'revoked' : r.expires_at <= Date.now() ? 'expired' : 'active',
});

/** Every token of the workspace, newest first. Never a token, never its hash. */
export const listSystemTokens = (workspaceId: string): SystemTokenView[] =>
  all('SELECT id,name,scopes,last4,created_by_email,created_at,expires_at,last_used_at,revoked_at FROM system_tokens WHERE workspace_id=? ORDER BY created_at DESC', workspaceId).map(view);

export type MintInput = { name?: unknown; scopes?: unknown; days?: unknown };
export type Minted = { problem: string } | { token: string; id: string };

/** Mints a token. The plain token is returned HERE, once: only its hash is kept. */
export function mintSystemToken(user: Row, input: MintInput): Minted {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 60) return { problem: 'اكتب اسم النظام (لحد 60 حرف)' };
  const asked = input.scopes === undefined ? ['command.read'] : Array.isArray(input.scopes) ? input.scopes : [];
  const scopes = [...new Set(asked)].filter((s): s is SystemScope => typeof s === 'string' && (SCOPE_NAMES as string[]).includes(s));
  if (!scopes.length || scopes.length !== new Set(asked).size) return { problem: `الصلاحية لازم تكون وحدة من: ${SCOPE_NAMES.join(' ')}` };
  const days = input.days === undefined ? DEFAULT_TTL_DAYS : Number(input.days);
  if (!Number.isInteger(days) || days < 1 || days > MAX_TTL_DAYS) return { problem: `مدة التوكن من 1 لـ ${MAX_TTL_DAYS} يوم` };
  const live = Number(get('SELECT COUNT(*) n FROM system_tokens WHERE workspace_id=? AND revoked_at IS NULL AND expires_at>?', user.workspace_id, Date.now())!.n);
  if (live >= MAX_LIVE_TOKENS) return { problem: `وصلت لحد ${MAX_LIVE_TOKENS} توكن شغّال. الغِ واحد ما عاد بتستعمله.` };
  const token = `zpk_${randomBytes(32).toString('base64url')}`;
  const id = uid(), now = Date.now();
  run('INSERT INTO system_tokens(id,workspace_id,name,scopes,token_hash,last4,created_by,created_by_email,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
    id, user.workspace_id, name, scopes.join(' '), sha256(token), token.slice(-4), user.id, user.email, now, now + days * 864e5);
  audit(user.workspace_id, user.email, 'system_token.create', id, { name, scopes, days });
  return { token, id };
}

/** «إلغاء»: the very next call with this token is refused (401). */
export function revokeSystemToken(workspaceId: string, id: string, actor: string): boolean {
  const t = get('SELECT name FROM system_tokens WHERE id=? AND workspace_id=?', id, workspaceId);
  if (!t) return false;
  const changed = run('UPDATE system_tokens SET revoked_at=? WHERE id=? AND workspace_id=? AND revoked_at IS NULL', Date.now(), id, workspaceId).changes > 0;
  if (changed) audit(workspaceId, actor, 'system_token.revoke', id, { name: t.name });
  return true;
}

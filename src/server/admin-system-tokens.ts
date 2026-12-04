// «توكنات الأنظمة» on the settings screen (owner only): mint a read token for another Zaki system, see which ones live, cancel one.
// The plain token is in the answer to the mint call and nowhere else, ever; the list carries only the last 4 characters.
import type { Context, Next } from 'hono';
import { adminApp } from './admin.ts';
import { listSystemTokens, mintSystemToken, revokeSystemToken, DEFAULT_TTL_DAYS, MAX_TTL_DAYS, SYSTEM_SCOPES } from './system-tokens.ts';

const ownerOnly = async (c: Context<any>, next: Next) => (c.get('user').role === 'owner' ? next() : c.json({ error: 'بس صاحب الحساب بيقدر يدير توكنات الأنظمة' }, 403));
adminApp.use('/system-tokens', ownerOnly);
adminApp.use('/system-tokens/*', ownerOnly);

const ws = (c: Context<any>): string => c.get('user').workspace_id;
const noStore = (c: Context<any>) => c.header('Cache-Control', 'no-store');

adminApp.get('/system-tokens', (c) => {
  noStore(c);
  return c.json({ tokens: listSystemTokens(ws(c)), scopes: Object.entries(SYSTEM_SCOPES).map(([id, label]) => ({ id, label })), defaultDays: DEFAULT_TTL_DAYS, maxDays: MAX_TTL_DAYS });
});

adminApp.post('/system-tokens', async (c) => {
  noStore(c);
  const b = await c.req.json().catch(() => ({})) as { name?: unknown; scopes?: unknown; days?: unknown };
  const r = mintSystemToken(c.get('user'), b);
  if ('problem' in r) return c.json({ error: r.problem }, 400);
  return c.json({ id: r.id, token: r.token, tokens: listSystemTokens(ws(c)) });
});

adminApp.post('/system-tokens/:id/revoke', (c) => {
  noStore(c);
  if (!revokeSystemToken(ws(c), c.req.param('id'), c.get('user').email)) return c.json({ error: 'التوكن مش موجود' }, 404);
  return c.json({ tokens: listSystemTokens(ws(c)) });
});

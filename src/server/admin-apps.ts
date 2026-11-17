// «التطبيقات المربوطة» (owner only): register an app that reads /api/v1, see who is connected, cut a connection.
import type { Context, Next } from 'hono';
import { adminApp } from './admin.ts';
import { all, audit, get, run } from './db.ts';
import { issuer, newClientId, redirectUriProblem, revokeConnection, SCOPES } from './oauth.ts';

const ownerOnly = async (c: Context<any>, next: Next) => (c.get('user').role === 'owner' ? next() : c.json({ error: 'بس صاحب الحساب بيقدر يدير التطبيقات المربوطة' }, 403));
const ws = (c: Context<any>): string => c.get('user').workspace_id;

adminApp.use('/apps', ownerOnly);
adminApp.use('/apps/*', ownerOnly);

function view(workspaceId: string) {
  const clients = all('SELECT * FROM oauth_clients WHERE workspace_id=? AND deleted_at IS NULL ORDER BY created_at DESC', workspaceId);
  return clients.map((cl) => {
    const grants = all('SELECT scopes, created_at, last_used_at FROM oauth_grants WHERE workspace_id=? AND client_id=? AND revoked_at IS NULL', workspaceId, cl.id);
    const scopes = [...new Set(grants.flatMap((g) => (g.scopes as string).split(' ')))];
    return {
      id: cl.id, name: cl.name, redirectUris: JSON.parse(cl.redirect_uris) as string[], createdAt: cl.created_at, createdBy: cl.created_by,
      connected: grants.length > 0, scopes,
      connectedAt: grants.length ? Math.max(...grants.map((g) => g.created_at as number)) : null,
      lastUsedAt: grants.reduce<number | null>((m, g) => (g.last_used_at && (!m || g.last_used_at > m) ? g.last_used_at : m), null),
    };
  });
}

adminApp.get('/apps', (c) => c.json({
  apps: view(ws(c)),
  scopes: Object.entries(SCOPES).map(([id, label]) => ({ id, label })),
  discovery: `${issuer()}/.well-known/oauth-authorization-server`,
  authorize: `${issuer()}/oauth/authorize`,
}));

adminApp.post('/apps', async (c) => {
  const b = await c.req.json().catch(() => ({})) as { name?: unknown; redirectUris?: unknown };
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name || name.length > 60) return c.json({ error: 'اكتب اسم التطبيق (لحد 60 حرف)' }, 400);
  const uris = Array.isArray(b.redirectUris) ? [...new Set(b.redirectUris.filter((u): u is string => typeof u === 'string').map((u) => u.trim()).filter(Boolean))] : [];
  if (!uris.length) return c.json({ error: 'حط رابط رجوع واحد على الأقل' }, 400);
  if (uris.length > 5) return c.json({ error: 'لحد 5 روابط رجوع' }, 400);
  for (const u of uris) { const p = redirectUriProblem(u); if (p) return c.json({ error: p }, 400); }
  if ((get('SELECT COUNT(*) n FROM oauth_clients WHERE workspace_id=? AND deleted_at IS NULL', ws(c))!.n as number) >= 20) return c.json({ error: 'وصلت لحد 20 تطبيق. احذف واحد ما عاد بتستعمله.' }, 400);
  const u = c.get('user'), id = newClientId();
  run('INSERT INTO oauth_clients(id,workspace_id,name,redirect_uris,created_by,created_at) VALUES(?,?,?,?,?,?)', id, u.workspace_id, name, JSON.stringify(uris), u.email, Date.now());
  audit(u.workspace_id, u.email, 'oauth.client.create', id, { name, redirectUris: uris });
  return c.json({ id, apps: view(u.workspace_id) });
});

const clientIn = (c: Context<any>) => get('SELECT * FROM oauth_clients WHERE id=? AND workspace_id=? AND deleted_at IS NULL', c.req.param('id'), ws(c));

/** «إلغاء الربط»: every token of this app stops working on its very next call. The app stays registered. */
adminApp.post('/apps/:id/revoke', (c) => {
  const cl = clientIn(c);
  if (!cl) return c.json({ error: 'التطبيق مش موجود' }, 404);
  const n = revokeConnection(cl.workspace_id, cl.id, c.get('user').email);
  return c.json({ revoked: n, apps: view(cl.workspace_id) });
});

adminApp.delete('/apps/:id', (c) => {
  const cl = clientIn(c);
  if (!cl) return c.json({ error: 'التطبيق مش موجود' }, 404);
  const u = c.get('user');
  revokeConnection(cl.workspace_id, cl.id, u.email);
  run('UPDATE oauth_clients SET deleted_at=? WHERE id=?', Date.now(), cl.id);
  audit(u.workspace_id, u.email, 'oauth.client.delete', cl.id, { name: cl.name });
  return c.json({ apps: view(cl.workspace_id) });
});

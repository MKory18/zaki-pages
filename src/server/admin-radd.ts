// «مكالمة سارة (رَدّ)» on the settings screen (owner only): RADD's address, the key made in RADD's «ربط التطبيقات»
// (write-only: the API shows only its last 4 characters), on/off, the voice and the model. A test that reaches RADD
// with the key and opens no voice session (nothing is spent).
import type { Context, Next } from 'hono';
import { WebSocket } from 'ws';
import { adminApp } from './admin.ts';
import { purgePage } from './services.ts';
import { audit, rateLimit } from './db.ts';
import { clearRadd, normRaddUrl, RADD_MODELS, raddKeyProblem, raddLiveUrl, raddSettings, raddUrlProblem, raddView, raddVoiceProblem, saveRadd } from './radd-settings.ts';

const ownerOnly = async (c: Context<any>, next: Next) => (c.get('user').role === 'owner' ? next() : c.json({ error: 'بس صاحب الحساب بيقدر يغيّر إعدادات المكالمة' }, 403));
adminApp.use('/settings/radd', ownerOnly);
adminApp.use('/settings/radd/*', ownerOnly);
const noStore = (c: Context<any>) => c.header('Cache-Control', 'no-store');

adminApp.get('/settings/radd', (c) => { noStore(c); return c.json(raddView()); });

adminApp.put('/settings/radd', async (c) => {
  const u = c.get('user');
  const b = await c.req.json().catch(() => ({})) as { url?: unknown; key?: unknown; enabled?: unknown; voice?: unknown; model?: unknown };
  const now = raddSettings();
  const url = typeof b.url === 'string' ? normRaddUrl(b.url) : now.url;
  const typed = typeof b.key === 'string' ? b.key.trim() : '';
  const key = typed || now.key;
  const voice = typeof b.voice === 'string' ? b.voice.trim() : now.voice;
  const model = typeof b.model === 'string' ? b.model.trim() : now.model;
  const enabled = typeof b.enabled === 'boolean' ? b.enabled : now.enabled;
  const problem = raddUrlProblem(url) || (typed ? raddKeyProblem(typed) : key ? '' : raddKeyProblem('')) || raddVoiceProblem(voice) || (model && !RADD_MODELS.includes(model) ? 'اختار موديل من القائمة' : '');
  if (problem) return c.json({ error: problem }, 400);
  saveRadd({ url, key, enabled, voice, model });
  purgePage(); // the pages' call button follows the switch
  audit(u.workspace_id, u.email, 'settings.radd', undefined, { enabled, url, keyChanged: !!typed });
  noStore(c);
  return c.json(raddView());
});

adminApp.delete('/settings/radd', (c) => {
  const u = c.get('user');
  clearRadd();
  purgePage();
  audit(u.workspace_id, u.email, 'settings.radd', undefined, { cleared: true });
  return c.json(raddView());
});

/** Opens RADD's live door with the key and hangs up before any voice session: 101 = the key works. */
export function pingRadd(url: string, key: string): Promise<{ ok: boolean; error?: string }> {
  return new Promise((done) => {
    let settled = false;
    const end = (r: { ok: boolean; error?: string }) => { if (!settled) { settled = true; done(r); } };
    let ws: WebSocket;
    try { ws = new WebSocket(raddLiveUrl(url), { headers: { Authorization: `Bearer ${key}` }, handshakeTimeout: 8000 }); }
    catch { end({ ok: false, error: 'العنوان مش مزبوط' }); return; }
    ws.on('open', () => { end({ ok: true }); ws.close(1000); });
    ws.on('unexpected-response', (_req, res) => {
      end({ ok: false, error: res.statusCode === 403 || res.statusCode === 401 || res.statusCode === 302 ? 'رَدّ رفض المفتاح: ولّد مفتاح جديد من «ربط التطبيقات» بإعدادات رَدّ والصقه هون' : `رَدّ ردّ بـ ${res.statusCode}: تأكد إنو العنوان هو عنوان رَدّ` });
      res.resume(); ws.terminate();
    });
    ws.on('error', () => end({ ok: false, error: 'ما قدرت أوصل لرَدّ على هالعنوان' }));
  });
}

/** «اختبر»: the address and key just typed (not saved yet), or the saved ones. */
adminApp.post('/settings/radd/test', async (c) => {
  if (!rateLimit(`radd_test:${c.get('user').workspace_id}`, 20, 600_000).ok) return c.json({ ok: false, error: 'تجارب كتير ورا بعض، استنى شوي' }, 429);
  const b = await c.req.json().catch(() => ({})) as { url?: unknown; key?: unknown };
  const now = raddSettings();
  const url = typeof b.url === 'string' && b.url.trim() ? normRaddUrl(b.url) : now.url;
  const typed = typeof b.key === 'string' ? b.key.trim() : '';
  const problem = raddUrlProblem(url) || (typed ? raddKeyProblem(typed) : '');
  if (problem) return c.json({ ok: false, error: problem });
  const key = typed || now.key;
  if (!key) return c.json({ ok: false, error: 'ما في مفتاح لنجرّبه' });
  return c.json(await pingRadd(url, key));
});

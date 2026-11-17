// «البكسل»: is the server side reaching Meta? The delivery log, the warnings, a test event, and the daily
// browser-vs-server table. Read-only except the test event; never returns a token or any customer data.
import { adminApp } from './admin.ts';
import { all, audit, get, type Row } from './db.ts';
import { dailyCounts, lastSends, pixelHealth, sendTestPurchase } from './capi.ts';

const pixelOf = (ws: string, id: string) => get('SELECT * FROM pixels WHERE id=? AND workspace_id=?', id, ws);

/** Every pixel's warnings, last sends and 14 days of counts, in one call for the screen. */
adminApp.get('/pixels/health', (c) => {
  const ws = (c.get('user') as Row).workspace_id;
  const days = Number(c.req.query('days') ?? 14) || 14;
  return c.json({
    pixels: all('SELECT * FROM pixels WHERE workspace_id=? ORDER BY created_at', ws).map((p) => ({
      id: p.id, pixelId: p.pixel_id, platform: p.platform, name: p.name,
      warnings: pixelHealth(p), lastSends: lastSends(p.id, 10), daily: dailyCounts(p, days),
    })),
  });
});

adminApp.get('/pixels/:id/log', (c) => {
  const p = pixelOf((c.get('user') as Row).workspace_id, c.req.param('id'));
  if (!p) return c.json({ error: 'البكسل غير موجود' }, 404);
  return c.json({ sends: lastSends(p.id, Number(c.req.query('limit') ?? 50) || 50) });
});

adminApp.get('/pixels/:id/daily', (c) => {
  const p = pixelOf((c.get('user') as Row).workspace_id, c.req.param('id'));
  if (!p) return c.json({ error: 'البكسل غير موجود' }, 404);
  return c.json({ days: dailyCounts(p, Number(c.req.query('days') ?? 14) || 14) });
});

/** One Purchase with Meta's test_event_code (the one typed here, else the saved one): Meta's answer comes straight back. */
adminApp.post('/pixels/:id/test-event', async (c) => {
  const u = c.get('user') as Row;
  if (u.role === 'viewer') return c.json({ error: 'ليس لديك صلاحية لهذا الإجراء' }, 403);
  const p = pixelOf(u.workspace_id, c.req.param('id'));
  if (!p) return c.json({ error: 'البكسل غير موجود' }, 404);
  if (p.platform !== 'META') return c.json({ error: 'الحدث التجريبي متاح لبكسل ميتا فقط' }, 400);
  if (!p.capi_token) return c.json({ error: 'احفظ رمز الوصول أولًا، بعدين جرّب' }, 400);
  const b = await c.req.json().catch(() => ({})) as { code?: unknown };
  const code = (typeof b.code === 'string' && b.code.trim() ? b.code.trim() : p.capi_test_code ?? '').slice(0, 40);
  if (!/^[A-Za-z0-9_-]{3,40}$/.test(code)) return c.json({ error: 'اكتب رمز الاختبار من شاشة «اختبار الأحداث» بمدير الأحداث (مثل TEST12345)' }, 400);
  const r = await sendTestPurchase(p, code);
  audit(u.workspace_id, u.email, 'pixel.test_event', p.id, { ok: r.ok, status: r.httpStatus });
  return c.json({
    ok: r.ok, eventId: r.eventId, httpStatus: r.httpStatus, eventsReceived: r.eventsReceived, fbtraceId: r.fbtraceId,
    errorCode: r.errorCode, errorSubcode: r.errorSubcode, errorMessage: r.errorMessage, warnings: pixelHealth(p),
  });
});

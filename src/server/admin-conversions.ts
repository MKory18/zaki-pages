// «التحويلات المخصّصة» on «البكسل»: the Meta server token (checked with Meta before it is kept, write-only), the
// Dataset, the test code, the conversions themselves, and the OMS order-status hook's secret. No route here ever
// returns a token or a secret except the one moment a secret is made; none writes one to the audit log.
import { adminApp, hereStore, need, pixelView } from './admin.ts';
import { all, audit, get, run, uid, type Row } from './db.ts';
import { config } from './config.ts';
import { decrypt, encrypt } from './secrets.ts';
import { verifyMetaToken } from './capi.ts';
import { conversionStats } from './custom-conversions.ts';
import { eventNameProblem, MOMENTS, type Moment } from '../shared/pixel-scope.ts';
import { newStatusSecret, statusSecretSet } from './status-secret.ts';
import { purgePage } from './services.ts';

const pixelOf = (ws: string, id: string) => get('SELECT * FROM pixels WHERE id=? AND workspace_id=?', id, ws);

/** Token / Dataset / test code / disconnect, for one Meta pixel. A token Meta refuses: an Arabic error, nothing saved. */
adminApp.put('/pixels/:id/capi', need('editor'), async (c) => {
  const u = c.get('user') as Row;
  const p = pixelOf(u.workspace_id, c.req.param('id'));
  if (!p) return c.json({ error: 'البكسل غير موجود' }, 404);
  if (p.platform !== 'META') return c.json({ error: 'واجهة التحويلات هنا لبكسل ميتا فقط' }, 400);
  const b = await c.req.json().catch(() => ({})) as { token?: unknown; datasetId?: unknown; testCode?: unknown; remove?: unknown };
  if (b.remove === true) {
    run('UPDATE pixels SET capi_token=NULL WHERE id=?', p.id);
    audit(u.workspace_id, u.email, 'pixel.capi_disconnect', p.id);
    return c.json(pixelView(get('SELECT * FROM pixels WHERE id=?', p.id)!));
  }
  // Every space dropped (a pasted id often carries one inside); empty = the pixel's own id.
  const dataset = b.datasetId === undefined ? undefined : String(b.datasetId ?? '').replace(/\s+/g, '');
  if (dataset !== undefined && dataset !== '' && !/^\d{6,32}$/.test(dataset)) return c.json({ error: 'رقم الـ Dataset أرقام فقط' }, 400);
  const testCode = b.testCode === undefined ? undefined : String(b.testCode ?? '').trim();
  if (testCode && !/^[A-Za-z0-9_-]{3,40}$/.test(testCode)) return c.json({ error: 'رمز الاختبار من شاشة «اختبار الأحداث» بمدير الأحداث (مثل TEST12345)' }, 400);
  const token = typeof b.token === 'string' ? b.token.trim() : '';
  if (b.token !== undefined && (token.length < 20 || token.length > 600 || /\s/.test(token))) return c.json({ error: 'الرمز ناقص: انسخه كامل من مدير الأحداث' }, 400);
  let metaName = '';
  let diagnostic: Awaited<ReturnType<typeof verifyMetaToken>>['diagnostic'] = null;
  const target = (dataset ?? p.capi_dataset) || p.pixel_id;
  if (token) {
    const v = await verifyMetaToken(target, token);
    // The diagnostic (app, type, permissions, expiry — never the token) goes back with a refusal too: it is what
    // tells the owner why.
    if (!v.ok) return c.json({ error: v.error, diagnostic: v.diagnostic }, 400);
    metaName = v.name;
    diagnostic = v.diagnostic;
  } else if (dataset && p.capi_token) {
    // A new Dataset with the saved token: Meta must accept that pairing too, or nothing changes.
    const v = await verifyMetaToken(dataset, decrypt(p.capi_token));
    if (!v.ok) return c.json({ error: v.error, diagnostic: v.diagnostic }, 400);
    diagnostic = v.diagnostic;
  }
  if (token) run('UPDATE pixels SET capi_token=? WHERE id=?', encrypt(token), p.id);
  if (dataset !== undefined) run('UPDATE pixels SET capi_dataset=? WHERE id=?', dataset || null, p.id);
  if (testCode !== undefined) run('UPDATE pixels SET capi_test_code=? WHERE id=?', testCode || null, p.id);
  audit(u.workspace_id, u.email, 'pixel.capi', p.id, Object.keys(b)); // keys only: the token never enters the log
  purgePage();
  return c.json({ ...pixelView(get('SELECT * FROM pixels WHERE id=?', p.id)!), ...(metaName ? { metaName } : {}), ...(diagnostic ? { diagnostic } : {}) });
});

// ── the conversions ──
const conversionView = (r: Row) => ({
  id: r.id, name: r.name, eventName: r.event_name, moment: r.moment, enabled: !!r.enabled,
  pixel: { id: r.pixel_row, name: r.pname, pixelId: r.pixel_id, connected: !!r.capi_token },
  // A pixel from before stores fires on every store, and so does its conversion, until the pixel is given to one store.
  shared: !r.pstore,
  stats: conversionStats(r.id),
});

// Each store has its own conversions: those of its own pixels (and of a pixel from before stores, said to be shared).
adminApp.get('/conversions', (c) => {
  const ws = (c.get('user') as Row).workspace_id, sid = hereStore(c);
  return c.json({
    conversions: all(`SELECT c.*, p.name pname, p.pixel_id, p.capi_token, p.store_id pstore FROM custom_conversions c JOIN pixels p ON p.id=c.pixel_row
      WHERE c.workspace_id=? AND (p.store_id IS NULL OR p.store_id=?) ORDER BY c.created_at`, ws, sid).map(conversionView),
    options: { moments: MOMENTS },
  });
});

adminApp.post('/conversions', need('editor'), async (c) => {
  const u = c.get('user') as Row;
  const b = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const p = pixelOf(u.workspace_id, String(b.pixelId ?? ''));
  // Only a pixel this store may use: its own, or one from before stores.
  if (!p || p.platform !== 'META' || (p.store_id && p.store_id !== hereStore(c))) return c.json({ error: 'اختر بكسل ميتا' }, 400);
  const moment = String(b.moment ?? '') as Moment;
  if (!MOMENTS.some((m) => m.value === moment)) return c.json({ error: 'اختر متى يُحتسب التحويل' }, 400);
  const name = String(b.name ?? '').trim().slice(0, 60);
  if (name.length < 2) return c.json({ error: 'اكتب اسماً للتحويل' }, 400);
  const eventName = String(b.eventName ?? '').trim();
  const bad = eventNameProblem(eventName);
  if (bad) return c.json({ error: bad }, 400);
  if (get('SELECT 1 x FROM custom_conversions WHERE pixel_row=? AND moment=?', p.id, moment)) return c.json({ error: 'لهذا البكسل تحويل على هذه اللحظة بالفعل' }, 409);
  const id = uid();
  run('INSERT INTO custom_conversions(id,workspace_id,pixel_row,name,event_name,moment,created_at) VALUES(?,?,?,?,?,?,?)', id, u.workspace_id, p.id, name, eventName, moment, Date.now());
  audit(u.workspace_id, u.email, 'conversion.create', id, { moment, eventName });
  return c.json({ id, ...(p.capi_token ? { note: 'أُضيف التحويل. أوّل طلب يصل تلك اللحظة يُرسَل باسمه.' } : { warning: 'أُضيف التحويل، لكنه لن يُرسَل قبل أن تربط رمز واجهة التحويلات أعلاه.' }) });
});

adminApp.patch('/conversions/:id', need('editor'), async (c) => {
  const u = c.get('user') as Row;
  const r = get('SELECT * FROM custom_conversions WHERE id=? AND workspace_id=?', c.req.param('id'), u.workspace_id);
  if (!r) return c.json({ error: 'غير موجود' }, 404);
  const b = await c.req.json().catch(() => ({})) as { enabled?: unknown };
  if (typeof b.enabled === 'boolean') run('UPDATE custom_conversions SET enabled=? WHERE id=?', b.enabled ? 1 : 0, r.id);
  audit(u.workspace_id, u.email, 'conversion.update', r.id, Object.keys(b));
  return c.json({ ok: true });
});

adminApp.delete('/conversions/:id', need('editor'), (c) => {
  const u = c.get('user') as Row;
  const r = get('SELECT * FROM custom_conversions WHERE id=? AND workspace_id=?', c.req.param('id'), u.workspace_id);
  if (!r) return c.json({ error: 'غير موجود' }, 404);
  const n = Number(get(`SELECT COUNT(*) n FROM cc_sends WHERE conversion_id=?`, r.id)!.n);
  run('DELETE FROM cc_sends WHERE conversion_id=?', r.id);
  run('DELETE FROM custom_conversions WHERE id=?', r.id);
  audit(u.workspace_id, u.email, 'conversion.delete', r.id);
  return c.json({ ok: true, ...(n ? { message: `حُذف التحويل وسجلّ ${n} إرسالاً معه.` } : {}) });
});

// ── the OMS «صفحات ذكي» order-status hook ──
const hookUrl = () => `${config.publicBase}/webhooks/oms/order-status`;
adminApp.get('/settings/status-hook', need('owner'), (c) => c.json({ url: hookUrl(), ...statusSecretSet() }));
/** A new secret, shown this once; the old one stops working at once. */
adminApp.post('/settings/status-hook', need('owner'), (c) => {
  const u = c.get('user') as Row;
  const secret = newStatusSecret();
  audit(u.workspace_id, u.email, 'status_hook.secret'); // that it changed, never the value
  return c.json({ url: hookUrl(), secret, ...statusSecretSet() });
});

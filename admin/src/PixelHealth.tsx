// «البكسل»: does the server side reach Meta? Warnings, a test event, the last sends and 14 days of counts.
import { useState } from 'react';
import { api, fmt } from './api.ts';

export interface Warning { level: 'error' | 'warn' | 'info'; code: string; text: string }
export interface Send { id: number; eventName: string; eventId: string; orderNumber: string | null; sentAt: number; httpStatus: number; eventsReceived: number | null; fbtraceId: string | null; errorCode: number | null; errorMessage: string | null; ok: boolean; test: boolean }
export interface Day { day: string; orders: number; browser: number; browserBlocked: number; serverAccepted: number; serverFailed: number }
export interface Health { id: string; warnings: Warning[]; lastSends: Send[]; daily: Day[] }

export function PixelWarnings({ warnings }: { warnings: Warning[] }) {
  if (!warnings.length) return null;
  return <>{warnings.map((w) => w.level === 'info'
    ? <p key={w.code} className="note">{w.text}</p>
    : <div key={w.code} className={`banner ${w.level === 'error' ? 'err' : 'warn'}`} role="alert"><span>{w.text}</span></div>)}</>;
}

/** Sends one Purchase with Meta's test code and shows Meta's own answer. */
export function TestEvent({ pixelId, savedCode, onDone }: { pixelId: string; savedCode: string; onDone: () => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<any>(null);
  const [err, setErr] = useState('');
  const send = async () => {
    setBusy(true); setErr(''); setRes(null);
    try { setRes(await api(`/pixels/${pixelId}/test-event`, 'POST', { code: code.trim() || undefined })); onDone(); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return <div className="field">
    <label>حدث تجريبي</label>
    <div className="row"><input dir="ltr" value={code} onChange={(e) => setCode(e.target.value)} placeholder={savedCode || 'TEST12345'} aria-label="رمز الاختبار من ميتا" />
      <button type="button" className="btn ghost" disabled={busy} onClick={send}>{busy ? 'جارٍ الإرسال…' : 'ابعت حدث تجريبي'}</button></div>
    <p className="hint">حدث شراء واحد بقيمة 1 دولار ورقم طلب TEST، بدون أي بيانات زبون. افتح «اختبار الأحداث» بمدير الأحداث وانسخ الرمز من هناك.</p>
    {err && <p className="err-text">{err}</p>}
    {res && (res.ok
      ? <p className="note">ميتا استلمت الحدث (events_received: {res.eventsReceived}). رقم التتبع <span dir="ltr" className="mono">{res.fbtraceId}</span> — لازم يطلع بشاشة «اختبار الأحداث» خلال دقيقة.</p>
      : <div className="banner err" role="alert"><span>ميتا ما قبلت الحدث (HTTP {res.httpStatus}{res.errorCode != null ? `، رمز ${res.errorCode}` : ''}): <span dir="ltr">{res.errorMessage}</span>{res.fbtraceId ? <> · <span dir="ltr" className="mono">{res.fbtraceId}</span></> : null}</span></div>)}
  </div>;
}

const time = (t: number) => new Date(t).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

export function SendLog({ sends }: { sends: Send[] }) {
  if (!sends.length) return <p className="hint">ما في إرسال من الخادم لهذا البكسل بعد.</p>;
  return <table className="tbl"><thead><tr><th>الوقت</th><th>الحدث</th><th>الطلب</th><th>النتيجة</th><th>رقم التتبع</th></tr></thead><tbody>
    {sends.map((s) => <tr key={s.id}>
      <td dir="ltr">{time(s.sentAt)}</td>
      <td>{s.eventName}{s.test && <span className="pill"> تجريبي</span>}</td>
      <td dir="ltr" className="mono">{s.orderNumber ?? '—'}</td>
      <td>{s.ok ? <span className="pill published">وصل ({fmt(s.eventsReceived ?? 0)})</span> : <span title={s.errorMessage ?? ''} className="pill paused">فشل {s.httpStatus || 'شبكة'}{s.errorCode != null ? ` #${s.errorCode}` : ''}</span>}</td>
      <td dir="ltr" className="mono">{s.fbtraceId ?? ''}</td>
    </tr>)}
  </tbody></table>;
}

/** Orders, browser fires and accepted server sends, per day: where a gap is, and on which side. */
export function DailyTable({ days }: { days: Day[] }) {
  const shown = [...days].reverse();
  return <>
    <table className="tbl"><thead><tr><th>اليوم</th><th>طلبات</th><th>المتصفح</th><th>انحجب بالمتصفح</th><th>الخادم: وصل لميتا</th><th>الخادم: ما وصل</th></tr></thead><tbody>
      {shown.map((d) => <tr key={d.day}>
        <td dir="ltr">{d.day.slice(8, 10)}/{d.day.slice(5, 7)}</td><td>{fmt(d.orders)}</td><td>{fmt(d.browser)}</td><td>{fmt(d.browserBlocked)}</td>
        <td>{fmt(d.serverAccepted)}</td><td>{d.serverFailed ? <b className="err-text">{fmt(d.serverFailed)}</b> : '0'}</td>
      </tr>)}
    </tbody></table>
    <p className="hint">الأيام بتوقيت UTC. ميتا بتدمج حدث المتصفح وحدث الخادم لنفس الطلب (نفس رقم الحدث) وبتعدّه مرة وحدة، فالمفروض «الخادم: وصل لميتا» يساوي «طلبات». مدير الإعلانات بيعرض بس الشراء اللي بينسب لإعلان ضمن نافذة الإسناد، فرقمه ممكن يكون أقل.</p>
  </>;
}

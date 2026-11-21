// Is a pixel's server side (Conversions API) healthy? Pure: the server feeds it the pixel and its last sends,
// the «البكسل» screen and the dashboard home show what comes out. Every text says what to do, in Arabic.

/** How many sends in a row must fail before the pixel is flagged (one invalid-token answer is enough on its own). */
export const FAILS_IN_A_ROW = 3;

export interface HealthPixel { platform: string; enabled: boolean; hasToken: boolean; testCode: string }
/** One logged send, newest first. `ok` = the platform accepted it (for Meta: HTTP 200 and events_received ≥ 1). */
export interface HealthSend { ok: boolean; httpStatus: number; errorCode: number | null; errorSubcode?: number | null; test: boolean }
export interface Warning { level: 'error' | 'warn' | 'info'; code: string; text: string }

const TOKEN_CODES = new Set([190, 102, 463, 467]);
const PERMISSION_CODES = new Set([10, 200, 294, 299]);

/** The reason in a few words, for the one-line status under a pixel. */
export const SHORT_REASON: Record<string, string> = {
  token_invalid: 'الرمز منتهي أو ملغى', permission: 'الرمز بلا صلاحية على البكسل', rejected: 'ميتا رفضت بيانات الحدث',
  rate_limited: 'ميتا تحدّ الطلبات مؤقتًا', network: 'تعذّر الوصول لميتا', failed: 'المنصة لم تقبل الحدث',
};

/** What a failed send means and what to do about it. */
export function failureText(s: Pick<HealthSend, 'httpStatus' | 'errorCode'>): { code: string; text: string } {
  if ((s.errorCode != null && TOKEN_CODES.has(s.errorCode)) || s.httpStatus === 401) {
    return { code: 'token_invalid', text: 'ميتا رفضت رمز الوصول (منتهي أو ملغى). من مدير الأحداث ← البكسل ← الإعدادات ← Conversions API اعمل رمز جديد، والصقه هون بخانة «رمز الوصول» واضغط حفظ، وبعدين جرّب «ابعت حدث تجريبي».' };
  }
  if ((s.errorCode != null && PERMISSION_CODES.has(s.errorCode)) || s.httpStatus === 403) {
    return { code: 'permission', text: 'الرمز ما عنده صلاحية على هذا البكسل. اعمل الرمز من نفس البكسل بمدير الأحداث (أو أعط مستخدم النظام صلاحية عليه) والصقه من جديد.' };
  }
  if (s.errorCode === 100 || s.httpStatus === 400) {
    return { code: 'rejected', text: 'ميتا رفضت بيانات الحدث. تأكد إن معرّف البكسل صحيح، وافتح سجل الإرسال تحت لتشوف رسالة ميتا.' };
  }
  if (s.errorCode === 4 || s.errorCode === 17 || s.errorCode === 32 || s.errorCode === 613 || s.httpStatus === 429) {
    return { code: 'rate_limited', text: 'ميتا عم تحدّ عدد الطلبات مؤقتًا. الإرسال رح يعيد المحاولة لحاله، وإذا ضل هيك لساعات تواصل مع الدعم.' };
  }
  if (s.httpStatus === 0) return { code: 'network', text: 'الخادم ما قدر يوصل لميتا (شبكة أو مهلة). الإرسال بيعيد المحاولة لحاله؛ إذا استمر تأكد إن الخادم بيوصل للإنترنت.' };
  return { code: 'failed', text: 'ميتا ما قبلت آخر الأحداث. افتح سجل الإرسال تحت لتشوف السبب، وجرّب «ابعت حدث تجريبي».' };
}

export function pixelWarnings(p: HealthPixel, recent: HealthSend[]): Warning[] {
  if (!p.enabled || p.platform !== 'META') return [];
  const out: Warning[] = [];
  if (!p.hasToken) {
    out.push({ level: 'warn', code: 'no_token', text: 'التحويلات من الخادم مش شغالة لأنه ما في رمز وصول. الشراء بينحسب من المتصفح بس، وكل زبون عنده مانع إعلانات أو آيفون بيضيع. اعمل رمز من مدير الأحداث ← البكسل ← الإعدادات ← Conversions API والصقه بخانة «رمز الوصول».' });
    return out;
  }
  const latest = recent[0];
  const run = recent.slice(0, FAILS_IN_A_ROW);
  if (latest && !latest.ok) {
    const f = failureText(latest);
    if (f.code === 'token_invalid' || (run.length >= FAILS_IN_A_ROW && run.every((s) => !s.ok))) {
      out.push({ level: 'error', code: f.code, text: f.text });
    } else {
      out.push({ level: 'warn', code: 'last_failed', text: `آخر إرسال لميتا فشل وعم يعيد المحاولة. ${f.text}` });
    }
  }
  if (p.testCode) out.push({ level: 'info', code: 'test_code', text: 'رمز الاختبار محفوظ، فكل الأحداث الحقيقية بتطلع كمان بشاشة «اختبار الأحداث» بميتا. امسحه لما تخلص التجربة.' });
  return out;
}

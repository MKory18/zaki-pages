export class ApiError extends Error {
  status: number; code?: string;
  /** The whole answer, for a screen that needs more than the sentence (e.g. Meta's token diagnostic on a refusal). */
  data?: Record<string, unknown>;
  constructor(message: string, status: number, code?: string, data?: Record<string, unknown>) { super(message); this.status = status; this.code = code; this.data = data; }
}

export async function api<T = any>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/admin-api${path}`, {
      method, credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch { throw new ApiError('تعذر الاتصال بالخادم', 0); }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(json.error ?? 'حدث خطأ غير متوقع', res.status, json.code, json);
  return json as T;
}

export async function upload(file: File): Promise<string> {
  const f = new FormData(); f.set('file', file);
  const res = await fetch('/admin-api/media', { method: 'POST', body: f, credentials: 'same-origin' });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(j.error ?? 'تعذر رفع الصورة', res.status);
  return j.url;
}

export function navigate(to: string) {
  history.pushState(null, '', `/admin${to}`);
  dispatchEvent(new PopStateEvent('popstate'));
}

export const fmt = (n: number) => Number(n ?? 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
export const when = (t: number) => new Date(t).toLocaleString('ar', { dateStyle: 'medium', timeStyle: 'short', numberingSystem: 'latn' } as Intl.DateTimeFormatOptions);

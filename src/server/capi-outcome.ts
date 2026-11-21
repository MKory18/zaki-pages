// What a platform answered to one server conversion, read and made safe to store. Pure: no database, no network.

/**
 * Meta's click id as its pixel would have written it (`fb.1.<ms>.<fbclid>`), from the ad click's fbclid when the
 * browser sent no `_fbc` (Meta accepts one built server-side). Nothing when the visit came from no Meta click.
 */
export function fbcOf(a: { fbc?: string; fbclid?: string }, now = Date.now()): string | undefined {
  if (a.fbc) return a.fbc;
  return a.fbclid && a.fbclid.length <= 180 ? `fb.1.${now}.${a.fbclid}` : undefined;
}

/**
 * Meta's `user_data` from an order's stored match (services.ts hashedMatch: every personal value already SHA-256,
 * phone as E.164 digits): hashed phone, first/last name, city, country, plus the visitor's address, browser, fbp, fbc.
 */
export function metaUserData(m: Record<string, string | undefined>) {
  return { ph: [m.ph], fn: m.fn ? [m.fn] : undefined, ln: m.ln ? [m.ln] : undefined, ct: m.ct ? [m.ct] : undefined, country: m.country ? [m.country] : undefined, client_ip_address: m.ip, client_user_agent: m.ua, fbp: m.fbp, fbc: m.fbc };
}

/** Text safe to store and show: the token itself, anything token-shaped and any access_token= query are cut out. */
export function scrub(text: string, ...secrets: (string | undefined | null)[]): string {
  let s = String(text);
  for (const t of secrets) if (t && t.length >= 6) s = s.split(t).join('[token]');
  return s.replace(/access_token=[^&\s"']+/gi, 'access_token=[token]').replace(/\bEA[A-Za-z0-9]{20,}/g, '[token]').slice(0, 300);
}

/**
 * An address Meta can read. Visitors' IPv6 addresses are kept to their /64 network (see clientIp); written as
 * four groups that is not an address at all, so it is sent as that network's own address (`…::`). 'local' is none.
 */
export function capiIp(ip: string | undefined): string | undefined {
  if (!ip || ip === 'local') return undefined;
  if (!ip.includes(':') || ip.includes('::') || ip.split(':').length === 8) return ip;
  return `${ip}::`;
}

export interface Outcome { ok: boolean; httpStatus: number; eventsReceived: number | null; fbtraceId: string | null; errorCode: number | null; errorSubcode: number | null; errorMessage: string | null }

/** Meta's answer: `{events_received, fbtrace_id}` when it took the event, `{error:{message, code, error_subcode, fbtrace_id}}` when not. */
export function metaOutcome(status: number, bodyText: string, token?: string): Outcome {
  let j: any = null;
  try { j = JSON.parse(bodyText); } catch { /* not JSON: kept as text below */ }
  const err = j && typeof j === 'object' ? j.error : undefined;
  const eventsReceived = typeof j?.events_received === 'number' ? j.events_received : null;
  const ok = status >= 200 && status < 300 && !err && (eventsReceived ?? 0) >= 1;
  const trace = j?.fbtrace_id ?? err?.fbtrace_id;
  const why = err?.error_user_msg || err?.message || (status >= 200 && status < 300 ? 'events_received=0' : bodyText || `HTTP ${status}`);
  return {
    ok, httpStatus: status, eventsReceived, fbtraceId: typeof trace === 'string' ? trace.slice(0, 64) : null,
    errorCode: typeof err?.code === 'number' ? err.code : null, errorSubcode: typeof err?.error_subcode === 'number' ? err.error_subcode : null,
    errorMessage: ok ? null : scrub(String(why), token),
  };
}
export const networkOutcome = (e: unknown, token?: string): Outcome => ({ ok: false, httpStatus: 0, eventsReceived: null, fbtraceId: null, errorCode: null, errorSubcode: null, errorMessage: scrub(String(e), token) });

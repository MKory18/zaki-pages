// «مكالمة سارة»: the customer's browser ⇄ this server ⇄ RADD (رَدّ) ⇄ the voice model. The browser only ever talks to
// this server, with its chat token; RADD's key never leaves here. This server tells the voice model who it is and what
// the order is, keeps what was said, and when the call ends hands it to the written chat (chat.ts `endCall`).
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { config } from './config.ts';
import { rateLimit } from './db.ts';
import { publicApp } from './public.ts';
import { raddLiveUrl, raddSettings } from './radd-settings.ts';
import { beginCall, callPlan, callRefusal, cancelCall, endCall, sessionFor, type CallLine } from './chat.ts';
import { CALL_MAX_SECONDS } from '../shared/call.ts';
import { MIC_WORKLET } from '../shared/call-audio.ts';

const PATH = /^\/lp-api\/chat\/([0-9a-f-]{36})\/call$/;
const PROTOCOL = 'zc-call';
/** Calls open at once on this server: RADD holds six live sessions, and the rest is the owner's own use of it. */
export const MAX_LIVE_CALLS = 4;
/** What the browser may send through to the voice model: its microphone, nothing else. */
const AUDIO_MAX = 200_000;
let liveCalls = 0;

const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024, handleProtocols: (ps) => (ps.has(PROTOCOL) ? PROTOCOL : false) });

/** The browser's address, as public.ts `clientIp` reads it for the other routes. */
function ipOf(req: IncomingMessage): string {
  if (config.trustProxy) {
    const xff = String(req.headers['x-forwarded-for'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const ip = xff[xff.length - config.trustProxyHops];
    if (ip) return ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip;
    return 'local';
  }
  return req.socket.remoteAddress ?? 'local';
}
/** The page that opens a call is one of this server's own (its address or a linked domain, which reaches it as Host). */
function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return false;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}
/** The chat token rides in the second protocol name («t.<token>»): a browser cannot set headers on a WebSocket. */
function tokenOf(req: IncomingMessage): string {
  const ps = String(req.headers['sec-websocket-protocol'] ?? '').split(',').map((p) => p.trim());
  return ps.find((p) => p.startsWith('t.'))?.slice(2) ?? '';
}

const refuse = (socket: Duplex, code: number, text: string) => {
  socket.end(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
};

/** Calls ride the page server's own port: the upgrade of `/lp-api/chat/:id/call`. */
export function attachCalls(server: Server) {
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const m = PATH.exec(url.pathname);
    if (!m) { refuse(socket, 404, 'Not Found'); return; }
    if (!sameOrigin(req)) { refuse(socket, 403, 'Forbidden'); return; }
    wss.handleUpgrade(req, socket, head, (ws) => { void call(ws, req, m[1]).catch((e) => { console.error('[call]', e instanceof Error ? e.message : 'failed'); try { ws.close(1011); } catch { /* gone */ } }); });
  });
}

const send = (ws: WebSocket, msg: object) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)); };
const fail = (ws: WebSocket, message: string) => { send(ws, { t: 'error', message }); ws.close(1000); };

async function call(ws: WebSocket, req: IncomingMessage, id: string) {
  if (!rateLimit(`call:${ipOf(req)}`, 6, 3600_000).ok) return fail(ws, 'مكالمات كتير ورا بعض، جرّب بعد شوي أو كمّل كتابة.');
  const s = sessionFor(id, tokenOf(req));
  if (!s) return fail(ws, 'المحادثة غير موجودة.');
  const why = callRefusal(s);
  if (why) return fail(ws, why);
  if (liveCalls >= MAX_LIVE_CALLS) return fail(ws, 'الخط مشغول هلق، جرّب بعد دقيقة أو كمّل كتابة.');
  if (!beginCall(id)) return fail(ws, 'سارة عم ترد بالمحادثة، لحظة وجرّب.');
  liveCalls++;

  const st = raddSettings();
  const lines: CallLine[] = [];
  let said = '', ready = false, startedAt = 0, finished = false, up: WebSocket | null = null;
  let timer: NodeJS.Timeout | undefined;
  /** The assistant's words of one turn: from its first piece to response-done, or until the customer cuts in. */
  const closeTurn = (interrupted: boolean) => {
    const t = said.trim();
    if (t) lines.push({ role: 'assistant', text: interrupted ? `${t} …` : t });
    said = '';
  };

  const finish = async (reason: string) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    liveCalls--;
    try { up?.close(); } catch { /* gone */ }
    if (!ready) {
      cancelCall(id);
      fail(ws, reason === 'bye' ? 'انلغت المكالمة.' : 'ما قدرنا نوصل للمكالمة هلق، جرّب بعد شوي أو كمّل كتابة.');
      return;
    }
    closeTurn(true);
    send(ws, { t: 'ended', reason });
    const secs = (Date.now() - startedAt) / 1000;
    // The chat's turn after the call streams over the same line; a customer who already left finds it on their return.
    try { await endCall(id, lines, secs, (ev, data) => send(ws, { t: 'chat', ev, data })); }
    catch (e) { console.error('[call] after', e instanceof Error ? e.message : 'failed'); send(ws, { t: 'chat', ev: 'error', data: { message: 'صار في مشكلة بعد المكالمة، اكتبلنا هون.' } }); }
    if (ws.readyState === WebSocket.OPEN) ws.close(1000);
  };

  ws.on('close', () => { void finish('hangup'); });
  ws.on('error', () => { void finish('hangup'); });
  ws.on('message', (raw: RawData, binary: boolean) => {
    if (binary || finished) return;
    let m: { t?: unknown; d?: unknown };
    try { m = JSON.parse(raw.toString()); } catch { return; }
    if (m.t === 'bye') { void finish('bye'); return; }
    if (m.t === 'audio' && ready && typeof m.d === 'string' && m.d.length <= AUDIO_MAX && /^[A-Za-z0-9+/=]*$/.test(m.d)) {
      // A stuck line drops sound rather than piling it up.
      if (up && up.readyState === WebSocket.OPEN && up.bufferedAmount < 1 << 20) up.send(JSON.stringify({ type: 'input-audio-append', audio: m.d }));
    }
  });

  let plan: Awaited<ReturnType<typeof callPlan>>;
  try { plan = await callPlan(s); } catch { void finish('plan'); return; }
  if (finished) return;
  up = new WebSocket(raddLiveUrl(st.url), { headers: { Authorization: `Bearer ${st.key}` }, handshakeTimeout: 10_000, maxPayload: 8 * 1024 * 1024 });
  const upw = up;
  upw.on('open', () => {
    upw.send(JSON.stringify({ type: 'radd.start', ...(st.model ? { model: st.model } : {}), ...(st.voice ? { voice: st.voice } : {}), dialect: plan.dialect, lang: plan.lang, instructions: plan.instructions }));
  });
  upw.on('unexpected-response', () => { void finish('radd'); });
  upw.on('error', () => { void finish('radd'); });
  upw.on('close', () => { void finish('radd'); });
  upw.on('message', (raw: RawData) => {
    let ev: Record<string, any>;
    try { ev = JSON.parse(raw.toString()); } catch { return; }
    switch (ev.type) {
      case 'session-created':
        if (ready) break;
        ready = true; startedAt = Date.now();
        // She answers the phone: the voice model speaks first, as on RADD's own calls.
        upw.send(JSON.stringify({ type: 'conversation-item-create', item: { type: 'text-message', role: 'user', text: '(بدأت المكالمة)' } }));
        upw.send(JSON.stringify({ type: 'response-create' }));
        timer = setTimeout(() => { void finish('time'); }, CALL_MAX_SECONDS * 1000);
        send(ws, { t: 'ready', max: CALL_MAX_SECONDS });
        break;
      case 'audio-delta':
        if (typeof ev.delta === 'string') send(ws, { t: 'audio', d: ev.delta });
        break;
      case 'audio-transcript-delta':
        if (typeof ev.delta === 'string') { said += ev.delta; send(ws, { t: 'say', d: ev.delta }); }
        break;
      case 'response-done':
        closeTurn(false); send(ws, { t: 'turn' });
        break;
      case 'input-transcription-completed': {
        const t = typeof ev.transcript === 'string' ? ev.transcript.trim() : '';
        if (t) { lines.push({ role: 'user', text: t.slice(0, 1000) }); send(ws, { t: 'heard', d: t.slice(0, 1000) }); }
        break;
      }
      case 'speech-started':
        closeTurn(true); send(ws, { t: 'cut' });
        break;
      case 'custom': {
        const raw2 = ev.raw ?? {};
        if ((ev.rawType === 'voiceActivity' && raw2.voiceActivity?.type === 'ACTIVITY_START') || raw2.serverContent?.interrupted) { closeTurn(true); send(ws, { t: 'cut' }); }
        break;
      }
      case 'radd.error': case 'radd.closed': case 'error':
        void finish('radd');
        break;
    }
  });
}

// The microphone's worklet, from this server (the pages' policy runs scripts from here only).
publicApp.get('/lp-api/call-mic.js', (c) => {
  c.header('Content-Type', 'text/javascript; charset=utf-8');
  c.header('Cache-Control', 'public, max-age=86400');
  c.header('X-Content-Type-Options', 'nosniff');
  return c.body(MIC_WORKLET);
});

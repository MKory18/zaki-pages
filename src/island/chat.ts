// The order-confirmation chat window. The server streams سارة's words and owns every decision;
// this file only shows them. All text goes in through textContent.
import { CHAT_CSS } from '../shared/chat-css.ts';

export interface ChatHandle { id: string; token: string }
interface Pic { url: string; caption: string; w: number; h: number }
interface Order { orderNumber: string; currency: string; cod: number; total: number; feeKnown: boolean; feeExact: boolean; city: string; address: string }
type Money = (v: number, cur: string) => string;

const ENDED = new Set(['EXPIRED', 'FAILED', 'CLOSED']);
const KEY = (page: string) => `lp_chat_${page}`;
const TTL = 24 * 3600_000;

export function rememberChat(page: string, h: ChatHandle) {
  try { localStorage.setItem(KEY(page), JSON.stringify({ ...h, exp: Date.now() + TTL })); } catch { /* private mode */ }
}
export function storedChat(page: string): ChatHandle | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY(page)) ?? 'null');
    if (v && v.exp > Date.now() && typeof v.id === 'string' && typeof v.token === 'string') return { id: v.id, token: v.token };
    localStorage.removeItem(KEY(page));
  } catch { /* */ }
  return null;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}
const hhmm = (t: number) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const newId = () => crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
const SEND_ICON = '<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3.4 20.4 21 12 3.4 3.6v6.6l12.6 1.8-12.6 1.8z"/></svg>';
const BACK_ICON = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg>';
const TICKS = '<svg class="zc-tick" viewBox="0 0 16 11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-label="وصلت"><path d="m1 6 3 3 6-7"/><path d="m6.5 8.5.8.8 6.2-7.3"/></svg>';
const CHAT_ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>';

async function readSSE(body: ReadableStream<Uint8Array>, on: (ev: string, data: any) => void) {
  const rd = body.getReader(), dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    buf += dec.decode(value, { stream: true }).replace(/\r/g, '');
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
      let ev = 'message', data = '';
      for (const line of chunk.split('\n')) {
        if (line.startsWith('event:')) ev = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (data) { try { on(ev, JSON.parse(data)); } catch { /* a broken event is skipped */ } }
    }
  }
}

function ensureCss() {
  if (!document.getElementById('zc-css')) { const st = el('style'); st.id = 'zc-css'; st.textContent = CHAT_CSS; document.head.appendChild(st); }
}

/** Takes a conversation's window off the page (the next mount reads it fresh from the server). */
export function dropChat(id: string) {
  document.querySelector<HTMLElement>(`.zc[data-chat="${CSS.escape(id)}"]`)?.dispatchEvent(new Event('zc-drop'));
}

/** «عندك سؤال؟ احكي معنا»: the button that opens the assistant before any order. Nothing is asked of the server until it is pressed. */
export function mountAsk(onPress: (b: HTMLButtonElement) => void): HTMLButtonElement {
  ensureCss();
  const b = el('button', 'zc-open zc-ask'); b.type = 'button'; b.innerHTML = CHAT_ICON; b.append(el('span', '', 'عندك سؤال؟ احكي معنا'));
  b.onclick = () => onPress(b);
  document.body.appendChild(b);
  return b;
}

/** Opens (or reopens) the conversation for one order. */
export function mountChat(h: ChatHandle, money: Money, autoOpen: boolean, onPlaced?: (d: { orderNumber?: string; total?: number; currency?: string; eventId?: string; queued?: boolean }) => void) {
  // One window per order: the same order reopens it, a new order replaces whatever was on the page.
  const old = document.querySelector<HTMLElement>('.zc');
  if (old) {
    if (old.dataset.chat === h.id) { if (autoOpen) old.dispatchEvent(new Event('zc-open')); return; }
    old.dispatchEvent(new Event('zc-drop'));
  }
  ensureCss();
  const root = el('div', 'zc'); root.dataset.chat = h.id; root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-labelledby', 'zc-n'); root.hidden = true;
  const panel = el('div', 'zc-p');
  const head = el('header', 'zc-h');
  const av = el('div', 'zc-a', 'س'); av.setAttribute('aria-hidden', 'true');
  const who = el('div', 'zc-w'); const nm = el('b', '', 'سارة'); nm.id = 'zc-n'; const sub = el('small', '', 'متصل الآن'); who.append(nm, sub);
  const x = el('button', 'zc-x'); x.type = 'button'; x.setAttribute('aria-label', 'إغلاق المحادثة'); x.innerHTML = BACK_ICON;
  head.append(x, av, who);
  const log = el('div', 'zc-m'); log.setAttribute('role', 'log'); log.setAttribute('aria-live', 'polite');
  // The day, and who the customer is talking to, before the first message.
  log.append(el('div', 'zc-day', 'اليوم'), el('div', 'zc-sys', '🤖 هذه محادثة مع مساعدة آلية. بتقدر تطلب موظف بأي وقت.'));
  const quickBox = el('div', 'zc-q');
  const f = el('form', 'zc-f');
  const ta = el('textarea'); ta.rows = 1; ta.maxLength = 1000; ta.placeholder = 'اكتب رسالتك هنا...'; ta.setAttribute('aria-label', 'رسالتك'); ta.dir = 'rtl';
  const sendBtn = el('button'); sendBtn.type = 'submit'; sendBtn.setAttribute('aria-label', 'إرسال'); sendBtn.innerHTML = SEND_ICON;
  f.append(ta, sendBtn);
  const foot = el('div', 'zc-foot'); foot.append(quickBox, f);
  panel.append(head, log, foot);
  root.appendChild(panel);
  const pill = el('button', 'zc-open'); pill.type = 'button'; pill.innerHTML = CHAT_ICON; pill.append(el('span', '', 'كمّل المحادثة مع سارة')); pill.hidden = true;
  document.body.append(root, pill);

  let busy = false, state = 'ACTIVE', typing: HTMLElement | null = null, order: Order | null = null;
  // A person from the team answering in the OMS (§11): their lines come by a light poll, and the assistant is silent meanwhile.
  let staff = false, toldStaff = false, lastId = 0, agentName = 'سارة';
  const scroll = () => { log.scrollTop = log.scrollHeight; };
  const bubble = (role: 'user' | 'assistant', text: string, at = Date.now(), by?: string) => {
    const b = el('div', `zc-b ${role === 'user' ? 'u' : 'a'}${by === 'staff' ? ' zc-s' : ''}`);
    if (by === 'staff') b.append(el('span', 'zc-by', 'فريق الدعم'));
    const meta = el('span', 'zc-meta'); meta.append(el('time', '', hhmm(at)));
    if (role === 'user') meta.insertAdjacentHTML('beforeend', TICKS);
    b.append(el('p', '', text), meta);
    log.appendChild(b); scroll();
    return b;
  };
  // Pictures the assistant sent from the store's library: a small gallery, each one opens full size over the chat.
  const lb = el('div', 'zc-lb'); lb.hidden = true; lb.setAttribute('role', 'dialog'); lb.setAttribute('aria-label', 'الصورة');
  const lbImg = el('img'); lbImg.alt = ''; const lbCap = el('p'); const lbX = el('button', '', '×'); lbX.type = 'button'; lbX.setAttribute('aria-label', 'إغلاق الصورة');
  lb.append(lbX, lbImg, lbCap); root.appendChild(lb);
  const closeImage = () => { lb.hidden = true; lbImg.removeAttribute('src'); };
  lb.addEventListener('click', closeImage);
  const gallery = (imgs: Pic[], at = Date.now()) => {
    const list = (Array.isArray(imgs) ? imgs : []).filter((i) => typeof i?.url === 'string' && i.url.startsWith('/m/')).slice(0, 4);
    if (!list.length) return null;
    const b = el('div', 'zc-b a zc-g');
    const grid = el('div', `zc-gi n${list.length}`);
    for (const i of list) {
      const btn = el('button', 'zc-gb'); btn.type = 'button'; btn.setAttribute('aria-label', i.caption ? `افتح الصورة: ${i.caption}` : 'افتح الصورة');
      const img = el('img'); img.src = i.url; img.alt = i.caption || ''; img.loading = 'lazy'; img.decoding = 'async';
      if (i.w > 0 && i.h > 0) { img.width = i.w; img.height = i.h; }
      btn.appendChild(img);
      btn.onclick = () => { lbImg.src = i.url; lbImg.alt = i.caption || ''; lbCap.textContent = i.caption || ''; lb.hidden = false; lbX.focus({ preventScroll: true }); };
      grid.appendChild(btn);
    }
    b.appendChild(grid);
    const caps = [...new Set(list.map((i) => (i.caption || '').trim()).filter(Boolean))];
    if (caps.length) b.appendChild(el('p', '', caps.join('\n')));
    const meta = el('span', 'zc-meta'); meta.append(el('time', '', hhmm(at))); b.appendChild(meta);
    log.appendChild(b); scroll();
    return b;
  };
  // As in a messaging app: online, or typing while a reply is being written — or the team, while a person answers.
  const typingHead = (on: boolean) => { sub.textContent = on ? 'يكتب…' : staff ? 'فريق الدعم معك الآن' : 'متصل الآن'; };
  const note = (text: string) => { log.appendChild(el('div', 'zc-n', text)); scroll(); };
  const showTyping = () => {
    typingHead(true);
    if (typing) { log.appendChild(typing); scroll(); return; }
    typing = el('div', 'zc-b a zc-t'); typing.setAttribute('aria-label', 'سارة عم تكتب');
    typing.append(el('span'), el('span'), el('span'));
    log.appendChild(typing); scroll();
  };
  const hideTyping = () => { typing?.remove(); };
  const doneTyping = () => { hideTyping(); typingHead(false); };
  const quick = (opts: string[]) => {
    quickBox.replaceChildren(...opts.map((o) => { const b = el('button', '', o); b.type = 'button'; b.onclick = () => void send(o); return b; }));
    quickBox.hidden = !opts.length || ENDED.has(state);
  };
  const lock = (on: boolean) => { busy = on; sendBtn.disabled = on || ENDED.has(state); ta.disabled = ENDED.has(state); quickBox.querySelectorAll('button').forEach((b) => ((b as HTMLButtonElement).disabled = on)); };
  const ended = () => { f.hidden = true; quick([]); note(state === 'EXPIRED' ? 'انتهت مدة المحادثة. فريقنا رح يتواصل معك.' : 'انتهت المحادثة. شكرًا إلك ❤️'); };

  const confirmed = (o: Order) => {
    if (log.querySelector('.zc-ok')) return;
    const card = el('div', 'zc-ok');
    card.append(el('div', 'zc-badge', '✅ تم تأكيد الطلب'), el('h4', '', 'تم تأكيد طلبك بنجاح! 🎉'), el('p', '', 'يسعد قلبك ❤️ شكراً لثقتك فينا. تم تأكيد طلبك ورح نجهزه للتوصيل.'));
    const dl = el('dl');
    const row = (k: string, v: string) => dl.append(el('dt', '', k), el('dd', '', v));
    row('رقم الطلب', o.orderNumber);
    row('الحالة', 'مؤكد');
    row('المبلغ عند الاستلام', `${money(o.cod ?? o.total, o.currency)}${o.feeKnown === false ? ' + أجرة التوصيل' : o.feeExact === false ? ' كحد أقصى' : ''}`);
    row('العنوان', [o.city, o.address].filter(Boolean).join(' - '));
    card.appendChild(dl);
    log.appendChild(card); scroll();
  };

  async function send(text: string) {
    text = text.trim();
    if (!text || busy || ENDED.has(state)) return;
    lock(true); quick([]);
    bubble('user', text);
    ta.value = ''; grow();
    showTyping();
    let cur: HTMLElement | null = null, buf = '', next: string[] = [];
    const setCur = (t: string) => { if (!cur) cur = bubble('assistant', ''); cur.querySelector('p')!.textContent = t; scroll(); };
    try {
      const r = await fetch(`/lp-api/chat/${h.id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-chat-token': h.token }, body: JSON.stringify({ text, cid: newId() }) });
      if (!r.ok || !r.body) {
        const j = await r.json().catch(() => ({} as any));
        if (j.state) state = j.state;
        note(j.error || 'تعذر الإرسال، جرّب كمان مرة');
        if (ENDED.has(state)) ended();
        return;
      }
      await readSSE(r.body, (ev, d) => {
        if (ev === 'start') { cur = null; buf = ''; }
        else if (ev === 'delta') { hideTyping(); buf += d.t; setCur(buf.split('[[')[0].trimEnd()); }
        else if (ev === 'bubble') { hideTyping(); setCur(d.text); next = d.quick ?? []; cur = null; buf = ''; }
        else if (ev === 'tool') showTyping();
        else if (ev === 'images') { hideTyping(); gallery(d.images); cur = null; buf = ''; showTyping(); }
        else if (ev === 'order') order = d;
        else if (ev === 'confirmed') { order = d; hideTyping(); confirmed(d); }
        else if (ev === 'state') state = d.state;
        else if (ev === 'placed') onPlaced?.(d);
        else if (ev === 'error') { hideTyping(); note(d.message); }
        else if (ev === 'staff') { hideTyping(); staff = true; if (!toldStaff) { toldStaff = true; note('وصلت رسالتك لفريق الدعم، رح يردوا عليك هون.'); } }
        else if (ev === 'done') state = d.state;
      });
    } catch { note('انقطع الاتصال، جرّب كمان مرة'); }
    finally {
      doneTyping();
      log.querySelectorAll('.zc-b.a').forEach((b) => { if (!b.classList.contains('zc-t') && !b.classList.contains('zc-g') && !b.querySelector('p')?.textContent) b.remove(); });
      lock(false);
      if (ENDED.has(state)) ended(); else { quick(next); if (matchMedia('(pointer:fine)').matches) ta.focus(); }
    }
  }
  void order;

  // ── input ──
  const grow = () => { ta.style.height = 'auto'; ta.style.height = `${Math.min(ta.scrollHeight, 120)}px`; };
  ta.addEventListener('input', grow);
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void send(ta.value); } });
  f.addEventListener('submit', (e) => { e.preventDefault(); void send(ta.value); });

  // ── open / close; on a phone the panel follows the visible area above the keyboard ──
  const vv = window.visualViewport;
  const fit = () => {
    if (!vv || innerWidth >= 640) { panel.style.height = ''; panel.style.top = ''; return; }
    panel.style.height = `${vv.height}px`; panel.style.top = `${vv.offsetTop}px`; scroll();
  };
  vv?.addEventListener('resize', fit); vv?.addEventListener('scroll', fit);
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { if (!lb.hidden) closeImage(); else close(); } };
  function open() {
    root.hidden = false; pill.hidden = true; document.documentElement.style.overflow = 'hidden';
    addEventListener('keydown', onKey); fit(); scroll();
    if (matchMedia('(pointer:fine)').matches && !ENDED.has(state)) ta.focus(); else x.focus({ preventScroll: true });
  }
  function close() {
    root.hidden = true; pill.hidden = false; document.documentElement.style.overflow = '';
    removeEventListener('keydown', onKey); pill.focus({ preventScroll: true });
  }
  x.onclick = close; pill.onclick = open;
  root.addEventListener('zc-open', open);
  // ── the team's replies (§11): asked of this page's own server, every few seconds while the window is open, slower when
  // it is folded into the pill, never while the tab is hidden. A reply that lands while folded lights the pill up.
  let pollTimer = 0, dropped = false;
  const pillText = () => `كمّل المحادثة مع ${agentName}`;
  const setStaff = (on: boolean) => {
    if (staff === on) return;
    staff = on; if (!on) toldStaff = false;
    typingHead(false);
    if (on) quick([]);
  };
  async function poll() {
    if (dropped) return;
    if (document.visibilityState === 'visible') {
      try {
        const r = await fetch(`/lp-api/chat/${h.id}/staff?after=${lastId}`, { headers: { 'x-chat-token': h.token } });
        if (r.ok) {
          const v = await r.json();
          setStaff(!!v.staff);
          let fresh = 0;
          for (const m of v.messages ?? []) {
            if (m.id <= lastId) continue;
            lastId = m.id; fresh++;
            bubble('assistant', m.text, m.at, 'staff');
          }
          // The team opened a conversation the assistant had closed: the customer can answer again.
          if (ENDED.has(state) && v.state && !ENDED.has(v.state)) { state = v.state; f.hidden = false; lock(busy); log.querySelectorAll('.zc-n').forEach((n) => { if (/انتهت/.test(n.textContent ?? '')) n.remove(); }); }
          if (fresh && root.hidden) { pill.classList.add('zc-new'); pill.querySelector('span')!.textContent = 'رسالة جديدة من فريق الدعم'; }
        }
      } catch { /* offline for a moment: the next tick asks again */ }
    }
    if (!dropped) pollTimer = window.setTimeout(poll, root.hidden ? 15_000 : 4_000);
  }
  const pollNow = () => { clearTimeout(pollTimer); void poll(); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !dropped) pollNow(); });
  pill.addEventListener('click', () => { pill.classList.remove('zc-new'); pill.querySelector('span')!.textContent = pillText(); });

  // Replaced by a newer order's chat: leave nothing behind.
  root.addEventListener('zc-drop', () => {
    dropped = true; clearTimeout(pollTimer);
    removeEventListener('keydown', onKey); vv?.removeEventListener('resize', fit); vv?.removeEventListener('scroll', fit);
    root.remove(); pill.remove(); document.documentElement.style.overflow = '';
  });
  root.addEventListener('click', (e) => { if (e.target === root) close(); });

  // ── the conversation so far, from the server: a reload or a return lands where it was ──
  log.setAttribute('aria-busy', 'true');
  fetch(`/lp-api/chat/${h.id}`, { headers: { 'x-chat-token': h.token } }).then(async (r) => {
    log.removeAttribute('aria-busy');
    if (!r.ok) { dropped = true; root.remove(); pill.remove(); return; }
    const v = await r.json();
    state = v.state; order = v.order; staff = !!v.staff;
    // The face the owner gave the assistant.
    if (v.agent) {
      nm.textContent = v.agent.name; agentName = v.agent.name;
      if (v.agent.avatar) { const img = el('img'); img.alt = ''; img.src = v.agent.avatar; img.style.objectPosition = `50% ${v.agent.avatarY ?? 30}%`; av.replaceChildren(img); }
      else av.firstChild!.textContent = [...v.agent.name][0] ?? 'س';
      pill.querySelector('span')!.textContent = pillText();
    }
    typingHead(false);
    for (const m of v.messages) { if (m.images) gallery(m.images, m.at); else bubble(m.role, m.text, m.at, m.by); if (typeof m.id === 'number' && m.id > lastId) lastId = m.id; }
    if (state === 'CONFIRMED' && v.order) confirmed(v.order);
    if (ENDED.has(state)) ended(); else quick(v.quick ?? []);
    lock(false);
    if (autoOpen) open(); else pill.hidden = false;
    pollTimer = window.setTimeout(poll, 4_000);
  }).catch(() => { dropped = true; root.remove(); pill.remove(); });
}

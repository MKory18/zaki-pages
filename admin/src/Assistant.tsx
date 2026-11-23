import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Bot, CheckCircle2, CircleAlert, MessagesSquare, PlugZap, RotateCcw, Send, Sparkles, UserRoundCog, Wrench, X } from 'lucide-react';
import { api, when } from './api.ts';
import { Field, ImageInput, Toggle } from './Fields.tsx';

interface Profile { name: string; subtitle: string; avatar: string; avatarY: number; welcome: string; quick: string[]; persona: string; allPages: boolean }
interface Status { configured: boolean; keySource: 'settings' | 'env' | null; base: string; model: string | null }
type Tab = 'profile' | 'test' | 'chats';

export const STATE_AR: Record<string, string> = {
  INITIALIZING: 'عم تبلّش', ACTIVE: 'مفتوحة', WAITING_FOR_CUSTOMER: 'بانتظار الزبون', PROCESSING: 'عم ترد', CONFIRMATION_PENDING: 'عم تأكد',
  CONFIRMED: 'تأكد الطلب', REJECTED: 'انلغى', CALLBACK_REQUESTED: 'طلب اتصال', HUMAN_HANDOFF: 'طلب موظف', EXPIRED: 'انتهت', CLOSED: 'انسكّرت', FAILED: 'فشلت',
};
/** Ten off-topic messages in a row stop the assistant; the conversation keeps its own state underneath. */
export const BLOCKED_AR = 'محظورة — خارج الموضوع';
export function StateTag({ state, blocked }: { state: string; blocked?: boolean }) {
  return blocked ? <span className="as-state bad">{BLOCKED_AR}</span> : <span className={`as-state ${STATE_TONE[state] ?? ''}`}>{STATE_AR[state] ?? state}</span>;
}
/** «فك الحظر»: the count starts from zero and the assistant answers the customer again. The order was never touched. */
export function UnblockButton({ chatId, onDone }: { chatId: string; onDone: () => void }) {
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  return <span className="row wrap">
    <button type="button" className="btn ghost small" disabled={busy} onClick={async () => { setBusy(true); setErr(''); try { await api(`/chats/${chatId}/unblock`, 'POST'); onDone(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } }}>
      <RotateCcw size={14} /> {busy ? 'عم يفك…' : 'فك الحظر'}</button>
    {err && <span className="err-text">{err}</span>}
  </span>;
}
const STATE_TONE: Record<string, string> = { CONFIRMED: 'ok', REJECTED: 'bad', HUMAN_HANDOFF: 'warn', CALLBACK_REQUESTED: 'warn', EXPIRED: 'mute', CLOSED: 'mute', FAILED: 'bad' };
const TOOL_AR: Record<string, string> = {
  get_order_details: 'قرأ الطلب', get_product_information: 'قرأ معلومات المنتج', update_delivery_address: 'عدّل العنوان', update_order_quantity: 'بدّل العرض',
  calculate_order_total: 'حسب سعر', request_order_confirmation: 'طلب تأكيد الطلب', request_order_cancellation: 'طلب إلغاء الطلب', schedule_callback: 'طلب اتصال',
  transfer_to_human: 'حوّل لموظف', end_chat_session: 'سكّر المحادثة', record_order_details: 'حفظ تفاصيل الطلب (مقاس، لون…)',
  send_images: 'بعت صور من المكتبة',
};
type Pic = { url: string; caption: string };
/** Pictures the assistant sent, as small thumbnails that open full size; the captions under them. */
const Gallery = ({ images }: { images: Pic[] }) => <>
  <div className="as-gal">{images.map((g, i) => <a key={i} href={g.url} target="_blank" rel="noopener"><img src={g.url} alt={g.caption} loading="lazy" /></a>)}</div>
  {[...new Set(images.map((g) => g.caption).filter(Boolean))].map((c) => <p key={c}>{c}</p>)}
</>;
const EXAMPLE = `مثال:
- اسمك سارة، بنت شامية لطيفة، بتحكي متل صاحبة محل بتعرف زباينها.
- متجرنا «شفاء بلس»، منبيع منتجات طبيعية، والتوصيل خلال 2-4 أيام لكل المحافظات.
- إذا حدا سأل عن الاستعمال: المنتج للاستعمال الخارجي بس.
- لا تعطي أي وعد بنتيجة طبية.`;

/** The assistant: who it is, how it talks, a test chat, and its conversations with customers. */
export function Assistant({ canEdit }: { canEdit: boolean }) {
  // Arriving from a page's editor ("save and test"): straight to a test chat as that page.
  const [testPage] = useState(() => new URLSearchParams(location.search).get('test') ?? '');
  const [tab, setTab] = useState<Tab>(testPage ? 'test' : 'profile');
  const [status, setStatus] = useState<Status | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [err, setErr] = useState('');
  /** Several stores: whose assistant this is (the store chosen at the top), and whether it has its own yet. */
  const [store, setStore] = useState<{ name: string; own: boolean } | null>(null);
  useEffect(() => { api<{ profile: Profile; status: Status; store?: { name: string; own: boolean } | null }>('/assistant').then((r) => { setProfile(r.profile); setStatus(r.status); setStore(r.store ?? null); }).catch((e) => setErr(e.message)); }, []);
  return <div className="screen as">
    <header className="screen-h"><div><h1>المساعد الذكي</h1><p>شخصية المساعد اللي بيأكد الطلبات مع الزبائن، وتجربته قبل ما يحكي مع حدا، ومحادثاته كلها.</p>
      {store && profile && <label className="px-check" title="بدون ملف خاص، المتجر بيحكي بالمساعد العام المشترك بين المتاجر">
        <input type="checkbox" checked={store.own} disabled={!canEdit} onChange={async (e) => {
          try {
            const r = e.target.checked ? await api<{ profile: Profile; store: { name: string; own: boolean } }>('/assistant', 'PUT', { ...profile, own: true })
              : confirm(`نرجّع «${store.name}» للمساعد العام؟ ملفه الخاص بينحذف.`) ? await api<{ profile: Profile; store: { name: string; own: boolean } }>('/assistant/own', 'DELETE') : null;
            if (r) { setProfile(r.profile); setStore(r.store); }
          } catch (er) { setErr((er as Error).message); }
        }} /> مساعد خاص لـ«{store.name}» (اسمه وصورته وترحيبه وشخصيته){store.own ? '' : ' — هلأ عم يحكي بالمساعد العام'}</label>}</div></header>
    <div className="as-tabs" role="tablist">
      {([['profile', 'الملف والشخصية', UserRoundCog], ['test', 'جرّبه', Sparkles], ['chats', 'المحادثات', MessagesSquare]] as const).map(([k, l, Icon]) =>
        <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}><Icon size={16} /> {l}</button>)}
    </div>
    {err && <p className="err-text">{err}</p>}
    {!profile || !status ? !err && <div className="spinner" /> : tab === 'profile' ? <ProfileTab status={status} profile={profile} onSaved={setProfile} canEdit={canEdit} />
      : tab === 'test' ? <TestTab status={status} profile={profile} initialPage={testPage} canEdit={canEdit} /> : <ChatsTab canEdit={canEdit} />}
  </div>;
}

function Avatar({ p, size = 44 }: { p: Pick<Profile, 'name' | 'avatar' | 'avatarY'>; size?: number }) {
  return <span className="as-av" style={{ width: size, height: size, fontSize: size * 0.42 }}>{p.avatar ? <img src={p.avatar} alt="" style={{ objectPosition: `50% ${p.avatarY ?? 30}%` }} /> : [...(p.name || 'س')][0]}</span>;
}

function ProfileTab({ status, profile, onSaved, canEdit }: { status: Status; profile: Profile; onSaved: (p: Profile) => void; canEdit: boolean }) {
  const [p, setP] = useState(profile);
  const [busy, setBusy] = useState(''); const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const [ping, setPing] = useState<{ ok: boolean; model?: string; ms?: number; reply?: string; error?: string } | null>(null);
  const set = <K extends keyof Profile>(k: K, v: Profile[K]) => setP({ ...p, [k]: v });
  const clean = (x: Profile) => JSON.stringify({ ...x, quick: x.quick.map((q) => q.trim()).filter(Boolean) });
  const dirty = clean(p) !== clean(profile);
  const save = async () => {
    setBusy('save'); setErr(''); setMsg('');
    try { const r = await api<{ profile: Profile }>('/assistant', 'PUT', { ...p, quick: p.quick.map((q) => q.trim()).filter(Boolean) }); onSaved(r.profile); setP(r.profile); setMsg('انحفظ'); } catch (e) { setErr((e as Error).message); } finally { setBusy(''); }
  };
  const quick = [...p.quick, '', '', '', ''].slice(0, 4);
  const welcome = p.welcome.replaceAll('{الاسم}', p.name);

  return <div className="as-grid">
    <div className="as-col">
      <section className="card">
        <div className="card-h"><div><h3><PlugZap size={17} /> الاتصال بالموديل</h3><small>المفتاح بينحط من «الإعدادات» (المالك بس)، أو من Coolify كـ AI_API_KEY. العنوان بـ Coolify.</small></div></div>
        <dl className="as-kv">
          <dt>المفتاح</dt><dd>{status.configured ? <span className="as-ok"><CheckCircle2 size={15} /> موجود — {status.keySource === 'settings' ? 'من الإعدادات' : 'من Coolify'}</span> : <span className="as-bad"><CircleAlert size={15} /> ناقص: المحادثة مطفية بكل الصفحات</span>}</dd>
          <dt>العنوان <code dir="ltr">AI_BASE_URL</code></dt><dd dir="ltr">{status.base}</dd>
        </dl>
        <div className="row wrap">
          <button type="button" className="btn ghost" disabled={!!busy} onClick={async () => { setBusy('ping'); setPing(null); try { setPing(await api('/assistant/ping', 'POST')); } catch (e) { setPing({ ok: false, error: (e as Error).message }); } finally { setBusy(''); } }}>
            <PlugZap size={15} /> {busy === 'ping' ? 'عم جرّب…' : 'اختبر الاتصال'}</button>
          {ping && (ping.ok ? <span className="as-ok"><CheckCircle2 size={15} /> ردّ خلال {ping.ms} ms: «{ping.reply}»</span> : <span className="as-bad"><CircleAlert size={15} /> {ping.error}</span>)}
        </div>
      </section>

      <section className="card">
        <div className="card-h"><div><h3><UserRoundCog size={17} /> الملف الشخصي</h3><small>هيك بيشوفه الزبون براس المحادثة.</small></div></div>
        <Field label="الاسم" hint="تحت الاسم بيطلع «متصل الآن»، و«يكتب…» وقت الرد، متل الواتساب"><input value={p.name} maxLength={30} onChange={(e) => set('name', e.target.value)} disabled={!canEdit} /></Field>
        <Field label="صورة البروفايل" hint="إذا ما حطيت صورة، بيطلع أول حرف من الاسم"><ImageInput value={p.avatar} onChange={(v) => set('avatar', v)} /></Field>
        {p.avatar && <div className="as-crop">
          <Avatar p={p} size={96} />
          <label className="field"><span className="lbl">مكان الوجه بالصورة</span>
            <input type="range" min={0} max={100} value={p.avatarY} disabled={!canEdit} onChange={(e) => set('avatarY', Number(e.target.value))} aria-label="مكان الوجه بالصورة، من فوق لتحت" />
            <small className="muted">حرّك لحد ما يصير الوجه بنص الدائرة</small></label>
        </div>}
        <Field label="رسالة الترحيب" hint="أول رسالة بعد الطلب. {الاسم} بيتبدّل باسم المساعد."><textarea rows={3} maxLength={600} value={p.welcome} onChange={(e) => set('welcome', e.target.value)} disabled={!canEdit} /></Field>
        <Field label="أزرار الرد السريع مع الترحيب" hint="لحد 4، كل واحد لحد 40 حرف">
          <div className="as-quick">{quick.map((q, i) => <input key={i} value={q} maxLength={40} placeholder={`زر ${i + 1}`} disabled={!canEdit} onChange={(e) => { const n = [...quick]; n[i] = e.target.value; set('quick', n); }} />)}</div>
        </Field>
      </section>

      <section className="card">
        <div className="card-h"><div><h3><Bot size={17} /> الشخصية ومعلومات المتجر</h3><small>اكتب كأنك عم تعرّف موظفة جديدة: مين هي، كيف بتحكي، وشو لازم تعرف عن متجرك.</small></div></div>
        <textarea className="as-persona" rows={10} maxLength={4000} value={p.persona} placeholder={EXAMPLE} onChange={(e) => set('persona', e.target.value)} disabled={!canEdit} />
        <p className="hint">قواعد الأمان ثابتة وما بتتغير من هون: ما بيأكد طلب إلا بموافقة واضحة من الزبون، وما بيخترع أسعار ولا عروض، وبيقول إنه مساعد آلي إذا انسأل. {p.persona.length}/4000</p>
      </section>

      <section className="card">
        <div className="card-h"><div><h3><MessagesSquare size={17} /> مسؤول عن المحادثات</h3></div></div>
        <div className="field"><Toggle on={p.allPages} label="المساعد مسؤول عن كل صفحات الهبوط" onChange={(v) => set('allPages', v)} /></div>
        <p className="hint">{p.allPages ? 'بعد أي طلب، بأي لاندينج، بتفتح المحادثة لحالها.' : 'بتفتح المحادثة بس بالصفحات اللي مشغّل فيها «محادثة التأكيد الذكية» من قسم فورم الطلب بالمحرر.'}</p>
      </section>

      {canEdit && <div className="as-save">
        <button type="button" className="btn primary" disabled={!dirty || !!busy} onClick={save}>{busy === 'save' ? 'عم يحفظ…' : 'احفظ'}</button>
        {dirty && <button type="button" className="btn ghost" onClick={() => setP(profile)}><RotateCcw size={14} /> رجّع</button>}
        {msg && <span className="as-ok">{msg}</span>}{err && <span className="err-text">{err}</span>}
      </div>}
    </div>

    <aside className="as-preview" aria-label="معاينة">
      <small className="muted">هيك بتطلع للزبون</small>
      <div className="as-phone">
        <div className="as-ph-h"><ArrowRight size={20} /><Avatar p={p} size={38} /><div><b>{p.name || '—'}</b><small>متصل الآن</small></div></div>
        <p className="as-ph-ai">مساعدة آلية · بتقدر تطلب موظف بأي وقت</p>
        <div className="as-ph-m"><div className="as-b a"><p>{welcome}</p></div></div>
        {p.quick.some(Boolean) && <div className="as-ph-q">{p.quick.filter(Boolean).map((q) => <span key={q}>{q}</span>)}</div>}
      </div>
    </aside>
  </div>;
}

// ── the test chat: the real engine, a practice order on a real product, nothing sent anywhere ──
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
      for (const l of chunk.split('\n')) { if (l.startsWith('event:')) ev = l.slice(6).trim(); else if (l.startsWith('data:')) data += l.slice(5).trim(); }
      if (data) { try { on(ev, JSON.parse(data)); } catch { /* skipped */ } }
    }
  }
}

type Line = { kind: 'user' | 'assistant' | 'tool' | 'note' | 'card'; text: string; ok?: boolean; detail?: string; images?: Pic[] };

function TestTab({ status, profile, initialPage, canEdit }: { status: Status; profile: Profile; initialPage: string; canEdit: boolean }) {
  const [blocked, setBlocked] = useState(false);
  const [products, setProducts] = useState<{ id: string; name: string; status: string }[] | null>(null);
  const [productId, setProductId] = useState('');
  // A landing page brings its own product and its own assistant (name, photo, welcome, instructions).
  const [pages, setPages] = useState<{ id: string; name: string; productId: string | null }[]>([]);
  const [pageId, setPageId] = useState(initialPage);
  const [agent, setAgent] = useState<{ name: string; avatar: string; avatarY: number } | null>(null);
  const autoStarted = useRef(false);
  useEffect(() => { api<any>('/pages').then((r) => setPages((r.pages ?? r).filter((p: any) => p.productId))).catch(() => {}); }, []);
  const [id, setId] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [quick, setQuick] = useState<string[]>([]);
  const [order, setOrder] = useState<any>(null);
  const [state, setState] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => { api<{ products: any[] }>('/products').then((r) => { const list = r.products.filter((x) => x.status === 'ACTIVE'); setProducts(list); setProductId(list[0]?.id ?? ''); }).catch((e) => setErr(e.message)); }, []);
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [lines]);

  const start = async () => {
    setErr(''); setBusy(true);
    try {
      const r = await api<{ id: string }>('/assistant/test', 'POST', pageId ? { pageId } : { productId });
      const v = await api<any>(`/assistant/test/${r.id}`);
      setId(r.id); setLines(v.messages.map((m: any) => ({ kind: m.role, text: m.text, images: m.images }))); setQuick(v.quick); setOrder(v.sandboxOrder); setState(v.state); setBlocked(!!v.blocked); setAgent(v.agent); setDetails('');
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  useEffect(() => { if (initialPage && status.configured && !autoStarted.current) { autoStarted.current = true; void start(); } }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [details, setDetails] = useState('');
  const send = async (t: string) => {
    t = t.trim(); if (!t || busy || !id) return;
    setBusy(true); setQuick([]); setText(''); setErr('');
    const add = (l: Line) => setLines((x) => [...x, l]);
    add({ kind: 'user', text: t });
    // The bubble being written is always the last line; the updater stays pure (StrictMode runs it twice).
    let streaming = false;
    const setLast = (s: string) => {
      if (!streaming) { streaming = true; add({ kind: 'assistant', text: s }); return; }
      setLines((x) => [...x.slice(0, -1), { kind: 'assistant', text: s }]);
    };
    let buf = '';
    try {
      const r = await fetch(`/admin-api/assistant/test/${id}/messages`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: t }) });
      if (!r.ok || !r.body) { const j = await r.json().catch(() => ({})); throw new Error(j.error || 'ما انبعتت'); }
      await readSSE(r.body, (ev, d) => {
        if (ev === 'start') { streaming = false; buf = ''; }
        else if (ev === 'delta') { buf += d.t; setLast(buf.split('[[')[0].trimEnd()); }
        else if (ev === 'bubble') { setLast(d.text); setQuick(d.quick ?? []); streaming = false; buf = ''; }
        else if (ev === 'images') { add({ kind: 'assistant', text: '', images: d.images }); streaming = false; buf = ''; }
        else if (ev === 'tool_done') add({ kind: 'tool', text: TOOL_AR[d.name] ?? d.name, ok: d.ok, detail: d.ok ? d.args : `${d.args}\n${d.error}` });
        else if (ev === 'order') setOrder((o: any) => ({ ...o, ...d, customer: { ...(o?.customer ?? {}), city: d.city, address: d.address } }));
        else if (ev === 'confirmed') { add({ kind: 'card', text: `تأكد الطلب التجريبي ${d.orderNumber}` }); setOrder((o: any) => ({ ...o, ...d, confirmationStatus: 'CONFIRMED' })); }
        else if (ev === 'details') setDetails(d.details);
        else if (ev === 'error') add({ kind: 'note', text: d.message });
        else if (ev === 'done') setState(d.state);
      });
      const v = await api<any>(`/assistant/test/${id}`); setOrder(v.sandboxOrder); setState(v.state); setBlocked(!!v.blocked);
    } catch (e) { add({ kind: 'note', text: (e as Error).message }); } finally { setBusy(false); }
  };

  if (!status.configured) return <div className="empty"><CircleAlert size={28} /><b>المفتاح ناقص</b><p>المالك بيحط مفتاح الموديل من «الإعدادات» ← «مفتاح الذكاء الاصطناعي» (أو <code dir="ltr">AI_API_KEY</code> بـ Coolify)، وبعدين جرّب هون.</p></div>;
  return <div className="as-grid">
    <div className="as-col">
      <section className="card as-test">
        <div className="row wrap as-test-bar">
          <select value={pageId} onChange={(e) => setPageId(e.target.value)} aria-label="جرّب كصفحة هبوط">
            <option value="">بدون صفحة (الشخصية العامة)</option>
            {pages.map((x) => <option key={x.id} value={x.id}>صفحة: {x.name}</option>)}</select>
          {!pageId && <select value={productId} onChange={(e) => setProductId(e.target.value)} aria-label="المنتج" disabled={!products}>
            {(products ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}
          <button type="button" className="btn primary" disabled={(!pageId && !productId) || busy} onClick={start}>{id ? <><RotateCcw size={15} /> محادثة جديدة</> : <><Sparkles size={15} /> ابدأ تجربة</>}</button>
          {state && <StateTag state={state} blocked={blocked} />}
          {blocked && canEdit && <UnblockButton chatId={id} onDone={async () => { const v = await api<any>(`/assistant/test/${id}`); setState(v.state); setBlocked(!!v.blocked); setLines((x) => [...x, { kind: 'note', text: 'انفك الحظر: المساعد رح يرد من جديد.' }]); }} />}
        </div>
        <p className="hint">تجربة على طلب تمريني بمنتج حقيقي وأسعار حقيقية من نظام الطلبات. ما بينكتب أي طلب، وما بيوصل شي للتلجرام.</p>
        {err && <p className="err-text">{err}</p>}
        {id && <>
          <div className="as-log" ref={log}>
            {lines.map((l, i) => l.kind === 'tool'
              ? <details key={i} className={`as-tool ${l.ok ? '' : 'bad'}`}><summary><Wrench size={13} /> {l.text}{l.ok ? '' : ' — انرفض'}</summary><pre dir="ltr">{l.detail}</pre></details>
              : l.kind === 'card' ? <div key={i} className="as-card"><CheckCircle2 size={16} /> {l.text}</div>
              : l.kind === 'note' ? <div key={i} className="as-note">{l.text}</div>
              : l.images ? <div key={i} className="as-b a"><Gallery images={l.images} /></div>
              : <div key={i} className={`as-b ${l.kind === 'user' ? 'u' : 'a'}`}><p>{l.text || '…'}</p></div>)}
            {busy && <div className="as-b a as-typing"><span /><span /><span /></div>}
          </div>
          {quick.length > 0 && <div className="as-ph-q live">{quick.map((q) => <button key={q} type="button" disabled={busy} onClick={() => send(q)}>{q}</button>)}</div>}
          <form className="as-input" onSubmit={(e) => { e.preventDefault(); send(text); }}>
            <textarea rows={1} value={text} placeholder="اكتب متل ما بيكتب الزبون…" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(text); } }} />
            <button type="submit" className="btn primary" disabled={busy || !text.trim()} aria-label="إرسال"><Send size={16} /></button>
          </form>
        </>}
      </section>
    </div>
    <aside className="as-preview">
      <section className="card">
        <h3>الطلب التمريني</h3>
        {order ? <dl className="as-kv">
          <dt>الرقم</dt><dd dir="ltr">{order.orderNumber}</dd>
          <dt>الحالة</dt><dd>{order.confirmationStatus}</dd>
          <dt>المنتج</dt><dd>{order.items?.[0]?.name} · {order.items?.[0]?.offerName}</dd>
          <dt>عند الاستلام</dt><dd>{order.cod} {order.currency}</dd>
          <dt>التوصيل</dt><dd>{order.deliveryIncluded ? 'مشمول' : order.feeKnown === false ? 'غير معروف' : order.deliveryFee}</dd>
          <dt>العنوان</dt><dd>{order.customer?.city} - {order.customer?.address}</dd>
          {details && <><dt>تفاصيل محفوظة</dt><dd>{details}</dd></>}
        </dl> : <p className="muted">ابدأ تجربة ليطلع الطلب هون.</p>}
        <p className="hint">جرّب: غيّر العنوان، اطلب كمية تانية، قول «يمكن» بدل «إي»، اطلب موظف. تحت كل رد بتشوف شو عمل المساعد.</p>
      </section>
      <section className="card"><h3><Avatar p={agent ? { ...profile, ...agent } : profile} size={28} /> {agent?.name ?? profile.name}</h3><small className="muted">{pageId ? 'بشخصية هالصفحة وتعليماتها (من المسودة، حتى قبل النشر). عدّلها من زر «شخصية الصفحة» بالمحرر.' : 'بيستعمل الملف والشخصية العامة. عدّلهم من «الملف والشخصية» واحفظ، وبعدين ابدأ محادثة جديدة.'}</small></section>
    </aside>
  </div>;
}

// ── the log of real conversations ──
function ChatsTab({ canEdit }: { canEdit: boolean }) {
  const [data, setData] = useState<{ counts: Record<string, number>; blocked: number; chats: any[] } | null>(null);
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState<any>(null);
  const [err, setErr] = useState('');
  const load = () => api(`/chats${filter ? `?state=${filter}` : ''}`).then(setData).catch((e) => setErr(e.message));
  useEffect(() => { setData(null); void load(); }, [filter]); // eslint-disable-line react-hooks/exhaustive-deps
  const show = async (chatId: string) => { try { setOpen(await api(`/chats/${chatId}`)); } catch (e) { setErr((e as Error).message); } };
  const total = data ? Object.values(data.counts).reduce((a, b) => a + b, 0) : 0;
  return <div className="as-chats">
    {data && <div className="as-stats">
      <div><small>محادثات آخر 30 يوم</small><b>{total}</b></div>
      <div className="ok"><small>تأكدت</small><b>{data.counts.CONFIRMED ?? 0}</b></div>
      <div className="bad"><small>انلغت</small><b>{data.counts.REJECTED ?? 0}</b></div>
      <div className="warn"><small>بدها موظف أو اتصال</small><b>{(data.counts.HUMAN_HANDOFF ?? 0) + (data.counts.CALLBACK_REQUESTED ?? 0)}</b></div>
    </div>}
    <div className="seg wide as-filter" role="radiogroup" aria-label="الحالة">
      {[['', 'الكل'], ['CONFIRMED', 'تأكدت'], ['HUMAN_HANDOFF', 'طلب موظف'], ['CALLBACK_REQUESTED', 'طلب اتصال'], ['REJECTED', 'انلغت'], ['WAITING_FOR_CUSTOMER', 'بانتظار الزبون'], ...(data?.blocked || filter === 'BLOCKED' ? [['BLOCKED', `محظورة (${data?.blocked ?? 0})`]] : [])].map(([k, l]) =>
        <button key={k} type="button" role="radio" aria-checked={filter === k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{l}</button>)}
    </div>
    {err && <p className="err-text">{err}</p>}
    {!data ? <div className="spinner" /> : !data.chats.length ? <div className="empty"><MessagesSquare size={28} /><b>ما في محادثات لسا</b><p>بتطلع هون أول ما زبون يحكي مع المساعد بعد طلبه.</p></div>
      : <table className="tbl as-tbl"><thead><tr><th>الوقت</th><th>الطلب</th><th>الزبون</th><th>الصفحة</th><th>رسائل</th><th>الحالة</th></tr></thead><tbody>
        {data.chats.map((c) => <tr key={c.id} onClick={() => show(c.id)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && show(c.id)}>
          <td>{when(c.createdAt)}</td><td dir="ltr">{c.orderNumber}</td><td>{c.customer}{c.details && <small className="as-details">📝 {c.details}</small>}</td><td>{c.page}</td><td>{c.messages}</td>
          <td><StateTag state={c.state} blocked={c.blocked} /></td></tr>)}
      </tbody></table>}
    {open && <div className="as-drawer" role="dialog" aria-modal="true" aria-label={`محادثة الطلب ${open.orderNumber}`} onClick={(e) => e.target === e.currentTarget && setOpen(null)}>
      <div className="as-drawer-p">
        <div className="as-drawer-h"><div><b dir="ltr">{open.orderNumber}</b> <StateTag state={open.state} />{open.blocked && <> <StateTag state="" blocked /></>}
          <small className="muted">{open.order?.customer?.name} · {open.order?.customer?.city} · {open.order?.cod} {open.order?.currency}</small>
          {open.details && <small className="as-details">📝 {open.details}</small>}
          {open.blocked && <small className="muted">المساعد وقف يرد بعد 10 رسائل ورا بعض خارج الموضوع. الطلب ما تغيّر.</small>}
          {open.blocked && canEdit && <UnblockButton chatId={open.id} onDone={async () => { setOpen(await api(`/chats/${open.id}`)); void load(); }} />}</div>
          <button type="button" className="tb-btn" aria-label="إغلاق" onClick={() => setOpen(null)}><X size={18} /></button></div>
        <div className="as-log">
          {open.messages.map((m: any, i: number) => m.kind === 'tool' ? <div key={i} className="as-tool flat"><Wrench size={13} /> <span dir="ltr">{m.text}</span></div>
            : m.kind === 'result' ? <details key={i} className="as-tool"><summary>النتيجة</summary><pre dir="ltr">{m.text}</pre></details>
            : m.kind === 'note' ? <div key={i} className="as-note">{m.text}</div>
            : m.kind === 'images' ? <div key={i} className="as-b a"><Gallery images={m.images ?? []} /><time>{new Date(m.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</time></div>
            : <div key={i} className={`as-b ${m.kind === 'user' ? 'u' : 'a'}`}><p>{m.text}</p><time>{new Date(m.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</time></div>)}
        </div>
      </div>
    </div>}
  </div>;
}

import { useEffect, useState } from 'react';
import { Bot, CheckCircle2, RefreshCw, Send, Unplug } from 'lucide-react';
import { api, fmt } from './api.ts';
import { Toggle } from './Fields.tsx';

interface Tg {
  connected: boolean; bot: string; tokenHint: string; chatId: string; chatTitle: string; threadId: number | null; threadName: string;
  enabled: boolean; customer: boolean; week: { sent: number; pending: number; failed: number }; lastError: string;
  /** The store this bot belongs to: each store has its own (the store picker at the top chooses which). */
  storeName?: string;
}
interface Chat { chatId: string; title: string; type: string; forum: boolean; threads: { id: number; name: string }[] }

/** Settings card: a Telegram bot posts every new order into a group, in one topic when the group has topics. */
export function TelegramCard() {
  const [t, setT] = useState<Tg | null>(null);
  const [token, setToken] = useState('');
  const [chats, setChats] = useState<Chat[] | null>(null);
  const [manual, setManual] = useState(false);
  const [link, setLink] = useState('');
  const [form, setForm] = useState({ chatId: '', chatTitle: '', threadId: '', threadName: '' });
  const [busy, setBusy] = useState(''); const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const load = () => api<Tg>('/telegram').then((r) => { setT(r); setForm({ chatId: r.chatId, chatTitle: r.chatTitle, threadId: r.threadId ? String(r.threadId) : '', threadName: r.threadName }); });
  useEffect(() => { load().catch((e) => setErr(e.message)); }, []);
  const run = async (key: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(key); setErr(''); setMsg('');
    try { await fn(); if (ok) setMsg(ok); } catch (e) { setErr((e as Error).message); } finally { setBusy(''); }
  };
  const save = (body: object, ok?: string) => run('save', async () => setT(await api('/telegram', 'PUT', body)), ok);
  if (!t) return <section className="card"><h3>تيليجرام</h3>{err ? <p className="err-text">{err}</p> : <div className="spinner" />}</section>;
  const chat = chats?.find((c) => c.chatId === form.chatId);

  return <section className="card tg-card">
    <div className="card-h"><div><h3><Bot size={17} /> بوت تيليجرام للطلبات</h3><small>كل طلب جديد بيوصل لمجموعتك، وعلى توبك معيّن إذا المجموعة فيها توبكات.{t.storeName ? <> لمتجر <b>«{t.storeName}»</b> بس: كل متجر إله بوته، بدّل المتجر من فوق.</> : null}</small></div>
      {t.connected && <Toggle on={t.enabled} label={t.enabled ? 'شغّال' : 'موقوف'} onChange={(v) => save({ enabled: v }, v ? 'تشغّل' : 'توقف')} />}</div>

    <ol className="tg-steps">
      <li className={t.connected ? 'done' : ''}>
        <b>اعمل بوت وحط التوكن</b>
        <small>بتيليجرام افتح <span dir="ltr">@BotFather</span> واكتب <code dir="ltr">/newbot</code>، وانسخ التوكن اللي بيعطيك ياه.</small>
        {t.connected && <p className="tg-ok"><CheckCircle2 size={15} /> مربوط بالبوت <b dir="ltr">@{t.bot}</b> <small dir="ltr">{t.tokenHint}</small></p>}
        <div className="row"><input dir="ltr" type="password" autoComplete="off" placeholder={t.connected ? 'توكن جديد (اختياري)' : '123456789:AA…'} value={token} onChange={(e) => setToken(e.target.value)} />
          <button type="button" className="btn primary" disabled={!token.trim() || !!busy} onClick={() => save({ token }, 'التوكن انحفظ').then(() => setToken(''))}>{busy === 'save' ? '…' : 'احفظ'}</button></div>
      </li>
      <li className={t.chatId ? 'done' : ''}>
        <b>ضيف البوت للمجموعة واختار التوبك</b>
        <small>ضيف البوت للمجموعة وخلّيه مشرف. بعدين بالتوبك اللي بدك الطلبات توصل عليه، اكبس على أي رسالة (أو كليك يمين) واختار «نسخ رابط الرسالة»، والصقه هون.</small>
        <div className="row"><input dir="ltr" placeholder="https://t.me/c/1234567890/12/345" value={link} onChange={(e) => setLink(e.target.value)} aria-label="رابط رسالة من التوبك" />
          <button type="button" className="btn primary" disabled={!t.connected || !link.trim() || !!busy} onClick={() => run('link', async () => { setT(await api('/telegram/link', 'POST', { link })); setLink(''); }, 'المجموعة والتوبك انحفظوا')}>{busy === 'link' ? '…' : 'احفظ'}</button></div>
        <small className="muted">أو خلّينا نلاقيها لحالنا: اكتب رسالة بالتوبك وبعدين اكبس «جيب المجموعات».</small>
        <div className="row wrap">
          <button type="button" className="btn ghost" disabled={!t.connected || !!busy} onClick={() => run('discover', async () => { const r = await api('/telegram/discover', 'POST'); setChats(r.chats); if (!r.chats.length) setErr(r.privateOnly ? 'البوت شاف رسائل خاصة بس، ولا رسالة من مجموعة. خلّيه مشرف بالمجموعة واكتب رسالة جديدة، أو الصق رابط رسالة فوق.' : 'البوت ما شاف ولا رسالة من مجموعة. تيليجرام ما بيوصّل للبوت رسائل المجموعة إلا إذا كان مشرف، والأسهل تلصق رابط رسالة من التوبك فوق.'); })}><RefreshCw size={15} /> {busy === 'discover' ? 'عم دوّر…' : 'جيب المجموعات'}</button>
          <button type="button" className="link-btn" onClick={() => setManual(!manual)}>{manual ? 'اختار من القائمة' : 'بدخل الأرقام بإيدي'}</button>
        </div>
        {!manual && chats && chats.length > 0 && <div className="tg-pick">
          <select value={form.chatId} onChange={(e) => { const c = chats.find((x) => x.chatId === e.target.value); setForm({ chatId: e.target.value, chatTitle: c?.title ?? '', threadId: '', threadName: '' }); }} aria-label="المجموعة">
            <option value="">اختار المجموعة</option>{chats.map((c) => <option key={c.chatId} value={c.chatId}>{c.title}{c.forum ? ' (فيها توبكات)' : ''}</option>)}</select>
          {chat?.forum && <select value={form.threadId} onChange={(e) => setForm({ ...form, threadId: e.target.value, threadName: chat.threads.find((x) => String(x.id) === e.target.value)?.name ?? '' })} aria-label="التوبك">
            <option value="">التوبك العام</option>{chat.threads.map((th) => <option key={th.id} value={th.id}>{th.name}</option>)}</select>}
          {chat?.forum && chat.threads.length === 0 && <small className="hint">ما شفنا رسالة بأي توبك. اكتب رسالة بالتوبك اللي بدك ياه وارجع جيب المجموعات.</small>}
        </div>}
        {manual && <div className="grid2">
          <label className="field"><span className="lbl">رقم المجموعة</span><input dir="ltr" placeholder="-1001234567890" value={form.chatId} onChange={(e) => setForm({ ...form, chatId: e.target.value })} /></label>
          <label className="field"><span className="lbl">رقم التوبك (اختياري)</span><input dir="ltr" placeholder="12" value={form.threadId} onChange={(e) => setForm({ ...form, threadId: e.target.value })} /></label>
        </div>}
        {(form.chatId !== t.chatId || form.threadId !== (t.threadId ? String(t.threadId) : '')) && form.chatId &&
          <button type="button" className="btn primary" disabled={!!busy} onClick={() => save({ chatId: form.chatId, chatTitle: form.chatTitle, threadId: form.threadId || null, threadName: form.threadName }, 'المجموعة انحفظت')}>احفظ المجموعة</button>}
        {t.chatId && <p className="tg-ok"><CheckCircle2 size={15} /> بيبعت على <b>{t.chatTitle || t.chatId}</b>{t.threadId ? <> · توبك <b>{t.threadName || t.threadId}</b></> : ''}</p>}
      </li>
      <li className={t.enabled ? 'done' : ''}>
        <b>جرّب وشغّل</b>
        <div className="field"><Toggle on={t.customer} label="ابعت اسم الزبون ورقمه وعنوانه" onChange={(v) => save({ customer: v })} /></div>
        <small>إذا طفيتها، بتوصل الرسالة بالمنتج والقيمة والمدينة بس. بيانات الزبون بتنحفظ بتيليجرام، فخلّي المجموعة خاصة.</small>
        <div className="row wrap">
          <button type="button" className="btn ghost" disabled={!t.connected || !t.chatId || !!busy} onClick={() => run('test', () => api('/telegram/test', 'POST'), 'وصلت رسالة التجربة؟ شوف المجموعة')}><Send size={15} /> {busy === 'test' ? 'عم يبعت…' : 'ابعت رسالة تجربة'}</button>
          {!t.enabled && <button type="button" className="btn primary" disabled={!t.connected || !t.chatId || !!busy} onClick={() => save({ enabled: true }, 'تشغّل، كل طلب جديد رح يوصل للمجموعة')}>شغّل</button>}
        </div>
      </li>
    </ol>
    {msg && <p className="tg-msg">{msg}</p>}{err && <p className="err-text">{err}</p>}
    {t.connected && <div className="tg-foot">
      <small>آخر 7 أيام: {fmt(t.week.sent)} انبعتت{t.week.pending ? ` · ${fmt(t.week.pending)} بالانتظار` : ''}{t.week.failed ? ` · ${fmt(t.week.failed)} فشلت` : ''}</small>
      {t.lastError && <small className="err-text">آخر خطأ: {t.lastError}</small>}
      <button type="button" className="link-btn danger-link" onClick={() => { if (confirm('فصل البوت؟ ما رح توصل طلبات للمجموعة.')) run('off', async () => { setT(await api('/telegram', 'DELETE')); setChats(null); }); }}><Unplug size={14} /> افصل البوت</button>
    </div>}
  </section>;
}

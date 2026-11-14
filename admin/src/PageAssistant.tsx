import { useEffect, useState } from 'react';
import { BookOpen, Bot, Plus, Sparkles, Trash2, UserRoundCog, Wand2, X } from 'lucide-react';
import { api } from './api.ts';
import { Field, ImageInput } from './Fields.tsx';

export interface AiInfo { description?: string; features?: string; usage?: string; ingredients?: string; shipping?: string; warranty?: string; faq?: { q: string; a: string }[] }
export interface PageAi { aiChat?: boolean; aiName?: string; aiAvatar?: string; aiAvatarY?: number; aiWelcome?: string; aiPrompt?: string; aiInfo?: AiInfo }
interface General { allPages: boolean; configured: boolean; name: string; avatar: string; avatarY: number; welcome: string }

/** Ready starting points: the owner edits them to the real sizes, colours and rules of the product. */
const TEMPLATES: [string, string][] = [
  ['ملابس', `هالصفحة لبيع ملابس.
- قبل ما تأكد الطلب، اسأل الزبون عن المقاس واللون.
- المقاسات المتوفرة: S, M, L, XL, XXL (عدّلها).
- الألوان المتوفرة: أسود، أبيض، كحلي (عدّلها).
- إذا ما بيعرف مقاسه، اسأله عن طوله ووزنه واقترحله مقاس، وقلّه إن التبديل متاح إذا ما ناسبه (إذا عندكم تبديل).
- بعد ما يختار، احفظ المقاس واللون، وذكّره فيهم بملخص الطلب.`],
  ['كريمات وعناية', `هالصفحة لمستحضر عناية (كريم/سيروم).
- جاوب عن طريقة الاستعمال ومدة النتيجة من معلومات المنتج بس.
- لا تعطي أي وعد بنتيجة طبية أو علاج.
- إذا الزبون عنده حساسية أو حمل أو حالة صحية، انصحه يسأل طبيب قبل الاستعمال.
- إذا سأل عن نوع بشرته، اسأله عنها واحكيله إذا المنتج مناسب حسب معلومات المنتج.`],
  ['أجهزة', `هالصفحة لجهاز إلكتروني.
- جاوب عن المواصفات من معلومات المنتج بس، وما تخترع مواصفات.
- إذا في أكتر من لون أو موديل، اسأل الزبون شو بدو واحفظه.
- إذا سأل عن الضمان: (اكتب مدة الضمان وشروطه هون).`],
  ['عطور', `هالصفحة لعطر.
- إذا في أكتر من حجم أو نوع، اسأل الزبون شو بدو واحفظه.
- وصف الريحة من معلومات المنتج بس.
- إذا الطلب هدية، اسأله إذا بدو تغليف هدية (إذا متوفر عندكم).`],
];

function useGeneral() {
  const [g, setG] = useState<General | null>(null);
  useEffect(() => { api('/assistant').then((r) => setG({ ...r.profile, configured: r.status.configured })).catch(() => {}); }, []);
  return g;
}

/** In the editor's top bar: the page's assistant switch, and its own persona. */
export function PageAssistant({ value, onPatch, onTest, fromPage }: { value: PageAi; onPatch: (p: PageAi, note?: string) => void; onTest: () => void; fromPage: () => AiInfo }) {
  const g = useGeneral();
  const [open, setOpen] = useState(false);
  const forced = !!g?.allPages;
  const active = !!value.aiChat || forced;
  const name = value.aiName?.trim() || g?.name || 'المساعد';
  const title = forced ? 'مشغّل لكل الصفحات من صفحة «المساعد الذكي»'
    : g && !g.configured ? 'مفتاح الموديل ناقص (AI_API_KEY)، فالمحادثة ما رح تفتح لحد ما ينضاف'
    : active ? `بعد ما الزبون يضغط على زر الطلب، بتفتح محادثة مع ${name} لتأكيد الطلب` : 'شغّل محادثة تأكيد الطلب بالذكاء الاصطناعي بهالصفحة';
  return <>
    <span className="ai-group">
      <button type="button" role="switch" aria-checked={active} className={`ai-chip ${active ? 'on' : ''} ${g && !g.configured ? 'warn' : ''}`} disabled={forced} title={title}
        onClick={() => onPatch({ aiChat: !value.aiChat }, !value.aiChat ? 'تشغّل المساعد الذكي. اضغط «نشر» ليشتغل على الصفحة' : 'انطفى المساعد الذكي. اضغط «نشر» ليطبّق على الصفحة')}>
        <Bot size={15} /><span>المساعد الذكي</span><i className="ai-knob" aria-hidden="true" />
      </button>
      <button type="button" className="ai-persona" title="شخصية المساعد بهالصفحة" aria-label="شخصية المساعد بهالصفحة" onClick={() => setOpen(true)}><UserRoundCog size={16} /></button>
    </span>
    {open && <PersonaModal value={value} general={g} onPatch={onPatch} onTest={onTest} fromPage={fromPage} onClose={() => setOpen(false)} />}
  </>;
}

const INFO_FIELDS: [keyof Omit<AiInfo, 'faq'>, string, string, number][] = [
  ['description', 'وصف المنتج', 'شو هو المنتج، ولمين، وشو بيميّزه', 3000],
  ['features', 'المميزات والفوائد', 'كل ميزة بسطر', 2000],
  ['usage', 'طريقة الاستعمال', 'كيف ومتى وقديش', 2000],
  ['ingredients', 'المكونات أو المواصفات', 'المكونات، المقاسات، الخامة، الأبعاد، القياسات…', 2000],
  ['shipping', 'التوصيل', 'المدة والمناطق وطريقة الدفع (بدون أسعار: الأسعار من نظام الطلبات)', 1000],
  ['warranty', 'الضمان والاسترجاع والتبديل', 'شروطه ومدته', 1000],
];
const blankInfo = (i?: AiInfo): AiInfo => ({ description: '', features: '', usage: '', ingredients: '', shipping: '', warranty: '', faq: [], ...(i ?? {}) });

function PersonaModal({ value, general, onPatch, onTest, onClose, fromPage }: { value: PageAi; general: General | null; onPatch: (p: PageAi, note?: string) => void; onTest: () => void; onClose: () => void; fromPage: () => AiInfo }) {
  const [tab, setTab] = useState<'who' | 'info'>('who');
  const [v, setV] = useState<PageAi>({ aiName: value.aiName ?? '', aiAvatar: value.aiAvatar ?? '', aiAvatarY: value.aiAvatarY ?? 30, aiWelcome: value.aiWelcome ?? '', aiPrompt: value.aiPrompt ?? '', aiInfo: blankInfo(value.aiInfo) });
  const set = (k: keyof PageAi, x: unknown) => setV({ ...v, [k]: x });
  const info = v.aiInfo!;
  const setInfo = (k: keyof AiInfo, x: unknown) => setV({ ...v, aiInfo: { ...info, [k]: x } });
  const faq = info.faq ?? [];
  // Fills only what is still empty: nothing the owner already wrote is overwritten.
  const fill = () => {
    const got = fromPage();
    const next = { ...info };
    for (const [k] of INFO_FIELDS) if (!next[k]?.trim() && got[k]?.trim()) next[k] = got[k];
    const have = new Set(faq.map((f) => f.q.trim()));
    next.faq = [...faq, ...(got.faq ?? []).filter((f) => !have.has(f.q.trim()))].slice(0, 20);
    setV({ ...v, aiInfo: next });
  };
  const filled = INFO_FIELDS.filter(([k]) => info[k]?.trim()).length + (faq.some((f) => f.q && f.a) ? 1 : 0);
  const name = v.aiName?.trim() || general?.name || 'سارة';
  const avatar = v.aiAvatar || general?.avatar || '';
  const avatarY = v.aiAvatar ? v.aiAvatarY ?? 30 : general?.avatarY ?? 30;
  const save = (after?: () => void) => {
    const clean = { ...v, aiInfo: { ...info, faq: faq.filter((f) => f.q.trim() && f.a.trim()) } };
    onPatch(clean, 'انحفظ المساعد ومعلومات المنتج لهالصفحة. اضغط «نشر» ليشتغل للزباين'); onClose(); after?.();
  };
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [onClose]);

  return <div className="modal-bg" onClick={onClose}>
    <div className="modal ai-modal" role="dialog" aria-modal="true" aria-label="شخصية المساعد بهالصفحة" onClick={(e) => e.stopPropagation()}>
      <header><h3><UserRoundCog size={17} /> شخصية المساعد بهالصفحة</h3><button type="button" className="icon-btn" aria-label="إغلاق" onClick={onClose}><X size={16} /></button></header>
      <div className="ai-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'who'} className={tab === 'who' ? 'on' : ''} onClick={() => setTab('who')}><UserRoundCog size={15} /> الشخصية</button>
        <button type="button" role="tab" aria-selected={tab === 'info'} className={tab === 'info' ? 'on' : ''} onClick={() => setTab('info')}><BookOpen size={15} /> معلومات المنتج{filled ? <em>{filled}</em> : null}</button>
      </div>
      {tab === 'info' ? <>
        <p className="hint">هون بتكتب كل شي بدك المساعد يعرفه عن منتج هالصفحة. بيجاوب الزبون منها، وما بيخترع شي مش مكتوب. الأسعار والعروض دايمًا من نظام الطلبات.</p>
        <button type="button" className="btn ghost ai-fill" onClick={fill}><Wand2 size={15} /> املأ من محتوى الصفحة</button>
        {INFO_FIELDS.map(([k, l, h, max]) => <Field key={k} label={l} hint={h}><textarea rows={k === 'description' ? 4 : 3} maxLength={max} value={info[k] ?? ''} onChange={(e) => setInfo(k, e.target.value)} /></Field>)}
        <div className="field"><span className="lbl">أسئلة وأجوبة</span>
          {faq.map((f, i) => <div key={i} className="ai-faq">
            <input placeholder="السؤال" maxLength={200} value={f.q} onChange={(e) => setInfo('faq', faq.map((x, j) => (j === i ? { ...x, q: e.target.value } : x)))} />
            <textarea rows={2} placeholder="الجواب" maxLength={800} value={f.a} onChange={(e) => setInfo('faq', faq.map((x, j) => (j === i ? { ...x, a: e.target.value } : x)))} />
            <button type="button" className="icon-btn" aria-label="احذف السؤال" onClick={() => setInfo('faq', faq.filter((_, j) => j !== i))}><Trash2 size={14} /></button>
          </div>)}
          {faq.length < 20 && <button type="button" className="link-btn" onClick={() => setInfo('faq', [...faq, { q: '', a: '' }])}><Plus size={14} /> سؤال جديد</button>}
        </div>
      </> : <>
      <p className="hint">كل خانة بتتركها فاضية بتاخد قيمتها من صفحة «المساعد الذكي» العامة.</p>
      <div className="ai-who">
        <span className="as-av" style={{ width: 56, height: 56, fontSize: 24 }}>{avatar ? <img src={avatar} alt="" style={{ objectPosition: `50% ${avatarY}%` }} /> : [...name][0]}</span>
        <div><b>{name}</b><small>متصل الآن</small></div>
      </div>
      <Field label="اسم المساعد بهالصفحة"><input value={v.aiName} maxLength={30} placeholder={general?.name ?? 'سارة'} onChange={(e) => set('aiName', e.target.value)} /></Field>
      <Field label="صورته بهالصفحة"><ImageInput value={v.aiAvatar ?? ''} onChange={(x) => set('aiAvatar', x)} /></Field>
      {v.aiAvatar && <label className="field"><span className="lbl">مكان الوجه بالصورة</span><input type="range" min={0} max={100} value={v.aiAvatarY ?? 30} onChange={(e) => set('aiAvatarY', Number(e.target.value))} /></label>}
      <Field label="رسالة الترحيب بهالصفحة" hint="{الاسم} بيتبدّل باسم المساعد"><textarea rows={3} maxLength={600} value={v.aiWelcome} placeholder={general?.welcome} onChange={(e) => set('aiWelcome', e.target.value)} /></Field>
      <Field label="تعليمات خاصة بهالمنتج" hint="شو لازم يسأل ويعرف عن منتج هالصفحة. مثلًا الملابس: المقاسات والألوان.">
        <div className="ai-tpl">{TEMPLATES.map(([k, t]) => <button key={k} type="button" className="pill-btn" onClick={() => set('aiPrompt', v.aiPrompt?.trim() ? `${v.aiPrompt}\n\n${t}` : t)}><Sparkles size={12} /> {k}</button>)}</div>
        <textarea className="ai-prompt" rows={9} maxLength={3000} value={v.aiPrompt} placeholder="مثلًا: هالصفحة لبيع جاكيت شتوي. اسأل عن المقاس (M, L, XL) واللون (أسود، زيتي)…" onChange={(e) => set('aiPrompt', e.target.value)} />
        <small className="muted">{v.aiPrompt?.length ?? 0}/3000 · قواعد الأمان ثابتة وما بتتغير من هون.</small>
      </Field>
      </>}
      <div className="row wrap ai-actions">
        <button type="button" className="btn primary" onClick={() => save()}>احفظ</button>
        <button type="button" className="btn ghost" title="بيحفظ وبيفتح محادثة تجريبية بشخصية هالصفحة ومنتجها" onClick={() => save(onTest)}><Sparkles size={15} /> احفظ وجرّب</button>
        <button type="button" className="btn ghost" onClick={onClose}>إلغاء</button>
      </div>
    </div>
  </div>;
}

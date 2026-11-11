import { useEffect, useState } from 'react';
import { Scale } from 'lucide-react';
import { api } from './api.ts';
import { Field, Toggle } from './Fields.tsx';
import { FONTS, FONT_BUDGET_KB, FONT_KIND_LABEL, fontPairKb, type FontKind } from '../../src/shared/fonts.ts';
import type { Theme } from '../../src/shared/sections.ts';

const KINDS = Object.keys(FONT_KIND_LABEL) as FontKind[];

function FontSelect({ value, onChange, heading }: { value: string; onChange: (v: string) => void; heading?: boolean }) {
  return <select value={value} onChange={(e) => onChange(e.target.value)}>
    {heading && <option value="">نفس الخط الأساسي</option>}
    {KINDS.map((k) => <optgroup key={k} label={FONT_KIND_LABEL[k]}>{FONTS.filter((f) => f.kind === k).map((f) => <option key={f.key} value={f.key}>{f.label}{f.pkg ? ` · ${heading ? f.headKb : f.kb}KB` : ' · 0KB'}</option>)}</optgroup>)}
  </select>;
}

function Seg<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return <div className="seg wide">{options.map(([v, l]) => <button key={v} type="button" className={value === v ? 'on' : ''} onClick={() => onChange(v)}>{l}</button>)}</div>;
}

function ColorPick({ label, value, fallback, onChange }: { label: string; value: string; fallback: string; onChange: (v: string) => void }) {
  return <Field label={label}><div className="color-row"><input type="color" value={value || fallback} aria-label={label} onChange={(e) => onChange(e.target.value)} />{value ? <button type="button" className="link-btn" onClick={() => onChange('')}>رجّع لون التصميم</button> : <small className="muted">من التصميم</small>}</div></Field>;
}

/** Everything about how the page looks that is not a section: fonts, colours, buttons, background and motion. */
export function ThemePanel({ theme, onChange }: { theme: Theme; onChange: (t: Theme) => void }) {
  const set = <K extends keyof Theme>(k: K, v: Theme[K]) => onChange({ ...theme, [k]: v });
  const pair = fontPairKb(theme.font, theme.headingFont);
  return <>
    <Field label="لون الهوية"><div className="color-row"><input type="color" value={theme.accent} aria-label="لون الهوية" onChange={(e) => set('accent', e.target.value)} /><input dir="ltr" value={theme.accent} maxLength={7} onChange={(e) => /^#[0-9a-f]{6}$/i.test(e.target.value) && set('accent', e.target.value)} /></div></Field>
    <Field label="الخط الأساسي" hint="الرقم جنب كل خط هو وزنه على الموبايل بعد ما يتقصّ على حروف صفحتك"><FontSelect value={theme.font} onChange={(v) => set('font', v)} /></Field>
    <Field label="خط العناوين" hint={pair > FONT_BUDGET_KB ? `الخطين مع بعض ${pair}KB، أكتر من ${FONT_BUDGET_KB}KB المناسبة لأول شاشة` : `الخطين مع بعض ${pair}KB`}><FontSelect value={theme.headingFont} heading onChange={(v) => set('headingFont', v)} /></Field>
    <Field label="حجم العناوين"><Seg value={theme.headingScale} options={[['s', 'صغير'], ['m', 'عادي'], ['l', 'كبير'], ['xl', 'ضخم']]} onChange={(v) => set('headingScale', v)} /></Field>
    <Field label="شكل الأزرار"><Seg value={theme.buttonStyle} options={[['solid', 'عادي'], ['gradient', 'متدرّج'], ['raised', 'بارز'], ['glow', 'متوهّج'], ['outline', 'محدّد']]} onChange={(v) => set('buttonStyle', v)} /></Field>
    <Field label="الزوايا"><Seg value={theme.corners} options={[['sharp', 'حادة'], ['soft', 'ناعمة'], ['round', 'دائرية']]} onChange={(v) => set('corners', v)} /></Field>
    <Field label="الظلال"><Seg value={theme.shadow} options={[['none', 'بلا'], ['soft', 'ناعمة'], ['strong', 'قوية']]} onChange={(v) => set('shadow', v)} /></Field>
    <Field label="خلفية الصفحة" hint="كلها مرسومة بالألوان، ما بتزيد وزن الصفحة"><select value={theme.pattern} onChange={(e) => set('pattern', e.target.value as Theme['pattern'])}><option value="none">سادة</option><option value="glow">توهّج</option><option value="dots">نقاط</option><option value="grid">شبكة</option><option value="diagonal">خطوط مائلة</option><option value="waves">موجة</option></select></Field>
    <div className="grid2">
      <ColorPick label="لون الخلفية" value={theme.bg} fallback="#f6f7f9" onChange={(v) => set('bg', v)} />
      <ColorPick label="لون البطاقات" value={theme.surface} fallback="#ffffff" onChange={(v) => set('surface', v)} />
      <ColorPick label="لون النص" value={theme.text} fallback="#101828" onChange={(v) => set('text', v)} />
    </div>
    <div className="field"><Toggle on={theme.animate} onChange={(v) => set('animate', v)} label="الأقسام بتطلع بحركة وقت النزول" /></div>
    <div className="field"><Toggle on={theme.pulse} onChange={(v) => set('pulse', v)} label="نبض على زر الطلب" /></div>
  </>;
}

interface Weight { total: number; budget: number; parts: { html: number; js: number; fonts: number; hero: number }; fontFiles: number; later: { count: number; bytes: number }; pending: number }
const kb = (n: number) => `${Math.round(n / 1024)}KB`;

/** What the first screen of the draft weighs on a phone, against the 70KB budget. */
export function WeightChip({ id, tick }: { id: string; tick: unknown }) {
  const [w, setW] = useState<Weight | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => { api(`/pages/${id}/weight`).then(setW).catch(() => {}); }, 1500);
    return () => clearTimeout(t);
  }, [id, tick]);
  if (!w) return null;
  const level = w.total <= w.budget ? 'ok' : w.total <= w.budget * 1.3 ? 'warn' : 'bad';
  return <div className="weight">
    <button type="button" className={`weight-chip ${level}`} onClick={() => setOpen((o) => !o)} title="وزن أول شاشة على الموبايل"><Scale size={14} /> {kb(w.total)} / {kb(w.budget)}</button>
    {open && <div className="weight-pop" role="dialog" aria-label="وزن الصفحة">
      <b>وزن أول شاشة على الموبايل</b>
      <ul>
        <li><span>الصفحة والتنسيق</span><span>{kb(w.parts.html)}</span></li>
        <li><span>كود الصفحة</span><span>{kb(w.parts.js)}</span></li>
        <li><span>الخطوط ({w.fontFiles} ملفات)</span><span>{kb(w.parts.fonts)}</span></li>
        <li><span>صورة الواجهة</span><span>{w.parts.hero ? kb(w.parts.hero) : '—'}</span></li>
      </ul>
      {w.later.count > 0 && <p className="muted">وبعدها {w.later.count} صور بتنزل وقت يوصلها الزائر: {kb(w.later.bytes)}</p>}
      {w.pending > 0 && <p className="muted">{w.pending} صور لسا عم تنضغط، الرقم بينزل بعد شوي.</p>}
      {level !== 'ok' && <p className="muted">خفّف بخط واحد بدل اثنين، أو اختر خط مش تقيل، أو استعمل خط الجهاز.</p>}
      <p className="muted">البكسل ما محسوب، لأنه بينزل من مواقع المنصات نفسها.</p>
    </div>}
  </div>;
}

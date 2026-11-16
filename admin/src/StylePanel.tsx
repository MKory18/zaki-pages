import type { ReactNode } from 'react';
import { Clapperboard, Columns2, MoveHorizontal, PanelRight, MousePointer2, SeparatorHorizontal, Share2, AlignCenter, AlignLeft, AlignRight, BadgeCheck, CalendarClock, CircleHelp, ClipboardList, Columns3, Flag, FlaskConical, Gift, Image, Images, LayoutPanelTop, ListChecks, Megaphone, MessageSquareQuote, MousePointerClick, Paintbrush, PanelBottom, RotateCcw, ShieldCheck, Shirt, GalleryHorizontal, ShoppingBag, Sparkles, Store, Table, Timer, Type, Wrench } from 'lucide-react';
import { Field, ImageInput, Toggle } from './Fields.tsx';
import { FontPicker } from './FontPicker.tsx';
import { lookSchema, type Look, type SectionType } from '../../src/shared/sections.ts';

export const SECTION_ICON: Record<SectionType, typeof Type> = {
  announcement: Megaphone, hero: LayoutPanelTop, slider: Images, benefits: ListChecks, gallery: Image, text: Type, offers: Gift,
  reviews: MessageSquareQuote, faq: CircleHelp, comparison: Table, timeline: CalendarClock, quiz: FlaskConical, objections: ShieldCheck,
  mechanism: Wrench, urgency: Timer, form: ClipboardList, trust: BadgeCheck, footer: PanelBottom, sticky: MousePointerClick, thankyou: Sparkles, catalog: Store,
  video: Clapperboard, compare: Columns2, marquee: MoveHorizontal, imagetext: PanelRight, button: MousePointer2, spacer: SeparatorHorizontal, social: Share2,
  rail: Shirt, looks: GalleryHorizontal,
};

function setPath(obj: any, path: string, value: unknown): any {
  const [head, ...rest] = path.split('.');
  const clone = { ...obj };
  clone[head] = rest.length ? setPath(obj?.[head], rest.join('.'), value) : value;
  return clone;
}

function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: [T, ReactNode, string?][]; onChange: (v: T) => void; label: string }) {
  return <div className="seg wide" role="radiogroup" aria-label={label}>{options.map(([v, l, title]) => <button key={v} type="button" role="radio" aria-checked={value === v} title={title} className={value === v ? 'on' : ''} onClick={() => onChange(v)}>{l}</button>)}</div>;
}

const QUICK = ['#ffffff', '#f8fafc', '#fef3c7', '#fde2e4', '#e0f2fe', '#dcfce7', '#ede9fe', '#111827', '#0f766e', '#be123c', '#b45309', '#1d4ed8'];
function Color({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return <Field label={label}><div className="sw-row">
    <label className={`sw-pick ${value ? '' : 'auto'}`} style={value ? { background: value } : undefined} title="لون من اختيارك"><input type="color" value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#ffffff'} onChange={(e) => onChange(e.target.value)} aria-label={label} /></label>
    {QUICK.map((c) => <button key={c} type="button" className={`sw ${value.toLowerCase() === c ? 'on' : ''}`} style={{ background: c }} aria-label={c} onClick={() => onChange(c)} />)}
    {value && <button type="button" className="link-btn" onClick={() => onChange('')}>تلقائي</button>}
  </div></Field>;
}

function Group({ icon: Icon, title, children }: { icon: typeof Type; title: string; children: ReactNode }) {
  return <section className="sp-group"><h4><Icon size={15} /> {title}</h4>{children}</section>;
}

/** A section's own finish over the page design: fonts, colours, background, layout and its button. */
export function StylePanel({ look, onChange, hasButton }: { look: Look; onChange: (l: Look) => void; hasButton: boolean }) {
  const set = (p: string, v: unknown) => onChange(setPath(look, p, v));
  const bg = look.background;
  return <div className="sp">
    <Group icon={Type} title="الخطوط">
      <Field label="خط العناوين"><FontPicker value={look.text.headingFont} inherit="خط عناوين الصفحة" heading label="خط عناوين القسم" onChange={(v) => set('text.headingFont', v)} /></Field>
      <Field label="خط النص"><FontPicker value={look.text.font} inherit="خط الصفحة" label="خط نص القسم" onChange={(v) => set('text.font', v)} /></Field>
      <Field label="حجم النص"><Seg label="حجم النص" value={look.text.scale} onChange={(v) => set('text.scale', v)} options={[['xs', 'XS'], ['s', 'S'], ['m', 'M'], ['l', 'L'], ['xl', 'XL']]} /></Field>
      <Field label="سماكة النص"><Seg label="سماكة النص" value={look.text.weight} onChange={(v) => set('text.weight', v)} options={[['', 'عادي'], ['medium', 'وسط'], ['bold', 'عريض'], ['black', 'أعرض']]} /></Field>
      <div className="field"><Toggle on={look.text.italic} label="مائل" onChange={(v) => set('text.italic', v)} /></div>
    </Group>
    <Group icon={Paintbrush} title="الألوان">
      <Color label="لون العناوين" value={look.text.headingColor} onChange={(v) => set('text.headingColor', v)} />
      <Color label="لون النص" value={look.text.color} onChange={(v) => set('text.color', v)} />
    </Group>
    <Group icon={Image} title="الخلفية">
      <Seg label="الخلفية" value={bg.kind} onChange={(v) => set('background.kind', v)} options={[['none', 'بلا'], ['solid', 'لون'], ['gradient', 'تدرّج'], ['image', 'صورة']]} />
      {(bg.kind === 'solid' || bg.kind === 'gradient') && <Color label={bg.kind === 'gradient' ? 'من' : 'اللون'} value={bg.from} onChange={(v) => set('background.from', v)} />}
      {bg.kind === 'gradient' && <>
        <Color label="إلى" value={bg.to} onChange={(v) => set('background.to', v)} />
        <Field label={`الاتجاه ${bg.angle}°`}><input type="range" min={0} max={360} step={15} value={bg.angle} onChange={(e) => set('background.angle', Number(e.target.value))} /></Field>
        <div className="grad-prev" style={{ background: `linear-gradient(${bg.angle}deg, ${bg.from || '#fff'}, ${bg.to || bg.from || '#fff'})` }} />
      </>}
      {bg.kind === 'image' && <>
        <Field label="الصورة"><ImageInput value={bg.image} onChange={(v) => set('background.image', v)} /></Field>
        <Field label={`تعتيم فوق الصورة ${Math.round(bg.overlay * 100)}%`}><input type="range" min={0} max={0.8} step={0.05} value={bg.overlay} onChange={(e) => set('background.overlay', Number(e.target.value))} /></Field>
      </>}
    </Group>
    <Group icon={Columns3} title="التخطيط">
      <Field label="العرض"><Seg label="العرض" value={look.width} onChange={(v) => set('width', v)} options={[['narrow', 'ضيّق'], ['normal', 'عادي'], ['wide', 'عريض'], ['full', 'كامل']]} /></Field>
      <Field label="المسافات"><Seg label="المسافات" value={look.space} onChange={(v) => set('space', v)} options={[['none', 'بلا'], ['tight', 'قليلة'], ['normal', 'عادية'], ['roomy', 'واسعة']]} /></Field>
      <Field label="المحاذاة"><Seg label="المحاذاة" value={look.align} onChange={(v) => set('align', v)} options={[['start', <AlignRight key="r" size={15} />, 'يمين'], ['center', <AlignCenter key="c" size={15} />, 'وسط'], ['end', <AlignLeft key="l" size={15} />, 'يسار']]} /></Field>
    </Group>
    {hasButton && <Group icon={ShoppingBag} title="الزر">
      <Color label="لون الزر" value={look.button.fill} onChange={(v) => set('button.fill', v)} />
      <Color label="لون كتابة الزر" value={look.button.label} onChange={(v) => set('button.label', v)} />
      <Field label="حجم الزر"><Seg label="حجم الزر" value={look.button.size} onChange={(v) => set('button.size', v)} options={[['s', 'صغير'], ['m', 'عادي'], ['l', 'كبير']]} /></Field>
      <div className="field"><Toggle on={look.button.wide} label="الزر بعرض القسم كله" onChange={(v) => set('button.wide', v)} /></div>
    </Group>}
    <button type="button" className="btn ghost full" onClick={() => onChange(lookSchema.parse({}))}><RotateCcw size={14} /> رجّع القسم لتنسيق التصميم</button>
    <p className="hint"><Flag size={12} /> أي شي ما بتغيّره هون بيضل ماشي مع تصميم الصفحة.</p>
  </div>;
}

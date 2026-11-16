import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Bold, Highlighter, ImagePlus, Palette, Plus, Trash2, X } from 'lucide-react';
import { api, upload } from './api.ts';
import type { F } from './meta.ts';

export function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <div className="field"><label>{label}</label>{children}{hint && <p className="hint">{hint}</p>}</div>;
}

export function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} className="toggle-row" onClick={() => onChange(!on)}>
      <span>{label}</span><span className={`switch ${on ? 'on' : ''}`} aria-hidden="true"><i /></span>
    </button>
  );
}

function RichField({ value, max, onChange }: { value: string; max: number; onChange: (v: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current && document.activeElement !== ref.current && ref.current.innerHTML !== value) ref.current.innerHTML = value;
  }, [value]);
  const read = () => {
    const el = ref.current!;
    // The browser wraps new lines in <div>; the stored format only knows <br>.
    onChange(el.innerHTML.replace(/<div>/g, '<br>').replace(/<\/div>/g, '').replace(/&nbsp;/g, ' ').replace(/(<br>)+$/, ''));
  };
  const wrap = (attrs: Record<string, string>, tag = 'span') => {
    const sel = getSelection();
    if (!sel?.rangeCount || sel.isCollapsed || !ref.current?.contains(sel.anchorNode)) return;
    const n = document.createElement(tag);
    Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, v));
    const r = sel.getRangeAt(0);
    n.appendChild(r.extractContents());
    r.insertNode(n);
    sel.removeAllRanges();
    read();
  };
  const len = value.replace(/<[^>]*>/g, '').replace(/&\w+;/g, '_').length;
  return (
    <div className="rich">
      <div className="rich-bar">
        <button type="button" title="عريض" onMouseDown={(e) => { e.preventDefault(); document.execCommand('bold'); read(); }}><Bold size={14} /></button>
        <button type="button" title="لون الهوية" onMouseDown={(e) => { e.preventDefault(); wrap({ 'data-c': 'a' }); }}><Palette size={14} /></button>
        <button type="button" title="تظليل" onMouseDown={(e) => { e.preventDefault(); wrap({}, 'mark'); }}><Highlighter size={14} /></button>
        <span className={`count ${len > max ? 'over' : ''}`}>{len}/{max}</span>
      </div>
      <div ref={ref} className="rich-area" contentEditable suppressContentEditableWarning onInput={read}
        onPaste={(e) => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')); }} />
    </div>
  );
}

export function ImageInput({ value, onChange, suggestions = [] }: { value: string; onChange: (v: string) => void; suggestions?: string[] }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [library, setLibrary] = useState<any[] | null>(null);
  const pick = async (f?: File) => {
    if (!f) return;
    setBusy(true); setErr('');
    try { onChange(await upload(f)); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="img-input">
      {value ? <div className="img-prev"><img src={value} alt="" /><button type="button" className="icon-btn" aria-label="إزالة الصورة" onClick={() => onChange('')}><X size={14} /></button></div>
        : <label className="dropzone"><ImagePlus size={18} /><span>{busy ? 'جارٍ الرفع…' : 'ارفع صورة'}</span><input type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden onChange={(e) => pick(e.target.files?.[0])} /></label>}
      {!value && suggestions.length > 0 && <div className="sugg">{suggestions.map((s) => <button type="button" key={s} onClick={() => onChange(s)} aria-label="استعمل صورة المنتج"><img src={s} alt="" /></button>)}</div>}
      {!value && <button type="button" className="link-btn" onClick={() => (library ? setLibrary(null) : api('/media').then((r) => setLibrary(r.media)))}>{library ? 'إخفاء المكتبة' : 'اختر من المكتبة'}</button>}
      {!value && library && (library.length ? <div className="sugg">{library.map((m) => <button type="button" key={m.id} onClick={() => { onChange(m.url); setLibrary(null); }} aria-label={m.name}><img src={m.url} alt="" loading="lazy" /></button>)}</div> : <p className="hint">المكتبة فارغة.</p>)}
      {err && <p className="err-text">{err}</p>}
    </div>
  );
}

function ImagesInput({ value, onChange, suggestions }: { value: string[]; onChange: (v: string[]) => void; suggestions: string[] }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const add = async (files: FileList | null) => {
    if (!files) return;
    setBusy(true); setErr('');
    try { const urls: string[] = []; for (const f of Array.from(files)) urls.push(await upload(f)); onChange([...value, ...urls]); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const rest = suggestions.filter((s) => !value.includes(s));
  return (
    <div>
      <div className="thumbs">
        {value.map((s, i) => <div className="thumb" key={s + i}><img src={s} alt="" /><button type="button" className="icon-btn" aria-label="إزالة" onClick={() => onChange(value.filter((_, x) => x !== i))}><X size={13} /></button></div>)}
        <label className="thumb add"><Plus size={18} /><span>{busy ? '…' : 'رفع'}</span><input type="file" multiple accept="image/jpeg,image/png,image/webp,image/gif" hidden onChange={(e) => add(e.target.files)} /></label>
      </div>
      {rest.length > 0 && <div className="sugg">{rest.map((s) => <button type="button" key={s} onClick={() => onChange([...value, s])} aria-label="أضف صورة المنتج"><img src={s} alt="" /></button>)}</div>}
      {err && <p className="err-text">{err}</p>}
    </div>
  );
}

export function FieldControl({ f, value, onChange, images }: { f: F; value: any; onChange: (v: any) => void; images: string[] }) {
  switch (f.t) {
    case 'text': return <Field label={f.l} hint={f.hint}><input value={value ?? ''} maxLength={f.max} onChange={(e) => onChange(e.target.value)} dir={f.k === 'url' ? 'ltr' : undefined} /></Field>;
    case 'area': return <Field label={f.l} hint={f.hint}><textarea rows={3} value={value ?? ''} maxLength={f.max} onChange={(e) => onChange(e.target.value)} /></Field>;
    case 'rich': return <Field label={f.l} hint={f.hint}><RichField value={value ?? ''} max={f.max} onChange={onChange} /></Field>;
    case 'bool': return <div className="field"><Toggle on={!!value} onChange={onChange} label={f.l} />{f.hint && <p className="hint">{f.hint}</p>}</div>;
    case 'num': return <Field label={f.l} hint={f.hint}><input type="number" dir="ltr" min={f.min} max={f.max} value={value ?? 0} onChange={(e) => onChange(Math.max(f.min, Math.min(f.max, Number(e.target.value) || 0)))} /></Field>;
    case 'select': return <Field label={f.l} hint={f.hint}><select value={value} onChange={(e) => onChange(e.target.value)}>{f.opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>;
    case 'image': return <Field label={f.l} hint={f.hint}><ImageInput value={value ?? ''} onChange={onChange} suggestions={images} /></Field>;
    case 'color': return <Field label={f.l} hint={f.hint}><div className="color-row"><input type="color" value={/^#[0-9a-f]{6}$/i.test(value ?? '') ? value : '#8e9196'} aria-label={f.l} onChange={(e) => onChange(e.target.value)} /><input dir="ltr" defaultValue={value ?? ''} key={value} maxLength={7} aria-label={`${f.l} (رمز)`} onBlur={(e) => /^#[0-9a-f]{6}$/i.test(e.target.value) && onChange(e.target.value.toLowerCase())} /></div></Field>;
    case 'images': return <Field label={f.l} hint={f.hint}><ImagesInput value={value ?? []} onChange={onChange} suggestions={images} /></Field>;
    case 'strings': {
      const arr: string[] = value ?? [];
      return <Field label={f.l}>
        {arr.map((s, i) => <div className="str-row" key={i}><input value={s} maxLength={f.max} onChange={(e) => onChange(arr.map((x, n) => (n === i ? e.target.value : x)))} /><button type="button" className="icon-btn" aria-label="حذف" onClick={() => onChange(arr.filter((_, n) => n !== i))}><X size={14} /></button></div>)}
        {arr.length < f.limit && <button type="button" className="link-btn" onClick={() => onChange([...arr, ''])}><Plus size={14} /> خيار</button>}
      </Field>;
    }
    case 'list': {
      const arr: any[] = value ?? [];
      const move = (i: number, d: number) => { const n = [...arr]; [n[i], n[i + d]] = [n[i + d], n[i]]; onChange(n); };
      return <div className="field"><label>{f.l} <small>({arr.length}/{f.limit})</small></label>
        {arr.map((it, i) => (
          <details className="rep" key={i} open={arr.length <= 3}>
            <summary><span>{f.itemLabel} {i + 1}</span><span className="rep-act" onClick={(e) => e.preventDefault()}>
              <button type="button" className="icon-btn" disabled={i === 0} aria-label="أعلى" onClick={() => move(i, -1)}><ArrowUp size={13} /></button>
              <button type="button" className="icon-btn" disabled={i === arr.length - 1} aria-label="أسفل" onClick={() => move(i, 1)}><ArrowDown size={13} /></button>
              <button type="button" className="icon-btn" aria-label="حذف" onClick={() => onChange(arr.filter((_, n) => n !== i))}><Trash2 size={13} /></button>
            </span></summary>
            <div className="rep-body">{f.fields.map((sub) => <FieldControl key={sub.k} f={sub} value={it[sub.k]} images={images} onChange={(v) => onChange(arr.map((x, n) => (n === i ? { ...x, [sub.k]: v } : x)))} />)}</div>
          </details>
        ))}
        {arr.length < f.limit && <button type="button" className="link-btn" onClick={() => onChange([...arr, structuredClone(f.empty)])}><Plus size={14} /> {f.itemLabel}</button>}
      </div>;
    }
  }
}

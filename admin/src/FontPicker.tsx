import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import { FONTS, FONT_KIND_LABEL, fontByKey, fontFiles, type FontKind } from '../../src/shared/fonts.ts';

const KINDS = Object.keys(FONT_KIND_LABEL) as FontKind[];
const SAMPLE = 'أهلًا بك، عرض اليوم 25%';

// Each font is fetched once, under its own name, the first time the list shows it.
const loaded = new Set<string>();
function previewFamily(key: string): string | undefined {
  const f = fontByKey(key);
  if (!f?.pkg) return undefined;
  const family = `zp-pv-${f.key}`;
  if (!loaded.has(f.key)) {
    loaded.add(f.key);
    const w = f.weights[f.weights.length - 1];
    const face = new FontFace(family, `url(/a/f/${fontFiles(f, w).arabic}) format('woff2')`, { weight: '100 900', display: 'swap' });
    document.fonts.add(face);
    face.load().catch(() => {});
  }
  return `'${family}',system-ui,sans-serif`;
}

/**
 * A font chosen by seeing it: every card is written in its own face, with its weight on a phone.
 * `inherit` adds a first card for "use the page's font", for a section's own setting.
 */
export function FontPicker({ value, onChange, inherit, heading, label }: { value: string; onChange: (v: string) => void; inherit?: string; heading?: boolean; label?: string }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<FontKind | ''>('');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    addEventListener('mousedown', away); addEventListener('keydown', esc);
    return () => { removeEventListener('mousedown', away); removeEventListener('keydown', esc); };
  }, [open]);
  const list = useMemo(() => FONTS.filter((f) => (!kind || f.kind === kind) && (!q.trim() || `${f.label} ${f.family}`.toLowerCase().includes(q.trim().toLowerCase()))), [q, kind]);
  const cur = fontByKey(value);
  const kb = (key: string) => { const f = fontByKey(key); return f?.pkg ? `${heading ? f.headKb : f.kb}KB` : '0KB'; };
  return <div className="fp" ref={ref}>
    <button type="button" className="fp-btn" aria-expanded={open} aria-label={label} onClick={() => setOpen(!open)}>
      <span className="fp-cur" style={{ fontFamily: value ? previewFamily(value) : undefined }}>{value ? cur?.label ?? value : inherit ?? 'خط الجهاز'}</span>
      {value && <small>{kb(value)}</small>}
      <ChevronDown size={15} />
    </button>
    {open && <div className="fp-pop" role="listbox" aria-label={label}>
      <div className="fp-tools">
        <div className="fp-search"><Search size={14} /><input placeholder="ابحث باسم الخط" value={q} onChange={(e) => setQ(e.target.value)} autoFocus /></div>
        <div className="fp-kinds"><button type="button" className={!kind ? 'on' : ''} onClick={() => setKind('')}>الكل</button>{KINDS.map((k) => <button key={k} type="button" className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{FONT_KIND_LABEL[k]}</button>)}</div>
      </div>
      <div className="fp-grid">
        {inherit !== undefined && !q && !kind && <button type="button" role="option" aria-selected={!value} className={`fp-opt ${!value ? 'on' : ''}`} onClick={() => { onChange(''); setOpen(false); }}>
          <span className="fp-sample">{SAMPLE}</span><span className="fp-meta"><b>{inherit}</b>{!value && <Check size={14} />}</span></button>}
        {list.map((f) => <button key={f.key} type="button" role="option" aria-selected={value === f.key} className={`fp-opt ${value === f.key ? 'on' : ''}`} onClick={() => { onChange(f.key); setOpen(false); }}>
          <span className="fp-sample" style={{ fontFamily: previewFamily(f.key), fontWeight: heading ? 800 : 500 }}>{SAMPLE}</span>
          <span className="fp-meta"><b>{f.label}</b><small>{FONT_KIND_LABEL[f.kind]} · {kb(f.key)}</small>{value === f.key && <Check size={14} />}</span>
        </button>)}
      </div>
    </div>}
  </div>;
}

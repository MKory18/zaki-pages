// How the dashboard looks for one person: accent colour, light or dark, the top bar, the font and its size.
// Kept on the account (so it follows them to another device) and in localStorage (so it paints before the first request).
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/ibm-plex-sans-arabic/400.css';
import '@fontsource/ibm-plex-sans-arabic/500.css';
import '@fontsource/ibm-plex-sans-arabic/600.css';
import '@fontsource/ibm-plex-sans-arabic/700.css';
import '@fontsource/tajawal/400.css';
import '@fontsource/tajawal/500.css';
import '@fontsource/tajawal/700.css';
import '@fontsource/cairo/400.css';
import '@fontsource/cairo/600.css';
import '@fontsource/cairo/700.css';
import '@fontsource/readex-pro/400.css';
import '@fontsource/readex-pro/500.css';
import '@fontsource/readex-pro/700.css';
import '@fontsource/rubik/400.css';
import '@fontsource/rubik/500.css';
import '@fontsource/rubik/700.css';

export interface Look { accent: string; mode: 'light' | 'dark' | 'auto'; header: 'dark' | 'light' | 'brand'; font: string; size: 's' | 'm' | 'l'; preset?: string }

export const ACCENTS: { hex: string; name: string }[] = [
  { hex: '#0f766e', name: 'فيروزي' }, { hex: '#2563eb', name: 'أزرق' }, { hex: '#4f46e5', name: 'نيلي' },
  { hex: '#7c3aed', name: 'بنفسجي' }, { hex: '#c026d3', name: 'فوشي' }, { hex: '#db2777', name: 'وردي' },
  { hex: '#e11d48', name: 'أحمر' }, { hex: '#ea580c', name: 'برتقالي' }, { hex: '#b45309', name: 'عسلي' },
  { hex: '#a16207', name: 'ذهبي' }, { hex: '#15803d', name: 'أخضر' }, { hex: '#0e7490', name: 'محيطي' },
  { hex: '#334155', name: 'رمادي' }, { hex: '#18181b', name: 'فحمي' },
];

// "SF" is the iPhone's own font: Apple devices show it for real; elsewhere Inter (Latin) and Plex Arabic stand in, the closest open pair.
export const FONTS: { key: string; label: string; stack: string }[] = [
  { key: 'sf', label: 'خط آيفون', stack: '-apple-system,BlinkMacSystemFont,"SF Pro Text","SF Arabic","Inter","IBM Plex Sans Arabic","Segoe UI",system-ui,sans-serif' },
  { key: 'plex', label: 'بلكس', stack: '"IBM Plex Sans Arabic","Inter",system-ui,sans-serif' },
  { key: 'readex', label: 'ريدكس', stack: '"Readex Pro","Inter",system-ui,sans-serif' },
  { key: 'tajawal', label: 'تجوّل', stack: '"Tajawal","Inter",system-ui,sans-serif' },
  { key: 'cairo', label: 'القاهرة', stack: '"Cairo","Inter",system-ui,sans-serif' },
  { key: 'rubik', label: 'روبيك', stack: '"Rubik","Inter",system-ui,sans-serif' },
];

export const SIZES: { key: Look['size']; label: string; scale: number }[] = [
  { key: 's', label: 'عادي', scale: 1 }, { key: 'm', label: 'كبير', scale: 1.08 }, { key: 'l', label: 'أكبر', scale: 1.17 },
];

export const PRESETS: { id: string; name: string; look: Omit<Look, 'preset'> }[] = [
  { id: 'zaki', name: 'زكي الكلاسيكي', look: { accent: '#0f766e', mode: 'light', header: 'dark', font: 'sf', size: 'm' } },
  { id: 'night', name: 'ليلي', look: { accent: '#14b8a6', mode: 'dark', header: 'dark', font: 'sf', size: 'm' } },
  { id: 'ocean', name: 'محيط', look: { accent: '#2563eb', mode: 'light', header: 'brand', font: 'sf', size: 'm' } },
  { id: 'clean', name: 'أبيض نظيف', look: { accent: '#18181b', mode: 'light', header: 'light', font: 'sf', size: 'm' } },
  { id: 'violet', name: 'بنفسجي ناعم', look: { accent: '#7c3aed', mode: 'light', header: 'light', font: 'readex', size: 'm' } },
  { id: 'rose', name: 'وردي', look: { accent: '#db2777', mode: 'light', header: 'brand', font: 'tajawal', size: 'm' } },
  { id: 'gold', name: 'ذهبي فاخر', look: { accent: '#a16207', mode: 'dark', header: 'dark', font: 'plex', size: 'm' } },
  { id: 'forest', name: 'غابة', look: { accent: '#15803d', mode: 'light', header: 'dark', font: 'plex', size: 'm' } },
  { id: 'sunset', name: 'غروب', look: { accent: '#ea580c', mode: 'light', header: 'brand', font: 'cairo', size: 'm' } },
  { id: 'midnight', name: 'منتصف الليل', look: { accent: '#6366f1', mode: 'dark', header: 'brand', font: 'sf', size: 'm' } },
  { id: 'slate', name: 'رمادي هادئ', look: { accent: '#334155', mode: 'light', header: 'dark', font: 'rubik', size: 'm' } },
  { id: 'big', name: 'خط كبير ومريح', look: { accent: '#0e7490', mode: 'light', header: 'light', font: 'sf', size: 'l' } },
];

export const DEFAULT_LOOK: Look = { ...PRESETS[0].look, preset: 'zaki' };
const KEY = 'zp_look';

export function normalizeLook(raw: unknown): Look {
  if (!raw || typeof raw !== 'object') return DEFAULT_LOOK;
  const r = raw as Partial<Look>;
  return {
    accent: typeof r.accent === 'string' && /^#[0-9a-f]{6}$/i.test(r.accent) ? r.accent : DEFAULT_LOOK.accent,
    mode: r.mode === 'dark' || r.mode === 'auto' || r.mode === 'light' ? r.mode : DEFAULT_LOOK.mode,
    header: r.header === 'light' || r.header === 'brand' || r.header === 'dark' ? r.header : DEFAULT_LOOK.header,
    font: FONTS.some((f) => f.key === r.font) ? r.font! : DEFAULT_LOOK.font,
    size: r.size === 's' || r.size === 'l' || r.size === 'm' ? r.size : DEFAULT_LOOK.size,
    preset: typeof r.preset === 'string' ? r.preset : undefined,
  };
}

const dark = matchMedia('(prefers-color-scheme: dark)');
let current = DEFAULT_LOOK;
export function applyLook(look: Look) {
  current = look;
  const h = document.documentElement;
  h.dataset.mode = look.mode === 'auto' ? (dark.matches ? 'dark' : 'light') : look.mode;
  h.dataset.header = look.header;
  h.style.setProperty('--brand', look.accent);
  h.style.setProperty('--font', FONTS.find((f) => f.key === look.font)!.stack);
  h.style.setProperty('--fs', String(SIZES.find((s) => s.key === look.size)!.scale));
  try { localStorage.setItem(KEY, JSON.stringify(look)); } catch { /* private mode */ }
}
dark.addEventListener('change', () => { if (current.mode === 'auto') applyLook(current); });

/** Before React: the last look this browser used, so nothing flashes. */
export function bootLook() {
  let saved: unknown = null;
  try { saved = JSON.parse(localStorage.getItem(KEY) ?? 'null'); } catch { /* none */ }
  applyLook(normalizeLook(saved));
}

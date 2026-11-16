import type { Theme } from '../../shared/sections.ts';
import { FONTS, fontByKey, fontFiles } from '../../shared/fonts.ts';

interface Mood { bg: string; surface: string; text: string; muted: string; line: string }
const MOODS: Record<Theme['mood'], Mood> = {
  clean:  { bg: '#f6f7f9', surface: '#ffffff', text: '#101828', muted: '#667085', line: '#e4e7ec' },
  warm:   { bg: '#fbf6ee', surface: '#fffdf9', text: '#2b2118', muted: '#786a5b', line: '#ecdfcd' },
  mint:   { bg: '#f1f6ec', surface: '#fcfef9', text: '#1c2a14', muted: '#64735b', line: '#dde8d2' },
  night:  { bg: '#0b1220', surface: '#141d30', text: '#f1f5f9', muted: '#a0aec0', line: '#27334d' },
  luxe:   { bg: '#110f0b', surface: '#1b1812', text: '#f6f0e4', muted: '#b9ae98', line: '#3a2f1e' },
  bold:   { bg: '#ffffff', surface: '#ffffff', text: '#0a0a0a', muted: '#475467', line: '#0a0a0a' },
  blush:  { bg: '#fdf3f6', surface: '#ffffff', text: '#2a1520', muted: '#80626f', line: '#f4dde5' },
  clinic: { bg: '#f2f8fc', surface: '#ffffff', text: '#0f2233', muted: '#5b7083', line: '#dbe8f1' },
  pastel: { bg: '#f5f3fb', surface: '#ffffff', text: '#16142a', muted: '#68657e', line: '#e5e1f2' },
};

const HEX6 = /^#[0-9a-fA-F]{6}$/;

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function toHex(c: number[]): string {
  return '#' + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
}
function mix(a: string, b: string, t: number): string {
  const x = rgb(a), y = rgb(b);
  return toHex(x.map((v, i) => v + (y[i] - v) * t));
}
function lum(hex: string): number {
  const f = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  const [r, g, b] = rgb(hex).map(f);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a: string, b: string): number {
  const x = lum(a), y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** The mood's palette with the seller's own colours on top; text is kept readable whatever they pick. */
function palette(t: Theme): Mood {
  const m = { ...MOODS[t.mood] };
  if (HEX6.test(t.bg)) m.bg = t.bg;
  if (HEX6.test(t.surface)) m.surface = t.surface;
  if (HEX6.test(t.text)) m.text = t.text;
  if (contrast(m.text, m.surface) < 4.5) m.text = lum(m.surface) < 0.3 ? '#f8fafc' : '#0f172a';
  if (HEX6.test(t.bg) || HEX6.test(t.surface) || HEX6.test(t.text)) {
    m.muted = mix(m.text, m.surface, 0.38);
    m.line = mix(m.text, m.surface, 0.86);
  }
  return m;
}

const HEADING_SCALE: Record<Theme['headingScale'], string> = { s: '.86', m: '1', l: '1.14', xl: '1.3' };

/** Text on the accent is whichever of black/white reads better. */
export function themeVars(t: Theme): string {
  const m = palette(t);
  const accentText = contrast(t.accent, '#ffffff') >= contrast(t.accent, '#111111') ? '#ffffff' : '#111111';
  // Accent used as ink on the page surface must stay legible on dark and light moods alike.
  let ink = t.accent;
  const toward = lum(m.surface) < 0.2 ? '#ffffff' : '#000000';
  for (let i = 0; i < 8 && contrast(ink, m.surface) < 3.2; i++) ink = mix(ink, toward, 0.18);
  const radius = t.corners === 'sharp' ? '2px' : t.corners === 'round' ? '20px' : '12px';
  const btn = t.corners === 'sharp' ? '2px' : t.corners === 'round' ? '999px' : '12px';
  return [
    `--bg:${m.bg}`, `--surface:${m.surface}`, `--text:${m.text}`, `--muted:${m.muted}`, `--line:${m.line}`,
    `--accent:${t.accent}`, `--accent-text:${accentText}`, `--accent-dark:${mix(t.accent, '#000000', 0.16)}`,
    `--accent-ink:${ink}`, `--tint:${mix(m.surface, t.accent, 0.1)}`, `--glow:${mix(m.bg, t.accent, 0.22)}`,
    `--r:${radius}`, `--rb:${btn}`, `--hs:${HEADING_SCALE[t.headingScale]}`,
    `--font:${fontStack(t.font)}`, `--hfont:${fontStack(t.headingFont || t.font)}`,
  ].join(';');
}

const SYSTEM_STACK = "system-ui,-apple-system,'Segoe UI',Tahoma,sans-serif";
export function fontStack(key: string): string {
  const f = fontByKey(key);
  return f?.family ? `'${f.family}',${SYSTEM_STACK}` : SYSTEM_STACK;
}

const AR_RANGE = 'U+0600-06FF,U+0750-077F,U+0870-088E,U+0890-0891,U+0897-08E1,U+08E3-08FF,U+200C-200E,U+2010-2011,U+204F,U+2E41,U+FB50-FDFF,U+FE70-FE74,U+FE76-FEFC';
const LAT_RANGE = 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+20AC,U+2122,U+2212,U+2215';

/** Regular and bold of every font the page names. The public page later swaps each file for a cut-down copy. */
export function fontFaces(keys: string[]): { css: string; preload: string[] } {
  const css: string[] = [];
  const preload: string[] = [];
  for (const key of new Set(keys)) {
    const f = fontByKey(key);
    if (!f?.pkg) continue;
    const [regular, bold] = f.weights;
    for (const [w, range] of regular === bold ? [[regular, '100 900']] as const : [[regular, '100 599'], [bold, '600 900']] as const) {
      const files = fontFiles(f, w);
      css.push(`@font-face{font-family:'${f.family}';font-style:normal;font-display:swap;font-weight:${range};src:url(/a/f/${files.arabic}) format('woff2');unicode-range:${AR_RANGE}}`);
      css.push(`@font-face{font-family:'${f.family}';font-style:normal;font-display:swap;font-weight:${range};src:url(/a/f/${files.latin}) format('woff2');unicode-range:${LAT_RANGE}}`);
    }
    // Headlines paint first, so the bold Arabic file of the first font is the one worth fetching early.
    if (preload.length === 0) preload.push(`/a/f/${fontFiles(f, bold).arabic}`);
  }
  return { css: css.join(''), preload };
}

export function allFontFiles(): { pkg: string; file: string }[] {
  return FONTS.filter((f) => f.pkg).flatMap((f) => [...new Set(f.weights)].flatMap((w) => {
    const files = fontFiles(f, w);
    return [{ pkg: f.pkg, file: files.arabic }, { pkg: f.pkg, file: files.latin }];
  }));
}

/** Fonts a page actually names: the theme's two and any chosen inside rich text. */
export function fontsUsed(theme: Theme, html: string): string[] {
  const keys = new Set([theme.font, theme.headingFont || theme.font]);
  for (const m of html.matchAll(/data-h?f="([a-z]+)"/g)) if (fontByKey(m[1])) keys.add(m[1]);
  return [...keys];
}

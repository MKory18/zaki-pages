import type { Theme } from '../../shared/sections.ts';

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
};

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

/** Text on the accent is whichever of black/white reads better. */
export function themeVars(t: Theme): string {
  const m = MOODS[t.mood];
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
    `--accent-ink:${ink}`, `--tint:${mix(m.surface, t.accent, 0.1)}`,
    `--r:${radius}`, `--rb:${btn}`,
    `--font:${fontStack(t.font)}`, `--hfont:${fontStack(t.headingFont || t.font)}`,
  ].join(';');
}

const FONT_NAME: Record<string, string> = { cairo: 'Cairo', tajawal: 'Tajawal', almarai: 'Almarai', plex: 'Plex Arabic', messiri: 'El Messiri' };
function fontStack(key: string): string {
  return `'${FONT_NAME[key]}',system-ui,-apple-system,'Segoe UI',Tahoma,sans-serif`;
}

interface FontFile { arabic: string; latin: string; weight: string }
const FILES: Record<string, FontFile[]> = {
  cairo: [{ arabic: 'cairo-arabic-wght-normal.woff2', latin: 'cairo-latin-wght-normal.woff2', weight: '200 1000' }],
  messiri: [{ arabic: 'el-messiri-arabic-wght-normal.woff2', latin: 'el-messiri-latin-wght-normal.woff2', weight: '400 700' }],
  tajawal: [
    { arabic: 'tajawal-arabic-400-normal.woff2', latin: 'tajawal-latin-400-normal.woff2', weight: '400' },
    { arabic: 'tajawal-arabic-800-normal.woff2', latin: 'tajawal-latin-800-normal.woff2', weight: '700 900' },
  ],
  almarai: [
    { arabic: 'almarai-arabic-400-normal.woff2', latin: 'almarai-latin-400-normal.woff2', weight: '400' },
    { arabic: 'almarai-arabic-800-normal.woff2', latin: 'almarai-latin-800-normal.woff2', weight: '700 900' },
  ],
  plex: [
    { arabic: 'ibm-plex-sans-arabic-arabic-400-normal.woff2', latin: 'ibm-plex-sans-arabic-latin-400-normal.woff2', weight: '400' },
    { arabic: 'ibm-plex-sans-arabic-arabic-700-normal.woff2', latin: 'ibm-plex-sans-arabic-latin-700-normal.woff2', weight: '700 900' },
  ],
};
const AR_RANGE = 'U+0600-06FF,U+0750-077F,U+0870-088E,U+0890-0891,U+0897-08E1,U+08E3-08FF,U+200C-200E,U+2010-2011,U+204F,U+2E41,U+FB50-FDFF,U+FE70-FE74,U+FE76-FEFC';
const LAT_RANGE = 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+20AC,U+2122,U+2212,U+2215';

export function fontFaces(keys: string[]): { css: string; preload: string[] } {
  const css: string[] = [];
  const preload: string[] = [];
  for (const key of new Set(keys)) {
    const name = FONT_NAME[key];
    for (const f of FILES[key] ?? []) {
      css.push(`@font-face{font-family:'${name}';font-style:normal;font-display:swap;font-weight:${f.weight};src:url(/a/f/${f.arabic}) format('woff2');unicode-range:${AR_RANGE}}`);
      css.push(`@font-face{font-family:'${name}';font-style:normal;font-display:swap;font-weight:${f.weight};src:url(/a/f/${f.latin}) format('woff2');unicode-range:${LAT_RANGE}}`);
    }
    if (FILES[key]?.[0] && preload.length === 0) preload.push(`/a/f/${FILES[key].at(-1)!.arabic}`);
  }
  return { css: css.join(''), preload };
}

export function allFontFiles(): string[] {
  return Object.values(FILES).flat().flatMap((f) => [f.arabic, f.latin]);
}

// Every font a page may use, in one place: the editor's picker, the CSS, the build copy and the subsetter all read this list.

export type FontKind = 'system' | 'modern' | 'kufi' | 'naskh' | 'display' | 'hand';

export interface FontDef {
  key: string;
  label: string;
  /** CSS family name; empty for the device's own font. */
  family: string;
  /** Folder under node_modules/@fontsource. */
  pkg: string;
  /** Regular and bold. The same number twice means the font has one weight. */
  weights: [number, number];
  kind: FontKind;
  /** Measured KB a phone downloads after subsetting: as the body font (both weights), and as a headline-only font (bold). */
  kb: number;
  headKb: number;
}

export const FONTS: FontDef[] = [
  { key: 'system', label: 'خط الجهاز', family: '', pkg: '', weights: [400, 700], kind: 'system', kb: 0, headKb: 0 },
  { key: 'reem', label: 'ريم كوفي', family: 'Reem Kufi', pkg: 'reem-kufi', weights: [400, 700], kind: 'kufi', kb: 16, headKb: 8 },
  { key: 'changa', label: 'تشانغا', family: 'Changa', pkg: 'changa', weights: [400, 800], kind: 'modern', kb: 17, headKb: 8 },
  { key: 'mada', label: 'مدى', family: 'Mada', pkg: 'mada', weights: [400, 800], kind: 'modern', kb: 17, headKb: 9 },
  { key: 'tajawal', label: 'تجوّل', family: 'Tajawal', pkg: 'tajawal', weights: [400, 800], kind: 'modern', kb: 19, headKb: 10 },
  { key: 'kufi', label: 'نوتو كوفي', family: 'Noto Kufi Arabic', pkg: 'noto-kufi-arabic', weights: [400, 800], kind: 'kufi', kb: 19, headKb: 10 },
  { key: 'messiri', label: 'المسيري', family: 'El Messiri', pkg: 'el-messiri', weights: [400, 700], kind: 'display', kb: 19, headKb: 9 },
  { key: 'readex', label: 'ريدكس', family: 'Readex Pro', pkg: 'readex-pro', weights: [400, 700], kind: 'modern', kb: 22, headKb: 11 },
  { key: 'cairo', label: 'القاهرة', family: 'Cairo', pkg: 'cairo', weights: [400, 800], kind: 'modern', kb: 23, headKb: 12 },
  { key: 'lemonada', label: 'ليمونادة', family: 'Lemonada', pkg: 'lemonada', weights: [400, 700], kind: 'hand', kb: 23, headKb: 12 },
  { key: 'naskh', label: 'نوتو نسخ', family: 'Noto Naskh Arabic', pkg: 'noto-naskh-arabic', weights: [400, 700], kind: 'naskh', kb: 26, headKb: 13 },
  { key: 'marhey', label: 'مرحي', family: 'Marhey', pkg: 'marhey', weights: [400, 700], kind: 'hand', kb: 26, headKb: 13 },
  { key: 'rubik', label: 'روبيك', family: 'Rubik', pkg: 'rubik', weights: [400, 800], kind: 'modern', kb: 28, headKb: 14 },
  { key: 'baloo', label: 'بالو', family: 'Baloo Bhaijaan 2', pkg: 'baloo-bhaijaan-2', weights: [400, 800], kind: 'display', kb: 32, headKb: 16 },
  { key: 'markazi', label: 'مركزي', family: 'Markazi Text', pkg: 'markazi-text', weights: [400, 700], kind: 'naskh', kb: 35, headKb: 17 },
  { key: 'vibes', label: 'فايبز', family: 'Vibes', pkg: 'vibes', weights: [400, 400], kind: 'hand', kb: 17, headKb: 17 },
  { key: 'lalezar', label: 'لاله‌زار', family: 'Lalezar', pkg: 'lalezar', weights: [400, 400], kind: 'display', kb: 22, headKb: 22 },
  { key: 'rakkas', label: 'رقّاص', family: 'Rakkas', pkg: 'rakkas', weights: [400, 400], kind: 'display', kb: 23, headKb: 23 },
  { key: 'plex', label: 'بلكس', family: 'Plex Arabic', pkg: 'ibm-plex-sans-arabic', weights: [400, 700], kind: 'modern', kb: 39, headKb: 20 },
  { key: 'harmattan', label: 'هرمتان', family: 'Harmattan', pkg: 'harmattan', weights: [400, 700], kind: 'naskh', kb: 41, headKb: 21 },
  { key: 'kufam', label: 'كوفام', family: 'Kufam', pkg: 'kufam', weights: [400, 800], kind: 'kufi', kb: 43, headKb: 22 },
  { key: 'almarai', label: 'المراعي', family: 'Almarai', pkg: 'almarai', weights: [400, 800], kind: 'modern', kb: 48, headKb: 24 },
  { key: 'ruqaa', label: 'رقعة', family: 'Aref Ruqaa', pkg: 'aref-ruqaa', weights: [400, 700], kind: 'hand', kb: 72, headKb: 39 },
  { key: 'amiri', label: 'أميري', family: 'Amiri', pkg: 'amiri', weights: [400, 700], kind: 'naskh', kb: 83, headKb: 41 },
];

export const FONT_KEYS = FONTS.map((f) => f.key) as [string, ...string[]];
export const fontByKey = (key: string): FontDef | undefined => FONTS.find((f) => f.key === key);

/**
 * Fonts are kept light: the first load (page, script and the hero picture at 720) is held to 110KB without them (admin.ts WEIGHT_BUDGET), and 26KB of fonts beside it is what a slow line carries without the text waiting.
 * A pair over this still works; the editor's weight meter just turns amber.
 */
export const FONT_BUDGET_KB = 26;
export function fontPairKb(body: string, heading: string): number {
  const b = fontByKey(body), h = fontByKey(heading || body);
  return (b?.kb ?? 0) + (h && h.key !== b?.key ? h.headKb : 0);
}

export const FONT_KIND_LABEL: Record<FontKind, string> = {
  system: 'بدون تحميل', modern: 'عصري', kufi: 'كوفي', naskh: 'نسخ وكلاسيكي', display: 'عناوين لافتة', hand: 'خط يد',
};

/** The files one weight needs: Arabic letters and the Latin set (digits, prices, latin words). */
export function fontFiles(f: FontDef, weight: number): { arabic: string; latin: string } {
  return { arabic: `${f.pkg}-arabic-${weight}-normal.woff2`, latin: `${f.pkg}-latin-${weight}-normal.woff2` };
}

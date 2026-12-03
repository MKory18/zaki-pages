// «إرشادات الخانات»: a short line under each order-form box («اكتب اسمك هون ☝️») and an example inside it
// («مثال: محمد أحمد»). Each text is the page's own once someone edits it; until then it is the country's default, so
// every existing page of a country and every new one shows them without being saved again. '' = not shown.

export const HINT_KEYS = ['hintName', 'exName', 'hintPhone', 'exPhone', 'hintAddress', 'exAddress'] as const;
export type HintKey = (typeof HINT_KEYS)[number];
export type HintTexts = Record<HintKey, string>;

const DEFAULTS: Record<string, HintTexts> = {
  SY: {
    hintName: 'اكتب اسمك هون ☝️', exName: 'مثال: محمد أحمد',
    hintPhone: 'اكتب رقمك هون ☝️', exPhone: 'مثال: 0933123456',
    hintAddress: 'اكتب محافظتك ومنطقتك هون ☝️', exAddress: 'مثال: دمشق، المزة، جانب جامع الأكرم',
  },
  // Jordan's pages have no governorate box: the address box takes the city and the area.
  JO: {
    hintName: 'اكتب اسمك هون ☝️', exName: 'مثال: محمد أحمد',
    hintPhone: 'اكتب رقمك هون ☝️', exPhone: 'مثال: 0791234567',
    hintAddress: 'اكتب مدينتك ومنطقتك هون ☝️', exAddress: 'مثال: عمّان، طبربور، قرب الدوار',
  },
};

/** The default of one text for a product's country ('' where the country has none). */
export function hintDefault(key: HintKey, country: string | undefined): string {
  return DEFAULTS[country ?? '']?.[key] ?? '';
}

export const isHintKey = (k: string): k is HintKey => (HINT_KEYS as readonly string[]).includes(k);

type FormHintFields = { hints?: boolean } & Partial<Record<HintKey, string | undefined>>;

/**
 * The texts a form shows, or null for none at all: hints switched off, or a country with no defaults where nobody wrote
 * any (that page keeps its boxes exactly as before).
 */
export function formHints(s: FormHintFields, country: string | undefined): HintTexts | null {
  if (s.hints === false) return null;
  const own = HINT_KEYS.some((k) => s[k] !== undefined);
  if (!DEFAULTS[country ?? ''] && !own) return null;
  return Object.fromEntries(HINT_KEYS.map((k) => [k, s[k] ?? hintDefault(k, country)])) as HintTexts;
}

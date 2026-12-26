// «إرشادات الخانات»: a short line under each order-form box («اكتب اسمك هون ☝️») and an example inside it
// («مثال: محمد أحمد»). Each text is the page's own once someone edits it; until then it is the country's default, so
// every existing page of a country and every new one shows them without being saved again. '' = not shown.
//
// Since 3/12 the owner places them himself, per page (`hintPlace`, `examples`): the hint inside the box with the
// example («اكتب اسمك هون — مثال: محمد أحمد»), under it, or not at all; the example shown or not. A page saved before
// that has no `hintPlace` and keeps exactly what it showed — the old switch (`hints`) and the old default texts.

export const HINT_KEYS = ['hintName', 'exName', 'hintPhone', 'exPhone', 'hintAddress', 'exAddress'] as const;
export type HintKey = (typeof HINT_KEYS)[number];
export type HintTexts = Record<HintKey, string>;
export type HintPlace = 'inside' | 'below' | 'hidden';

/** The texts of a page saved before `hintPlace` existed: kept word for word, so those pages do not change. */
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

/**
 * The texts of a page that places its hints (`hintPlace` set — every new page): the owner's, 3/12. Short, because with
 * «جوّا الخانة» the hint and the example share one box on a 390px phone.
 */
const PLACED_DEFAULTS: Record<string, HintTexts> = {
  SY: {
    hintName: 'اكتب اسمك هون ☝️', exName: 'مثال: محمد أحمد',
    hintPhone: 'اكتب رقمك هون ☝️', exPhone: 'مثال: 0933123456',
    hintAddress: 'اكتب عنوانك هون ☝️', exAddress: 'مثال: دمشق، المزة',
  },
  JO: {
    hintName: 'اكتب اسمك هون ☝️', exName: 'مثال: محمد أحمد',
    hintPhone: 'اكتب رقمك هون ☝️', exPhone: 'مثال: 0791234567',
    hintAddress: 'اكتب عنوانك هون ☝️', exAddress: 'مثال: عمّان، طبربور',
  },
  // Egypt came after `hintPlace`: every page of it places its hints, so it has no entry in DEFAULTS above.
  EG: {
    hintName: 'اكتب اسمك هنا ☝️', exName: 'مثال: محمد أحمد',
    hintPhone: 'اكتب رقمك هنا ☝️', exPhone: 'مثال: 01012345678',
    hintAddress: 'اكتب عنوانك هنا ☝️', exAddress: 'مثال: القاهرة، مدينة نصر',
  },
};

/** The default of one text for a product's country ('' where the country has none). `placed`: the page has `hintPlace`. */
export function hintDefault(key: HintKey, country: string | undefined, placed = false): string {
  return (placed ? PLACED_DEFAULTS : DEFAULTS)[country ?? '']?.[key] ?? '';
}

export const isHintKey = (k: string): k is HintKey => (HINT_KEYS as readonly string[]).includes(k);
export const isExampleKey = (k: string) => k === 'exName' || k === 'exPhone' || k === 'exAddress';

type FormHintFields = { hints?: boolean; hintPlace?: HintPlace; examples?: boolean } & Partial<Record<HintKey, string | undefined>>;

/** Where the hints go: the page's choice, or — on a page saved before the choice existed — what the old switch said. */
export function hintPlaceOf(s: FormHintFields): HintPlace {
  return s.hintPlace ?? (s.hints === false ? 'hidden' : 'below');
}

/**
 * The texts a form shows, or null for none at all: hints switched off, or a country with no defaults where nobody wrote
 * any (that page keeps its boxes exactly as before). The rule of a page saved before `hintPlace`.
 */
export function formHints(s: FormHintFields, country: string | undefined): HintTexts | null {
  if (s.hints === false) return null;
  const own = HINT_KEYS.some((k) => s[k] !== undefined);
  if (!DEFAULTS[country ?? ''] && !own) return null;
  return Object.fromEntries(HINT_KEYS.map((k) => [k, s[k] ?? hintDefault(k, country)])) as HintTexts;
}

/** One box: its placeholder (undefined = the box's own, as before the hints) and the line under it ('' = none). */
export interface BoxText { ph: string | undefined; below: string }
export interface FormBoxes { name: BoxText; phone: BoxText; address: BoxText; inside: boolean }

/** «اكتب اسمك هون ☝️» inside the box points at nothing: the finger goes. */
const inBox = (hint: string) => hint.replace(/\s*☝️?\s*$/u, '').trim();

/**
 * What each of the three boxes shows. A page without `hintPlace` reads exactly as before (`formHints`); a page with it
 * follows its three choices.
 */
export function formBoxes(s: FormHintFields, country: string | undefined): FormBoxes {
  if (s.hintPlace === undefined) {
    const h = formHints(s, country);
    const box = (hint: HintKey, ex: HintKey): BoxText => ({ ph: h ? h[ex] : undefined, below: h?.[hint] ?? '' });
    return { name: box('hintName', 'exName'), phone: box('hintPhone', 'exPhone'), address: box('hintAddress', 'exAddress'), inside: false };
  }
  const place = s.hintPlace;
  const own = HINT_KEYS.some((k) => s[k] !== undefined);
  // A country with no defaults where nobody wrote any: the boxes as they always were, whatever was chosen.
  if (!PLACED_DEFAULTS[country ?? ''] && !own) {
    const none: BoxText = { ph: undefined, below: '' };
    return { name: none, phone: none, address: none, inside: false };
  }
  const text = (k: HintKey) => s[k] ?? hintDefault(k, country, true);
  const box = (hint: HintKey, ex: HintKey): BoxText => {
    const example = s.examples === false ? '' : text(ex);
    const line = place === 'hidden' ? '' : text(hint);
    if (place === 'inside') return { ph: [inBox(line), example].filter(Boolean).join(' — '), below: '' };
    return { ph: example, below: line };
  };
  return { name: box('hintName', 'exName'), phone: box('hintPhone', 'exPhone'), address: box('hintAddress', 'exAddress'), inside: place === 'inside' };
}

/**
 * HOW THE FORM MOVES WHEN A BOX IS TAPPED ON A PHONE (the owner, 3/12):
 *   · `up` — the box goes to the top of what the keyboard leaves, and «تأكيد الطلب» stays in sight above the keyboard;
 *   · `button` — the page scrolls until «تأكيد الطلب» sits above the keyboard (the box stays in sight);
 *   · `none` — nothing: the phone does what it does;
 *   · `center` — the box in the middle of what is left: every page saved before the choice existed.
 */
export const FORM_MOTIONS = ['up', 'button', 'none', 'center'] as const;
export type FormMotion = (typeof FORM_MOTIONS)[number];

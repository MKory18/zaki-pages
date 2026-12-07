// Product variants (size × colour…), contract oms-lp.v1 §1/§3/§4: one choice per piece of the offer.
// Shared by the server renderer, the order route, the chat and the island. Never computes money: a
// combination's priceDelta is shown as the OMS gives it, and every total comes from the OMS quote.
import type { OmsProduct, OmsVariantCombination, OmsVariants } from './oms-types.ts';

/** The product's variants, or null: an older OMS leaves the key out, a product without variants has null. */
export function variantsOf(p: Pick<OmsProduct, 'variants'> | null | undefined): OmsVariants | null {
  const v = p?.variants;
  if (!v || !Array.isArray(v.options) || !v.options.length || !Array.isArray(v.combinations)) return null;
  return v;
}

/**
 * Pieces an offer needs a choice for, and the OMS's own count of units: `quantity` is the total. A gift is only the owner's wording in the
 * offer's name. `freeQuantity` is always 0 now but may still arrive (an older OMS: 2 + 1): it is read as pieces on top, so 2 + 1 is 3 and 3 + 0 is 3,
 * never fewer. One piece when there is no offer.
 */
export const piecesOf = (o: { quantity: number; freeQuantity?: number } | null | undefined): number => (o ? o.quantity + (o.freeQuantity ?? 0) : 1);

/** «يرجى اختيار المقاس واللون لكل قطعة.»: the option names joined with «و», as the OMS words it. */
export const chooseMessage = (v: OmsVariants): string => `يرجى اختيار ${v.options.map((o) => o.name).join(' و')} لكل قطعة.`;
/** One piece left without a full choice. */
export const choosePieceMessage = (v: OmsVariants): string => `اختر ${v.options.map((o) => o.name).join(' و')} لهذه القطعة.`;
export const GONE_MESSAGE = 'أحد الخيارات المختارة لم يعد متاحًا. أعد تحميل الصفحة.';
export const soldOutMessage = (label: string): string => `نفد «${label}». اختر خيارًا آخر.`;

export const comboById = (v: OmsVariants, id: string): OmsVariantCombination | undefined => v.combinations.find((c) => c.id === id);

/** A piece's choice: one value id (or null) per option. */
export type PieceChoice = (string | null)[];

/**
 * Value `valueId` of option `k` can be picked when some in-stock combination has it together with the
 * choices already made for the options before it. Options after it don't narrow it: picking it clears
 * any later choice it no longer fits (see `settle`), so a shopper can never be stuck.
 */
export function canPick(v: OmsVariants, choice: PieceChoice, k: number, valueId: string): boolean {
  return v.combinations.some((c) => c.available && c.values[k] === valueId && c.values.every((x, j) => j >= k || choice[j] == null || choice[j] === x));
}

/** Drops choices that no longer fit the ones before them; an option with a single choosable value takes it. */
export function settle(v: OmsVariants, choice: PieceChoice): PieceChoice {
  const out: PieceChoice = v.options.map((_, k) => choice[k] ?? null);
  v.options.forEach((o, k) => {
    if (out[k] != null && !canPick(v, out, k, out[k]!)) out[k] = null;
    if (out[k] == null && o.values.length === 1 && canPick(v, out, k, o.values[0].id)) out[k] = o.values[0].id;
  });
  return out;
}

/** The variant a finished choice names, when it exists and is in stock. */
export function unitOf(v: OmsVariants, choice: PieceChoice): OmsVariantCombination | null {
  if (choice.length !== v.options.length || choice.some((x) => x == null)) return null;
  const c = v.combinations.find((x) => x.values.length === choice.length && x.values.every((id, k) => id === choice[k]));
  return c && c.available ? c : null;
}

/** The choice behind a variant id (to fill a piece back in), or an empty one. */
export const choiceOf = (v: OmsVariants, variantId: string | null | undefined): PieceChoice =>
  comboById(v, variantId ?? '')?.values.slice() ?? v.options.map(() => null);

/** Resizes the pieces to a new offer, keeping earlier pieces' choices. */
export function resizePieces(v: OmsVariants, pieces: PieceChoice[], count: number): PieceChoice[] {
  return Array.from({ length: count }, (_, i) => settle(v, pieces[i] ?? []));
}

/**
 * The order route's own check, independent of the page's script: one variant id per piece of the offer.
 * Whether each id is still sold and in stock is the OMS's answer (§4), forwarded as it gives it.
 */
export function unitsCountError(v: OmsVariants, units: unknown, count: number): { error: string; fieldErrors: Record<string, string> } | null {
  if (Array.isArray(units) && units.length === count && units.every((u) => typeof u === 'string' && u.length > 0 && u.length <= 64)) return null;
  const msg = chooseMessage(v);
  return { error: msg, fieldErrors: { units: msg } };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
const HEX = /^#[0-9a-fA-F]{3,8}$/;

/** What a finished piece adds or tells: «+2 د.أ», «بقي 3 فقط». Display only, as the OMS gives it. */
export function pieceNote(c: OmsVariantCombination | null, money: (v: number) => string): string {
  if (!c) return '';
  const parts: string[] = [];
  if (c.priceDelta > 0) parts.push(`+${money(c.priceDelta)} لهذا الخيار`);
  else if (c.priceDelta < 0) parts.push(`−${money(-c.priceDelta)} لهذا الخيار`);
  if (c.availableStock != null && c.availableStock >= 1 && c.availableStock <= 20) parts.push(`بقي ${c.availableStock} فقط`);
  return parts.join(' · ');
}

/**
 * One compact picker per piece: real radios inside fieldsets (arrow keys and screen readers work natively),
 * colour dots where the OMS gives a swatch, text pills otherwise. `ns` keeps two pickers on one page apart.
 * Each piece's error box is `e-<ns>units.<i>`, the key the OMS uses for that piece.
 */
export function piecesHtml(v: OmsVariants, count: number, pieces: PieceChoice[], money: (x: number) => string, ns = ''): string {
  const names = v.options.map((o) => o.name).join(' و');
  return Array.from({ length: count }, (_, i) => {
    const choice = settle(v, pieces[i] ?? []);
    const err = `e-${ns}units.${i}`;
    const legend = count === 1 ? `اختر ${names}` : `القطعة ${i + 1}`;
    const opts = v.options.map((o, k) => {
      const picked = o.values.find((x) => x.id === choice[k]);
      const taps = o.values.map((val) => {
        const sw = val.swatch && HEX.test(val.swatch) ? val.swatch : '';
        const off = !canPick(v, choice, k, val.id);
        return `<label class="uv${sw ? ' usw' : ''}"><input type="radio" name="${ns}u${i}-${k}" value="${esc(val.id)}"${choice[k] === val.id ? ' checked' : ''}${off ? ' disabled' : ''}${sw ? ` aria-label="${esc(val.label)}"` : ''} aria-describedby="${err}"><span${sw ? ` style="--sw:${sw}" title="${esc(val.label)}"` : ''}>${sw ? '' : esc(val.label)}</span></label>`;
      }).join('');
      const lab = `${ns}ul-${i}-${k}`;
      return `<div class="uo" role="radiogroup" aria-labelledby="${lab}"><span class="ul" id="${lab}">${esc(o.name)}<b class="upk">${picked ? `: ${esc(picked.label)}` : ''}</b></span><div class="uog">${taps}</div></div>`;
    }).join('');
    return `<fieldset class="fld unp" data-f="${ns}units.${i}" data-i="${i}"><legend>${legend}</legend>${opts}<small class="un-n">${esc(pieceNote(unitOf(v, choice), money))}</small><div class="err" id="${err}"></div></fieldset>`;
  }).join('');
}

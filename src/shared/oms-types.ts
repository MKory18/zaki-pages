// Mirrors contracts/oms-lp.v1.md. The landing system never computes money:
// every number shown or sent comes from these shapes.
import type { OmsAttribution } from './attribution.ts';
export interface OmsOffer {
  id: string;
  name: string;
  /** The offer's total pieces. A gift is only the owner's wording in `name` («قطعتين + قطعة هدية»), never a separate number. */
  quantity: number;
  /** Always 0 from the OMS now, still sent for one release; an older OMS may send 2 + 1. Read as pieces on top: `piecesOf` (shared/variants.ts). Nothing shows it. */
  freeQuantity?: number;
  price: number;
  listPrice: number | null;
  compareAtPrice: number | null;
  isDefault: boolean;
  deliveryIncluded: boolean;
  endsAt: string | null;
  sortOrder: number;
  /**
   * A hidden offer («2 + 1 مجاناً» kept for the OMS chat bot): listed only when asked with `include_hidden=1`, which
   * also marks every offer `hidden: true|false`. Absent from an older OMS and from a read without the flag.
   */
  hidden?: boolean;
}

/** A store of the OMS as a landing key sees it (`GET /stores`): what «أضف بلد / أضف متجر» lists. */
export interface OmsStore { id: string; name: string; active: boolean; country: string; countryName: string; currency: string; minorUnit: number }

export interface OmsProduct {
  id: string;
  sku: string;
  name: string;
  description: string;
  images: string[];
  basePrice: number;
  currency: string;
  minorUnit: number;
  country: string;
  storeName: string;
  /** ACTIVE sells. Anything else is listed so a seller can find it, and refused at the order door. */
  status: string;
  storeActive: boolean;
  availableStock: number | null;
  offers: OmsOffer[];
  /** §1 «variants»: sizes, colours… Null, or absent from an older OMS, when the product has none. */
  variants?: OmsVariants | null;
}

/** §1: the product's options and the combinations that exist. Display only: the quote prices the choice. */
export interface OmsVariants {
  options: { id: string; name: string; values: { id: string; label: string; swatch: string | null }[] }[];
  combinations: OmsVariantCombination[];
}
export interface OmsVariantCombination {
  /** The variant id a piece is ordered with. */
  id: string;
  /** One value id per option, in the options' order. */
  values: string[];
  /** The value labels joined with « · », in the options' order. */
  label: string;
  /** Added per piece of this combination, in the store currency (0 or negative too). */
  priceDelta: number;
  /** False: out of stock, shown greyed and never chosen. */
  available: boolean;
  /** 1..20 on GET /products/:id only; null otherwise. */
  availableStock: number | null;
}

/** §4: one per piece of the chosen offer, paid pieces first, then free ones. */
export interface OmsUnit { variantId: string }

export interface OmsGeo {
  country: string;
  regions: { id: string; name: string }[];
}

export interface OmsQuote {
  subtotal: number;
  discount: number;
  net: number;
  /** The highest fee this region's couriers charge: what is collected can be this or less. */
  deliveryFee: number;
  deliveryIncluded: boolean;
  /** False when the fee table has no row for this region; 0 then means «unknown», not «free». */
  feeKnown: boolean;
  /** False when couriers charge different fees. */
  feeExact: boolean;
  cod: number;
  currency: string;
  minorUnit: number;
  region: { id: string; name: string } | null;
  /** §3: the pieces' price deltas, already inside subtotal/net/cod. Absent from an older OMS. */
  variantsDelta?: number;
  /** §3: pieces this offer needs a choice for (0 when the product has no variants). */
  unitsRequired?: number;
}

export interface OmsOrderInput {
  productId: string;
  offerId: string;
  landingPageId: string;
  full_name: string;
  phone: string;
  alt_phone?: string;
  address: string;
  city: string;
  notes?: string;
  campaign?: string;
  deviceClass?: string | null;
  /** The visit's ad: the contract's keys (contracts/pages-mediabuyer.v1.json: method, ad_id, adset_id, campaign_id,
   *  ad_name, utm_source, utm_medium, fbclid, fbc, fbp, landing_url) plus the earlier ones (utm_*, c, …), always built
   *  by `omsAttribution` (src/shared/attribution.ts). The OMS maps them (§4). */
  attribution?: OmsAttribution;
  /** The id of the Purchase event this system sends for the order, browser and server alike. */
  event_id?: string;
  /** The visitor's browser, as sent to Meta with that event. */
  client_user_agent?: string;
  /** §4: the choice for every piece, when the product has variants. Never sent for a product without. */
  units?: OmsUnit[];
  /** §4 «بيانات المطابقة»: optional, additive; what the OMS needs for its own matching server events. No name/phone/address. */
  fbp?: string;
  fbc?: string;
  event_source_url?: string;
  /** = event_id: the browser pixel's event id for the order event (Purchase or Lead). */
  browser_event_id?: string;
  /** The first enabled Meta pixel that runs on this page. */
  pixel_id?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  utm_term?: string;
  ad_id?: string;
  ad_name?: string;
  page_id?: string;
  page_slug?: string;
  /** Present only when this page's custom conversions are on: Pages sends them, the OMS skips its own for this order. */
  cc_sender?: 'pages';
}

export interface OmsPostOrderOffer {
  id: string; name: string; quantity: number; freeQuantity?: number; price: number; listPrice: number | null;
}

/** The order's offer was replaced: `total` is the goods as stored, `cod` what the customer now pays. */
export interface OmsOfferSwap {
  total: number; added: number; currency: string;
  offer?: { id: string; name: string; quantity: number; freeQuantity?: number; price: number };
  cod?: number; deliveryFee?: number; deliveryIncluded?: boolean; feeKnown?: boolean; feeExact?: boolean;
}

export interface OmsOrderCreated {
  success: true;
  orderNumber: string;
  addonToken: string | null;
  postOrderOffer: OmsPostOrderOffer | null;
  postOrderWindowMinutes: number;
  /** The order's goods, as stored. Conversion events report this. */
  total: number;
  currency: string;
  recommendations: { id: string; name: string; price: number; image: string }[];
  /** Goods plus the fee shown at quote. Display only: the fee is written when the order ships. */
  cod?: number;
  deliveryFee?: number;
  deliveryIncluded?: boolean;
  feeKnown?: boolean;
  feeExact?: boolean;
}

/** contracts/oms-lp.v1.md §8: the order as the confirmation chat sees it. Every number is the OMS's. */
export interface ChatOrder {
  orderNumber: string;
  createdAt: string;
  confirmationStatus: string;
  editable: boolean;
  storeName: string;
  currency: string;
  minorUnit: number;
  paymentMethod: string;
  customer: { name: string; phone: string; city: string; address: string; notes: string };
  items: { productId: string; name: string; offerId: string; offerName: string; quantity: number; freeQuantity?: number; price: number;
    /** §8: the choice of every piece (empty when none was made, or the product has no variants). */
    units?: { variantId: string; label: string }[] }[];
  offers: { id: string; name: string; quantity: number; freeQuantity?: number; price: number }[];
  /** §8: the product's §1 variants block, or null. */
  variants?: OmsVariants | null;
  total: number;
  cod: number;
  deliveryFee: number;
  deliveryIncluded: boolean;
  feeKnown: boolean;
  feeExact: boolean;
}
export type ChatAction = 'confirm' | 'cancel' | 'address' | 'offer' | 'follow-up';

/** §11: one thing the staff did in the OMS inbox «رسائل اللاندينج», in `seq` order. */
export interface OmsChatUpdate {
  seq: string;
  id: string;
  sessionId: string;
  kind: 'staff' | 'paused' | 'resumed';
  text?: string;
  at: string;
}

export interface OmsError {
  error: string;
  fieldErrors?: Record<string, string>;
}

// Mirrors contracts/oms-lp.v1.md. The landing system never computes money:
// every number shown or sent comes from these shapes.
import type { OmsAttribution } from './attribution.ts';
export interface OmsOffer {
  id: string;
  name: string;
  quantity: number;
  freeQuantity: number;
  price: number;
  listPrice: number | null;
  compareAtPrice: number | null;
  isDefault: boolean;
  deliveryIncluded: boolean;
  endsAt: string | null;
  sortOrder: number;
}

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
}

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
}

export interface OmsPostOrderOffer {
  id: string; name: string; quantity: number; freeQuantity: number; price: number; listPrice: number | null;
}

/** The order's offer was replaced: `total` is the goods as stored, `cod` what the customer now pays. */
export interface OmsOfferSwap {
  total: number; added: number; currency: string;
  offer?: { id: string; name: string; quantity: number; freeQuantity: number; price: number };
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
  items: { productId: string; name: string; offerId: string; offerName: string; quantity: number; freeQuantity: number; price: number }[];
  offers: { id: string; name: string; quantity: number; freeQuantity: number; price: number }[];
  total: number;
  cod: number;
  deliveryFee: number;
  deliveryIncluded: boolean;
  feeKnown: boolean;
  feeExact: boolean;
}
export type ChatAction = 'confirm' | 'cancel' | 'address' | 'offer' | 'follow-up';

export interface OmsError {
  error: string;
  fieldErrors?: Record<string, string>;
}

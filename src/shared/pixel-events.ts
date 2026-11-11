// One name per event per platform, shared by the browser pixel and the server call so the two can be merged.
export const SNAP_EVENT: Record<string, string> = { PageView: 'PAGE_VIEW', ViewContent: 'VIEW_CONTENT', AddToCart: 'ADD_CART', InitiateCheckout: 'START_CHECKOUT', Purchase: 'PURCHASE', Lead: 'SIGN_UP' };
export const GOOGLE_EVENT: Record<string, string> = { PageView: 'page_view', ViewContent: 'view_item', AddToCart: 'add_to_cart', InitiateCheckout: 'begin_checkout', Purchase: 'purchase', Lead: 'generate_lead' };
export const TIKTOK_EVENT: Record<string, string> = { ViewContent: 'ViewContent', AddToCart: 'AddToCart', InitiateCheckout: 'InitiateCheckout', Purchase: 'CompletePayment', Lead: 'SubmitForm' };

// Emoji break the prefilled Messenger message, so a stored message is cleaned where it is used.
export const stripEmoji = (s: string): string => s.replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\u{FE0F}\u{200D}\u{20E3}\u{1F1E6}-\u{1F1FF}]/gu, '').replace(/ {2,}/g, ' ').trim();

// Page content model. Honesty rules are structural: a claim the page must not
// make has no field to be written into (report §2.3.22).
import { z } from 'zod';
import { sanitizeRich, richVisibleLength, MAX_RICH_LENGTH } from './rich-text.ts';
import { FONT_KEYS } from './rich-text.ts';
import { FORM_MOTIONS } from './form-hints.ts';

export const CONTENT_VERSION = 1;

const rich = (max: number, def = '') =>
  z.string().max(Math.min(MAX_RICH_LENGTH, max * 4 + 300)).default(def)
    .transform(sanitizeRich)
    .refine((v) => richVisibleLength(v) <= max, { message: `النص أطول من ${max} حرفًا` });
const text = (max: number, def = '') => z.string().max(max, `النص أطول من ${max} حرفًا`).default(def);

const URL_OK = /^(https?:\/\/|\/(?!\/)|mailto:|tel:)/i;
export const externalUrl = z.string().max(2048).default('').refine((v) => v === '' || URL_OK.test(v), { message: 'رابط غير صالح' });
const IMG_OK = /^(https?:\/\/|\/(?!\/))[^\s"'<>]*$/i;
export const imageUrl = z.string().max(2048).default('').refine((v) => v === '' || IMG_OK.test(v), { message: 'رابط صورة غير صالح' });

const color = z.string().max(9).default('');
const backgroundSchema = z.object({
  kind: z.enum(['none', 'solid', 'gradient', 'image']).default('none'),
  from: color, to: color,
  angle: z.number().min(0).max(360).default(160),
  image: imageUrl,
  overlay: z.number().min(0).max(0.8).default(0.35),
}).prefault({});
const textLook = z.object({
  font: z.string().max(40).default(''),
  headingFont: z.string().max(40).default(''),
  scale: z.enum(['xs', 's', 'm', 'l', 'xl']).default('m'),
  weight: z.enum(['', 'medium', 'bold', 'black']).default(''),
  italic: z.boolean().default(false),
  color, headingColor: color,
}).prefault({});
const buttonLook = z.object({
  fill: color, label: color,
  size: z.enum(['s', 'm', 'l']).default('m'),
  wide: z.boolean().default(false),
}).prefault({});
export const lookSchema = z.object({
  width: z.enum(['normal', 'narrow', 'wide', 'full']).default('normal'),
  align: z.enum(['start', 'center', 'end']).default('center'),
  space: z.enum(['normal', 'none', 'tight', 'roomy']).default('normal'),
  background: backgroundSchema,
  text: textLook,
  button: buttonLook,
}).prefault({});
export type Look = z.infer<typeof lookSchema>;

const base = { id: z.string().min(1).max(60), enabled: z.boolean().default(true), look: lookSchema };

export const HERO_VARIANTS = ['productFirst', 'worldFirst', 'offerStrip', 'editorial', 'splitProof'] as const;

const sectionVariants = [
  z.object({ ...base, type: z.literal('announcement'), text: rich(140) }),
  z.object({ ...base, type: z.literal('hero'),
    variant: z.enum(HERO_VARIANTS).default('productFirst'),
    image: imageUrl, headline: rich(120), subheadline: rich(240),
    showPrice: z.boolean().default(true), ctaText: text(40, 'اطلب الآن') }),
  z.object({ ...base, type: z.literal('slider'), title: rich(120),
    images: z.array(imageUrl).max(10).default([]),
    autoplay: z.boolean().default(true), seconds: z.number().int().min(2).max(10).default(4) }),
  z.object({ ...base, type: z.literal('benefits'), title: rich(120, 'لماذا هذا المنتج؟'),
    items: z.array(z.object({ title: rich(80), text: rich(200) })).max(8).default([]) }),
  z.object({ ...base, type: z.literal('gallery'), title: rich(120),
    images: z.array(imageUrl).max(12).default([]), layout: z.enum(['grid', 'stack']).default('grid') }),
  z.object({ ...base, type: z.literal('text'), title: rich(120), body: text(4000) }),
  z.object({ ...base, type: z.literal('offers'), title: rich(120, 'اختر العرض المناسب') }),
  // Seller-written reviews only. No orderId, no "order" source: a seller line
  // cannot wear a verified-buyer badge.
  z.object({ ...base, type: z.literal('reviews'), title: rich(120, 'آراء المشترين'),
    items: z.array(z.object({
      name: rich(60), text: rich(400), stars: z.number().int().min(1).max(5).default(5),
      source: z.enum(['whatsapp', 'facebook', 'call', 'other']).default('other'),
      addedBy: text(80), addedAt: text(40), photo: imageUrl,
    })).max(12).default([]) }),
  z.object({ ...base, type: z.literal('faq'), title: rich(120, 'أسئلة شائعة'),
    items: z.array(z.object({ q: text(200), a: text(800) })).max(12).default([]) }),
  z.object({ ...base, type: z.literal('comparison'), title: rich(120, 'لماذا هذا وليس غيره'),
    oursLabel: text(40, 'منتجنا'), theirsLabel: text(40, 'البدائل'),
    rows: z.array(z.object({ aspect: text(80), ours: text(120), theirs: text(120) })).max(6).default([]) }),
  z.object({ ...base, type: z.literal('timeline'), title: rich(120, 'ماذا يحدث مع الوقت'),
    points: z.array(z.object({ when: text(40), what: text(240) })).max(5).default([]) }),
  z.object({ ...base, type: z.literal('quiz'), title: rich(120, 'أي واحد يناسبك؟'),
    questions: z.array(z.object({ ask: text(120), options: z.array(text(60)).max(4).default([]) })).max(3).default([]),
    result: rich(240) }),
  z.object({ ...base, type: z.literal('objections'), title: rich(120, 'ممكن تكون عم تفكر…'),
    items: z.array(z.object({ doubt: text(160), answer: text(600) })).max(6).default([]),
    guarantee: rich(240) }),
  z.object({ ...base, type: z.literal('mechanism'), title: rich(120, 'كيف يشتغل'),
    steps: z.array(z.object({ title: text(80), text: text(240) })).max(5).default([]),
    ingredients: z.array(z.object({ name: text(60), does: text(160) })).max(8).default([]) }),
  // No "only N left" field: stock is read from the OMS or not shown at all.
  z.object({ ...base, type: z.literal('urgency'), text: rich(140),
    countdown: z.enum(['visitor', 'offer']).default('visitor'),
    minutes: z.number().int().min(0).max(1440).default(0),
    showRealStock: z.boolean().default(false) }),
  z.object({ ...base, type: z.literal('form'),
    title: rich(120, 'أكمل الطلب'),
    subtitle: rich(240, 'املأ بياناتك ويتواصل معك فريقنا للتأكيد'),
    formStyle: z.enum(['card', 'compact']).default('card'),
    offerStyle: z.enum(['cards', 'radio', 'select']).default('cards'),
    submitLabel: text(40, 'تأكيد الطلب'),
    altPhone: z.enum(['hidden', 'optional', 'required']).default('hidden'),
    notes: z.enum(['hidden', 'optional', 'required']).default('optional'),
    /** 'address': no city list, one «العنوان» box; the OMS takes the order without a region and the team sets it when confirming. */
    cityField: z.enum(['select', 'address']).default('select'),
    /**
     * «اختيار المتغيرات» of a product that has them in the OMS (any number of kinds: size, colour, material…):
     * 'customer' = a choice per piece of the chosen offer on the form (every page saved before keeps it); 'hidden' = no
     * choice here, the order goes with its pieces only and the team picks each one when confirming, by stock (the OMS
     * records «ما انختار المقاس واللون»).
     */
    variantPicker: z.enum(['customer', 'hidden']).default('customer'),
    /**
     * «إرشادات الخانات» (shared/form-hints.ts): a line under the name, phone and address boxes and an example inside each.
     * A text left unset is the product country's default; '' hides that one; `hints: false` hides them all.
     */
    hints: z.boolean().default(true),
    hintName: z.string().max(80).optional(), exName: z.string().max(80).optional(),
    hintPhone: z.string().max(80).optional(), exPhone: z.string().max(80).optional(),
    hintAddress: z.string().max(80).optional(), exAddress: z.string().max(80).optional(),
    /**
     * THE FORM WHILE THE CUSTOMER TYPES (the owner, 3/12: «النموذج بينزل لتحت فبيختفي زر تأكيد الطلب»). Every default
     * below is what a page saved before showed and did, so no page changes by itself; a NEW page gets the owner's
     * choices from `SEEDS.form`.
     *   · `hintPlace` — the hint inside the box with the example, under it, or hidden. Unset = the old `hints` switch.
     *   · `examples` — the example inside the box, or none.
     *   · `motion` — how the form moves when a box is tapped on a phone (shared/form-hints.ts `FormMotion`).
     *   · `typingHide` — the «اطلب الآن» bar and the chat bubble step aside while a box is being typed in.
     */
    hintPlace: z.enum(['inside', 'below', 'hidden']).optional(),
    examples: z.boolean().default(true),
    motion: z.enum(FORM_MOTIONS).default('center'),
    typingHide: z.boolean().default(false),
    whatsappAfter: z.boolean().default(true),
    whatsappLabel: text(40, 'أكّد طلبك على واتساب'),
    whatsappMessage: text(300, 'مرحبًا، بدي أأكد طلبي رقم {رقم_الطلب}'),
    messengerAfter: z.boolean().default(true),
    messengerLabel: text(40, 'راسلنا على ماسنجر'),
    messengerMessage: text(300, 'مرحبًا، طلبي رقم {رقم_الطلب}'),
    aiChat: z.boolean().default(false),
    /** «عندك سؤال؟»: the assistant on the page before any order (questions, or the order itself in the chat). On unless the owner turns it off. */
    preChat: z.boolean().default(true),
    /** «فتح الكيبورد عند الضغط على اطلب»: an order button scrolls to the offer chooser and also puts the cursor in the name box. Off: the scroll alone, no keyboard. */
    autoFocus: z.boolean().default(false),
    // This page's own assistant; anything left empty falls back to the general profile.
    aiName: text(30),
    aiAvatar: imageUrl,
    aiAvatarY: z.number().int().min(0).max(100).default(30),
    aiWelcome: text(600),
    /** This page's own instructions for the assistant (sizes and colours for clothes, usage for a cream…). */
    aiPrompt: text(3000),
    /** What the assistant may tell customers about this page's product, written by the store owner. */
    aiInfo: z.object({
      description: text(3000), features: text(2000), usage: text(2000), ingredients: text(2000),
      shipping: text(1000), warranty: text(1000),
      faq: z.array(z.object({ q: text(200), a: text(800) })).max(20).default([]),
    }).prefault({}) }),
  z.object({ ...base, type: z.literal('trust'),
    items: z.array(z.object({ title: rich(40), text: rich(80) })).max(4).default([]) }),
  z.object({ ...base, type: z.literal('footer'), text: rich(200),
    columns: z.array(z.object({
      title: text(60),
      links: z.array(z.object({ label: text(60), url: externalUrl })).max(8).default([]),
    })).max(4).default([]) }),
  z.object({ ...base, type: z.literal('sticky'), text: text(40, 'اطلب الآن'),
    // mini: a small card with the product, its price and the button; bar: one wide button.
    style: z.enum(['mini', 'bar']).default('mini'),
    /** The picture beside «اطلب» on the mini card; empty = the product's picture, else the gallery's first. */
    image: imageUrl,
    showPrice: z.boolean().default(true),
    motion: z.enum(['none', 'bounce', 'sway']).default('none'),
    motionSpeed: z.enum(['slow', 'normal', 'fast']).default('normal') }),
  z.object({ ...base, type: z.literal('thankyou'),
    title: text(80, 'تم تسجيل طلبك بنجاح'),
    message: text(400, 'سنتواصل معك قريبًا لتأكيد الطلب.'),
    upsellTitle: text(80, 'لحظة! عرض خاص قبل ما نجهّز طلبك'),
    upsellText: text(300),
    upsellImage: imageUrl,
    upsellYes: text(40, 'أيوه، بدي العرض'),
    upsellNo: text(40, 'لا شكرًا') }),
  z.object({ ...base, type: z.literal('catalog'), title: rich(120, 'عروض أخرى'),
    columns: z.number().int().min(2).max(4).default(3),
    limit: z.number().int().min(0).max(60).default(0) }),
  // YouTube, Vimeo or an mp4 address. Nothing loads from the video site until the visitor presses play.
  z.object({ ...base, type: z.literal('video'), title: rich(120), url: externalUrl, poster: imageUrl, caption: rich(200) }),
  z.object({ ...base, type: z.literal('compare'), title: rich(120), before: imageUrl, after: imageUrl,
    beforeLabel: text(30, 'قبل'), afterLabel: text(30, 'بعد') }),
  z.object({ ...base, type: z.literal('marquee'), items: z.array(text(80)).max(10).default([]),
    speed: z.enum(['slow', 'normal', 'fast']).default('normal') }),
  z.object({ ...base, type: z.literal('imagetext'), title: rich(120), text: rich(600), image: imageUrl,
    side: z.enum(['start', 'end']).default('start'), ctaText: text(40) }),
  z.object({ ...base, type: z.literal('button'), text: text(40, 'اطلب الآن'),
    target: z.enum(['form', 'url']).default('form'), url: externalUrl, note: rich(140) }),
  z.object({ ...base, type: z.literal('spacer'), size: z.enum(['s', 'm', 'l']).default('m'), line: z.boolean().default(false) }),
  z.object({ ...base, type: z.literal('social'), title: rich(120, 'تابعنا'),
    whatsapp: externalUrl, facebook: externalUrl, instagram: externalUrl, tiktok: externalUrl, telegram: externalUrl, youtube: externalUrl }),
  // Clothes on hangers, turned sideways; a tap turns one to the front, a second tap opens it up close.
  // No price field: the hang-tag shows the seller's own word or the OMS offer price, never a typed number.
  z.object({ ...base, type: z.literal('rail'),
    eyebrow: text(60, 'تشكيلة جديدة · ستريت وير'), title: rich(120),
    caption: text(140, 'اضغط على القطعة لتلفّها، واضغط مرة ثانية لتشوفها عن قرب'),
    kind: z.enum(['hoodie', 'tee']).default('hoodie'),
    // آ«photoآ»: the pictures already show their own hanger and price tag, so the rail draws neither.
    hanger: z.enum(['wood', 'matte', 'none', 'photo']).default('wood'),
    autoplay: z.boolean().default(false),
    showPrice: z.boolean().default(true),
    ctaText: text(40, 'تسوّق التشكيلة'),
    orderText: text(40, 'اطلب هذا اللون'),
    // «studio»: the cream studio look (a thin rope, paper tags, the piece's name under the rail, a full-screen close-up
    // with colour dots and sizes). A rail saved before it keeps «pastel».
    style: z.enum(['pastel', 'studio']).default('pastel'),
    // The studio's line beside the link under the rail: what the pieces are made of, in the seller's words.
    blurb: text(140),
    // The sizes the close-up offers, each with its own measurements line. A product with a size option in the OMS
    // shows the OMS's sizes instead; a line here still shows under the one with the same label.
    sizes: z.array(z.object({ label: text(8), note: text(48) })).max(8).default([]),
    items: z.array(z.object({
      name: text(40), color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'لون غير صالح').default('#8e9196'),
      image: imageUrl, backImage: imageUrl, tag: text(24), description: text(240), details: text(160),
    })).max(8).default([]) }),
  z.object({ ...base, type: z.literal('looks'), title: rich(120, 'جرّب اللوك'), subtitle: rich(200),
    items: z.array(z.object({ image: imageUrl, name: text(60), pieces: text(120) })).max(10).default([]) }),
] as const;

export const landingSectionSchema = z.discriminatedUnion('type', sectionVariants);
export type Section = z.infer<typeof landingSectionSchema>;
export type SectionType = Section['type'];
export type SectionOf<T extends SectionType> = Extract<Section, { type: T }>;

export const SECTION_TYPES = sectionVariants.map((v) => v.shape.type.value) as SectionType[];
export const SINGLETON = new Set<SectionType>(['announcement', 'hero', 'offers', 'form', 'trust', 'footer', 'urgency', 'sticky', 'thankyou']);
export const LOCKED_SECTIONS = new Set<SectionType>(['form', 'sticky']);
export const MAX_SECTIONS = 40;
export const COD_LINE = 'ادفع عند الاستلام — لا حاجة لبطاقة';

export const themeSchema = z.object({
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'لون غير صالح'),
  mood: z.enum(['clean', 'warm', 'mint', 'night', 'luxe', 'bold', 'blush', 'clinic', 'pastel']).default('clean'),
  font: z.enum(FONT_KEYS).default('cairo'),
  headingFont: z.enum(['', ...FONT_KEYS]).default(''),
  corners: z.enum(['sharp', 'soft', 'round']).default('soft'),
  design: z.string().max(40).default(''),
  treatment: z.enum(['clean', 'bold', 'soft', 'luxe', 'editorial', 'pop', 'clinic', 'organic']).default('clean'),
  // The seller's own finish on top of the design. Every field has a default, so a page saved before keeps its look.
  buttonStyle: z.enum(['solid', 'gradient', 'outline', 'glow', 'raised']).default('solid'),
  shadow: z.enum(['none', 'soft', 'strong']).default('soft'),
  pattern: z.enum(['none', 'dots', 'grid', 'diagonal', 'glow', 'waves']).default('none'),
  headingScale: z.enum(['s', 'm', 'l', 'xl']).default('m'),
  bg: z.string().regex(/^(#[0-9a-fA-F]{6})?$/).default(''),
  surface: z.string().regex(/^(#[0-9a-fA-F]{6})?$/).default(''),
  text: z.string().regex(/^(#[0-9a-fA-F]{6})?$/).default(''),
  animate: z.boolean().default(true),
  pulse: z.boolean().default(false),
});
export type Theme = z.infer<typeof themeSchema>;

export const seoSchema = z.object({
  title: z.string().max(70).default(''),
  description: z.string().max(170).default(''),
  image: imageUrl,
  noindex: z.boolean().default(false),
}).prefault({});
export type Seo = z.infer<typeof seoSchema>;

export const contentSchema = z.object({
  v: z.number().int().default(CONTENT_VERSION),
  theme: themeSchema,
  sections: z.array(landingSectionSchema).max(MAX_SECTIONS, `أقسام الصفحة أكثر من المسموح: ${MAX_SECTIONS} على الأكثر`),
  seo: seoSchema,
});
export type PageContent = z.infer<typeof contentSchema>;

const FIELD_AR: Record<string, string> = {
  headline: 'العنوان', subheadline: 'العنوان الفرعي', title: 'العنوان', text: 'النص', body: 'النص',
  ctaText: 'نص الزر', image: 'الصورة', images: 'الصور', items: 'البنود', q: 'السؤال', a: 'الجواب',
  ask: 'السؤال', options: 'الخيارات', doubt: 'الاعتراض', answer: 'الجواب', when: 'الموعد', what: 'الوصف',
  aspect: 'وجه المقارنة', ours: 'منتجنا', theirs: 'البدائل', url: 'الرابط',
  eyebrow: 'السطر الصغير', caption: 'سطر الإرشاد', name: 'الاسم', color: 'اللون', backImage: 'صورة الخلف', tag: 'بطاقة السعر',
  description: 'الوصف', details: 'التفاصيل', pieces: 'القطع', sizes: 'المقاسات',
};

export const SECTION_LABEL: Record<SectionType, string> = {
  announcement: 'شريط إعلان', hero: 'الواجهة', slider: 'سلايدر صور', benefits: 'المميزات', gallery: 'معرض الصور',
  text: 'نص وشرح', offers: 'العروض', reviews: 'آراء المشترين', faq: 'أسئلة شائعة', comparison: 'جدول مقارنة',
  timeline: 'خط زمني', quiz: 'اختبار قصير', objections: 'الاعتراضات وجوابها', mechanism: 'كيف يشتغل',
  urgency: 'تحفيز', form: 'نموذج الطلب', trust: 'ضمانات', footer: 'التذييل', sticky: 'زر عائم',
  thankyou: 'صفحة الشكر', catalog: 'صفحات أخرى',
  video: 'فيديو', compare: 'قبل وبعد', marquee: 'شريط متحرك', imagetext: 'صورة مع نص', button: 'زر طلب', spacer: 'فاصل', social: 'وسائل التواصل',
  rail: 'رف الملابس', looks: 'جرّب اللوك',
};

/** One Arabic sentence naming the section, position, field and limit. */
export function contentRefusal(error: z.ZodError, raw: unknown): string {
  const issue = error.issues[0];
  if (!issue) return 'بيانات غير صالحة';
  const path = issue.path;
  if (path[0] === 'sections' && typeof path[1] === 'number') {
    const sec = (raw as { sections?: { type?: string }[] })?.sections?.[path[1]];
    const label = SECTION_LABEL[sec?.type as SectionType];
    if (!label) return 'أقسام الصفحة غير صالحة';
    const fieldKey = [...path].reverse().find((p) => typeof p === 'string') as string | undefined;
    const field = (fieldKey && FIELD_AR[fieldKey]) || fieldKey || '';
    const msg = /[؀-ۿ]/.test(issue.message) ? issue.message : 'قيمة غير صالحة';
    return `${label} (القسم ${path[1] + 1}) — ${field}: ${msg}`;
  }
  return /[؀-ۿ]/.test(issue.message) ? issue.message : 'بيانات غير صالحة';
}

/** A stored block that no longer validates drops alone; the page keeps selling. */
export function parseSections(raw: unknown): Section[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Section[] = [];
  for (const item of raw) {
    const r = landingSectionSchema.safeParse(item);
    if (r.success && !seen.has(r.data.id)) { seen.add(r.data.id); out.push(r.data); }
  }
  return out;
}

function rid(): string {
  return Math.random().toString(36).slice(2, 8);
}

const SEEDS: Partial<Record<SectionType, Record<string, unknown>>> = {
  announcement: { text: 'توصيل لجميع المحافظات' },
  // A new page's form while the customer types (the owner, 3/12): the example shown, the hint inside the box, the form
  // goes up with «تأكيد الطلب» kept above the keyboard, and the bar and the chat bubble step aside.
  form: { examples: true, hintPlace: 'inside', motion: 'up', typingHide: true },
  benefits: { items: [{ title: 'جودة مضمونة', text: '' }, { title: 'توصيل سريع', text: '' }, { title: 'دفع عند الاستلام', text: '' }] },
  reviews: { items: [] },
  faq: { items: [{ q: 'كيف أدفع؟', a: 'تدفع نقدًا عند استلام طلبك.' }] },
  comparison: { rows: [{ aspect: '', ours: '', theirs: '' }] },
  timeline: { points: [{ when: '', what: '' }] },
  quiz: { questions: [{ ask: '', options: ['', ''] }] },
  objections: { items: [{ doubt: '', answer: '' }] },
  mechanism: { steps: [{ title: '', text: '' }] },
  trust: { items: [] },
  marquee: { items: ['توصيل مجاني لكل المحافظات', 'الدفع عند الاستلام', 'عرض لفترة محدودة'] },
  // Colours only, so the rail shows at once; names say what they are, prices come from the OMS.
  // A new rail is the studio one (the owner, 29/11); sizes are labels only — the seller writes the measurements.
  rail: { style: 'studio', eyebrow: 'تشكيلة جديدة · هوديز', orderText: 'اطلب هذا',
    caption: 'اضغط على قطعة لتلفّها وتفتحها عن قرب', items: [
    { name: 'هودي رمادي', color: '#8e9196' },
    { name: 'هودي كحلي', color: '#1f2a44' },
    { name: 'هودي أخضر', color: '#4f6b52' },
  ], sizes: ['S', 'M', 'L', 'XL'].map((label) => ({ label, note: '' })) },
};

export function newSection<T extends SectionType>(type: T, over: Record<string, unknown> = {}): SectionOf<T> {
  return landingSectionSchema.parse({ id: `${type}-${rid()}`, type, ...SEEDS[type], ...over }) as SectionOf<T>;
}

export function starterSections(): Section[] {
  return (['announcement', 'hero', 'offers', 'benefits', 'form', 'trust', 'footer', 'sticky', 'thankyou'] as SectionType[]).map((t) => newSection(t));
}

/** Runs at render, not at save: every public page can always take an order. */
export function ensureSellingCore(sections: Section[]): Section[] {
  const out = sections.map((s) => (LOCKED_SECTIONS.has(s.type) && !s.enabled ? { ...s, enabled: true } : s));
  for (const t of LOCKED_SECTIONS) if (!out.some((s) => s.type === t)) out.push(newSection(t));
  return out;
}

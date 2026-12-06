// A structure is the persuasion order of a page, independent of how it looks.
// page = structure × design. No colour, font or shape here, and no invented facts:
// seeded copy is headings only, the seller writes the claims.
import { newSection, type PageContent, type Section, type SectionType, themeSchema } from './sections.ts';
import { DESIGNS, designById } from './designs.ts';

export interface Structure {
  id: string;
  name: string;
  forWhom: string;
  temperature: 'cold' | 'warm' | 'hot' | 'hesitant';
  sequence: SectionType[];
  titles?: Partial<Record<SectionType, string>>;
  heroVariant?: 'productFirst' | 'worldFirst' | 'offerStrip' | 'editorial' | 'splitProof';
  /** The design this structure was drawn for; the new-page wizard picks it when the structure is chosen. */
  design?: string;
  /**
   * What a section of this structure starts with, by its place in `sequence`, built from the product (its name, pictures and
   * description) and never from another page's wording: no price, currency or claim is typed here (the form reads the offers).
   */
  seeds?: (((product: ProductSeed) => Record<string, unknown>) | undefined)[];
}

export type ProductSeed = { name?: string; images?: string[]; description?: string };
const clip = (v: string | undefined, n: number) => (v ?? '').slice(0, n);
const plain = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Vara («hareer-vara», the owner's best page): the product's title, its designed pictures stacked, an order bar, the
 * product's words, the order form (a dropdown of the offers, name, phone and one address box), how the order reaches you,
 * questions, a closing line and a second order bar, with the small «اضغط هنا للطلب» card floating over it all.
 * Only the arrangement and the look are Vara's. Every word about the product, its pictures, price and currency come from the
 * product and its offers; what Vara said about its own cream (free delivery, laser, ...) is not here.
 */
const VARA: [SectionType, ((p: ProductSeed) => Record<string, unknown>)?][] = [
  ['text', (p) => ({ title: clip(p.name, 120), body: '', look: { space: 'tight', text: { scale: 'l' } } })],
  ['gallery', (p) => ({ title: '', images: (p.images ?? []).slice(0, 12), layout: 'stack', look: { space: 'none' } })],
  ['button', () => ({ text: 'اطلب الآن', target: 'form', look: { space: 'tight' } })],
  ['text', (p) => ({ title: clip(p.name, 120), body: plain(p.description ?? '').slice(0, 4000), look: { space: 'tight' } })],
  ['form', () => ({
    title: 'أكمل طلبك الآن', subtitle: '👇 اختر العرض المناسب، وبعدين اكتب اسمك ورقمك وعنوانك',
    formStyle: 'compact', offerStyle: 'select', cityField: 'address', altPhone: 'hidden', notes: 'hidden', submitLabel: 'اضغط هنا لإتمام الطلب ✅',
  })],
  ['mechanism', () => ({ title: 'كيف بيوصلك طلبك؟', steps: [{ title: '📝 عبّي الفورم', text: '' }, { title: '📞 منتصل فيك نأكد الطلب', text: '' }, { title: '🚚 منوصلّك الطلب لباب بيتك', text: '' }, { title: '💵 بتدفع عند الاستلام', text: '' }] })],
  ['faq', () => ({ title: 'أسئلة بتهمّك', items: [{ q: 'كيف بدفع؟', a: 'الدفع عند الاستلام، يعني ما بتدفع أي شي قبل ما يوصلك الطلب لإيدك.' }, { q: 'شو بصير بعد ما أطلب؟', a: 'فريقنا بيتصل فيك يأكد الطلب، وبعدها بنبعتلك الطلب لباب بيتك.' }] })],
  ['text', (p) => ({ title: p.name ? `جاهز تطلب ${clip(p.name, 90)}؟` : 'جاهز تطلب؟', body: 'اطلب هلّق وادفع عند الاستلام.', look: { space: 'tight' } })],
  ['button', () => ({ text: 'اطلب الآن – الدفع عند الاستلام', target: 'form', note: '💵 الدفع عند الاستلام', look: { space: 'tight' } })],
  ['footer'],
  ['sticky', () => ({ text: '🛒 اضغط هنا للطلب', style: 'mini', motion: 'bounce', showPrice: false })],
  ['thankyou'],
];

/**
 * The owner's choice for «القالب الافتراضي» (Settings) starts here, until the owner picks another. It is a starting value,
 * not a rule: a stored choice always wins, and every other structure stays in the new-page wizard.
 */
export const INITIAL_DEFAULT_TEMPLATE = { structure: 'vara', design: 'vara' } as const;
export type TemplateChoice = { structure: string; design: string };

/** Sections that can open a page in place of the classic hero (a stack of designed pictures opens the Vara page). */
export const FIRST_SCREEN: SectionType[] = ['hero', 'rail', 'gallery'];

const tail: SectionType[] = ['form', 'trust', 'footer', 'sticky', 'thankyou'];

export const STRUCTURES: Structure[] = [
  { id: 'offer-first', name: 'العرض أولاً', forWhom: 'جمهور ساخن يعرف المنتج وينتظر السعر', temperature: 'hot', heroVariant: 'offerStrip',
    sequence: ['announcement', 'hero', 'offers', 'benefits', 'faq', ...tail] },
  { id: 'problem-solution', name: 'المشكلة ثم الحل', forWhom: 'منتج يحل ألمًا يعرفه الزبون', temperature: 'cold',
    sequence: ['hero', 'text', 'text', 'mechanism', 'benefits', 'reviews', 'offers', 'faq', ...tail],
    titles: { text: 'المشكلة', mechanism: 'الحل', benefits: 'شو بتستفيد' } },
  { id: 'mechanism', name: 'كيف يشتغل', forWhom: 'منتج يحتاج شرحًا حتى يُصدَّق', temperature: 'cold', heroVariant: 'editorial',
    sequence: ['hero', 'mechanism', 'benefits', 'timeline', 'reviews', 'offers', 'faq', ...tail] },
  { id: 'the-hack', name: 'الحيلة الذكية', forWhom: 'منتج عملي يختصر مجهودًا يوميًا', temperature: 'warm', heroVariant: 'worldFirst',
    sequence: ['hero', 'slider', 'mechanism', 'benefits', 'offers', 'faq', ...tail], titles: { mechanism: 'الطريقة بثلاث خطوات' } },
  { id: 'ugc', name: 'تجارب الناس', forWhom: 'منتج عنده آراء حقيقية من زبائن', temperature: 'warm',
    sequence: ['hero', 'reviews', 'gallery', 'benefits', 'offers', 'faq', ...tail] },
  { id: 'us-vs-them', name: 'نحن والبدائل', forWhom: 'سوق مليان بدائل والفرق واضح', temperature: 'warm', heroVariant: 'splitProof',
    sequence: ['hero', 'comparison', 'benefits', 'reviews', 'offers', 'faq', ...tail] },
  { id: 'origin', name: 'الأصل والقصة', forWhom: 'منتج طبيعي أو حرفي له قصة', temperature: 'cold', heroVariant: 'editorial',
    sequence: ['hero', 'text', 'gallery', 'mechanism', 'reviews', 'offers', 'faq', ...tail], titles: { text: 'من وين بلّشت القصة', mechanism: 'شو في جوّاه' } },
  { id: 'quiz', name: 'اسألني وأقول لك', forWhom: 'عدة عبوات والزبون محتار', temperature: 'warm',
    sequence: ['hero', 'quiz', 'offers', 'benefits', 'reviews', 'faq', ...tail] },
  { id: 'transformation', name: 'مع الوقت', forWhom: 'منتج نتيجته تبان تدريجيًا', temperature: 'cold',
    sequence: ['hero', 'timeline', 'mechanism', 'benefits', 'reviews', 'offers', 'faq', ...tail] },
  { id: 'objections', name: 'جواب الشكوك', forWhom: 'زبون متردد وسعر يحتاج تبرير', temperature: 'hesitant',
    sequence: ['hero', 'objections', 'comparison', 'reviews', 'offers', 'faq', ...tail] },
  { id: 'vara', name: 'فارا — صورة وزر وفورم', forWhom: 'صور مصمّمة تبيع بنفسها: عنوان، صور، زر طلب، ثم الفورم', temperature: 'hot', design: 'vara',
    sequence: VARA.map(([t]) => t), seeds: VARA.map(([, f]) => f) },
  { id: 'fashion', name: 'ملابس — رف وأزياء', forWhom: 'ملابس بألوان: هودي، تيشيرت، جاكيت', temperature: 'warm', design: 'studio-cream',
    sequence: ['rail', 'looks', 'offers', 'benefits', 'faq', ...tail], titles: { benefits: 'ليش رح تحبّها' } },
];

// Headings only: the seller writes what the fabric and the fit actually are.
const FASHION_BENEFITS = [{ title: 'القماش', text: '' }, { title: 'القصّة والمقاس', text: '' }, { title: 'الدفع عند الاستلام', text: '' }];

/** A stored or sent choice as long as it names a real structure and design, else null. */
export function validTemplate(v: unknown): TemplateChoice | null {
  const o = (v ?? {}) as Record<string, unknown>;
  return typeof o.structure === 'string' && typeof o.design === 'string' && STRUCTURES.some((s) => s.id === o.structure) && designById(o.design)
    ? { structure: o.structure, design: o.design } : null;
}

export function buildContent(structureId: string, designId: string, product?: ProductSeed): PageContent {
  const st = STRUCTURES.find((s) => s.id === structureId) ?? STRUCTURES[0];
  const design = designById(designId) ?? DESIGNS[0];
  let textCount = 0;
  const sections: Section[] = st.sequence.map((type, at) => {
    const over: Record<string, unknown> = {};
    const title = st.titles?.[type];
    if (title) over.title = title;
    if (type === 'text') { textCount++; if (textCount === 2) over.title = 'ليش الحلول العادية ما نفعت'; }
    if (type === 'hero') {
      over.variant = st.heroVariant ?? design.heroVariant;
      over.image = product?.images?.[0] ?? '';
      over.headline = product?.name ?? '';
    }
    if (type === 'gallery' && product?.images?.length) over.images = product.images.slice(0, 12);
    if (type === 'slider' && product?.images?.length) over.images = product.images.slice(0, 10);
    if (type === 'rail') over.title = product?.name ?? '';
    if (type === 'looks' && product?.images?.length) over.items = product.images.slice(0, 10).map((image) => ({ image, name: '', pieces: '' }));
    if (type === 'benefits' && st.id === 'fashion') over.items = FASHION_BENEFITS;
    Object.assign(over, st.seeds?.[at]?.(product ?? {}));
    return newSection(type, over);
  });
  return {
    v: 1,
    theme: themeSchema.parse({ ...design.theme, design: design.id }),
    sections,
    seo: { title: clip(product?.name, 70), description: product?.description?.slice(0, 160) ?? '', image: product?.images?.[0] ?? '', noindex: false },
  };
}

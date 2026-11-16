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
}

/** Sections that can open a page in place of the classic hero. */
export const FIRST_SCREEN: SectionType[] = ['hero', 'rail'];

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
  { id: 'fashion', name: 'ملابس — رف وأزياء', forWhom: 'ملابس بألوان: هودي، تيشيرت، جاكيت', temperature: 'warm', design: 'street-pastel',
    sequence: ['rail', 'looks', 'offers', 'benefits', 'faq', ...tail], titles: { benefits: 'ليش رح تحبّها' } },
];

// Headings only: the seller writes what the fabric and the fit actually are.
const FASHION_BENEFITS = [{ title: 'القماش', text: '' }, { title: 'القصّة والمقاس', text: '' }, { title: 'الدفع عند الاستلام', text: '' }];

export function buildContent(structureId: string, designId: string, product?: { name?: string; images?: string[]; description?: string }): PageContent {
  const st = STRUCTURES.find((s) => s.id === structureId) ?? STRUCTURES[0];
  const design = designById(designId) ?? DESIGNS[0];
  let textCount = 0;
  const sections: Section[] = st.sequence.map((type) => {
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
    return newSection(type, over);
  });
  return {
    v: 1,
    theme: themeSchema.parse({ ...design.theme, design: design.id }),
    sections,
    seo: { title: product?.name ?? '', description: product?.description?.slice(0, 160) ?? '', image: product?.images?.[0] ?? '', noindex: false },
  };
}

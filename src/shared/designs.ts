// Designs are data: treatment (shape language) × mood × palette × type × finish.
// Every font pair stays inside FONT_BUDGET_KB, so fonts stay light: they arrive beside the first load (110KB of page, script and hero picture, admin.ts WEIGHT_BUDGET).
import type { Theme } from './sections.ts';

type Finish = Partial<Pick<Theme, 'buttonStyle' | 'shadow' | 'pattern' | 'headingScale' | 'pulse'>>;

export interface Design {
  id: string;
  name: string;
  category: string;
  theme: Pick<Theme, 'accent' | 'mood' | 'font' | 'corners' | 'treatment'> & { headingFont: Theme['headingFont'] } & Finish;
  heroVariant: 'productFirst' | 'worldFirst' | 'offerStrip' | 'editorial' | 'splitProof';
}

function d(id: string, name: string, category: string, treatment: Theme['treatment'], mood: Theme['mood'], accent: string,
  font: Theme['font'], corners: Theme['corners'], heroVariant: Design['heroVariant'], headingFont: Theme['headingFont'] = '', finish: Finish = {}): Design {
  return { id, name, category, heroVariant, theme: { accent, mood, font, corners, treatment, headingFont, ...finish } };
}

export const DESIGNS: Design[] = [
  d('cod-clean', 'صافي', 'كل المنتجات', 'clean', 'clean', '#16a34a', 'cairo', 'soft', 'productFirst'),
  // The look of the Vara page (the owner's best page, hareer-vara): its green, Tajawal, soft corners, a pulsing order button.
  d('vara', 'فارا', 'كل المنتجات', 'clean', 'clean', '#2e7d32', 'tajawal', 'soft', 'productFirst', '', { pulse: true }),
  d('cod-ocean', 'بحري', 'كل المنتجات', 'clean', 'clean', '#0369a1', 'tajawal', 'soft', 'productFirst'),
  d('cod-sunset', 'غروب', 'كل المنتجات', 'clean', 'warm', '#ea580c', 'cairo', 'round', 'offerStrip'),
  d('pure-white', 'أبيض فاخر', 'كل المنتجات', 'clean', 'clean', '#0f172a', 'readex', 'soft', 'splitProof', '', { shadow: 'strong', headingScale: 'l' }),
  d('bold-black', 'عريض أسود', 'عروض قوية', 'bold', 'bold', '#111827', 'cairo', 'sharp', 'offerStrip'),
  d('bold-red', 'عريض أحمر', 'عروض قوية', 'bold', 'bold', '#dc2626', 'cairo', 'sharp', 'offerStrip'),
  d('bold-yellow', 'عريض أصفر', 'عروض قوية', 'bold', 'warm', '#ca8a04', 'changa', 'sharp', 'productFirst'),
  d('fire-deal', 'عرض ناري', 'عروض قوية', 'clean', 'warm', '#ef4444', 'changa', 'round', 'offerStrip', '', { buttonStyle: 'raised', pattern: 'glow', headingScale: 'xl', pulse: true }),
  d('gold-deal', 'ذهب الليل', 'عروض قوية', 'clean', 'night', '#facc15', 'changa', 'round', 'offerStrip', '', { buttonStyle: 'glow', pattern: 'glow', headingScale: 'xl', pulse: true }),
  d('soft-rose', 'وردي ناعم', 'جمال وعناية', 'soft', 'blush', '#db2777', 'tajawal', 'round', 'splitProof'),
  d('soft-lilac', 'ليلكي', 'جمال وعناية', 'soft', 'blush', '#7c3aed', 'mada', 'round', 'productFirst'),
  d('soft-peach', 'خوخي', 'جمال وعناية', 'soft', 'warm', '#e11d48', 'tajawal', 'round', 'editorial'),
  d('derma-glow', 'بشرة نضرة', 'جمال وعناية', 'soft', 'blush', '#be185d', 'readex', 'round', 'splitProof', '', { buttonStyle: 'gradient', pattern: 'glow', headingScale: 'l' }),
  d('hair-care', 'عناية الشعر', 'جمال وعناية', 'soft', 'blush', '#9333ea', 'mada', 'round', 'productFirst', 'reem', { buttonStyle: 'glow', pattern: 'glow' }),
  d('luxe-gold', 'ذهبي', 'عطور وفخامة', 'luxe', 'luxe', '#d4a84b', 'mada', 'sharp', 'worldFirst', 'messiri'),
  d('luxe-oud', 'عود', 'عطور وفخامة', 'luxe', 'night', '#b45309', 'reem', 'soft', 'editorial', 'messiri'),
  d('luxe-pearl', 'لؤلؤ', 'عطور وفخامة', 'luxe', 'luxe', '#e5e7eb', 'messiri', 'sharp', 'splitProof'),
  d('royal-oud', 'ملكي', 'عطور وفخامة', 'luxe', 'luxe', '#c9a227', 'naskh', 'sharp', 'editorial', '', { buttonStyle: 'outline', shadow: 'none', pattern: 'diagonal', headingScale: 'l' }),
  d('editorial-ink', 'حبر', 'أزياء', 'editorial', 'clean', '#111827', 'readex', 'sharp', 'editorial'),
  d('editorial-clay', 'طين', 'أزياء', 'editorial', 'warm', '#9a3412', 'mada', 'sharp', 'editorial', 'messiri'),
  d('fashion-edit', 'موضة', 'أزياء', 'editorial', 'clean', '#18181b', 'mada', 'sharp', 'editorial', 'changa', { buttonStyle: 'outline', headingScale: 'xl', shadow: 'none' }),
  // Lavender into mint, one grotesk face, pill buttons and soft shadows: made for the clothes rail.
  d('street-pastel', 'نسيم', 'أزياء', 'clean', 'pastel', '#5b4bd6', 'readex', 'round', 'productFirst', '', { shadow: 'soft', headingScale: 'l' }),
  // Cream studio, near-black ink and a serif for names: made for the studio clothes rail (the owner's video, 29/11).
  // The device's own face for text and Markazi for names: the serif look in 17KB of font.
  d('studio-cream', 'ستوديو', 'أزياء', 'clean', 'warm', '#1c1917', 'system', 'round', 'productFirst', 'markazi', { shadow: 'soft', headingScale: 'l' }),
  d('editorial-sage', 'مريمية', 'البيت والمطبخ', 'editorial', 'mint', '#3f6212', 'mada', 'sharp', 'splitProof', 'messiri'),
  d('kitchen-warm', 'مطبخ دافئ', 'البيت والمطبخ', 'organic', 'warm', '#c2410c', 'lemonada', 'round', 'productFirst', '', { pattern: 'waves', buttonStyle: 'raised' }),
  d('pop-candy', 'حلوى', 'أطفال', 'pop', 'blush', '#ec4899', 'lemonada', 'round', 'productFirst'),
  d('pop-sky', 'سماء', 'أطفال', 'pop', 'clean', '#0284c7', 'cairo', 'round', 'offerStrip'),
  d('baby-soft', 'دلّوع', 'أطفال', 'pop', 'blush', '#f472b6', 'mada', 'round', 'productFirst', 'reem', { buttonStyle: 'raised', pattern: 'dots' }),
  d('pop-lime', 'ليموني', 'رياضة وصحة', 'pop', 'mint', '#65a30d', 'cairo', 'round', 'worldFirst'),
  d('sport-energy', 'طاقة', 'رياضة وصحة', 'bold', 'bold', '#f97316', 'changa', 'sharp', 'offerStrip', '', { buttonStyle: 'raised', pattern: 'diagonal', headingScale: 'xl' }),
  d('clinic-blue', 'عيادة', 'صحة', 'clinic', 'clinic', '#0369a1', 'readex', 'soft', 'splitProof'),
  d('clinic-teal', 'شفاء', 'صحة', 'clinic', 'clinic', '#0f766e', 'tajawal', 'soft', 'productFirst'),
  d('medical-trust', 'موثوق', 'صحة', 'clinic', 'clinic', '#0e7490', 'kufi', 'soft', 'splitProof', '', { shadow: 'soft', pattern: 'grid' }),
  d('clinic-night', 'تقني', 'إلكترونيات', 'clinic', 'night', '#38bdf8', 'kufi', 'soft', 'worldFirst'),
  d('neon-night', 'نيون', 'إلكترونيات', 'clinic', 'night', '#22d3ee', 'readex', 'soft', 'splitProof', '', { buttonStyle: 'glow', pattern: 'grid', headingScale: 'l' }),
  d('gadget-mono', 'جهاز أبيض', 'إلكترونيات', 'clinic', 'clean', '#2563eb', 'readex', 'soft', 'splitProof', '', { buttonStyle: 'gradient', pattern: 'grid', shadow: 'strong' }),
  d('organic-olive', 'زيتوني', 'أكل وأعشاب', 'organic', 'mint', '#4d7c0f', 'mada', 'round', 'editorial', 'messiri'),
  d('organic-honey', 'عسل', 'أكل وأعشاب', 'organic', 'warm', '#b45309', 'mada', 'round', 'productFirst', 'reem'),
  d('herbal-garden', 'عشبي', 'أكل وأعشاب', 'organic', 'mint', '#15803d', 'reem', 'round', 'splitProof', '', { buttonStyle: 'gradient', pattern: 'dots' }),
  d('organic-earth', 'تراب', 'البيت والمطبخ', 'organic', 'warm', '#78350f', 'messiri', 'soft', 'splitProof'),
];

export function designById(id: string): Design | undefined {
  return DESIGNS.find((x) => x.id === id);
}

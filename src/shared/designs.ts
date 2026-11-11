// Designs are data: treatment (shape language) × mood × palette × type.
import type { Theme } from './sections.ts';

export interface Design {
  id: string;
  name: string;
  category: string;
  theme: Pick<Theme, 'accent' | 'mood' | 'font' | 'corners' | 'treatment'> & { headingFont: Theme['headingFont'] };
  heroVariant: 'productFirst' | 'worldFirst' | 'offerStrip' | 'editorial' | 'splitProof';
}

function d(id: string, name: string, category: string, treatment: Theme['treatment'], mood: Theme['mood'], accent: string,
  font: Theme['font'], corners: Theme['corners'], heroVariant: Design['heroVariant'], headingFont: Theme['headingFont'] = ''): Design {
  return { id, name, category, heroVariant, theme: { accent, mood, font, corners, treatment, headingFont } };
}

export const DESIGNS: Design[] = [
  d('cod-clean', 'صافي', 'كل المنتجات', 'clean', 'clean', '#16a34a', 'cairo', 'soft', 'productFirst'),
  d('cod-ocean', 'بحري', 'كل المنتجات', 'clean', 'clean', '#0369a1', 'tajawal', 'soft', 'productFirst'),
  d('cod-sunset', 'غروب', 'كل المنتجات', 'clean', 'warm', '#ea580c', 'cairo', 'round', 'offerStrip'),
  d('bold-black', 'عريض أسود', 'عروض قوية', 'bold', 'bold', '#111827', 'cairo', 'sharp', 'offerStrip'),
  d('bold-red', 'عريض أحمر', 'عروض قوية', 'bold', 'bold', '#dc2626', 'cairo', 'sharp', 'offerStrip'),
  d('bold-yellow', 'عريض أصفر', 'عروض قوية', 'bold', 'warm', '#ca8a04', 'almarai', 'sharp', 'productFirst'),
  d('soft-rose', 'وردي ناعم', 'جمال وعناية', 'soft', 'blush', '#db2777', 'tajawal', 'round', 'splitProof'),
  d('soft-lilac', 'ليلكي', 'جمال وعناية', 'soft', 'blush', '#7c3aed', 'almarai', 'round', 'productFirst'),
  d('soft-peach', 'خوخي', 'جمال وعناية', 'soft', 'warm', '#e11d48', 'tajawal', 'round', 'editorial'),
  d('luxe-gold', 'ذهبي', 'عطور وفخامة', 'luxe', 'luxe', '#d4a84b', 'plex', 'sharp', 'worldFirst', 'messiri'),
  d('luxe-oud', 'عود', 'عطور وفخامة', 'luxe', 'night', '#b45309', 'plex', 'soft', 'editorial', 'messiri'),
  d('luxe-pearl', 'لؤلؤ', 'عطور وفخامة', 'luxe', 'luxe', '#e5e7eb', 'almarai', 'sharp', 'splitProof', 'messiri'),
  d('editorial-ink', 'حبر', 'أزياء', 'editorial', 'clean', '#111827', 'plex', 'sharp', 'editorial', 'messiri'),
  d('editorial-clay', 'طين', 'أزياء', 'editorial', 'warm', '#9a3412', 'plex', 'sharp', 'editorial', 'messiri'),
  d('editorial-sage', 'مريمية', 'البيت والمطبخ', 'editorial', 'mint', '#3f6212', 'tajawal', 'sharp', 'splitProof', 'messiri'),
  d('pop-candy', 'حلوى', 'أطفال', 'pop', 'blush', '#ec4899', 'almarai', 'round', 'productFirst'),
  d('pop-sky', 'سماء', 'أطفال', 'pop', 'clean', '#0284c7', 'cairo', 'round', 'offerStrip'),
  d('pop-lime', 'ليموني', 'رياضة وصحة', 'pop', 'mint', '#65a30d', 'cairo', 'round', 'worldFirst'),
  d('clinic-blue', 'عيادة', 'صحة', 'clinic', 'clinic', '#0369a1', 'plex', 'soft', 'splitProof'),
  d('clinic-teal', 'شفاء', 'صحة', 'clinic', 'clinic', '#0f766e', 'tajawal', 'soft', 'productFirst'),
  d('clinic-night', 'تقني', 'إلكترونيات', 'clinic', 'night', '#38bdf8', 'plex', 'soft', 'worldFirst'),
  d('organic-olive', 'زيتوني', 'أكل وأعشاب', 'organic', 'mint', '#4d7c0f', 'tajawal', 'round', 'editorial', 'messiri'),
  d('organic-honey', 'عسل', 'أكل وأعشاب', 'organic', 'warm', '#b45309', 'tajawal', 'round', 'productFirst', 'messiri'),
  d('organic-earth', 'تراب', 'البيت والمطبخ', 'organic', 'warm', '#78350f', 'almarai', 'soft', 'splitProof', 'messiri'),
];

export function designById(id: string): Design | undefined {
  return DESIGNS.find((x) => x.id === id);
}

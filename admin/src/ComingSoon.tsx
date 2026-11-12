import { ImagePlus, Languages, Sparkles, Wand2, Zap } from 'lucide-react';
import { navigate } from './api.ts';

/** The landing generator's place in the menu, before it exists: what it will do, and the way that works today. */
export function ComingSoon() {
  const parts = [
    { Icon: Wand2, t: 'من رابط المنتج لصفحة كاملة', d: 'بتختار المنتج، وبتطلعلك صفحة جاهزة: عنوان، فوائد، أسئلة، وآراء.' },
    { Icon: ImagePlus, t: 'صور وتصميم على قد المنتج', d: 'التصميم والألوان والخط بيتختاروا حسب نوع المنتج والسوق.' },
    { Icon: Languages, t: 'باللهجة اللي بتبيع فيها', d: 'أردني، سوري، عراقي، خليجي، أو فصحى بسيطة.' },
    { Icon: Zap, t: 'كذا نسخة للتجربة', d: 'نسختين بعناوين مختلفة، والتحليلات بتقلك مين أحسن.' },
  ];
  return <div className="screen narrow soon-screen">
    <div className="soon-hero">
      <span className="soon-ic"><Sparkles size={28} /></span>
      <span className="soon-pill">قريبًا</span>
      <h1>توليد اللاندينج</h1>
      <p>صفحة هبوط كاملة لمنتجك بكبسة وحدة. عم نشتغل عليه.</p>
    </div>
    <div className="soon-grid">{parts.map(({ Icon, t, d }) => <div key={t} className="soon-card"><Icon size={20} /><b>{t}</b><small>{d}</small></div>)}</div>
    <div className="soon-now"><span>لهلأ، بتقدر تبني صفحة من منتج وبنية جاهزة وتصميم خلال دقيقة.</span><button type="button" className="btn primary" onClick={() => navigate('/pages')}>صفحة جديدة</button></div>
  </div>;
}

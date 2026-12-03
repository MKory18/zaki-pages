// One declaration per section drives the whole inspector, so a new field cannot
// exist in the schema without a control (and vice versa).
import type { SectionType } from '../../src/shared/sections.ts';

export type F =
  | { k: string; l: string; t: 'text' | 'area' | 'rich'; max: number; hint?: string }
  | { k: string; l: string; t: 'bool'; hint?: string }
  | { k: string; l: string; t: 'num'; min: number; max: number; hint?: string }
  | { k: string; l: string; t: 'select'; opts: [string, string][]; hint?: string }
  | { k: string; l: string; t: 'image' | 'images'; hint?: string }
  | { k: string; l: string; t: 'color'; hint?: string }
  | { k: string; l: string; t: 'strings'; max: number; limit: number }
  | { k: string; l: string; t: 'list'; limit: number; fields: F[]; empty: Record<string, unknown>; itemLabel: string };

const title: F = { k: 'title', l: 'العنوان', t: 'rich', max: 120 };

export const HINT: Record<SectionType, string> = {
  announcement: 'سطر واحد فوق الصفحة', hero: 'أول شاشة يراها الزائر', slider: 'صور تتقلّب وحدها', benefits: 'لماذا يشتري', gallery: 'صور إضافية',
  text: 'الشرح المطوّل', offers: 'البطاقات تُقرأ من نظام الطلبات', reviews: 'آراء حقيقية تكتبها بنفسك', faq: 'أسئلة تمنع الشراء', comparison: 'منتجنا والبدائل',
  timeline: 'ما يحدث مع الوقت', quiz: 'أسئلة ثم توصية', objections: 'الشك وجوابه', mechanism: 'خطوات ومكوّنات', urgency: 'عدّاد ومخزون حقيقيان',
  form: 'لا يُحذف: هنا يصل الطلب', trust: 'طمأنات قبل الطلب', footer: 'روابط وحقوق', sticky: 'لا يُحذف: يلاحق الزائر', thankyou: 'تظهر بعد الطلب', catalog: 'روابط لصفحاتك المنشورة',
  video: 'يوتيوب أو فيميو أو mp4، يشتغل لما الزائر يكبس', compare: 'صورتين بينهم خط بيتحرّك', marquee: 'جمل قصيرة بتمشي على عرض الشاشة', imagetext: 'صورة بجنبها كلام', button: 'زر لحاله بين الصور', spacer: 'مسافة أو خط بين قسمين', social: 'روابط حساباتك',
  rail: 'قطع معلّقة على رف، بتلف للزبون لما يكبس', looks: 'صور موديل لابس القطع، بتتقلّب بالسحب',
};

export const FIELDS: Record<SectionType, F[]> = {
  announcement: [{ k: 'text', l: 'النص', t: 'rich', max: 140 }],
  hero: [
    { k: 'variant', l: 'شكل الواجهة', t: 'select', opts: [['productFirst', 'المنتج أولًا'], ['worldFirst', 'صورة كاملة بالخلفية'], ['offerStrip', 'شريط العروض'], ['editorial', 'عنوان كبير'], ['splitProof', 'عمودان']] },
    { k: 'image', l: 'صورة المنتج', t: 'image' },
    { k: 'headline', l: 'العنوان', t: 'rich', max: 120, hint: 'الفارغ يستعمل اسم المنتج' },
    { k: 'subheadline', l: 'العنوان الفرعي', t: 'rich', max: 240 },
    { k: 'ctaText', l: 'نص الزر', t: 'text', max: 40 },
    { k: 'showPrice', l: 'إظهار السعر', t: 'bool', hint: 'سعر العرض المختار من نظام الطلبات' },
  ],
  slider: [title, { k: 'images', l: 'الصور', t: 'images' }, { k: 'autoplay', l: 'تقليب تلقائي', t: 'bool' }, { k: 'seconds', l: 'الثواني بين الصور', t: 'num', min: 2, max: 10 }],
  benefits: [title, { k: 'items', l: 'البنود', t: 'list', limit: 8, itemLabel: 'بند', empty: { title: '', text: '' }, fields: [{ k: 'title', l: 'العنوان', t: 'rich', max: 80 }, { k: 'text', l: 'الشرح', t: 'rich', max: 200 }] }],
  gallery: [title, { k: 'images', l: 'الصور', t: 'images' }, { k: 'layout', l: 'الشكل', t: 'select', opts: [['grid', 'شبكة مربعة'], ['stack', 'ملصق طويل']] }],
  text: [title, { k: 'body', l: 'النص', t: 'area', max: 4000, hint: 'سطر فارغ يبدأ فقرة جديدة' }],
  offers: [title],
  reviews: [title, { k: 'items', l: 'الآراء', t: 'list', limit: 12, itemLabel: 'رأي', empty: { name: '', text: '', stars: 5, source: 'other', photo: '' }, fields: [
    { k: 'name', l: 'الاسم', t: 'rich', max: 60 }, { k: 'text', l: 'الرأي', t: 'rich', max: 400 }, { k: 'stars', l: 'النجوم', t: 'num', min: 1, max: 5 },
    { k: 'source', l: 'المصدر', t: 'select', opts: [['whatsapp', 'واتساب'], ['facebook', 'فيسبوك'], ['call', 'مكالمة'], ['other', 'آخر']] },
    { k: 'photo', l: 'صورة (اختياري)', t: 'image' },
  ] }],
  faq: [title, { k: 'items', l: 'الأسئلة', t: 'list', limit: 12, itemLabel: 'سؤال', empty: { q: '', a: '' }, fields: [{ k: 'q', l: 'السؤال', t: 'text', max: 200 }, { k: 'a', l: 'الجواب', t: 'area', max: 800 }] }],
  comparison: [title, { k: 'oursLabel', l: 'عنوان عمودنا', t: 'text', max: 40 }, { k: 'theirsLabel', l: 'عنوان البدائل', t: 'text', max: 40 },
    { k: 'rows', l: 'الصفوف', t: 'list', limit: 6, itemLabel: 'صف', empty: { aspect: '', ours: '', theirs: '' }, fields: [{ k: 'aspect', l: 'وجه المقارنة', t: 'text', max: 80 }, { k: 'ours', l: 'منتجنا', t: 'text', max: 120 }, { k: 'theirs', l: 'البدائل', t: 'text', max: 120 }] }],
  timeline: [title, { k: 'points', l: 'النقاط', t: 'list', limit: 5, itemLabel: 'نقطة', empty: { when: '', what: '' }, fields: [{ k: 'when', l: 'متى', t: 'text', max: 40 }, { k: 'what', l: 'ماذا يحدث', t: 'area', max: 240 }] }],
  quiz: [title, { k: 'questions', l: 'الأسئلة', t: 'list', limit: 3, itemLabel: 'سؤال', empty: { ask: '', options: ['', ''] }, fields: [{ k: 'ask', l: 'السؤال', t: 'text', max: 120 }, { k: 'options', l: 'الخيارات', t: 'strings', max: 60, limit: 4 }] }, { k: 'result', l: 'التوصية بعد الجواب', t: 'rich', max: 240 }],
  objections: [title, { k: 'items', l: 'الاعتراضات', t: 'list', limit: 6, itemLabel: 'اعتراض', empty: { doubt: '', answer: '' }, fields: [{ k: 'doubt', l: 'الشك', t: 'text', max: 160 }, { k: 'answer', l: 'الجواب', t: 'area', max: 600 }] }, { k: 'guarantee', l: 'سطر الضمان', t: 'rich', max: 240, hint: 'يظهر أيضًا في صف الضمانات' }],
  mechanism: [title,
    { k: 'steps', l: 'الخطوات', t: 'list', limit: 5, itemLabel: 'خطوة', empty: { title: '', text: '' }, fields: [{ k: 'title', l: 'العنوان', t: 'text', max: 80 }, { k: 'text', l: 'الشرح', t: 'area', max: 240 }] },
    { k: 'ingredients', l: 'المكوّنات', t: 'list', limit: 8, itemLabel: 'مكوّن', empty: { name: '', does: '' }, fields: [{ k: 'name', l: 'الاسم', t: 'text', max: 60 }, { k: 'does', l: 'ماذا يفعل', t: 'text', max: 160 }] }],
  urgency: [
    { k: 'text', l: 'الجملة', t: 'rich', max: 140 },
    { k: 'countdown', l: 'مصدر العدّاد', t: 'select', opts: [['visitor', 'مدة تبدأ مع كل زائر'], ['offer', 'تاريخ انتهاء العرض الحقيقي']], hint: 'عدّاد الزائر يرجع لكل زائر والعرض ما بينتهي. الأصدق ربطه بتاريخ انتهاء حقيقي.' },
    { k: 'minutes', l: 'الدقائق (0 = بلا عدّاد)', t: 'num', min: 0, max: 1440 },
    { k: 'showRealStock', l: 'إظهار المخزون الحقيقي', t: 'bool', hint: 'يظهر فقط إذا كان بين 1 و20' },
  ],
  form: [
    title, { k: 'subtitle', l: 'العنوان الفرعي', t: 'rich', max: 240 }, { k: 'submitLabel', l: 'نص زر التأكيد', t: 'text', max: 40 },
    { k: 'formStyle', l: 'الشكل', t: 'select', opts: [['card', 'بطاقة'], ['compact', 'مضغوط']] },
    { k: 'offerStyle', l: 'عرض الكميات', t: 'select', opts: [['cards', 'أزرار فوق الحقول'], ['select', 'قائمة منسدلة']] },
    { k: 'variantPicker', l: 'اختيار المتغيرات (لون / مقاس / …)', t: 'select', opts: [['customer', 'يظهر للزبون'], ['hidden', 'مخفي — الفريق بيختار وقت التأكيد']], hint: 'للمنتج اللي إله لون أو مقاس أو غيره بنظام الطلبات. «يظهر للزبون»: الزبون بيختار لكل قطعة بالعرض. «مخفي»: الطلب بيوصل بعدد القطع بس، والموظفة بتختار لكل قطعة وقت التأكيد حسب المخزون' },
    { k: 'cityField', l: 'المدينة والعنوان', t: 'select', opts: [['select', 'قائمة المدن + العنوان'], ['address', 'خانة العنوان بس']], hint: 'خانة العنوان بس: الزبون بيكتب عنوانه كامل، والفريق بيحدد المنطقة وقت التأكيد. سعر التوصيل ما بيبين بالصفحة' },
    { k: 'examples', l: 'المثال جوّا الخانة', t: 'bool', hint: 'كلام رمادي جوّا الخانة بيورجي الزبون شو يكتب، متل «مثال: محمد أحمد». بيختفي أول ما يبلّش يكتب' },
    { k: 'hintPlace', l: 'التلميح («اكتب اسمك هون»)', t: 'select', opts: [['inside', 'جوّا الخانة مع المثال'], ['below', 'تحت الخانة'], ['hidden', 'مخفي']], hint: '«جوّا الخانة»: «اكتب اسمك هون — مثال: محمد أحمد». الكلام تحت جاهز حسب بلد المنتج، وبتقدر تغيّره. امسح أي سطر ليختفي لحاله' },
    { k: 'hintName', l: 'تلميح خانة الاسم', t: 'text', max: 80 },
    { k: 'exName', l: 'مثال خانة الاسم', t: 'text', max: 80 },
    { k: 'hintPhone', l: 'تلميح خانة الرقم', t: 'text', max: 80 },
    { k: 'exPhone', l: 'مثال خانة الرقم', t: 'text', max: 80 },
    { k: 'hintAddress', l: 'تلميح خانة العنوان', t: 'text', max: 80 },
    { k: 'exAddress', l: 'مثال خانة العنوان', t: 'text', max: 80 },
    { k: 'motion', l: 'حركة النموذج لما الزبون يكبس على خانة (بالموبايل)', t: 'select', opts: [['up', 'يطلع لفوق — وزر «تأكيد الطلب» مبيّن فوق الكيبورد'], ['button', 'ينزل لحد زر «تأكيد الطلب»'], ['none', 'ما يتحرّك — متل الموبايل العادي'], ['center', 'الخانة بنص الشاشة (الطريقة القديمة)']], hint: 'بتشتغل بس على الموبايل لما يطلع الكيبورد. عالكمبيوتر الصفحة ما بتتحرّك' },
    { k: 'typingHide', l: 'إخفاء شريط «اطلب الآن» وفقاعة المحادثة وقت الكتابة', t: 'bool', hint: 'بيختفوا وهو عم يكتب بخانة، وبيرجعوا لحالهم لما يطلع من الخانة' },
    { k: 'altPhone', l: 'هاتف بديل', t: 'select', opts: [['hidden', 'مخفي'], ['optional', 'اختياري'], ['required', 'إلزامي']] },
    { k: 'notes', l: 'ملاحظات', t: 'select', opts: [['hidden', 'مخفي'], ['optional', 'اختياري'], ['required', 'إلزامي']] },
    { k: 'aiChat', l: 'محادثة التأكيد الذكية (سارة)', t: 'bool', hint: 'بعد ما يوصل الطلب بتفتح محادثة بتراجع الطلب مع الزبون وبتأكده بنظام الطلبات' },
    { k: 'preChat', l: 'محادثة سارة قبل الطلب', t: 'bool', hint: 'زر «عندك سؤال؟ احكي معنا» عالصفحة من أول ما تفتح: سارة بتجاوب عن المنتج والعروض، وبتقدر تسجّل الطلب بالمحادثة. الاستمارة بتضل متل ما هي، وكل رسالة بتوصل لـ«رسائل اللاندينج» بنظام الطلبات' },
    { k: 'autoFocus', l: 'فتح الكيبورد عند الضغط على اطلب', t: 'bool', hint: 'مطفي: زر «اطلب» بينزل الزائر لـ«اختر الكمية» بس، بلا كيبورد. شغّال: بينزله وبيحط المؤشر بخانة الاسم وبيفتح الكيبورد. بالتحليلات بتلاقي مقارنة الطلبات بين الحالتين' },
    { k: 'whatsappAfter', l: 'زر واتساب بعد الطلب', t: 'bool', hint: 'يستعمل رقم واتساب من الإعدادات' },
    { k: 'whatsappLabel', l: 'نص زر واتساب', t: 'text', max: 40 },
    { k: 'whatsappMessage', l: 'رسالة واتساب', t: 'area', max: 300, hint: '{رقم_الطلب} يُستبدل برقم الطلب' },
    { k: 'messengerAfter', l: 'زر ماسنجر بعد الطلب', t: 'bool', hint: 'يستعمل صفحة ماسنجر من الإعدادات' },
    { k: 'messengerLabel', l: 'نص زر ماسنجر', t: 'text', max: 40 },
    { k: 'messengerMessage', l: 'رسالة ماسنجر الجاهزة', t: 'area', max: 300, hint: 'الإيموجي تُحذف تلقائيًا لأنها تخرب الرسالة. {رقم_الطلب} يُستبدل برقم الطلب' },
  ],
  trust: [{ k: 'items', l: 'البنود', t: 'list', limit: 4, itemLabel: 'بند', empty: { title: '', text: '' }, fields: [{ k: 'title', l: 'العنوان', t: 'rich', max: 40 }, { k: 'text', l: 'الشرح', t: 'rich', max: 80 }] }],
  footer: [{ k: 'text', l: 'سطر الحقوق', t: 'rich', max: 200 }, { k: 'columns', l: 'أعمدة الروابط', t: 'list', limit: 4, itemLabel: 'عمود', empty: { title: '', links: [] }, fields: [
    { k: 'title', l: 'العنوان', t: 'text', max: 60 },
    { k: 'links', l: 'الروابط', t: 'list', limit: 8, itemLabel: 'رابط', empty: { label: '', url: '' }, fields: [{ k: 'label', l: 'الاسم', t: 'text', max: 60 }, { k: 'url', l: 'الرابط', t: 'text', max: 2048 }] },
  ] }],
  sticky: [{ k: 'style', l: 'الشكل', t: 'select', opts: [['mini', 'بطاقة صغيرة فيها المنتج والسعر'], ['bar', 'زر عريض']] }, { k: 'text', l: 'النص', t: 'text', max: 40 },
    { k: 'image', l: 'الصورة جنب الزر', t: 'image', hint: 'فاضية: صورة المنتج (منحفظ نسخة منها عنا). إذا ما فتحت الصورة بتختفي بدل ما تبين مكسورة' }, { k: 'showPrice', l: 'إظهار السعر', t: 'bool' },
    { k: 'motion', l: 'الحركة', t: 'select', opts: [['none', 'بلا'], ['bounce', 'قفز'], ['sway', 'اهتزاز']] }, { k: 'motionSpeed', l: 'السرعة', t: 'select', opts: [['slow', 'بطيئة'], ['normal', 'عادية'], ['fast', 'سريعة']] }],
  thankyou: [{ k: 'title', l: 'العنوان', t: 'text', max: 80 }, { k: 'message', l: 'الرسالة', t: 'area', max: 400 },
    { k: 'upsellTitle', l: 'عنوان صفحة الأب سيل', t: 'text', max: 80, hint: 'تظهر مرة وحدة بعد الطلب، وتبدّل عرض الطلب بالعرض الأكبر التالي من كتالوج المنتج' },
    { k: 'upsellText', l: 'وصف الأب سيل', t: 'area', max: 300 },
    { k: 'upsellImage', l: 'صورة الأب سيل', t: 'image', hint: 'بدون صورة تُستعمل صورة المنتج' },
    { k: 'upsellYes', l: 'زر القبول', t: 'text', max: 40 }, { k: 'upsellNo', l: 'زر الرفض', t: 'text', max: 40 }],
  catalog: [title, { k: 'columns', l: 'الأعمدة', t: 'num', min: 2, max: 4 }, { k: 'limit', l: 'الحد (0 = الكل)', t: 'num', min: 0, max: 60 }],
  video: [title, { k: 'url', l: 'رابط الفيديو', t: 'text', max: 2048, hint: 'رابط يوتيوب أو فيميو، أو رابط ملف mp4' }, { k: 'poster', l: 'صورة الغلاف (اختياري)', t: 'image', hint: 'ليوتيوب منجيب صورته لحالها' }, { k: 'caption', l: 'سطر تحت الفيديو', t: 'rich', max: 200 }],
  compare: [title, { k: 'before', l: 'صورة قبل', t: 'image' }, { k: 'after', l: 'صورة بعد', t: 'image' }, { k: 'beforeLabel', l: 'كلمة قبل', t: 'text', max: 30 }, { k: 'afterLabel', l: 'كلمة بعد', t: 'text', max: 30 }],
  marquee: [{ k: 'items', l: 'الجمل', t: 'strings', max: 80, limit: 10 }, { k: 'speed', l: 'السرعة', t: 'select', opts: [['slow', 'بطيئة'], ['normal', 'عادية'], ['fast', 'سريعة']] }],
  imagetext: [title, { k: 'text', l: 'النص', t: 'rich', max: 600 }, { k: 'image', l: 'الصورة', t: 'image' }, { k: 'side', l: 'مكان الصورة', t: 'select', opts: [['start', 'يمين'], ['end', 'يسار']] }, { k: 'ctaText', l: 'زر (اختياري)', t: 'text', max: 40, hint: 'إذا كتبت نص بيطلع زر بينزل للطلب' }],
  button: [{ k: 'text', l: 'نص الزر', t: 'text', max: 40 }, { k: 'target', l: 'لوين بيودّي', t: 'select', opts: [['form', 'لفورم الطلب'], ['url', 'لرابط']] }, { k: 'url', l: 'الرابط', t: 'text', max: 2048, hint: 'بس إذا اخترت رابط' }, { k: 'note', l: 'سطر تحت الزر', t: 'rich', max: 140 }],
  spacer: [{ k: 'size', l: 'المسافة', t: 'select', opts: [['s', 'صغيرة'], ['m', 'وسط'], ['l', 'كبيرة']] }, { k: 'line', l: 'خط بالنص', t: 'bool' }],
  rail: [
    { k: 'style', l: 'شكل الرف', t: 'select', opts: [['studio', 'ستوديو كريمي (حبل وعرض قريب بالمقاسات)'], ['pastel', 'باستيل']] },
    { k: 'eyebrow', l: 'السطر الصغير فوق العنوان', t: 'text', max: 60 },
    title,
    { k: 'items', l: 'القطع', t: 'list', limit: 8, itemLabel: 'قطعة', empty: { name: '', color: '#8e9196', image: '', backImage: '', tag: '', description: '', details: '' }, fields: [
      { k: 'name', l: 'الاسم', t: 'text', max: 40, hint: 'مثلًا: هودي كحلي. بيوصل للطلب لما الزبون يكبس «اطلب هذا اللون»' },
      { k: 'color', l: 'اللون', t: 'color', hint: 'لون الرسمة إذا ما في صورة' },
      { k: 'image', l: 'صورة من قدّام (اختياري)', t: 'image', hint: 'أحلى شي صورة PNG مقصوصة بلا خلفية. بلا صورة منرسم القطعة بلونها' },
      { k: 'backImage', l: 'صورة من ورا (اختياري)', t: 'image', hint: 'بتبين لما الزبون يكبس «خلف» بالعرض القريب' },
      { k: 'tag', l: 'بطاقة السعر (اختياري)', t: 'text', max: 24, hint: 'فاضية: بيبين سعر العرض من نظام الطلبات' },
      { k: 'description', l: 'وصف قصير', t: 'area', max: 240 },
      { k: 'details', l: 'تفاصيل', t: 'text', max: 160, hint: 'افصل بينها بفاصلة: قطن ثقيل، قبعة مبطّنة، جيب كنغر' },
    ] },
    { k: 'sizes', l: 'المقاسات (شكل الستوديو)', t: 'list', limit: 8, itemLabel: 'مقاس', empty: { label: '', note: '' }, fields: [
      { k: 'label', l: 'المقاس', t: 'text', max: 8, hint: 'مثلًا: M. إذا المنتج إله مقاسات بنظام الطلبات منستعمل تبعه' },
      { k: 'note', l: 'القياسات', t: 'text', max: 48, hint: 'مثلًا: الصدر 57 سم · الطول 70 سم' },
    ] },
    { k: 'caption', l: 'سطر الإرشاد تحت الرف', t: 'text', max: 140 },
    { k: 'blurb', l: 'سطر جنب رابط الطلب (شكل الستوديو)', t: 'text', max: 140, hint: 'مثلًا: قماش فليس ثقيل، قصّة واسعة. اكتب شي صحيح عن قطعتك' },
    { k: 'kind', l: 'شكل الرسمة', t: 'select', opts: [['hoodie', 'هودي'], ['tee', 'تيشيرت']], hint: 'للقطع اللي ما إلها صورة' },
    { k: 'hanger', l: 'العلّاقة', t: 'select', opts: [['wood', 'خشب'], ['matte', 'أسود مطفي'], ['none', 'بلا علّاقة'], ['photo', 'العلّاقة والسعر بالصورة']] },
    { k: 'showPrice', l: 'سعر العرض على البطاقة', t: 'bool', hint: 'من نظام الطلبات، إذا ما كتبت بطاقة بنفسك' },
    { k: 'autoplay', l: 'القطع بتلف لحالها', t: 'bool', hint: 'كل كم ثانية قطعة، لحد ما الزبون يلمس الرف' },
    { k: 'ctaText', l: 'نص الرابط تحت الرف', t: 'text', max: 40, hint: 'بينزل لنموذج الطلب. فاضي: ما بيبين' },
    { k: 'orderText', l: 'زر الطلب بالعرض القريب', t: 'text', max: 40 },
  ],
  looks: [title, { k: 'subtitle', l: 'سطر تحت العنوان', t: 'rich', max: 200 },
    { k: 'items', l: 'اللوكات', t: 'list', limit: 10, itemLabel: 'لوك', empty: { image: '', name: '', pieces: '' }, fields: [
      { k: 'image', l: 'صورة الموديل', t: 'image', hint: 'صورة طولية للجسم كامل' },
      { k: 'name', l: 'اسم اللوك', t: 'text', max: 60 },
      { k: 'pieces', l: 'القطع', t: 'text', max: 120, hint: 'مثلًا: هودي كحلي + بنطلون رياضي' },
    ] }],
  social: [title, ...(['whatsapp', 'facebook', 'instagram', 'tiktok', 'telegram', 'youtube'] as const).map((k) => ({ k, l: { whatsapp: 'واتساب', facebook: 'فيسبوك', instagram: 'إنستغرام', tiktok: 'تيك توك', telegram: 'تيليجرام', youtube: 'يوتيوب' }[k], t: 'text' as const, max: 2048 }))],
};

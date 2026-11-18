# عقد الربط: نظام صفحات الهبوط ↔ نظام الطلبات (v1)

المالك: نظام الطلبات هو المصدر الوحيد للمنتج والعروض وأجرة التوصيل وحساب المبلغ والطلب والزبون والمخزون والحظر.
نظام الصفحات لا يحسب مالًا أبدًا؛ يعرض ما يرجعه هذا العقد ويرسل طلبًا فيه معرّف عرض.

التنفيذ في OMS: `src/app/api/v1/landing/**` و`src/lib/v1/landing-door.ts` (الفرع `feat/landing-door-v1`).
الخادم الوهمي `src/mock-oms/server.ts` يطابقه للتطوير والاختبار.

## المصادقة

كل نداء من خادم الصفحات إلى خادم OMS، والمتصفح لا يكلم OMS أبدًا.

`Authorization: Bearer <مفتاح نظام>` يُنشأ من إعدادات OMS ← مفاتيح الأنظمة ← نوع «نظام صفحات الهبوط»
(الصلاحيتان `products.read` و`orders.create`، بحد 600 نداء في الدقيقة).

الشركة تُستنتج من المفتاح. لا يُقرأ معرّف شركة من أي طلب.

أعطال النظامين تعود بالغلاف `{ "error": { "code", "message", "details" }, "request_id" }`.
رفض يقرؤه الزائر يعود بـ `{ "error": "جملة عربية", "fieldErrors": { … } }`.
نظام الصفحات يميّز بينهما بنوع `error`: النص يُعرض، والغلاف عطل يبقي الطلب في الطابور.

القاعدة أدناه `/api/v1/landing`.

## 1. المنتجات

`GET /products` يرجع `{ "products": [Product] }`: **كل** منتجات الشركة في كل متاجرها وبلدانها، بدون سقف، عدا مقاعد الاختبار.
`status` غير `ACTIVE` يعني أن المنتج يظهر للبحث ولا يقبل طلبات.

`GET /products/:id` يرجع `Product` واحدًا، و404 إن لم يكن لهذه الشركة.

```json
{
  "id": "…", "sku": "…", "name": "…", "description": "…", "images": ["https://…/api/public/media/…"],
  "basePrice": 15, "currency": "JOD", "minorUnit": 3, "country": "JO", "storeName": "…",
  "status": "ACTIVE", "storeActive": true, "availableStock": null,
  "offers": [{ "id": "…", "name": "عبوتان", "quantity": 2, "freeQuantity": 0, "price": 22, "listPrice": 25,
               "compareAtPrice": null, "isDefault": true, "deliveryIncluded": true, "endsAt": null, "sortOrder": 1 }]
}
```

`availableStock` رقم فقط إذا كان بين 1 و20 في `GET /products/:id`، وإلا `null`.

## 2. المناطق

`GET /geo/:country` يرجع `{ "country": "JO", "regions": [{ "id": "…", "name": "عمّان" }] }`.

## 3. عرض السعر

`GET /quote?productId=&offerId=&city=`

```json
{ "subtotal": 25, "discount": 3, "net": 22, "deliveryFee": 2.5, "deliveryIncluded": false,
  "feeKnown": true, "feeExact": true, "cod": 24.5, "currency": "JOD", "minorUnit": 3,
  "region": { "id": "…", "name": "عمّان" } }
```

الأجرة في OMS تتبع (شركة الشحن × المنطقة)، وشركة الشحن لا تُختار إلا عند الشحن. لذلك:

- `deliveryFee` هو **أعلى** أجرة فعّالة لشركات هذا المتجر في المنطقة، فما يُحصَّل يساويه أو أقل.
- `feeExact: false` يعني أن الشركات مختلفة، والصفحة تكتب «بحد أقصى».
- `feeKnown: false` يعني لا صف أجرة للمنطقة: `0` هنا «غير معروف» لا «مجاني».

## 4. إنشاء الطلب

`POST /orders` مع `Idempotency-Key` (حتى 200 حرف). المفتاح نفسه يرجع الرد نفسه ولا ينشئ طلبًا ثانيًا. الرفض يعيد المفتاح فتصير المحاولة المصححة محاولة جديدة.

```json
{ "productId": "…", "offerId": "…", "landingPageId": "…",
  "full_name": "…", "phone": "…", "alt_phone": "…", "address": "…", "city": "…", "notes": "…",
  "campaign": "SUMMER1", "deviceClass": "mobile",
  "attribution": { "utm_source": "facebook", "utm_campaign": "120210000000000009", "utm_content": "120210000000000123",
                   "utm_term": "120210000000000555", "fbclid": "…", "fbc": "fb.1.…", "fbp": "fb.1.…", "c": "SUMMER1" },
  "event_id": "ev-…", "client_user_agent": "Mozilla/5.0 …" }
```

النجاح 201 (و200 عند الإعادة):

```json
{ "success": true, "orderNumber": "JO-2026-0007", "addonToken": "…",
  "postOrderOffer": { "id": "…", "name": "…", "quantity": 1, "freeQuantity": 0, "price": 15, "listPrice": null },
  "postOrderWindowMinutes": 15, "total": 22, "currency": "JOD", "recommendations": [],
  "cod": 24.5, "deliveryFee": 2.5, "deliveryIncluded": false, "feeKnown": true, "feeExact": true }
```

`total` هو المخزَّن على الطلب اليوم (البضاعة بعد الحسم)، وأحداث التحويل تستعمله. `cod` للعرض على الزبون.
الأجرة تُكتب على الطلب عند وضعه على شحنة كما كانت، فلم يتغير أي حساب مال في OMS.

الطلب يمر بـ `createPublicOrder` نفسها: التحقق والحظر وخانة الهاتف والتسعير والأحداث.
منتج غير نشط أو متجر موقوف: 409.
`city` قد يكون فارغًا من هذا الباب فقط، حين تطلب الصفحة «العنوان» وحده بلا قائمة مدن: يُنشأ الطلب بلا منطقة، مع سطر في سجله يطلب من الفريق تحديدها وقت التأكيد، والرد `feeKnown: false`. المدينة غير الفارغة تبقى واحدة من مناطق `GET /geo` وإلا 400 مع `fieldErrors.city`. الصفحات ترسل مدينة إذا ورد اسمها في العنوان.

### الإسناد الإعلاني

`attribution` و`event_id` و`client_user_agent` اختيارية كلها. الصفحات ترسل `attribution` (معاملات الرابط وكوكيز ميتا) مع كل طلب، وOMS يكتبها بجانب الطلب بعد إنشائه، فلا تتغير طريقة إنشاء الطلب:

| من الصفحات | في OMS |
|---|---|
| `attribution.utm_content` | `Order.adId` (رقم الإعلان) |
| `attribution.utm_campaign` | `Order.metaCampaignId` (رقم حملة ميتا). ليس `campaignId`، فذاك مربوط بحملات OMS ويبقى يُحسب من `campaign` كما كان |
| `attribution.utm_term` | `Order.refCode` (رقم المجموعة الإعلانية) |
| `fbclid` موجود، أو `utm_source` من facebook / fb / instagram / ig / meta (بأي حالة أحرف) | `Order.adSourceType = "meta"`، وإلا يبقى فارغًا وتُحفظ قيم utm مع ذلك |
| `landingPageId` | `Order.externalLandingPageId` (`landingPageId` في OMS مربوط بصفحات OMS) |
| `attribution.fbc` و`attribution.fbp` | `Order.fbcEnc` و`Order.fbpEnc`، مشفّرة |
| `client_user_agent` | `Order.clientUserAgent` |
| `event_id` | `Order.lpPurchaseEventId` |

`event_id` هو رقم حدث Purchase الذي ترسله الصفحات لهذا الطلب من المتصفح ومن الخادم. تختاره الصفحات قبل إرسال الطلب، والطلبات الأقدم رقمها `<orderNumber>:Purchase`. أحداث OMS نفسها (ConfirmedOrder وDeliveredOrder) تبقى بأرقامها، وتضيف `fbc` و`fbp` و`client_user_agent` إلى `user_data` عند وجودها.

القيمة الطويلة أو غير الصالحة (فوق الحد، فيها حرف تحكم، أو كوكي ليس بشكل `fb.<n>.<time>.<value>`) تُهمل ولا يُرفض الطلب بسببها. الحدود: الأرقام 100 حرف، `fbc` 500، `fbp` 200، `client_user_agent` 512، `event_id` 100. لا تُكتب أي من هذه القيم في السجلات.

OMS قبل هذا التعديل يتجاهل الحقول التي لا يعرفها (zod يحذفها)، فالصفحات الجديدة تعمل معه، والصفحات القديمة تعمل مع OMS الجديد.
لا يوجد في OMS باب لتعديل إسناد طلب موجود، فالطلبات الأقدم لا تُحدَّث تلقائيًا. قائمتها للمالك: `GET /admin-api/orders/attribution?days=7&format=csv`.

#### مفاتيح عقد الميديا باير (إضافة، `contracts/pages-mediabuyer.v1.json`)

نفس الكائن `attribution` صار يحمل أيضًا مفاتيح العقد: `method` (`url_tags`)، `ad_id` (من `utm_content`)، `adset_id` (من `utm_term`)، `campaign_id` (من `utm_campaign`) — أرقام 6 لـ 25 خانة فقط، وغير ذلك لا يُرسل — و`ad_name` (120)، `utm_source` (40)، `utm_medium` (60)، `fbclid` و`fbc` و`fbp` (200)، و`landing_url` (300، عنوان الصفحة بلا query). المفاتيح القديمة (`utm_content` و`utm_campaign` و`utm_term` و`c`…) تبقى كما هي لأن فرع OMS الحالي يقرأها. نفس الكائن يُرسل مع السلة المهجورة (§9). لا اسم ولا رقم ولا عنوان زبون فيه أبدًا.

## 5. العرض بعد الطلب

`POST /orders/:orderNumber/post-order-offer` مع `Idempotency-Key` وبالجسم `{ "token": "<addonToken>", "offerId": "…" }`.
العرض يحلّ محل عرض نفس الطلب على نفس السطر، ولا يُضاف سطر ثانٍ. `postOrderOffer` في رد إنشاء الطلب هو أصغر عرض في الكتالوج يحمل وحدات أكثر وسعره أعلى، و`null` إذا لم يوجد.
الرد `{ "total": 40, "added": 20, "currency": "JOD", "offer": { "id": "…", "name": "…", "quantity": 3, "freeQuantity": 0, "price": 40 }, "cod": 40, "deliveryFee": 0, "deliveryIncluded": true, "feeKnown": true, "feeExact": true }`. الرمز خطأ 401، والرفض بسبب حالة الطلب 409 أو 404. التبديل مرة واحدة، وطالما الطلب جديد ولم يتواصل معه أحد.

## 6. الفحص

`GET /health` يرجع `{ "ok": true }` ويثبت أن المفتاح صالح.

## 7. الأحداث (OMS ← الصفحات)

`POST <PUBLIC_BASE_URL>/webhooks/oms` بالعقد الحرفي `oms-app-events.v1`، بتسجيل نظام الصفحات كتطبيق في OMS وأخذ سرّه إلى `OMS_WEBHOOK_SECRET`.

يُستهلك `order.confirmed` و`order.shipped` و`order.delivered` و`order.cancelled` و`order.returned`، ويُطابق الطلب بـ `data.orderNumber`.

عقد الأحداث لا يُوسَّع من هذا الجانب، فلا يوجد حدث لتغيّر المنتج: الصفحة تقرأ المنتج من جديد خلال دقيقة من أي تعديل.

## 8. محادثة تأكيد الطلب (سارة)

بعد إنشاء الطلب يفتح نظام الصفحات محادثة مع مساعدة آلية تراجع الطلب مع الزبون. كل قرار فيها (تأكيد، إلغاء، تعديل) يمر من هذه النقاط فقط، ونظام الصفحات لا يكتب حالة طلب بنفسه.

التنفيذ في OMS: `src/app/api/v1/landing/orders/[orderNumber]/**` و`src/lib/v1/landing-chat.ts` (الفرع `feat/landing-chat`).

إثبات الملكية: كل نداء يحمل `token` = `addonToken` الذي رجع عند إنشاء الطلب (في الاستعلام لـ GET وفي الجسم لغيره)، فوق مفتاح النظام.
الرمز صالح لهذه النقاط 72 ساعة من إنشاء الطلب. رمز خطأ أو منتهٍ: 401 `{ "error": "…" }`. طلب ليس من باب الهبوط أو ليس لهذه الشركة: 404 بالغلاف `{ "error": { "code": "NOT_FOUND" } }`.
الحالة المقصودة بـ«بانتظار التأكيد» هي `confirmationStatus: "NEW"` في OMS.

### الطلب كما هو الآن

`GET /orders/:orderNumber?token=…` يرجع `ChatOrder`:

```json
{ "orderNumber": "JO-2026-0007", "createdAt": "2026-11-13T10:00:00.000Z",
  "confirmationStatus": "NEW", "editable": true,
  "storeName": "…", "currency": "JOD", "minorUnit": 3, "paymentMethod": "COD",
  "customer": { "name": "…", "phone": "…", "city": "عمّان", "address": "…", "notes": "" },
  "items": [{ "productId": "…", "name": "…", "offerId": "…", "offerName": "عبوتان", "quantity": 2, "freeQuantity": 0, "price": 22 }],
  "offers": [{ "id": "…", "name": "عبوة واحدة", "quantity": 1, "freeQuantity": 0, "price": 15 }],
  "total": 22, "cod": 24.5, "deliveryFee": 2.5, "deliveryIncluded": false, "feeKnown": true, "feeExact": true }
```

- `confirmationStatus` هو حقل OMS نفسه: `NEW`, `IN_PROGRESS`, `NO_ANSWER`, `FOLLOW_UP_REQUIRED`, `POSTPONED`, `CONFIRMED`, `REJECTED`, `CANCELLED`.
- `editable` صحيح طالما الطلب لم يُؤكَّد ولم يُرفض ولم يُلغَ ولم يوضع على شحنة.
- `offers` عروض الكتالوج الفعّالة لنفس المنتج، للتبديل بينها.
- المال كله من OMS: `total` البضاعة كما هي مخزّنة، و`cod` ما يدفعه الزبون عند الاستلام.

### الأفعال

كلها `POST` بجسم JSON فيه `token`، و**كلها تحتاج `Idempotency-Key`**: المفتاح نفسه يرجع الرد نفسه، والرفض يحرّر المفتاح. النجاح 200 مع `{ "order": ChatOrder }`.
كل فعل يكتب سطرًا في سجل نشاط الطلب باسم «مساعد الطلبات الآلي (صفحة الهبوط)»، ولا يُحسب لأي موظف تأكيد.

| المسار | الجسم | ماذا يفعل | الرفض |
|---|---|---|---|
| `/orders/:n/confirm` | `{ token }` | يؤكد الطلب بخطوات تأكيد الموظف نفسها (حجز المخزون، السجل، `order.confirmed`). مؤكد سابقًا: 200 مع `"already": true` ولا يتكرر شيء. | 409 مع `reason`: `NOT_ELIGIBLE` (مرفوض أو ملغى)، `TWIN_CONFIRMED` (للزبون طلب مؤكد لنفس المنتج: يحتاج موظفًا)، `REGION_REQUIRED`، `ORDER_MOVED_ON` |
| `/orders/:n/cancel` | `{ token, reason }` | الزبون تراجع قبل التأكيد: `REJECTED` بسبب `CUSTOMER_CHANGED_MIND` والملاحظة = السبب. لا يطلق `order.cancelled`. مكرر: `"already": true`. | 409 إذا مؤكد أو على شحنة |
| `/orders/:n/address` | `{ token, city, address }` | يبدّل المنطقة والعنوان. | 400 مع `fieldErrors.city`، 409 `NOT_EDITABLE` |
| `/orders/:n/offer` | `{ token, offerId }` | يبدّل عرض السطر بعرض آخر من `offers` بسعر الكتالوج (منطق التبديل بعد الطلب نفسه، بدون حد المرة الواحدة). | 404 `OFFER_NOT_FOUND`، 409 `NOT_EDITABLE` |
| `/orders/:n/follow-up` | `{ token, kind: "callback" \| "human", note, when? }` | `FOLLOW_UP_REQUIRED` مع ملاحظة لموظف التأكيد (المؤكد يبقى مؤكدًا، والمؤجَّل يبقى مؤجَّلًا). مع `when` يُجدول موعد المتابعة. | 409 إذا ملغى |

المحادثة نفسها تُخزَّن في نظام الصفحات فقط. OMS لا يخزّن نص المحادثة.

## 9. السلات المهجورة

سلة مهجورة = زائر كتب رقم هاتف صالح بفورم صفحة الهبوط، وما وصل منه طلب خلال 15 دقيقة. نظام الصفحات يرسلها إلى OMS لتظهر بخانة «السلات المهجورة» ويتواصل معها الفريق.

الإرسال من خادم الصفحات فقط، بمفتاح النظام نفسه (الشركة من المفتاح). يعيد المحاولة تلقائيًا إذا فشل، فالمطلوب من OMS أن يكون كل نداء idempotent.

### إنشاء أو تحديث سلة

`POST /abandoned-carts` مع `Idempotency-Key` وبالجسم:

```json
{ "externalId": "lead-uuid", "landingPageId": "…", "landingPageName": "رمانة", "landingPageUrl": "https://pages.zakiai.io/lp/…",
  "productId": "…", "productName": "…", "customerName": "محمد", "phone": "0791234567", "city": "عمّان",
  "country": "JO", "firstSeenAt": "2026-11-15T10:00:00.000Z", "lastSeenAt": "2026-11-15T10:04:00.000Z" }
```

- `externalId` فريد لكل سلة. نفس `externalId` = نفس السلة: يُحدَّث ولا يُكرَّر (upsert ضمن الشركة).
- `customerName` و`city` قد يكونان فارغين. `phone` كما كتبه الزائر، وقد سبق التحقق أنه صالح لبلد المنتج.
- `productId` منتج من منتجات الشركة. منتج غير معروف لا يرفض السلة: تُحفظ ويظهر اسم المنتج من `productName`.
- النجاح 200 أو 201: `{ "id": "…", "status": "NEW" }`. رفض صريح (بيانات غير صالحة) 400 `{ "error": "…" }` ولا يُعاد إرساله.
- سلة حالتها عند OMS ليست `NEW` (تواصل معها الفريق) لا تعود إلى `NEW` بالتحديث: تُحدَّث بياناتها فقط.

### السلة صارت طلبًا

`POST /abandoned-carts/:externalId/recovered` مع `Idempotency-Key` وبالجسم `{ "orderNumber": "JO-2026-0007" }` (قد يكون `null` إذا الطلب بالطابور).

- يجعل الحالة `RECOVERED` ويربطها بالطلب إن وُجد رقمه. مكرر: 200 بلا تغيير. سلة غير موجودة: 404.

### من جهة نظام الصفحات

- يرسل السلة بعد 15 دقيقة هدوء، ويرسلها مرة أخرى فقط إذا عدّل الزائر بياناته بعد الإرسال.
- إذا وصل الطلب بعد إرسال السلة، يرسل «صارت طلبًا». قبل الإرسال تُحذف السلة محليًا ولا يصل OMS شيء.
- يحتفظ بالسلات 30 يومًا ثم يحذفها من عنده. OMS يقرر مدة حفظه.

## 10. المقاسات والألوان (إضافة على §1 و§3 و§4 و§5 و§8)

إضافة لا تكسر شيئًا: منتج بلا خيارات، أو OMS أقدم لا يرسل المفتاح، يعمل كما كان تمامًا.

- **§1** المنتج يحمل `variants`: `null` (أو غائب) لمنتج بلا خيارات، وإلا `{ options: [{ id, name, values: [{ id, label, swatch }] }], combinations: [{ id, values, label, priceDelta, available, availableStock }] }`.
  - `values` في التركيبة: قيمة واحدة لكل خيار بترتيب `options`. `label` تسميات القيم مفصولة بـ « · ». التركيبات المعروضة فقط هي الموجودة.
  - `priceDelta` ما يُضاف لكل قطعة من هذه التركيبة (قد يكون صفرًا أو سالبًا)، للعرض فقط. `available: false` نفدت: تظهر باهتة ولا تُختار. `availableStock` رقم فقط بين 1 و20 وفقط في `GET /products/:id`.
  - `swatch` لون CSS (hex) أو `null`: القيم الملونة تظهر نقاطًا ملونة، والباقي أزرارًا نصية.
- **§3** `GET /quote?…&units=<variantId>,<variantId>,…`: معرّف لكل قطعة من العرض (القطع المدفوعة أولًا ثم المجانية، و1 بلا عرض). الرد يضيف `variantsDelta` (مجموع `priceDelta` لكل القطع، داخل `subtotal`/`net`/`cod`) و`unitsRequired`. بلا `units` السعر هو سعر العرض الأساسي.
  - الرفض 400 `{ error, fieldErrors: { units, "units.<i>" } }`: عدد خاطئ («يرجى اختيار المقاس واللون لكل قطعة.»)، معرّف غير معروف أو غير فعّال («أحد الخيارات المختارة لم يعد متاحًا. أعد تحميل الصفحة.»)، أو نفاد («نفد «S · أسود». اختر خيارًا آخر.» أو «لا تكفي الكمية المتوفرة من «S · أسود». اختر خيارًا آخر.»). `units.<i>` على أول قطعة مخالفة.
- **§4** `POST /orders` يقبل `units: [{ variantId }]` بنفس الترتيب والعدد، ويُفحص مثل عرض السعر (لا يُنشأ شيء عند الرفض). منتج بلا خيارات: يُتجاهل. منتج بخيارات بلا `units`: يُقبل ويُعلَّم ليسأل الفريق. السعر: سعر العرض + مجموع `priceDelta` لكل القطع، المجانية ضمنها.
- **§5** جسم العرض بعد الطلب يقبل `units`. إذا كان للطلب اختيارات لكل قطعة، فـ`units` مطلوب لكل قطع العرض الجديد.
- **§8** `items[].units: [{ variantId, label, free }]` (مصفوفة فارغة بلا اختيارات)، و`variants` على الطلب. `/offer` يقبل `units` (و`offerId` قد يكون العرض الحالي لتغيير الاختيارات فقط). `/confirm` يرفض 409 `reason: "UNITS_REQUIRED"` لمنتج بخيارات وطلب بلا اختيارات.

### من جهة نظام الصفحات

- نموذج الطلب يعرض لكل قطعة من العرض المختار منتقيًا (أزرار راديو حقيقية) ويطلب الاختيار قبل الإرسال؛ تغيير العرض يحتفظ باختيارات القطع الأولى. القيم التي لا تركيبة متوفرة لها مع الاختيارات السابقة معطّلة.
- مسار الطلب يرفض بنفسه طلبًا لمنتج بخيارات بلا `units` أو بعدد خاطئ قبل أن يصل OMS، ويمرر رفض OMS (`units.<i>`) كما هو.
- `units` لا يُرسل أبدًا لمنتج بلا خيارات.

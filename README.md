# Zaki pages

نظام صفحات هبوط منفرد، مربوط بنظام الطلبات عبر `contracts/oms-lp.v1.md`.
الصفحات والمحرر والنطاقات والبكسل هنا. المال والعروض والطلب والمخزون تبقى في OMS.

## التشغيل المحلي

يحتاج Node 22.13 أو أحدث.

```bash
npm install
npm run setup
npm run build
npm run demo
```

- لوحة الإدارة: http://localhost:4000/admin/ (بيانات الدخول في `.env`)
- الطلبات الواردة في OMS الوهمي: http://localhost:4100/

```bash
npm test
```

## الربط بالـOMS الحقيقي

1. أنشئ مفتاحًا من نوع «نظام صفحات الهبوط» في إعدادات OMS.
2. غيّر `OMS_BASE_URL` و`OMS_API_KEY` و`OMS_WEBHOOK_SECRET` في `.env`.
3. شغّل `npm start` بدل `npm run demo`.

## الإنتاج

النشر على Coolify بالـDockerfile، والخطوات كاملة في [docs/DEPLOY.md](docs/DEPLOY.md).

- `NODE_ENV=production` و`PUBLIC_BASE_URL=https://pages.example.com` و`TRUST_PROXY=true`. بدون `TRUST_PROXY` كل الزوار يتشاركون حد معدّل واحد.
- `EDGE_IPV4` أو `EDGE_CNAME`: عنوان الخادم الذي يجب أن تشير إليه النطاقات الخاصة.
- انسخ مجلد `data/` احتياطيًا: فيه قاعدة البيانات والصور.

وراء Caddy بدل Coolify، شهادات النطاقات الخاصة تصدر تلقائيًا، وCaddy يسأل النظام قبل إصدار أي شهادة:

```caddyfile
{
  on_demand_tls {
    ask http://127.0.0.1:4000/internal/tls-allow
  }
}

pages.example.com {
  reverse_proxy 127.0.0.1:4000
}

https:// {
  tls { on_demand }
  reverse_proxy 127.0.0.1:4000
}
```

المسار `/internal/*` يجب ألا يكون مكشوفًا للإنترنت؛ اقفله في Caddy أو الجدار الناري.

## البنية

| المسار | الوظيفة |
|---|---|
| `src/shared` | مخطط الأقسام الـ21، والبنى العشر، والتصاميم، وقواعد الهاتف |
| `src/server/render` | رسم الصفحة كـHTML من الخادم |
| `src/island` | جافاسكربت الزائر الوحيد، ومعاينة المحرر |
| `src/server/oms.ts` | الوحدة الوحيدة التي تكلم OMS |
| `src/server/command-snapshot.ts` | باب «مركز القيادة»: `GET /api/v1/command/snapshot`، أرقام يومية مجمّعة وقراءة بس (`contracts/command-snapshot.v1.json`). توكنه من «الإعدادات ← توكنات الأنظمة» (`system-tokens.ts`) |
| `src/server/catalog.ts` | باب «رَدّ»: `GET /api/v1/catalog`، المنتجات اللي عم تنباع هلق مع أسعارها وعروضها ومعلومات صاحب المتجر، ليحكي عنها وكيل المكالمات. ولا زبون ولا عرض مخفي (`contracts/catalog.v1.json`). توكنه بصلاحية `catalog.read` |
| `src/server/services.ts` | النشر، طابور الطلبات، التحويلات، الأحداث، النطاقات |
| `src/mock-oms` | OMS وهمي يطبّق العقد للتطوير والاختبار |
| `admin/` | لوحة الإدارة والمحرر |

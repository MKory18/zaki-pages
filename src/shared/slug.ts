export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])$/;
export const RESERVED_SLUGS = new Set(['admin', 'admin-api', 'api', 'lp', 'lp-api', 'a', 'm', 'preview', 'raw', 'webhooks', 'internal', 'robots', 'sitemap', 'health']);

export function slugProblem(slug: string): string | null {
  if (!SLUG_RE.test(slug)) return 'الرابط لازم يكون حرفين على الأقل، بأحرف إنجليزية صغيرة وأرقام وشرطات';
  if (RESERVED_SLUGS.has(slug)) return 'هذا الرابط محجوز للنظام، اختر رابطًا آخر';
  return null;
}

export function suggestSlug(name: string): string {
  const latin = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return latin.length >= 2 ? latin : `page-${Math.random().toString(36).slice(2, 8)}`;
}

const HOST_RE = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
export function normalizeHost(input: string): string | null {
  const h = input.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.$/, '');
  return HOST_RE.test(h) ? h : null;
}

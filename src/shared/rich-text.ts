// Inline formatting stored as indexes, never as CSS. Allow-list parser: a tag or
// attribute that is not listed here cannot reach the page.
const TAGS = new Set(['b', 'i', 'u', 's', 'mark', 'span', 'br']);
const COLORS = new Set(['a', '0', '1', '2', '3', '4', '5', '6', '7']);
const SIZES = new Set(['xl', 'l', 's', 'xs']);
export const FONT_KEYS = ['cairo', 'tajawal', 'almarai', 'plex', 'messiri'] as const;
const FONTS = new Set<string>(FONT_KEYS);
const MAX_DEPTH = 6;
export const MAX_RICH_LENGTH = 4000;

const TAG_RE = /^<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[a-zA-Z-]+(?:="[^"<>]*")?)*)\s*\/?>/;
const ENTITY_RE = /^&(?:amp|lt|gt|quot|#39|#x27);/;

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function safeAttrs(raw: string): string {
  let out = '';
  for (const m of raw.matchAll(/([a-zA-Z-]+)="([^"]*)"/g)) {
    const [, name, value] = m;
    if (name === 'data-c' && COLORS.has(value)) out += ` data-c="${value}"`;
    else if (name === 'data-s' && SIZES.has(value)) out += ` data-s="${value}"`;
    else if (name === 'data-f' && FONTS.has(value)) out += ` data-f="${value}"`;
  }
  return out;
}

export function sanitizeRich(input: string): string {
  const s = input.slice(0, MAX_RICH_LENGTH);
  const open: string[] = [];
  let out = '';
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '<') {
      const m = TAG_RE.exec(s.slice(i));
      if (!m) { out += '&lt;'; i++; continue; }
      i += m[0].length;
      const closing = m[1] === '/';
      const tag = m[2].toLowerCase();
      if (!TAGS.has(tag)) continue;
      if (tag === 'br') { if (!closing) out += '<br>'; continue; }
      if (closing) {
        const at = open.lastIndexOf(tag);
        if (at === -1) continue;
        while (open.length > at) out += `</${open.pop()}>`;
        continue;
      }
      if (open.length >= MAX_DEPTH) continue;
      const attrs = safeAttrs(m[3] ?? '');
      if (tag === 'span' && !attrs) continue;
      out += `<${tag}${attrs}>`;
      open.push(tag);
      continue;
    }
    if (ch === '&') {
      const m = ENTITY_RE.exec(s.slice(i, i + 8));
      if (m) { out += m[0]; i += m[0].length; continue; }
      out += '&amp;'; i++; continue;
    }
    if (ch === '>') { out += '&gt;'; i++; continue; }
    if (ch === '"') { out += '&quot;'; i++; continue; }
    out += ch; i++;
  }
  while (open.length) out += `</${open.pop()}>`;
  return out;
}

export function richVisibleLength(html: string): number {
  return html.replace(/<[^>]*>/g, '').replace(/&(?:amp|lt|gt|quot|#39|#x27);/g, '_').length;
}

export const RICH_COLORS: Record<string, string> = {
  '0': '#111827', '1': '#ffffff', '2': '#697586', '3': '#16a34a',
  '4': '#0ea5e9', '5': '#f59e0b', '6': '#ef4444', '7': '#7c3aed',
};

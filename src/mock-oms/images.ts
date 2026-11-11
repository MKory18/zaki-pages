// Demo product art, drawn here so the mock needs no external assets.
function jar(bg1: string, bg2: string, label: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800"><defs><linearGradient id="b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bg1}"/><stop offset="1" stop-color="${bg2}"/></linearGradient><linearGradient id="h" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#b45309"/><stop offset=".45" stop-color="#f59e0b"/><stop offset="1" stop-color="#92400e"/></linearGradient></defs><rect width="800" height="800" fill="url(#b)"/><ellipse cx="400" cy="672" rx="230" ry="26" fill="#000" opacity=".14"/><rect x="262" y="150" width="276" height="64" rx="14" fill="#3f2a14"/><rect x="232" y="214" width="336" height="456" rx="56" fill="url(#h)"/><rect x="256" y="240" width="34" height="400" rx="17" fill="#fff" opacity=".28"/><rect x="288" y="350" width="224" height="170" rx="16" fill="#fffaf0"/><text x="400" y="452" font-family="Tahoma,sans-serif" font-size="58" font-weight="700" text-anchor="middle" fill="#7c2d12">${label}</text></svg>`;
}
const lamp = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800"><defs><radialGradient id="g" cx=".5" cy=".42" r=".7"><stop offset="0" stop-color="#fef3c7"/><stop offset="1" stop-color="#1e293b"/></radialGradient></defs><rect width="800" height="800" fill="url(#g)"/><path d="M290 250h220l60 170H230z" fill="#f8fafc"/><rect x="388" y="420" width="24" height="230" fill="#94a3b8"/><rect x="280" y="640" width="240" height="30" rx="15" fill="#cbd5e1"/></svg>`;

export const IMAGES: Record<string, string> = {
  'honey.svg': jar('#fef3c7', '#fde68a', 'سدر'),
  'honey2.svg': jar('#ecfccb', '#bef264', 'جبلي'),
  'honey3.svg': jar('#ffedd5', '#fdba74', 'طبيعي'),
  'lamp.svg': lamp,
};

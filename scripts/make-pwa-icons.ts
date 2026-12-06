// Cuts the installable app icons (192 and 512, «any» and «maskable») from the brand dolphin in admin/src/brand/logo.webp.
// Run by hand when the logo changes: `node scripts/make-pwa-icons.ts`. The PNGs are committed (admin/public/icons).
//  - any:       the dolphin on a transparent square with a small margin.
//  - maskable:  Android may crop it to a circle, so the dolphin sits inside the central safe zone (80% circle) on the admin's background colour.
// The background colour is read from the admin stylesheet (`--bg`), never typed again here.
import sharp from 'sharp';
import { readFileSync } from 'node:fs';

const bg = /--bg:(#[0-9a-f]{6})/i.exec(readFileSync('admin/src/styles.css', 'utf8'))?.[1];
if (!bg) throw new Error('--bg not found in admin/src/styles.css');
const ANY_SHARE = 0.88, MASKABLE_SHARE = 0.6; // the logo's share of the canvas width
const logo = 'admin/src/brand/logo.webp';

for (const size of [192, 512]) {
  for (const [purpose, share, background] of [['any', ANY_SHARE, { r: 0, g: 0, b: 0, alpha: 0 }], ['maskable', MASKABLE_SHARE, bg]] as const) {
    const inner = Math.round(size * share);
    const dolphin = await sharp(logo).resize(inner, inner, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).toBuffer();
    const pad = Math.round((size - inner) / 2);
    await sharp({ create: { width: size, height: size, channels: 4, background } })
      .composite([{ input: dolphin, left: pad, top: pad }]).png({ compressionLevel: 9 }).toFile(`admin/public/icons/${purpose}-${size}.png`);
    console.log(`admin/public/icons/${purpose}-${size}.png`);
  }
}

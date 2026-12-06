// Cuts every icon the admin needs from the one brand picture, admin/src/brand/zaki-pages-logo.webp (512×512, a full-bleed tile
// with the drawing in the middle). The picture itself is never recoloured or redrawn: it is only resized.
// Its background is a gradient (mint to turquoise), not one colour, so nothing here assumes a single tile colour.
// Run by hand when the logo changes: `node scripts/make-pwa-icons.ts`. The PNGs are committed.
//   admin/public/icons/any-{192,512}.png        the picture resized (the tile is already full-bleed)
//   admin/public/icons/maskable-{192,512}.png   Android may crop it to a circle: if the drawing reaches past the central 80% circle
//                                               (the spec's safe zone) the picture is scaled down just enough, and the margin that opens
//                                               up is the picture's own outermost rows and columns mirrored outwards (the gradient carries on)
//   admin/src/brand/favicon.png (64), apple-touch-icon.png (180)
import sharp from 'sharp';

const SRC = 'admin/src/brand/zaki-pages-logo.webp';
const SAFE_RADIUS = 0.4; // of the icon's width: a maskable icon's safe zone is the circle of 80% diameter
const BAND = 6;          // the outer ring of pixels that is background only
const MARGIN = 6;        // how much lighter than the lightest background pixel a pixel must be to count as the (white) drawing

const { data, info } = await sharp(SRC).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const { width: W, height: H } = info;
const light = (x: number, y: number) => { const i = (y * W + x) * 3; return Math.min(data[i], data[i + 1], data[i + 2]); };

// The drawing is white and the background a saturated gradient, so "lightest channel" separates them.
let bg = 0;
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (Math.min(x, y, W - 1 - x, H - 1 - y) < BAND) bg = Math.max(bg, light(x, y));
let reach = 0;
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (light(x, y) > bg + MARGIN) reach = Math.max(reach, Math.hypot(x + 0.5 - W / 2, y + 0.5 - H / 2));
const share = reach / W; // the drawing's reach, as a share of the width
const scale = Math.min(1, SAFE_RADIUS / share);
console.log(`background lightness <= ${bg}; drawing reaches ${(share * 100).toFixed(1)}% of the width from the centre; maskable scale ${scale.toFixed(3)}`);

for (const size of [192, 512]) {
  await sharp(SRC).resize(size, size).png({ compressionLevel: 9 }).toFile(`admin/public/icons/any-${size}.png`);
  const inner = Math.round(size * scale);
  const pad = Math.floor((size - inner) / 2);
  const rest = size - inner - pad;
  const art = sharp(SRC).resize(inner, inner);
  await (pad || rest ? art.extend({ top: pad, left: pad, bottom: rest, right: rest, extendWith: 'mirror' }) : art).png({ compressionLevel: 9 }).toFile(`admin/public/icons/maskable-${size}.png`);
}
await sharp(SRC).resize(64, 64).png({ compressionLevel: 9 }).toFile('admin/src/brand/favicon.png');
await sharp(SRC).resize(180, 180).png({ compressionLevel: 9 }).toFile('admin/src/brand/apple-touch-icon.png');
console.log('done');

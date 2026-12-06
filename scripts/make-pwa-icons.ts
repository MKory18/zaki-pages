// Cuts every icon the admin needs from the one brand picture, admin/src/brand/zaki-pages-logo.webp (512×512, a full-bleed tile
// with the drawing in the middle). The picture itself is never recoloured or redrawn: it is only resized.
// Run by hand when the logo changes: `node scripts/make-pwa-icons.ts`. The PNGs are committed.
//   admin/public/icons/any-{192,512}.png        the picture resized (the tile is already full-bleed)
//   admin/public/icons/maskable-{192,512}.png   Android may crop it to a circle: the picture is scaled down, on the tile's own
//                                               edge colour, until its drawing sits inside the central 80% circle (the spec's safe zone)
//   admin/src/brand/favicon.png (64), apple-touch-icon.png (180)
import sharp from 'sharp';

const SRC = 'admin/src/brand/zaki-pages-logo.webp';
const SAFE_RADIUS = 0.4; // of the icon's width: a maskable icon's safe zone is the circle of 80% diameter
const NEAR = 120;        // how far (summed RGB distance) a pixel may be from the tile colour and still count as tile (WebP leaves faint noise near the edges)

const { data, info } = await sharp(SRC).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const { width: W, height: H } = info;
const px = (x: number, y: number) => { const i = (y * W + x) * 3; return [data[i], data[i + 1], data[i + 2]]; };
const [r0, g0, b0] = px(0, 0);
const tile = { r: r0, g: g0, b: b0 };

// How far from the centre the drawing reaches: the farthest pixel that is not tile colour.
let reach = 0;
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const [r, g, b] = px(x, y);
  if (Math.abs(r - r0) + Math.abs(g - g0) + Math.abs(b - b0) > NEAR) reach = Math.max(reach, Math.hypot(x + 0.5 - W / 2, y + 0.5 - H / 2));
}
const share = reach / W; // the drawing's reach, as a share of the width
const scale = Math.min(1, SAFE_RADIUS / share);
console.log(`tile ${r0},${g0},${b0}; drawing reaches ${(share * 100).toFixed(1)}% of the width from the centre; maskable scale ${scale.toFixed(3)}`);

for (const size of [192, 512]) {
  await sharp(SRC).resize(size, size).png({ compressionLevel: 9 }).toFile(`admin/public/icons/any-${size}.png`);
  const inner = Math.round(size * scale);
  const pad = Math.floor((size - inner) / 2);
  const art = await sharp(SRC).resize(inner, inner).png().toBuffer();
  await sharp({ create: { width: size, height: size, channels: 3, background: tile } }).composite([{ input: art, left: pad, top: pad }]).png({ compressionLevel: 9 }).toFile(`admin/public/icons/maskable-${size}.png`);
}
await sharp(SRC).resize(64, 64).png({ compressionLevel: 9 }).toFile('admin/src/brand/favicon.png');
await sharp(SRC).resize(180, 180).png({ compressionLevel: 9 }).toFile('admin/src/brand/apple-touch-icon.png');
console.log('done');

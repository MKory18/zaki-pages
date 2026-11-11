import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { allFontFiles } from '../src/server/render/theme.ts';

const out = 'dist/public';
rmSync(out, { recursive: true, force: true });
mkdirSync(`${out}/f`, { recursive: true });

const manifest: Record<string, string> = {};
for (const [name, entry] of [['lp', 'src/island/page.ts'], ['preview', 'src/island/preview.ts']] as const) {
  const r = await build({ entryPoints: [entry], bundle: true, minify: true, format: 'iife', target: 'es2019', write: false, legalComments: 'none' });
  const code = r.outputFiles[0].contents;
  const hash = createHash('sha256').update(code).digest('hex').slice(0, 10);
  const file = `${name}.${hash}.js`;
  writeFileSync(join(out, file), code);
  manifest[name] = file;
  console.log(`${file}: ${code.length} B, ${gzipSync(code).length} B gzip`);
}
writeFileSync(`${out}/manifest.json`, JSON.stringify(manifest));

const fontDirs = ['@fontsource-variable/cairo', '@fontsource-variable/el-messiri', '@fontsource/tajawal', '@fontsource/almarai', '@fontsource/ibm-plex-sans-arabic']
  .map((p) => join('node_modules', p, 'files'));
let copied = 0;
for (const f of allFontFiles()) {
  const dir = fontDirs.find((d) => existsSync(join(d, f)));
  if (!dir) throw new Error(`font file missing: ${f}`);
  copyFileSync(join(dir, f), `${out}/f/${f}`);
  copied++;
}
console.log(`fonts: ${copied}`, readdirSync(`${out}/f`).reduce((n, f) => n + readFileSync(`${out}/f/${f}`).length, 0), 'B total on disk');

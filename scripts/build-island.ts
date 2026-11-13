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
  // The salt renames every file once: browsers that stored a 404 forever (before 404s stopped being cached) ask again.
  const hash = createHash('sha256').update('names-2:').update(code).digest('hex').slice(0, 10);
  const file = `${name}.${hash}.js`;
  writeFileSync(join(out, file), code);
  manifest[name] = file;
  console.log(`${file}: ${code.length} B, ${gzipSync(code).length} B gzip`);
}
writeFileSync(`${out}/manifest.json`, JSON.stringify(manifest));

let copied = 0;
for (const { pkg, file } of allFontFiles()) {
  const from = join('node_modules', '@fontsource', pkg, 'files', file);
  if (!existsSync(from)) throw new Error(`font file missing: ${from}`);
  copyFileSync(from, `${out}/f/${file}`);
  copied++;
}
console.log(`fonts: ${copied}`, readdirSync(`${out}/f`).reduce((n, f) => n + readFileSync(`${out}/f/${f}`).length, 0), 'B total on disk');

import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const outDir = path.resolve('dist-electron');
fs.mkdirSync(outDir, { recursive: true });

const shared = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  external: [
    'electron',
    'node:sqlite',
    '@opentelemetry/api',
    'chokidar',
    'adm-zip',
    'mammoth',
    'xlsx',
    'pdfjs-dist',
    'pdfjs-dist/legacy/build/pdf.mjs'
  ],
};

await esbuild.build({
  ...shared,
  entryPoints: ['electron/main.ts'],
  outfile: 'dist-electron/main.cjs',
  format: 'cjs',
});

await esbuild.build({
  ...shared,
  entryPoints: ['electron/preload.ts'],
  outfile: 'dist-electron/preload.cjs',
  format: 'cjs',
});

// Keep package.json main pointing to .cjs or bootstrap via main.js
fs.writeFileSync(
  path.join(outDir, 'main.js'),
  "require('./main.cjs');\n",
  'utf8'
);

console.log('[build-electron] Built dist-electron/main.cjs and preload.cjs');

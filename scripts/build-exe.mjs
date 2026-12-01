// Builds dist/Sky.exe: a single-file executable (Node SEA) with the server and the whole UI embedded.
// Needs (installed on the fly by CI, not a runtime dependency): esbuild, postject.
// Run on the OS you want the binary for (Windows for Sky.exe): node scripts/build-exe.mjs
import { build } from 'esbuild';
import { inject } from 'postject';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const isWin = process.platform === 'win32';
const outName = isWin ? 'Sky.exe' : 'sky';

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

// 1. Bundle server -> one CommonJS file (SEA main scripts must be CJS).
const bundle = path.join(dist, 'sky.cjs');
await build({
  entryPoints: [path.join(root, 'server/index.js')],
  outfile: bundle,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['node:sea'],
  define: { 'import.meta.url': '"file:///sea-unused"' },
  logLevel: 'info',
});

// 2. Embed everything in public/ plus .env.example as SEA assets.
const assets = { '.env.example': path.join(root, '.env.example') };
for (const file of walk(path.join(root, 'public'))) {
  const rel = path.relative(path.join(root, 'public'), file).split(path.sep).join('/');
  assets[`public/${rel}`] = file;
}
console.log(`Embedding ${Object.keys(assets).length} assets`);

const seaConfig = path.join(dist, 'sea-config.json');
const blob = path.join(dist, 'sea-prep.blob');
writeFileSync(seaConfig, JSON.stringify({
  main: bundle,
  output: blob,
  disableExperimentalSEAWarning: true,
  useCodeCache: false,
  assets,
}, null, 2));
execFileSync(process.execPath, ['--experimental-sea-config', seaConfig], { stdio: 'inherit' });

// 3. Copy the running node binary and inject the blob.
const exe = path.join(dist, outName);
copyFileSync(process.execPath, exe);
await inject(exe, 'NODE_SEA_BLOB', readFileSync(blob), {
  sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
  ...(process.platform === 'darwin' ? { machoSegmentName: 'NODE_SEA' } : {}),
});

console.log(`Built ${exe} (${(statSync(exe).size / 1e6).toFixed(1)} MB)`);

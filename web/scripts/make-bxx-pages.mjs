/**
 * 打包百小鸮 Cloudflare Pages 上传目录（含边缘教务与一卡通直连 `_worker.js`）。
 * 用法：node scripts/make-bxx-pages.mjs v2.80
 */
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const version = (process.argv[2] || 'v2.80').trim();
const dist = join(root, 'dist');
const workerEntry = join(root, 'cloudflare', 'pages', 'workerEntry.mjs');
const netEdge = join(root, 'cloudflare', 'pages', 'net-edge.cjs');
const probeEdge = join(root, 'cloudflare', 'pages', 'probe-edge.cjs');
if (!existsSync(dist)) { console.error('dist 不存在，先跑 npm run build'); process.exit(1); }
if (!existsSync(workerEntry)) { console.error('缺少 cloudflare/pages/workerEntry.mjs'); process.exit(1); }

const outDir = join(root, 'artifacts', 'cloudflare', 'unimate-cloudflare-' + version + '-upload');
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
cpSync(dist, outDir, { recursive: true });

await build({
  entryPoints: [workerEntry],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  outfile: join(outDir, '_worker.js'),
  plugins: [
    {
      name: 'buct-edge-alias',
      setup(b) {
        b.onResolve({ filter: /\/net(\.js)?$/ }, (args) => {
          if (args.importer.includes('buct-jw')) return { path: netEdge };
        });
        b.onResolve({ filter: /\/probe(\.js)?$/ }, (args) => {
          if (args.importer.includes('buct-jw')) return { path: probeEdge };
        });
      }
    }
  ]
});

function count(dir) {
  let n = 0, bytes = 0;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) { const r = count(p); n += r.n; bytes += r.bytes; }
    else { n++; bytes += st.size; }
  }
  return { n, bytes };
}
const c = count(outDir);
console.log('百小鸮 Pages 上传目录：' + outDir);
console.log('  文件 ' + c.n + ' 个 / ' + (c.bytes / 1024 / 1024).toFixed(1) + ' MB，根目录含边缘版 _worker.js');

// 사용: node build.mjs <node_modules가 있는 폴더> <출력 폴더>
import { build } from 'esbuild';
import { cpSync, mkdirSync } from 'fs';
const out = process.argv[3] || 'dist';
mkdirSync(out, { recursive: true });
await build({ entryPoints: ['src/app.js'], bundle: true, minify: true, format: 'esm', target: ['es2020', 'safari15'], outfile: out + '/app.js', nodePaths: [process.argv[2] || 'node_modules'] });
for (const f of ['index.html', 'sw.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png']) cpSync('src/' + f, out + '/' + f);
console.log('built', out);

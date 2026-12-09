// 사용: node build.mjs <node_modules가 있는 폴더> <출력 폴더>
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { createHash } from 'crypto';
const out = process.argv[3] || 'dist';
mkdirSync(out, { recursive: true });
await build({ entryPoints: ['src/app.js'], bundle: true, minify: true, format: 'esm', target: ['es2020', 'safari15'], outfile: out + '/app.js', nodePaths: [process.argv[2] || 'node_modules'] });
for (const f of ['index.html', 'sw.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png']) cpSync('src/' + f, out + '/' + f);
// 캐시 때문에 새 index.html과 옛 app.js가 섞이지 않도록 버전 표시
const v = createHash('sha1').update(readFileSync(out + '/app.js')).digest('hex').slice(0, 10);
writeFileSync(out + '/index.html', readFileSync(out + '/index.html', 'utf8').replace('src="app.js"', 'src="app.js?v=' + v + '"'));
writeFileSync(out + '/sw.js', readFileSync(out + '/sw.js', 'utf8').replace("'dn-v1'", "'dn-" + v + "'"));
console.log('built', out, v);

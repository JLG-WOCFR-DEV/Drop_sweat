// Écrit la carte de boue (1024 × 1024, RVB 8 bits, 50 cm de côté) deux fois, mêmes pixels : packages/three/assets/mud.webp, sans
// perte, lue par applyMud et livrée dans le paquet ; mud.png, importée dans le plugin Unreal (T_DropSweat_Mud) par
// unreal/build.ps1 -Content. Le WebP demande Python et Pillow.
// Usage : pnpm mud [--seed n] [--size n] [--out fichier.png]
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { makeMud, mudPixels } from './mud.ts';

const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? undefined : process.argv[i + 1]; };
const out = resolve(arg('out') ?? join(dirname(fileURLToPath(import.meta.url)), '../../packages/three/assets/mud.png'));

function png(size: number, rgb: Uint8Array): Buffer {
  const rows = Buffer.alloc(size * (size * 3 + 1)); // un octet de filtre (0) devant chaque ligne
  for (let j = 0; j < size; j++) rows.set(rgb.subarray(j * size * 3, (j + 1) * size * 3), j * (size * 3 + 1) + 1);
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), b = Buffer.alloc(body.length + 8);
    b.writeUInt32BE(data.length, 0); body.copy(b, 4); b.writeUInt32BE(crc32(body), body.length + 4);
    return b;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const t0 = performance.now();
const map = makeMud({ seed: Number(arg('seed') ?? 1), size: Number(arg('size') ?? 1024) });
const px = mudPixels(map), file = png(map.size, px);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, file);
const webp = out.replace(/\.png$/i, '') + '.webp';
execFileSync('python', ['-c', `import sys; from PIL import Image
a = Image.open(sys.argv[1]).convert('RGB'); a.save(sys.argv[2], 'WEBP', lossless=True, quality=100, method=6)
assert Image.open(sys.argv[2]).convert('RGB').tobytes() == a.tobytes(), 'WebP avec perte'`, out, webp], { stdio: 'inherit' });
let thick = 0, clipped = 0;
for (let i = 1; i < px.length; i += 3) { thick += map.thickness[(i - 1) / 3]; if (px[i] === 255) clipped++; }
const n = map.size * map.size;
console.log(`${out} : ${(file.length / 1048576).toFixed(2)} Mo, WebP ${(statSync(webp).size / 1048576).toFixed(2)} Mo, touché ${(map.covered * 100).toFixed(2)} %, épaisseur moyenne ${(thick / n * 1000).toFixed(2)} mm, écrêtée ${(clipped / n * 100).toFixed(2)} %, pixels sha256 ${createHash('sha256').update(px).digest('hex').slice(0, 16)}, ${((performance.now() - t0) / 1000).toFixed(1)} s`);

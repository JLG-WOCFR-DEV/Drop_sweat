// Version Web d'une boucle : f.dsweat → f.dsweatz, et retour f.dsweatz → f.dsweat, à l'octet près (lot 7.4b, docs/FORMAT.md)
// Usage : pnpm web-pack <fichiers…>   (le fichier est écrit à côté de l'original ; un .dsweat déjà là n'est jamais remplacé)
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { packDsweat, unpackDsweat } from '../../packages/format/src/transport.ts';

const files = process.argv.slice(2);
if (!files.length || files.some((f) => !/\.dsweatz?$/.test(f))) throw new Error('usage : pnpm web-pack <fichiers .dsweat ou .dsweatz…>');
for (const f of files) {
  const data = readFileSync(f), unpack = f.endsWith('z'), out = unpack ? f.slice(0, -1) : `${f}z`;
  const result = unpack ? unpackDsweat(gunzipSync(data)) : gzipSync(packDsweat(data), { level: 9 });
  writeFileSync(out, result, { flag: unpack ? 'wx' : 'w' });
  console.log(`${out} : ${(data.length / 1024).toFixed(0)} → ${(result.length / 1024).toFixed(0)} Ko`);
}

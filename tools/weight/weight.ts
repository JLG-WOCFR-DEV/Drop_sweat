// Poids au téléchargement : brut, gzip 6, Brotli 5 (à la volée) et Brotli 11 (préparé d'avance), par bloc pour un .dsweat (lot 7.4)
// Usage : pnpm weight <fichiers…> [--json <sortie>]
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip, gzipSync } from 'node:zlib';
import { packDsweat } from '../../packages/format/src/transport.ts';

const args = process.argv.slice(2), at = args.indexOf('--json'), json = at < 0 ? null : args.splice(at, 2)[1];
if (!args.length) throw new Error('usage : pnpm weight <fichiers…> [--json <sortie>]');

const zip = promisify(gzip);
const br = (d: Uint8Array, q: number) => promisify(brotliCompress)(d, { params: { [constants.BROTLI_PARAM_QUALITY]: q, [constants.BROTLI_PARAM_SIZE_HINT]: d.length } });
const parts: { name: string; data: Uint8Array }[] = [];
for (const path of args) {
  const d = readFileSync(path);
  parts.push({ name: basename(path), data: d });
  if (d.toString('latin1', 0, 4) !== 'DSWT') continue;
  parts.push({ name: '  en .dsweatz', data: gzipSync(packDsweat(d), { level: 9 }) });
  for (let b = 0, o = 12; b < d.readUInt32LE(8); b++) {
    const code = d.toString('latin1', o, o + 4), size = d.readUInt32LE(o + 4);
    const image = code === 'WETM' || code === 'MASK' ? ` ${d.readUInt32LE(o + 8)}×${d.readUInt32LE(o + 12)}` : '';
    parts.push({ name: `  ${code}${image}`, data: d.subarray(o + 8, o + 8 + size) });
    o += 8 + size + (-size & 3);
  }
}
const rows = await Promise.all(parts.map(async ({ name, data }) => ({
  name, raw: data.length, gzip: (await zip(data, { level: 6 })).length, br5: (await br(data, 5)).length, br11: (await br(data, 11)).length,
})));
const kb = (n: number) => (n / 1024).toFixed(0).padStart(9);
console.log(`${'Ko'.padEnd(36)}${['brut', 'gzip', 'br 5', 'br 11'].map((x) => x.padStart(9)).join('')}`);
for (const r of rows) console.log(r.name.padEnd(36) + kb(r.raw) + kb(r.gzip) + kb(r.br5) + kb(r.br11));
if (json) writeFileSync(json, JSON.stringify(rows, null, 1));

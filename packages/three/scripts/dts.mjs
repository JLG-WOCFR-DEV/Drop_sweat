// Déclarations de types du paquet (jalon 2.6). `tsc -p tsconfig.build.json` émet celles de three et de format sous
// dist/types ; ce script rend les chemins autonomes (format est inclus dans le paquet, pas publié) :
// '@drop-sweat/format' → chemin relatif, extensions '.ts' → '.js', puis dist/index.d.ts réexporte l'entrée.
import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join, relative, dirname, posix, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const types = join(dist, 'types');
const formatIndex = join(types, 'format', 'src', 'index.js');

const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
let n = 0;
for (const f of walk(types).filter((p) => p.endsWith('.d.ts'))) {
  const src = readFileSync(f, 'utf8');
  let rel = relative(dirname(f), formatIndex).replaceAll(sep, posix.sep);
  if (!rel.startsWith('.')) rel = './' + rel;
  const out = src
    .replace(/(['"])@drop-sweat\/format\1/g, `'${rel}'`)
    .replace(/((?:from|import)\s*\(?\s*['"]\.{1,2}\/[^'"]*?)\.ts(['"])/g, '$1.js$2');
  if (out !== src) { writeFileSync(f, out); n++; }
}
writeFileSync(join(dist, 'index.d.ts'), "export * from './types/three/src/index.js';\n");
console.log(`dts : ${n} fichiers réécrits`);

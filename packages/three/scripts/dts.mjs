// Déclarations de types du paquet (jalon 2.6, étendu à core et bake à l'étape 4.5). `tsc -p tsconfig.build.json` émet
// celles de three, format, core et bake sous dist/types ; ce script rend les chemins autonomes (les paquets privés sont
// inclus, pas publiés) : '@drop-sweat/<privé>' → chemin relatif, extensions '.ts' → '.js', puis dist/index.d.ts
// réexporte l'entrée.
import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join, relative, dirname, posix, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const types = join(dist, 'types');

const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
let n = 0;
for (const f of walk(types).filter((p) => p.endsWith('.d.ts'))) {
  const src = readFileSync(f, 'utf8');
  const relTo = (pkg) => {
    const r = relative(dirname(f), join(types, pkg, 'src', 'index.js')).replaceAll(sep, posix.sep);
    return r.startsWith('.') ? r : './' + r;
  };
  const out = src
    .replace(/(['"])@drop-sweat\/(format|core|bake)\1/g, (_m, _q, pkg) => `'${relTo(pkg)}'`)
    .replace(/((?:from|import)\s*\(?\s*['"]\.{1,2}\/[^'"]*?)\.ts(['"])/g, '$1.js$2');
  if (out !== src) { writeFileSync(f, out); n++; }
}
writeFileSync(join(dist, 'index.d.ts'), "export * from './types/three/src/index.js';\n");
console.log(`dts : ${n} fichiers réécrits`);

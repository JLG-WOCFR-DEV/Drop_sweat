// Mise à l'échelle d'un glTF dont l'unité n'est pas le mètre (étape 4.4) : le solveur travaille en mètres dans le
// repère du maillage, une échelle de nœud ne suffit donc pas. Multiplie par k les positions des sommets (et des
// cibles de morphose), les translations des nœuds et des clips, et celles des matrices inverses de liaison ; écrit
// le fichier sans compression. Le glb obtenu est celui à baker ET à importer dans le moteur.
// Usage : pnpm bake-cli:rescale <entrée.glb> <k> <sortie.glb>   (ex. 0.001 pour des millimètres)
import { resolve } from 'node:path';
import type { Accessor } from '@gltf-transform/core';
import { createIO } from './gltf.ts';

const [inp, ks, outp] = process.argv.slice(2);
const k = Number(ks);
if (!inp || !outp || !(k > 0)) { console.log('usage : pnpm bake-cli:rescale <entrée.glb> <k> <sortie.glb>'); process.exit(2); }
const cwd = process.env.INIT_CWD ?? process.cwd();
const io = await createIO();
const doc = await io.read(resolve(cwd, inp));
const root = doc.getRoot();
const done = new Set<Accessor>();
const scale = (a: Accessor | null, f: (i: number) => boolean) => {
  if (!a || done.has(a)) return;
  done.add(a);
  if (a.getNormalized() || a.getComponentType() !== 5126) throw new Error(`accesseur ${a.getName()} quantifié : décompresser d'abord (gltf-transform dequantize)`);
  const arr = a.getArray() as Float32Array;
  for (let i = 0; i < arr.length; i++) if (f(i)) arr[i] *= k;
};
for (const m of root.listMeshes()) for (const p of m.listPrimitives()) {
  scale(p.getAttribute('POSITION'), () => true);
  for (const t of p.listTargets()) scale(t.getAttribute('POSITION'), () => true);
}
for (const n of root.listNodes()) { const t = n.getTranslation(); n.setTranslation([t[0] * k, t[1] * k, t[2] * k]); }
// matrices inverses de liaison (colonnes) : translation aux indices 12, 13, 14 de chaque matrice
for (const s of root.listSkins()) scale(s.getInverseBindMatrices(), (i) => i % 16 >= 12 && i % 16 <= 14);
for (const an of root.listAnimations()) for (const ch of an.listChannels()) if (ch.getTargetPath() === 'translation') scale(ch.getSampler()?.getOutput() ?? null, () => true);
for (const e of root.listExtensionsUsed()) if (e.extensionName === 'KHR_draco_mesh_compression') e.dispose();
await io.write(resolve(cwd, outp), doc);
console.log(`${outp} : échelle × ${k}`);

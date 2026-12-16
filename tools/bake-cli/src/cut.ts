// Découpe d'un glb exporté d'Unreal (lot 6.3c, essai dans Raider) : garde certaines primitives et les triangles dont le
// centre tombe dans une boîte, puis écrit un glb d'une seule primitive (POSITION, NORMAL, TEXCOORD_0 si toutes l'ont),
// sans matériau d'origine. Sert à tirer d'une grande façade un morceau de 1 à 2 m, et à isoler le vitrage d'un vantail.
//   --prim 0,2         primitives gardées, dans l'ordre du fichier (défaut : toutes)
//   --box-ue x0,y0,z0,x1,y1,z1   boîte en centimètres dans le repère Unreal de l'asset (X avant, Y droite, Z haut) ;
//                      l'exporteur GLTFExporter écrit (x, z, y) / 100 en mètres, sans transformation de nœud
// Le rapport donne la boîte du résultat en repère Unreal et l'aire tournée vers le haut (appuis, corniches).
// Usage : pnpm bake-cli:cut <entrée.glb> <sortie.glb> [--prim …] [--box-ue …]
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Document, type Primitive } from '@gltf-transform/core';
import { createIO } from './gltf.ts';

const { values: o, positionals } = parseArgs({ allowPositionals: true, options: { prim: { type: 'string' }, 'box-ue': { type: 'string' } } });
if (positionals.length !== 2) { console.log('usage : pnpm bake-cli:cut <entrée.glb> <sortie.glb> [--prim 0,2] [--box-ue x0,y0,z0,x1,y1,z1]'); process.exit(2); }
const cwd = process.env.INIT_CWD ?? process.cwd();
const io = await createIO();
const src = await io.read(resolve(cwd, positionals[0]));

for (const n of src.getRoot().listNodes()) {
  const m = n.getMatrix();
  if (n.getMesh() && m.some((v, i) => Math.abs(v - (i % 5 === 0 ? 1 : 0)) > 1e-6)) {
    console.log(`erreur : le nœud ${n.getName()} porte une transformation : découpe non prévue`); process.exit(1);
  }
}
const prims: Primitive[] = src.getRoot().listMeshes().flatMap((m) => m.listPrimitives());
const keepPrim = o.prim ? o.prim.split(',').map(Number) : prims.map((_, i) => i);
// boîte Unreal (cm) → glTF (m) : (x, y, z)_UE → (x, z, y) / 100
const box = o['box-ue']?.split(',').map(Number);
if (box && box.length !== 6) { console.log('erreur : --box-ue attend six nombres'); process.exit(2); }
const lo = box ? [box[0], box[2], box[1]].map((v) => v / 100) : [-Infinity, -Infinity, -Infinity];
const hi = box ? [box[3], box[5], box[4]].map((v) => v / 100) : [Infinity, Infinity, Infinity];

const P: number[] = [], N: number[] = [], U: number[] = [], I: number[] = [];
const withUv = keepPrim.every((i) => prims[i]?.getAttribute('TEXCOORD_0'));
let upArea = 0, area = 0;
const upZ: number[] = [];
for (const pi of keepPrim) {
  const p = prims[pi];
  if (!p) { console.log(`erreur : primitive ${pi} absente (${prims.length} primitives)`); process.exit(2); }
  const pos = p.getAttribute('POSITION')!.getArray()!, nor = p.getAttribute('NORMAL')?.getArray();
  const uv = withUv ? p.getAttribute('TEXCOORD_0')!.getArray()! : null;
  const idx = p.getIndices()?.getArray() ?? Uint32Array.from({ length: pos.length / 3 }, (_, i) => i);
  const remap = new Map<number, number>();
  const vert = (v: number) => {
    let r = remap.get(v);
    if (r === undefined) {
      r = P.length / 3; remap.set(v, r);
      P.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
      if (nor) N.push(nor[v * 3], nor[v * 3 + 1], nor[v * 3 + 2]);
      if (uv) U.push(uv[v * 2], uv[v * 2 + 1]);
    }
    return r;
  };
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    const cx = [0, 1, 2].map((k) => (pos[a * 3 + k] + pos[b * 3 + k] + pos[c * 3 + k]) / 3);
    if (cx.some((v, k) => v < lo[k] || v > hi[k])) continue;
    I.push(vert(a), vert(b), vert(c));
    const e1 = [0, 1, 2].map((k) => pos[b * 3 + k] - pos[a * 3 + k]), e2 = [0, 1, 2].map((k) => pos[c * 3 + k] - pos[a * 3 + k]);
    const cr = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const len = Math.hypot(...cr), s = len / 2;
    area += s;
    if (len > 0 && cr[1] / len > 0.7) { upArea += s; upZ.push(cx[1] * 100); }
  }
}
if (!I.length) { console.log('erreur : aucun triangle dans la boîte'); process.exit(1); }

const doc = new Document();
const buf = doc.createBuffer();
const prim = doc.createPrimitive()
  .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(P)).setBuffer(buf))
  .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(I)).setBuffer(buf))
  .setMaterial(doc.createMaterial('support').setBaseColorFactor([0.6, 0.6, 0.6, 1]));
if (N.length === P.length) prim.setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(N)).setBuffer(buf));
if (U.length) prim.setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array(U)).setBuffer(buf));
const name = positionals[1].replace(/^.*[\\/]/, '').replace(/\.glb$/i, '');
doc.createScene().addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)));
await io.write(resolve(cwd, positionals[1]), doc);

const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], P[i + k]); mx[k] = Math.max(mx[k], P[i + k]); }
const ue = (v: number[]) => [v[0], v[2], v[1]].map((x) => (x * 100).toFixed(1)).join(', ');
upZ.sort((a, b) => a - b);
console.log(`${positionals[1]} : ${I.length / 3} triangles, ${P.length / 3} sommets, ${(area * 1e4).toFixed(0)} cm²`);
console.log(`  boîte Unreal (cm) : (${ue(mn)}) → (${ue(mx)})`);
console.log(`  tourné vers le haut : ${(upArea * 1e4).toFixed(0)} cm²` + (upZ.length ? `, Z de ${upZ[0].toFixed(1)} à ${upZ[upZ.length - 1].toFixed(1)} cm` : ''));

// Variantes d'un glb pour éprouver la liaison (lot 6.3b, tools/dist-check/run-pipeline.mjs). Écrit sans compression.
//   --strip-uv1     retire le second canal d'UV (TEXCOORD_1) de toutes les primitives
//   --decimate <mm> décimation par regroupement de sommets : un sommet par cellule de <mm> de côté (le premier
//                   rencontré, position inchangée), triangles dégénérés retirés, sommets inutilisés supprimés
// Usage : pnpm bake-cli:variant <entrée.glb> (--strip-uv1 | --decimate <mm>) <sortie.glb>
import { resolve } from 'node:path';
import type { Accessor, Primitive } from '@gltf-transform/core';
import { createIO } from './gltf.ts';

const args = process.argv.slice(2);
const usage = () => { console.log('usage : pnpm bake-cli:variant <entrée.glb> (--strip-uv1 | --decimate <mm>) <sortie.glb>'); process.exit(2); };
const inp = args[0];
const strip = args[1] === '--strip-uv1';
const mm = args[1] === '--decimate' ? Number(args[2]) : NaN;
const outp = strip ? args[2] : args[3];
if (!inp || !outp || (!strip && !(mm > 0))) usage();
const cwd = process.env.INIT_CWD ?? process.cwd();
const io = await createIO();
const doc = await io.read(resolve(cwd, inp));

/** Recopie des éléments `keep` d'un accesseur (même type de composante, même normalisation). */
function compact(a: Accessor, keep: Uint32Array): void {
  const n = a.getElementSize(), src = a.getArray()!;
  const out = new (src.constructor as new (len: number) => typeof src)(keep.length * n);
  for (let i = 0; i < keep.length; i++) for (let k = 0; k < n; k++) out[i * n + k] = src[keep[i] * n + k];
  a.setArray(out);
}

function decimate(p: Primitive, cell: number): { before: number; after: number; tris: number } {
  const pos = p.getAttribute('POSITION')!, idx = p.getIndices();
  const P = pos.getArray()!, count = pos.getCount();
  const I = idx ? Array.from(idx.getArray()!) : Array.from({ length: count }, (_, i) => i);
  // un représentant par cellule ; les sommets d'une même cellule pointent vers lui
  const rep = new Uint32Array(count), cells = new Map<string, number>();
  for (let v = 0; v < count; v++) {
    const key = `${Math.floor(P[v * 3] / cell)},${Math.floor(P[v * 3 + 1] / cell)},${Math.floor(P[v * 3 + 2] / cell)}`;
    const r = cells.get(key);
    if (r === undefined) { cells.set(key, v); rep[v] = v; } else rep[v] = r;
  }
  const tris: number[] = [];
  for (let t = 0; t + 2 < I.length; t += 3) {
    const a = rep[I[t]], b = rep[I[t + 1]], c = rep[I[t + 2]];
    if (a !== b && b !== c && a !== c) tris.push(a, b, c);
  }
  // sommets encore utilisés, dans l'ordre d'origine
  const used = new Int32Array(count).fill(-1), keep: number[] = [];
  for (const v of tris) if (used[v] < 0) { used[v] = keep.length; keep.push(v); }
  const keepArr = Uint32Array.from(keep);
  for (const sem of p.listSemantics()) compact(p.getAttribute(sem)!, keepArr);
  for (const t of p.listTargets()) for (const sem of t.listSemantics()) compact(t.getAttribute(sem)!, keepArr);
  const newIdx = Uint32Array.from(tris, (v) => used[v]);
  if (idx) idx.setArray(newIdx);
  else p.setIndices(doc.createAccessor().setType('SCALAR').setArray(newIdx).setBuffer(pos.getBuffer()));
  return { before: count, after: keep.length, tris: tris.length / 3 };
}

// accesseurs partagés entre primitives : traités une seule fois
const seen = new Set<Accessor>();
for (const m of doc.getRoot().listMeshes()) for (const p of m.listPrimitives()) {
  if (strip) {
    if (p.getAttribute('TEXCOORD_1')) { p.setAttribute('TEXCOORD_1', null); console.log(`${m.getName() || 'maillage'} : TEXCOORD_1 retiré`); }
    continue;
  }
  const pos = p.getAttribute('POSITION')!;
  if (seen.has(pos)) continue;
  seen.add(pos);
  const r = decimate(p, mm * 1e-3);
  console.log(`${m.getName() || 'maillage'} : ${r.before} → ${r.after} sommets, ${r.tris} triangles (cellule ${mm} mm)`);
}
for (const e of doc.getRoot().listExtensionsUsed()) if (e.extensionName === 'KHR_draco_mesh_compression') e.dispose();
await io.write(resolve(cwd, outp), doc);
console.log(`${outp} écrit`);

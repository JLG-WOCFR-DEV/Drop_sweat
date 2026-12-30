// Écrit la croûte de boue d'une chaussure dans un glb, à importer dans Unreal (lot 7.6f). Même calcul que addMudCrust.
// UV0 : pente du niveau ; UV1 : (niveau, axe de la tangente). Un maillage animé garde ses os : la croûte suit la pose du modèle.
// Usage : pnpm mud:crust <modèle.glb> <croûte.glb> [--material 4] [--ground 0] [--height 0.045] [--cell 0.002] [--seed 1]
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { makeMudCrust } from '../../packages/three/src/mudCrustGeometry.ts';

const [src, out] = process.argv.slice(2);
const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? undefined : Number(process.argv[i + 1]); };
if (!src || !out) throw new Error('usage : pnpm mud:crust <modèle.glb> <croûte.glb> [--material n]');

interface Accessor { bufferView: number; byteOffset?: number; componentType: number; count: number; type: string; normalized?: boolean }
interface Primitive { attributes: Record<string, number>; indices?: number; material?: number }
interface Gltf {
  accessors: Accessor[]; bufferViews: { byteOffset?: number; byteStride?: number }[]; nodes: Record<string, unknown>[];
  meshes: { primitives: Primitive[] }[]; skins?: { joints: number[]; inverseBindMatrices?: number; skeleton?: number }[]; scenes?: unknown[]; scene?: number;
}
const file = readFileSync(src), size = file.readUInt32LE(12);
const j = JSON.parse(file.toString('utf8', 20, 20 + size)) as Gltf, bin = 28 + size;
const view = new DataView(file.buffer, file.byteOffset + bin);
const WIDTH: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const TYPES: Record<number, [number, (o: number) => number]> = {
  5121: [1, (o) => view.getUint8(o)], 5123: [2, (o) => view.getUint16(o, true)], 5125: [4, (o) => view.getUint32(o, true)], 5126: [4, (o) => view.getFloat32(o, true)],
};
function read(i: number): Float32Array {
  const a = j.accessors[i], v = j.bufferViews[a.bufferView], n = WIDTH[a.type], [bytes, get] = TYPES[a.componentType];
  const start = (v.byteOffset ?? 0) + (a.byteOffset ?? 0), step = v.byteStride ?? n * bytes, k = a.normalized ? 1 / (2 ** (8 * bytes) - 1) : 1;
  const r = new Float32Array(a.count * n);
  for (let e = 0; e < a.count; e++) for (let c = 0; c < n; c++) r[e * n + c] = get(start + e * step + c * bytes) * k;
  return r;
}

const material = arg('material');
const prim = j.meshes[0].primitives.find((p) => material === undefined || p.material === material);
if (!prim) throw new Error(`${src} : aucun morceau avec le matériau ${material}`);
const skin = j.skins?.[0], has = skin && prim.attributes.JOINTS_0 !== undefined;
const t0 = performance.now();
const c = makeMudCrust({
  positions: read(prim.attributes.POSITION), indices: prim.indices === undefined ? null : read(prim.indices),
  joints: has ? read(prim.attributes.JOINTS_0) : null, weights: has ? read(prim.attributes.WEIGHTS_0) : null,
}, { ground: arg('ground'), height: arg('height'), cell: arg('cell'), seed: arg('seed') });

const chunks: Uint8Array[] = [], bufferViews: object[] = [], accessors: object[] = [];
let off = 0;
const add = (data: Float32Array | Uint32Array | Uint16Array, type: string, target?: number, extra: object = {}) => {
  bufferViews.push({ buffer: 0, byteOffset: off, byteLength: data.byteLength, ...(target ? { target } : {}) });
  accessors.push({ bufferView: bufferViews.length - 1, componentType: data instanceof Float32Array ? 5126 : data instanceof Uint32Array ? 5125 : 5123, count: data.length / WIDTH[type], type, ...extra });
  chunks.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), new Uint8Array(-data.byteLength & 3));
  off += data.byteLength + (-data.byteLength & 3);
  return accessors.length - 1;
};
const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
c.positions.forEach((x, i) => { min[i % 3] = Math.min(min[i % 3], x); max[i % 3] = Math.max(max[i % 3], x); });
const attributes: Record<string, number> = {
  POSITION: add(c.positions, 'VEC3', 34962, { min, max }), NORMAL: add(c.normals, 'VEC3', 34962), TANGENT: add(c.tangents, 'VEC4', 34962),
  TEXCOORD_0: add(c.slopes, 'VEC2', 34962), TEXCOORD_1: add(c.levels, 'VEC2', 34962),
};
if (c.joints && c.weights) Object.assign(attributes, { JOINTS_0: add(c.joints, 'VEC4', 34962), WEIGHTS_0: add(c.weights, 'VEC4', 34962) });
const name = basename(out, '.glb');
// même arbre d'os que le modèle : Unreal rattache la croûte à la pose par le nom des os
const nodes = skin && has ? j.nodes : [{ mesh: 0, name }];
const gltf = {
  asset: { version: '2.0', generator: 'Drop_sweat tools/mud/crust.ts' },
  scene: 0, scenes: skin && has ? j.scenes : [{ nodes: [0] }], nodes,
  meshes: [{ name, primitives: [{ attributes, indices: add(c.indices, 'SCALAR', 34963), material: 0 }] }],
  materials: [{ name: 'mudCrust', pbrMetallicRoughness: { baseColorFactor: [0.22, 0.17, 0.11, 1], metallicFactor: 0, roughnessFactor: 0.9 } }],
  ...(skin && has ? { skins: [{ ...skin, inverseBindMatrices: skin.inverseBindMatrices === undefined ? undefined : add(read(skin.inverseBindMatrices), 'MAT4') }] } : {}),
  accessors, bufferViews, buffers: [{ byteLength: 0 }],
};
gltf.buffers[0].byteLength = off;
const text = Buffer.from(JSON.stringify(gltf)), json = Buffer.concat([text, Buffer.alloc(-text.length & 3, 0x20)]);
const head = Buffer.alloc(20), mid = Buffer.alloc(8);
head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(28 + json.length + off, 8); head.writeUInt32LE(json.length, 12); head.writeUInt32LE(0x4e4f534a, 16);
mid.writeUInt32LE(off, 0); mid.writeUInt32LE(0x004e4942, 4);
writeFileSync(out, Buffer.concat([head, json, mid, ...chunks]));
console.log(`${out} : ${c.positions.length / 3} sommets, ${c.indices.length / 3} triangles${has ? ', os du modèle' : ''}, ${((performance.now() - t0) / 1000).toFixed(1)} s`);

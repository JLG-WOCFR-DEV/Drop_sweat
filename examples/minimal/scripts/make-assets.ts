// Ressources de l'exemple minimal (jalon 2.6) : public/ledge.glb et public/ledge-storm.dsweat.
// Le GLB et le bake partent du même maillage (scène « ledge » du Studio) : le lecteur s'y rattache sans écart.
// Usage : pnpm --filter example-minimal assets   (environ une minute)
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Color } from 'three/webgpu';
import { buildScene } from '../../../apps/studio/src/scenes.ts';
import { buildProxy, PRESETS } from '../../../packages/core/src/index.ts';
import { bakeLoop } from '../../../packages/bake/src/index.ts';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
mkdirSync(out, { recursive: true });

const scene = buildScene('ledge');
const g = scene.geometry;
const P = g.getAttribute('position').array as Float32Array;
const N = g.getAttribute('normal').array as Float32Array;
const UV = g.getAttribute('uv').array as Float32Array;

// ------------------------------------------------------------ soudure (position, normale, UV identiques au bit près)
const nIn = P.length / 3;
const key = new Map<string, number>();
const remap = new Uint32Array(nIn);
const pos: number[] = [], nor: number[] = [], uv: number[] = [];
const f32 = new Float32Array(8), u32 = new Uint32Array(f32.buffer);
for (let i = 0; i < nIn; i++) {
  f32.set([P[i * 3], P[i * 3 + 1], P[i * 3 + 2], N[i * 3], N[i * 3 + 1], N[i * 3 + 2], UV[i * 2], UV[i * 2 + 1]]);
  const k = Array.from(u32).join(',');
  let j = key.get(k);
  if (j === undefined) {
    j = pos.length / 3; key.set(k, j);
    pos.push(f32[0], f32[1], f32[2]); nor.push(f32[3], f32[4], f32[5]); uv.push(f32[6], f32[7]);
  }
  remap[i] = j;
}
const positions = new Float32Array(pos), normals = new Float32Array(nor), uvs = new Float32Array(uv);
const indices = remap; // non indexé en entrée : le triangle t est (3t, 3t + 1, 3t + 2)
console.log(`maillage : ${nIn / 3} triangles, ${positions.length / 3} sommets après soudure`);

// ------------------------------------------------------------------------------------------- GLB (glTF 2.0 binaire)
function writeGlb(): Uint8Array {
  const views: { data: Uint8Array; target: number }[] = [
    { data: new Uint8Array(positions.buffer), target: 34962 },
    { data: new Uint8Array(normals.buffer), target: 34962 },
    { data: new Uint8Array(uvs.buffer), target: 34962 },
    { data: new Uint8Array(indices.buffer), target: 34963 },
  ];
  let off = 0;
  const bufferViews = views.map((v) => { const bv = { buffer: 0, byteOffset: off, byteLength: v.data.byteLength, target: v.target }; off += (v.data.byteLength + 3) & ~3; return bv; });
  const bin = new Uint8Array(off);
  views.forEach((v, i) => bin.set(v.data, bufferViews[i].byteOffset));
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) { min[i % 3] = Math.min(min[i % 3], positions[i]); max[i % 3] = Math.max(max[i % 3], positions[i]); }
  const nv = positions.length / 3;
  const stone = new Color(0x5f5d58); // espace de travail linéaire de three = facteurs linéaires de glTF
  const json = {
    asset: { version: '2.0', generator: 'drop-sweat examples/minimal' },
    scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: 'ledge', mesh: 0 }],
    meshes: [{ name: 'ledge', primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    materials: [{ name: 'stone', pbrMetallicRoughness: { baseColorFactor: [stone.r, stone.g, stone.b, 1], metallicFactor: 0, roughnessFactor: 0.85 } }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: nv, type: 'VEC3', min, max },
      { bufferView: 1, componentType: 5126, count: nv, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: nv, type: 'VEC2' },
      { bufferView: 3, componentType: 5125, count: indices.length, type: 'SCALAR' },
    ],
    bufferViews, buffers: [{ byteLength: bin.byteLength }],
  };
  let js = new TextEncoder().encode(JSON.stringify(json));
  const pad = (4 - (js.length % 4)) % 4;
  if (pad) { const t = new Uint8Array(js.length + pad).fill(0x20); t.set(js); js = t; }
  const total = 12 + 8 + js.length + 8 + bin.length;
  const glb = new Uint8Array(total), dv = new DataView(glb.buffer);
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
  dv.setUint32(12, js.length, true); dv.setUint32(16, 0x4e4f534a, true); glb.set(js, 20);
  const o = 20 + js.length;
  dv.setUint32(o, bin.length, true); dv.setUint32(o + 4, 0x004e4942, true); glb.set(bin, o + 8);
  return glb;
}
const glb = writeGlb();
writeFileSync(join(out, 'ledge.glb'), glb);
console.log(`ledge.glb : ${(glb.length / 1024).toFixed(0)} Ko`);

// ------------------------------------------------------------------------------------------------------- bake
const px = buildProxy({ positions, indices, uvs });
const params = { ...PRESETS.storm, seed: 1, gravity: [0, -9.81, 0] as [number, number, number] };
const { bytes, report } = bakeLoop(px, params, { wetRes: 1024, metersPerUV: scene.metersPerUV, onProgress: (m) => console.log(m) });
writeFileSync(join(out, 'ledge-storm.dsweat'), bytes);
console.log(`ledge-storm.dsweat : ${(bytes.length / 1024).toFixed(0)} Ko, boucle ${report.kind}, ${(report.loopTicks / 120).toFixed(1)} s`);

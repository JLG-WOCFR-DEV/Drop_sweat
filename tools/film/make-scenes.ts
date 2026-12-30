// Paires de démonstration supplémentaires pour les films de recette (lot 6.7d) :
//   - can.glb + can-condensation.dsweat : canette fermée avec buée balayée (preset condensation)
//   - glass.glb + glass-rain.dsweat     : vitre verticale sous pluie oblique (preset lightRain)
//   - wall.glb + wall-rain.dsweat       : mur de 4 × 2,5 m et un mètre de sol à son pied, en y = 0 (boue, lot 7.6b)
//   - shoe.glb + shoe-rain.dsweat       : chaussure montante sous la pluie (boue, lot 7.6b), et shoe-crust.glb, sa croûte de boue (7.6f)
// Sorties déterministes dans tools/film/out/assets/. Usage : pnpm film:assets [can,glass,wall,shoe]
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildProxy, boxAtlas, PRESETS } from '../../packages/core/src/index.ts';
import { bakeLoop } from '../../packages/bake/src/index.ts';
import { makeShoe } from './shoe.ts';

const only = process.argv[2]?.split(',');
const wanted = (name: string) => !only || only.includes(name);

const out = join(dirname(fileURLToPath(import.meta.url)), 'out', 'assets');
mkdirSync(out, { recursive: true });

interface MeshData {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  metersPerUV: number;
}

/** Soude les coins identiques au bit près (position, normale, UV) pour produire un GLB indexé compact. */
function weldForGlb(posIn: Float32Array, norIn: Float32Array, uvIn: Float32Array, metersPerUV: number): MeshData {
  const nIn = posIn.length / 3;
  const key = new Map<string, number>();
  const remap = new Uint32Array(nIn);
  const pos: number[] = [], nor: number[] = [], uv: number[] = [];
  const f32 = new Float32Array(8), u32 = new Uint32Array(f32.buffer);
  for (let i = 0; i < nIn; i++) {
    f32.set([
      posIn[i * 3], posIn[i * 3 + 1], posIn[i * 3 + 2],
      norIn[i * 3], norIn[i * 3 + 1], norIn[i * 3 + 2],
      uvIn[i * 2], uvIn[i * 2 + 1],
    ]);
    const k = Array.from(u32).join(',');
    let j = key.get(k);
    if (j === undefined) {
      j = pos.length / 3;
      key.set(k, j);
      pos.push(f32[0], f32[1], f32[2]);
      nor.push(f32[3], f32[4], f32[5]);
      uv.push(f32[6], f32[7]);
    }
    remap[i] = j;
  }
  return {
    positions: new Float32Array(pos),
    normals: new Float32Array(nor),
    uvs: new Float32Array(uv),
    indices: remap,
    metersPerUV,
  };
}

function writeGlb(name: string, m: MeshData, mat: { baseColorFactor: number[]; metallicFactor: number; roughnessFactor: number }): Uint8Array {
  const views = [
    { data: new Uint8Array(m.positions.buffer), target: 34962 },
    { data: new Uint8Array(m.normals.buffer), target: 34962 },
    { data: new Uint8Array(m.uvs.buffer), target: 34962 },
    { data: new Uint8Array(m.indices.buffer), target: 34963 },
  ];
  let off = 0;
  const bufferViews = views.map((v) => {
    const bv = { buffer: 0, byteOffset: off, byteLength: v.data.byteLength, target: v.target };
    off += (v.data.byteLength + 3) & ~3;
    return bv;
  });
  const bin = new Uint8Array(off);
  views.forEach((v, i) => bin.set(v.data, bufferViews[i].byteOffset));
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.positions.length; i++) {
    min[i % 3] = Math.min(min[i % 3], m.positions[i]);
    max[i % 3] = Math.max(max[i % 3], m.positions[i]);
  }
  const nv = m.positions.length / 3;
  const json = {
    asset: { version: '2.0', generator: 'drop-sweat tools/film/make-scenes' },
    scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name, mesh: 0 }],
    meshes: [{ name, primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    materials: [{ name, pbrMetallicRoughness: mat }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: nv, type: 'VEC3', min, max },
      { bufferView: 1, componentType: 5126, count: nv, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: nv, type: 'VEC2' },
      { bufferView: 3, componentType: 5125, count: m.indices.length, type: 'SCALAR' },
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

/** Cylindre fermé (rayon r, hauteur h, segR × segH) non indexé : mêmes dimensions que la scène `can` du Studio. */
function makeCylinder(r: number, h: number, segR: number, segH: number): { pos: Float32Array; nor: Float32Array } {
  const pos: number[] = [], nor: number[] = [];
  const push = (p: number[], n: number[]) => { pos.push(p[0], p[1], p[2]); nor.push(n[0], n[1], n[2]); };
  const half = h / 2;
  // flanc
  for (let y = 0; y < segH; y++) {
    const y0 = -half + (y / segH) * h, y1 = -half + ((y + 1) / segH) * h;
    for (let x = 0; x < segR; x++) {
      const a0 = (x / segR) * Math.PI * 2, a1 = ((x + 1) / segR) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
      const n0 = [s0, 0, c0], n1 = [s1, 0, c1];
      const p00 = [r * s0, y0, r * c0], p10 = [r * s1, y0, r * c1], p11 = [r * s1, y1, r * c1], p01 = [r * s0, y1, r * c0];
      push(p00, n0); push(p10, n1); push(p11, n1);
      push(p00, n0); push(p11, n1); push(p01, n0);
    }
  }
  // couvercles haut (+Y) et bas (−Y)
  for (const top of [true, false]) {
    const yc = top ? half : -half, n = [0, top ? 1 : -1, 0], pc = [0, yc, 0];
    for (let x = 0; x < segR; x++) {
      const a0 = (x / segR) * Math.PI * 2, a1 = ((x + 1) / segR) * Math.PI * 2;
      const p0 = [r * Math.sin(a0), yc, r * Math.cos(a0)], p1 = [r * Math.sin(a1), yc, r * Math.cos(a1)];
      if (top) { push(pc, n); push(p0, n); push(p1, n); }
      else { push(pc, n); push(p1, n); push(p0, n); }
    }
  }
  return { pos: new Float32Array(pos), nor: new Float32Array(nor) };
}

/** Plan vertical (w × h face +Z) non indexé avec UV uniformes dans [0, 1]. */
function makePlane(w: number, h: number, segX: number, segY: number): { pos: Float32Array; nor: Float32Array; uv: Float32Array } {
  const pos: number[] = [], nor: number[] = [], uv: number[] = [];
  const push = (x: number, y: number, u: number, v: number) => {
    pos.push(x, y, 0); nor.push(0, 0, 1); uv.push(u, v);
  };
  for (let iy = 0; iy < segY; iy++) {
    const v0 = iy / segY, v1 = (iy + 1) / segY;
    const y0 = (v0 - 0.5) * h, y1 = (v1 - 0.5) * h;
    for (let ix = 0; ix < segX; ix++) {
      const u0 = ix / segX, u1 = (ix + 1) / segX;
      const x0 = (u0 - 0.5) * w, x1 = (u1 - 0.5) * w;
      push(x0, y0, u0, v0); push(x1, y0, u1, v0); push(x1, y1, u1, v1);
      push(x0, y0, u0, v0); push(x1, y1, u1, v1); push(x0, y1, u0, v1);
    }
  }
  return { pos: new Float32Array(pos), nor: new Float32Array(nor), uv: new Float32Array(uv) };
}

// 1. Canette (cylindre fermé, atlas de boîte sans étirement, preset condensation)
if (wanted('can')) {
  const { pos, nor } = makeCylinder(0.033, 0.12, 72, 36);
  const atlas = boxAtlas(pos, 1024);
  const m = weldForGlb(pos, nor, atlas.uvs, atlas.metersPerUV);
  const glb = writeGlb('can', m, { baseColorFactor: [0.55, 0.08, 0.08, 1], metallicFactor: 0.7, roughnessFactor: 0.35 });
  writeFileSync(join(out, 'can.glb'), glb);
  const px = buildProxy({ positions: m.positions, indices: m.indices, uvs: m.uvs });
  const params = { ...PRESETS.condensation, seed: 1, gravity: [0, -9.81, 0] as [number, number, number] };
  const { bytes, report } = bakeLoop(px, params, { wetRes: 1024, metersPerUV: m.metersPerUV });
  writeFileSync(join(out, 'can-condensation.dsweat'), bytes);
  console.log(`canette : ${(glb.length / 1024).toFixed(0)} Ko glb, ${(bytes.length / 1024).toFixed(0)} Ko dsweat, boucle ${report.kind}, ${report.tracks} pistes, ${m.metersPerUV.toFixed(3)} m/UV`);
}

// 2. Vitre verticale (0,30 × 0,30 m face +Z, preset glassRain à méandres lents, lot 7.1c)
if (wanted('glass')) {
  const { pos, nor, uv } = makePlane(0.3, 0.3, 30, 30);
  const m = weldForGlb(pos, nor, uv, 0.3);
  const glb = writeGlb('glass', m, { baseColorFactor: [0.9, 0.94, 0.98, 1], metallicFactor: 0, roughnessFactor: 0.03 });
  writeFileSync(join(out, 'glass.glb'), glb);
  const px = buildProxy({ positions: m.positions, indices: m.indices, uvs: m.uvs });
  const params = {
    ...PRESETS.glassRain,
    seed: 1,
    gravity: [0, -9.81, 0] as [number, number, number],
  };
  const { bytes, report } = bakeLoop(px, params, { wetRes: 1024, metersPerUV: m.metersPerUV });
  writeFileSync(join(out, 'glass-rain.dsweat'), bytes);
  console.log(`vitre : ${(glb.length / 1024).toFixed(0)} Ko glb, ${(bytes.length / 1024).toFixed(0)} Ko dsweat, boucle ${report.kind}, ${report.tracks} pistes, ${m.metersPerUV.toFixed(3)} m/UV`);
}

// 3. Mur et chaussure (lot 7.6b) : supports de la boue, sous une pluie fine
for (const [name, label] of [['wall', 'mur'], ['shoe', 'chaussure']] as const) {
  if (!wanted(name)) continue;
  let m: MeshData;
  if (name === 'wall') {
    // le sol donne du volume : sur un support plat, le repère de la liaison Unreal a deux solutions
    const w = makePlane(4, 2.5, 80, 50), f = makePlane(4, 1, 80, 20), n = w.pos.length / 3;
    const pos = new Float32Array([...w.pos, ...f.pos]), nor = new Float32Array([...w.nor, ...f.nor]), uv = new Float32Array([...w.uv, ...f.uv]);
    for (let i = 0; i < pos.length / 3; i++) {
      const y = pos[i * 3 + 1];
      if (i < n) { pos[i * 3 + 1] = y + 1.25; uv[i * 2 + 1] *= 0.625; }
      else { pos.set([0, 0.5 - y], i * 3 + 1); nor.set([0, 1, 0], i * 3); uv[i * 2 + 1] = 0.7 + 0.25 * uv[i * 2 + 1]; }
    }
    m = weldForGlb(pos, nor, uv, 4);
  } else {
    const { pos, nor } = makeShoe();
    const atlas = boxAtlas(pos, 1024);
    m = weldForGlb(pos, nor, atlas.uvs, atlas.metersPerUV);
  }
  const glb = writeGlb(name, m, { baseColorFactor: [0.11, 0.12, 0.13, 1], metallicFactor: 0, roughnessFactor: 0.8 });
  writeFileSync(join(out, `${name}.glb`), glb);
  if (name === 'shoe') execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', join(out, '../../../mud/crust.ts'), join(out, 'shoe.glb'), join(out, 'shoe-crust.glb')], { stdio: 'inherit' });
  const px = buildProxy({ positions: m.positions, indices: m.indices, uvs: m.uvs });
  const params = { ...PRESETS.lightRain, rainRate: name === 'wall' ? 0.05 : 14, seed: 1, gravity: [0, -9.81, 0] as [number, number, number] };
  const { bytes, report } = bakeLoop(px, params, { wetRes: 1024, metersPerUV: m.metersPerUV });
  writeFileSync(join(out, `${name}-rain.dsweat`), bytes);
  console.log(`${label} : ${m.indices.length / 3} triangles, ${(glb.length / 1024).toFixed(0)} Ko glb, ${(bytes.length / 1024).toFixed(0)} Ko dsweat, boucle ${report.kind}, ${report.tracks} pistes, ${m.metersPerUV.toFixed(3)} m/UV`);
}

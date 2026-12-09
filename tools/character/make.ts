// Personnage squelettique de démonstration (jalon 3.6) : tronc en gélule (rayon 12 cm, hauteur 74 cm), trois os
// (racine, dos, poitrine) et un balancement de 2 s. Écrit tools/character/out/character.glb (maillage skinné et
// animation) et character-sweat.dsweat (preset sweat baké sur la pose de repos), à partir des mêmes sommets.
// Usage : pnpm character [--mask]   (quelques minutes)
// --mask : bake seulement la variante masquée character-sweat-mask.dsweat (étape 4.1) : seul le haut du tronc
// transpire (masque peint par sommet, rampe de 4 cm autour de y = 0,42 m), bloc MASK écrit.
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildProxy, PRESETS } from '../../packages/core/src/index.ts';
import { bakeLoop } from '../../packages/bake/src/index.ts';

const out = join(dirname(fileURLToPath(import.meta.url)), 'out');
mkdirSync(out, { recursive: true });

// ------------------------------------------------------------------------------------------------ géométrie
const R = 0.12, Y0 = 0.12, Y1 = 0.62; // gélule : cylindre de Y0 à Y1, hémisphères aux extrémités
const SECTORS = 48, CAP_RINGS = 12, BODY_RINGS = 30;
// abscisse curviligne le long d'un méridien, du pôle bas au pôle haut
const ARC = Math.PI * R + (Y1 - Y0);
// UV isotropes : u = angle (circonférence 2πR), v = abscisse ; le tout ramené sous 1
const UV_SCALE = 1 / (Math.max(2 * Math.PI * R, ARC) * 1.05);
const metersPerUV = 1 / UV_SCALE;

/** Profil (rayon, hauteur, normale radiale, normale verticale) au paramètre s ∈ [0, ARC]. */
function profile(s: number): [number, number, number, number] {
  const sCap = (Math.PI / 2) * R;
  if (s <= sCap) { const a = -Math.PI / 2 + s / R; return [R * Math.cos(a), Y0 + R * Math.sin(a), Math.cos(a), Math.sin(a)]; }
  if (s >= ARC - sCap) { const a = (s - (ARC - sCap)) / R; return [R * Math.cos(a), Y1 + R * Math.sin(a), Math.cos(a), Math.sin(a)]; }
  return [R, Y0 + (s - sCap), 1, 0];
}
const rings: number[] = [];
for (let i = 0; i <= CAP_RINGS; i++) rings.push(((Math.PI / 2) * R * i) / CAP_RINGS);
for (let i = 1; i < BODY_RINGS; i++) rings.push((Math.PI / 2) * R + ((Y1 - Y0) * i) / BODY_RINGS);
for (let i = 0; i <= CAP_RINGS; i++) rings.push(ARC - (Math.PI / 2) * R + ((Math.PI / 2) * R * i) / CAP_RINGS);

const pos: number[] = [], nor: number[] = [], uv: number[] = [], idx: number[] = [];
const ringStart: number[] = [];
for (let r = 0; r < rings.length; r++) {
  const [rad, y, nr, ny] = profile(rings[r]);
  ringStart.push(pos.length / 3);
  // couture : colonne dupliquée en u = 1 ; pôles : un sommet par secteur (UV au milieu du secteur)
  const pole = r === 0 || r === rings.length - 1;
  const cols = pole ? SECTORS : SECTORS + 1;
  for (let c = 0; c < cols; c++) {
    const u = pole ? (c + 0.5) / SECTORS : c / SECTORS;
    const a = u * 2 * Math.PI;
    const x = pole ? 0 : rad * Math.sin(a), z = pole ? 0 : rad * Math.cos(a);
    pos.push(x, y, z);
    const nx = nr * Math.sin(a), nz = nr * Math.cos(a), l = Math.hypot(nx, ny, nz) || 1;
    nor.push(pole ? 0 : nx / l, pole ? Math.sign(ny) : ny / l, pole ? 0 : nz / l);
    uv.push(u * 2 * Math.PI * R * UV_SCALE, rings[r] * UV_SCALE);
  }
}
for (let r = 0; r + 1 < rings.length; r++) {
  const a0 = ringStart[r], b0 = ringStart[r + 1];
  for (let c = 0; c < SECTORS; c++) {
    if (r === 0) { idx.push(a0 + c, b0 + c + 1, b0 + c); continue; } // pôle bas
    if (r + 1 === rings.length - 1) { idx.push(a0 + c, a0 + c + 1, b0 + c); continue; } // pôle haut
    // ordre direct vu de l'extérieur (normales sortantes, convention glTF)
    idx.push(a0 + c, a0 + c + 1, b0 + c + 1, a0 + c, b0 + c + 1, b0 + c);
  }
}
const positions = new Float32Array(pos), normals = new Float32Array(nor), uvs = new Float32Array(uv), indices = new Uint32Array(idx);
const nv = positions.length / 3;

// ------------------------------------------------------------------------------- os, poids et animation
const JOINT_Y = [0, 0.25, 0.5]; // racine, dos, poitrine (positions de repos en y)
const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const joints = new Uint8Array(nv * 4), weights = new Float32Array(nv * 4);
for (let v = 0; v < nv; v++) {
  const y = positions[v * 3 + 1];
  const w2 = smooth(0.42, 0.58, y), w1 = smooth(0.17, 0.33, y) - w2, w0 = 1 - w1 - w2;
  joints.set([0, 1, 2, 0], v * 4);
  weights.set([w0, w1, w2, 0], v * 4);
}
// balancement de 2 s : le dos et la poitrine fléchissent sur le côté (axe z) et vers l'avant (axe x), déphasés
const PERIOD = 2, KEYS = 33;
const times = new Float32Array(KEYS);
const rotSpine = new Float32Array(KEYS * 4), rotChest = new Float32Array(KEYS * 4);
function quat(ax: number, az: number, o: Float32Array, k: number) {
  // rotation x puis z (q = qz · qx)
  const cx = Math.cos(ax / 2), sx = Math.sin(ax / 2), cz = Math.cos(az / 2), sz = Math.sin(az / 2);
  o.set([cz * sx, sz * sx, sz * cx, cz * cx], k * 4);
}
for (let k = 0; k < KEYS; k++) {
  const t = (k / (KEYS - 1)) * PERIOD, ph = (2 * Math.PI * t) / PERIOD;
  times[k] = t;
  quat(0.12 * Math.sin(ph + 0.6), 0.30 * Math.sin(ph), rotSpine, k);
  quat(0.15 * Math.sin(ph + 1.4), 0.35 * Math.sin(ph - 0.7), rotChest, k);
}
// matrices inverses de liaison (colonnes) : translation −position de repos du joint (pas de rotation au repos)
const ibm = new Float32Array(3 * 16);
for (let j = 0; j < 3; j++) ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -JOINT_Y[j], 0, 1], j * 16);

// ------------------------------------------------------------------------------------------------------- GLB
function writeGlb(): Uint8Array {
  const views: { data: Uint8Array; target?: number }[] = [
    { data: new Uint8Array(positions.buffer), target: 34962 },
    { data: new Uint8Array(normals.buffer), target: 34962 },
    { data: new Uint8Array(uvs.buffer), target: 34962 },
    { data: joints, target: 34962 },
    { data: new Uint8Array(weights.buffer), target: 34962 },
    { data: new Uint8Array(indices.buffer), target: 34963 },
    { data: new Uint8Array(ibm.buffer) },
    { data: new Uint8Array(times.buffer) },
    { data: new Uint8Array(rotSpine.buffer) },
    { data: new Uint8Array(rotChest.buffer) },
  ];
  let off = 0;
  const bufferViews = views.map((v) => {
    const bv: Record<string, number> = { buffer: 0, byteOffset: off, byteLength: v.data.byteLength };
    if (v.target) bv.target = v.target;
    off += (v.data.byteLength + 3) & ~3;
    return bv;
  });
  const bin = new Uint8Array(off);
  views.forEach((v, i) => bin.set(v.data, bufferViews[i].byteOffset));
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) { min[i % 3] = Math.min(min[i % 3], positions[i]); max[i % 3] = Math.max(max[i % 3], positions[i]); }
  // teinte « skin » du Studio (0xc08a6c), convertie en facteurs linéaires comme Color.set de three
  const lin = (c: number) => { const x = c / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
  const skin = { r: lin(0xc0), g: lin(0x8a), b: lin(0x6c) };
  const json = {
    asset: { version: '2.0', generator: 'drop-sweat tools/character' },
    scene: 0, scenes: [{ nodes: [0, 1] }],
    nodes: [
      { name: 'character', mesh: 0, skin: 0 },
      { name: 'root', children: [2] },
      { name: 'spine', translation: [0, JOINT_Y[1], 0], children: [3] },
      { name: 'chest', translation: [0, JOINT_Y[2] - JOINT_Y[1], 0] },
    ],
    skins: [{ name: 'character', joints: [1, 2, 3], inverseBindMatrices: 6, skeleton: 1 }],
    meshes: [{ name: 'character', primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2, JOINTS_0: 3, WEIGHTS_0: 4 }, indices: 5, material: 0 }] }],
    materials: [{ name: 'skin', pbrMetallicRoughness: { baseColorFactor: [skin.r, skin.g, skin.b, 1], metallicFactor: 0, roughnessFactor: 0.5 } }],
    animations: [{
      name: 'sway',
      samplers: [{ input: 7, output: 8, interpolation: 'LINEAR' }, { input: 7, output: 9, interpolation: 'LINEAR' }],
      channels: [{ sampler: 0, target: { node: 2, path: 'rotation' } }, { sampler: 1, target: { node: 3, path: 'rotation' } }],
    }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: nv, type: 'VEC3', min, max },
      { bufferView: 1, componentType: 5126, count: nv, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: nv, type: 'VEC2' },
      { bufferView: 3, componentType: 5121, count: nv, type: 'VEC4' },
      { bufferView: 4, componentType: 5126, count: nv, type: 'VEC4' },
      { bufferView: 5, componentType: 5125, count: indices.length, type: 'SCALAR' },
      { bufferView: 6, componentType: 5126, count: 3, type: 'MAT4' },
      { bufferView: 7, componentType: 5126, count: KEYS, type: 'SCALAR', min: [0], max: [PERIOD] },
      { bufferView: 8, componentType: 5126, count: KEYS, type: 'VEC4' },
      { bufferView: 9, componentType: 5126, count: KEYS, type: 'VEC4' },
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
writeFileSync(join(out, 'character.glb'), glb);
console.log(`character.glb : ${nv} sommets, ${indices.length / 3} triangles, ${(glb.length / 1024).toFixed(0)} Ko`);

// ------------------------------------------------------------------------------------------------------- bake
const masked = process.argv.includes('--mask');
const mask = new Float32Array(positions.length / 3);
for (let v = 0; v < mask.length; v++) mask[v] = Math.min(1, Math.max(0, 0.5 + (positions[v * 3 + 1] - 0.42) / 0.04));
const px = buildProxy({ positions, indices, uvs, ...(masked ? { mask } : {}) });
// budget de démonstration : le preset sature la capacité de la simulation (8 192 gouttes simultanées, fichier de
// 39 Mo) ; ici 3 000 gouttes au plus et 4 000 sites/m² (15 000 dans le preset)
const params = { ...PRESETS.sweat, siteDensity: 4000, maxDrops: 3000, seed: 1, gravity: [0, -9.81, 0] as [number, number, number] };
const { bytes, report } = bakeLoop(px, params, { wetRes: 512, metersPerUV, onProgress: (m) => console.log(m) });
const name = masked ? 'character-sweat-mask.dsweat' : 'character-sweat.dsweat';
writeFileSync(join(out, name), bytes);
console.log(`${name} : ${(bytes.length / 1024).toFixed(0)} Ko, boucle ${report.kind}, ${(report.loopTicks / 120).toFixed(1)} s`);

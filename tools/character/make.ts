// Personnage squelettique de démonstration (jalon 3.6) : tronc en gélule (rayon 12 cm, hauteur 74 cm), trois os
// (racine, dos, poitrine) et un balancement de 2 s. Écrit tools/character/out/character.glb (maillage skinné et
// animation) et character-sweat.dsweat (preset sweat baké sur la pose de repos), à partir des mêmes sommets.
// Usage : pnpm character [--mask | --anim | --align | --uv]   (quelques minutes)
// --mask : bake seulement la variante masquée character-sweat-mask.dsweat (étape 4.1) : seul le haut du tronc
// transpire (masque peint par sommet, rampe de 4 cm autour de y = 0,42 m), bloc MASK écrit.
// --anim : bake seulement la variante animée character-sweat-anim.dsweat (étape 4.2) : le balancement est joué
// pendant la simulation (SkinPose), puis mesure l'alignement des gouttes sur la gravité (comme --align).
// --align : mesure seule, sur les fichiers existants : angle entre la direction des gouttes qui glissent et la
// gravité projetée sur la surface, le personnage joué en balancement, pour le bake au repos et le bake animé.
// --uv : variante aux UV de texture repliées par symétrie (étape 4.3) : character-uv.glb, où la moitié x < 0 du
// tronc reprend les UV de la moitié x > 0 (cas courant d'un personnage de jeu), le contrôle des UV les refuse, un
// atlas dédié est écrit dans TEXCOORD_1 (sommets dédoublés aux coutures) et character-sweat-uv.dsweat est baké
// dessus (META.uvChannel = 1). Vérifie que la simulation est identique au bake au repos (pistes, clés, arcs).
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildProxy, atlasChannel, PRESETS, TICK_RATE } from '../../packages/core/src/index.ts';
import { bakeLoop, SkinPose, poseTimeAt, auditUVs, type SkinPoseData } from '../../packages/bake/src/index.ts';
import { decodeDsweat, parseMeta, TrackEvaluator, ProxySampler, createInstanceBuffers } from '../../packages/format/src/index.ts';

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

// matrices d'os du clip en repère objet (étape 4.2) : monde(os) · inverse de liaison, rotations interpolées comme
// l'échantillonneur LINEAR de glTF (slerp entre clés), à 120 Hz ; nœud du maillage à l'identité (bindMatrix = I)
function slerpKey(q: Float32Array, t: number, out: number[]) {
  const x = (t / PERIOD) * (KEYS - 1), k0 = Math.min(KEYS - 2, Math.floor(x)), f = x - k0;
  const a = Array.from(q.subarray(k0 * 4, k0 * 4 + 4)), b = Array.from(q.subarray(k0 * 4 + 4, k0 * 4 + 8));
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  if (d < 0) { d = -d; for (let i = 0; i < 4; i++) b[i] = -b[i]; }
  let wa = 1 - f, wb = f;
  if (d < 0.9995) { const th = Math.acos(d), sn = Math.sin(th); wa = Math.sin((1 - f) * th) / sn; wb = Math.sin(f * th) / sn; }
  for (let i = 0; i < 4; i++) out[i] = wa * a[i] + wb * b[i];
  const l = Math.hypot(out[0], out[1], out[2], out[3]); for (let i = 0; i < 4; i++) out[i] /= l;
}
/** matrice (colonnes) rotation q puis translation t */
function trs(q: number[], t: number[]): number[] {
  const [x, y, z, w] = q;
  return [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0,
    2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0,
    2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0, t[0], t[1], t[2], 1];
}
function mul(a: number[], b: number[]): number[] {
  const o = Array.from({ length: 16 }, () => 0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}
function swayPose(): SkinPoseData {
  const RATE = 120, S = PERIOD * RATE + 1, mats = new Float32Array(S * 3 * 16);
  const qs = [0, 0, 0, 1], qc = [0, 0, 0, 1];
  for (let k = 0; k < S; k++) {
    const t = Math.min(k / RATE, PERIOD);
    slerpKey(rotSpine, t, qs); slerpKey(rotChest, t, qc);
    const W = [trs([0, 0, 0, 1], [0, 0, 0])];
    W.push(mul(W[0], trs(qs, [0, JOINT_Y[1], 0])));
    W.push(mul(W[1], trs(qc, [0, JOINT_Y[2] - JOINT_Y[1], 0])));
    for (let j = 0; j < 3; j++) mats.set(mul(W[j], Array.from(ibm.subarray(j * 16, j * 16 + 16))), (k * 3 + j) * 16);
  }
  return { name: 'sway', duration: PERIOD, sampleRate: RATE, boneCount: 3, matrices: mats, joints, weights };
}

// ------------------------------------------------------------------------------------------------------- GLB
interface MeshData { positions: Float32Array; normals: Float32Array; uvs: Float32Array; uv1?: Float32Array; joints: Uint8Array; weights: Float32Array; indices: Uint32Array }
function writeGlb(m: MeshData): Uint8Array {
  const { positions, normals, uvs, joints, weights, indices } = m;
  const nv = positions.length / 3;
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
    ...(m.uv1 ? [{ data: new Uint8Array(m.uv1.buffer), target: 34962 }] : []),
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
    meshes: [{ name: 'character', primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2, ...(m.uv1 ? { TEXCOORD_1: 10 } : {}), JOINTS_0: 3, WEIGHTS_0: 4 }, indices: 5, material: 0 }] }],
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
      ...(m.uv1 ? [{ bufferView: 10, componentType: 5126, count: nv, type: 'VEC2' }] : []),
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
const glb = writeGlb({ positions, normals, uvs, joints, weights, indices });
writeFileSync(join(out, 'character.glb'), glb);
console.log(`character.glb : ${nv} sommets, ${indices.length / 3} triangles, ${(glb.length / 1024).toFixed(0)} Ko`);

// --------------------------------------------------------------------------- UV repliées et atlas dédié (4.3)
const uvVariant = process.argv.includes('--uv');
let uvMesh: { positions: Float32Array; indices: Uint32Array; uv1: Float32Array; metersPerUV: number } | null = null;
{
  // u = angle × R : la moitié x < 0 (angle ∈ [π, 2π]) reprend en miroir les UV de la moitié x > 0
  const uMid = Math.PI * R * UV_SCALE;
  const folded = uvs.map((x, i) => (i % 2 === 0 ? uMid - Math.abs(x - uMid) : x));
  const at = atlasChannel(positions, indices, 1024);
  const pick = <T extends Float32Array | Uint8Array>(a: T, n: number): T => {
    const o = new (a.constructor as new (k: number) => T)(at.remap.length * n);
    for (let v = 0; v < at.remap.length; v++) for (let k = 0; k < n; k++) o[v * n + k] = a[at.remap[v] * n + k];
    return o;
  };
  const m: MeshData = {
    positions: pick(positions, 3), normals: pick(normals, 3), uvs: pick(folded, 2), uv1: at.uvs,
    joints: pick(joints, 4), weights: pick(weights, 4), indices: at.indices,
  };
  const g = writeGlb(m);
  writeFileSync(join(out, 'character-uv.glb'), g);
  uvMesh = { positions: m.positions, indices: m.indices, uv1: at.uvs, metersPerUV: at.metersPerUV };
  if (uvVariant) {
    const show = (name: string, a: ReturnType<typeof auditUVs>) => console.log(`  ${name} : ${a.ok ? 'utilisables' : `refusées (${a.reasons.join(', ')})`}, chevauchement ${(a.overlap * 100).toFixed(2)} %, couverture ${(a.coverage * 100).toFixed(1)} %, coutures ${(a.seams * 100).toFixed(2)} %`);
    console.log(`character-uv.glb : ${at.remap.length} sommets (${nv} avant dédoublement), ${at.charts} cartes, ${(g.length / 1024).toFixed(0)} Ko`);
    show('UV0 repliées', auditUVs(buildProxy({ positions, indices, uvs: folded })));
    show('UV1 (atlas)', auditUVs(buildProxy({ positions: m.positions, indices: m.indices, uvs: at.uvs })));
  }
}

// ------------------------------------------------------------------------------------------------------- bake
const masked = process.argv.includes('--mask');
const animated = process.argv.includes('--anim');
const alignOnly = process.argv.includes('--align');
const mask = new Float32Array(positions.length / 3);
for (let v = 0; v < mask.length; v++) mask[v] = Math.min(1, Math.max(0, 0.5 + (positions[v * 3 + 1] - 0.42) / 0.04));
const px = uvVariant
  ? buildProxy({ positions: uvMesh!.positions, indices: uvMesh!.indices, uvs: uvMesh!.uv1 })
  : buildProxy({ positions, indices, uvs, ...(masked ? { mask } : {}) });
// budget de démonstration : le preset sature la capacité de la simulation (8 192 gouttes simultanées, fichier de
// 39 Mo) ; ici 3 000 gouttes au plus et 4 000 sites/m² (15 000 dans le preset)
const params = { ...PRESETS.sweat, siteDensity: 4000, maxDrops: 3000, seed: 1, gravity: [0, -9.81, 0] as [number, number, number] };
if (!alignOnly) {
  const { bytes, report } = bakeLoop(px, params, {
    wetRes: 512, metersPerUV: uvVariant ? uvMesh!.metersPerUV : metersPerUV, onProgress: (m) => console.log(m),
    ...(animated ? { pose: new SkinPose(swayPose(), px) } : {}), ...(uvVariant ? { uvChannel: 1 as const } : {}),
  });
  const name = masked ? 'character-sweat-mask.dsweat' : animated ? 'character-sweat-anim.dsweat' : uvVariant ? 'character-sweat-uv.dsweat' : 'character-sweat.dsweat';
  writeFileSync(join(out, name), bytes);
  console.log(`${name} : ${(bytes.length / 1024).toFixed(0)} Ko, boucle ${report.kind}, ${(report.loopTicks / 120).toFixed(1)} s, ${(report.ms / 1000).toFixed(1)} s de bake${report.pose ? `, clip ${report.pose.clip} × ${report.pose.cycles}` : ''}`);
}
if (uvVariant && existsSync(join(out, 'character-sweat.dsweat'))) {
  // le dédoublement aux coutures ne touche pas le proxy soudé : simulation identique au bit près au bake au repos
  const A = decodeDsweat(new Uint8Array(readFileSync(join(out, 'character-sweat.dsweat'))));
  const B = decodeDsweat(new Uint8Array(readFileSync(join(out, 'character-sweat-uv.dsweat'))));
  const same = (x: object, y: object) => Object.keys(x).every((k) => {
    const u = (x as any)[k], v = (y as any)[k];
    if (!ArrayBuffer.isView(u)) return u === v;
    const a = new Uint8Array(u.buffer, u.byteOffset, u.byteLength), b = new Uint8Array((v as ArrayBufferView).buffer, (v as ArrayBufferView).byteOffset, (v as ArrayBufferView).byteLength);
    return a.length === b.length && a.every((q, i) => q === b[i]);
  });
  // les sommets soudés sont numérotés dans l'ordre des sommets source, qui change ; l'empreinte n'en dépend pas
  const fp = (f: typeof A) => JSON.stringify(parseMeta(f).mesh);
  console.log(`proxy ${fp(A) === fp(B) ? 'de même empreinte' : 'DIFFÉRENT'}, pistes ${same(A.tracks, B.tracks) ? 'identiques' : 'DIFFÉRENTES'}, clés ${same(A.keys, B.keys) ? 'identiques' : 'DIFFÉRENTES'}, arcs ${same(A.arcs, B.arcs) ? 'identiques' : 'DIFFÉRENTS'} à character-sweat.dsweat ; PXUV et WETM propres à l'atlas`);
}

// --------------------------------------------------------------------------------- alignement sur la gravité
// Le personnage est joué en balancement ; à chaque instant, pour chaque goutte qui glisse (étirement > 1,3) sur le
// haut du corps (y de repos > 0,3 m, là où le tronc s'incline), angle entre sa direction (surface déformée) et la
// gravité projetée sur le plan tangent. Le bake au repos fait couler les gouttes le long de l'axe du corps ; le bake
// animé, selon la gravité de la pose de chaque instant.
if (animated || alignOnly) {
  const sway = swayPose();
  const pose = new SkinPose(sway, px);
  // inclinaison de la poitrine (axe y de l'os) à l'instant t du clip
  const leanAt = (t: number) => (Math.acos(Math.min(1, sway.matrices[(Math.round(t * sway.sampleRate) * 3 + 2) * 16 + 5])) * 180) / Math.PI;
  const posed = new Float32Array(px.nVerts * 3);
  // plancher : bake au repos joué au repos (écart dû à la seule sinuosité des gouttes, wanderAmp, wetAttract)
  for (const [name, still] of [['character-sweat.dsweat', true], ['character-sweat.dsweat', false], ['character-sweat-anim.dsweat', false]] as const) {
    const path = join(out, name);
    if (!existsSync(path)) { console.log(`${name} : absent`); continue; }
    const f = decodeDsweat(new Uint8Array(readFileSync(path)));
    const meta = parseMeta(f);
    const ev = new TrackEvaluator(f);
    const buf = createInstanceBuffers(8192);
    const P = meta.forcingPeriod ?? meta.loopTicks, cycles = Math.max(1, Math.round(P / TICK_RATE / PERIOD));
    let n = 0, sum = 0, over20 = 0, nL = 0, sumL = 0, over20L = 0;
    for (let tau = 0; tau < meta.loopDuration; tau += 0.1) {
      const ct = poseTimeAt(Math.round(tau * TICK_RATE), P, cycles, PERIOD), leaning = leanAt(ct) > 20;
      if (still) posed.set(px.pos); else pose.sample(ct, posed);
      const sampler = new ProxySampler(posed, f.indices);
      const k = ev.evaluate(tau, 1, sampler, buf);
      for (let i = 0; i < k; i++) {
        if (buf.kind[i] !== 0 || buf.normalStretch[i * 4 + 3] < 1.3) continue;
        const nx = buf.normalStretch[i * 4], ny = buf.normalStretch[i * 4 + 1], nz = buf.normalStretch[i * 4 + 2];
        // gravité projetée sur le plan tangent
        let gx = -nx * -ny, gy = -1 - ny * -ny, gz = -nz * -ny;
        const gl = Math.hypot(gx, gy, gz);
        if (gl < 0.3) continue; // surface presque horizontale : direction de pente mal définie
        gx /= gl; gy /= gl; gz /= gl;
        // haut du corps : hauteur sur la pose jouée (le tronc reste à moins de 25° de la verticale)
        if (buf.posRadius[i * 4 + 1] < 0.3) continue;
        const d = buf.dirPend[i * 4] * gx + buf.dirPend[i * 4 + 1] * gy + buf.dirPend[i * 4 + 2] * gz;
        const ang = (Math.acos(Math.min(1, Math.max(-1, d))) * 180) / Math.PI;
        sum += ang; n++; if (ang > 20) over20++;
        if (leaning) { sumL += ang; nL++; if (ang > 20) over20L++; }
      }
    }
    console.log(`${name}${still ? ' (joué au repos)' : ''} : ${n} échantillons de gouttes en glisse (haut du corps), écart moyen à la gravité ${(sum / n).toFixed(1)}°, au-delà de 20° : ${((100 * over20) / n).toFixed(1)} %`);
    console.log(`  poitrine inclinée de plus de 20° : ${nL} échantillons, écart moyen ${(sumL / nL).toFixed(1)}°, au-delà de 20° : ${((100 * over20L) / nL).toFixed(1)} %`);
  }
}

/**
 * Lecture et écriture du format `.dsweat` (contrat : docs/FORMAT.md, version 1).
 * Zéro dépendance. Les tables sont stockées en colonnes (tableaux typés) ; les octets réservés et les blocs
 * inconnus sont conservés, de sorte que `encode(decode(octets))` redonne exactement les mêmes octets.
 */

export const DSWEAT_MAGIC = 'DSWT';
export const DSWEAT_VERSION = 1;
export const TRACK_SIZE = 24;
export const KEY_SIZE = 16;
export const ARC_SIZE = 68;
/** drapeau d'arc : se termine par un atterrissage sur le proxy (sinon : sortie après la durée de chute maximale) */
export const ARC_LANDED = 1;
/** `landTri` d'un arc qui n'atterrit pas */
export const NO_TRI = 0xffffffff;

export const TRACK_CUT = 1;
export const TRACK_FROM_ARC = 2;
/** piste bouclée (boucle approchée) : t1 = t0 + loopTicks, visible à tout instant, dernière clé = état de la première */
export const TRACK_LOOPED = 4;
/** fondu d'entrée (boucle approchée : fenêtre de fin de vie d'une goutte plus longue que la boucle) */
export const TRACK_FADE_IN = 8;

export interface TrackTable {
  count: number;
  t0: Uint32Array; t1: Uint32Array; keyStart: Uint32Array; keyCount: Uint32Array; id: Uint32Array;
  flags: Uint16Array; rank0: Uint8Array; reserved: Uint8Array;
}

export interface KeyTable {
  count: number;
  tick: Uint16Array; radius: Uint16Array; tri: Uint32Array; u: Uint16Array; v: Uint16Array;
  stretch: Uint8Array; state: Uint8Array; rank: Uint8Array; pend: Uint8Array;
}

export interface ArcTable {
  count: number;
  t0: Uint32Array; duration: Uint32Array; tri: Uint32Array; u: Float32Array; v: Float32Array;
  /** 3 composantes par arc */
  /** décalage du point de départ par rapport à l'ancre, m (3 composantes) */
  offset: Float32Array;
  v0: Float32Array; g: Float32Array;
  radius: Uint16Array; rank: Uint8Array; flags: Uint8Array;
  id: Uint32Array; landTri: Uint32Array;
}

export interface ImageBlock { width: number; height: number; data: Uint8Array }

export interface DsweatFile {
  version: number;
  /** JSON brut du bloc META (conservé tel quel) */
  metaJson: string;
  positions: Float32Array;
  indices: Uint32Array;
  cornerUV: Float32Array | null;
  tracks: TrackTable;
  keys: KeyTable;
  arcs: ArcTable;
  wetMap: ImageBlock | null;
  mask: ImageBlock | null;
  /** blocs inconnus, dans l'ordre de lecture */
  extra: { code: string; data: Uint8Array }[];
}

export function createTrackTable(n: number): TrackTable {
  return {
    count: n, t0: new Uint32Array(n), t1: new Uint32Array(n), keyStart: new Uint32Array(n), keyCount: new Uint32Array(n),
    id: new Uint32Array(n), flags: new Uint16Array(n), rank0: new Uint8Array(n), reserved: new Uint8Array(n),
  };
}

export function createKeyTable(n: number): KeyTable {
  return {
    count: n, tick: new Uint16Array(n), radius: new Uint16Array(n), tri: new Uint32Array(n), u: new Uint16Array(n),
    v: new Uint16Array(n), stretch: new Uint8Array(n), state: new Uint8Array(n), rank: new Uint8Array(n), pend: new Uint8Array(n),
  };
}

export function createArcTable(n: number): ArcTable {
  return {
    count: n, t0: new Uint32Array(n), duration: new Uint32Array(n), tri: new Uint32Array(n), u: new Float32Array(n),
    v: new Float32Array(n), offset: new Float32Array(n * 3), v0: new Float32Array(n * 3), g: new Float32Array(n * 3), radius: new Uint16Array(n),
    rank: new Uint8Array(n), flags: new Uint8Array(n), id: new Uint32Array(n), landTri: new Uint32Array(n),
  };
}

export class DsweatError extends Error {}

// ---------------------------------------------------------------- quantification (FORMAT.md)
function q(x: number, scale: number, max: number): number {
  const v = Math.floor(x * scale + 0.5);
  return v < 0 ? 0 : v > max ? max : v;
}
/** rayon (m) → µm sur u16 */
export const quantRadius = (m: number): number => q(m, 1e6, 65535);
export const dequantRadius = (um: number): number => um * 1e-6;
/** barycentrique 0..1 → u16 */
export const quantBary = (x: number): number => q(x, 65535, 65535);
export const dequantBary = (x: number): number => x / 65535;
/** 0..1 → u8 (rang, pendant) */
export const quantUnit8 = (x: number): number => q(x, 255, 255);
export const dequantUnit8 = (x: number): number => x / 255;
/** étirement ≥ 1 → u8 */
export const quantStretch = (s: number): number => q(s - 1, 64, 255);
export const dequantStretch = (x: number): number => 1 + x / 64;

// ---------------------------------------------------------------- écriture
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });

class Writer {
  buf: Uint8Array;
  dv: DataView;
  pos = 0;
  constructor(size: number) { this.buf = new Uint8Array(size); this.dv = new DataView(this.buf.buffer); }
  ascii4(s: string): void { for (let i = 0; i < 4; i++) this.buf[this.pos + i] = s.charCodeAt(i); this.pos += 4; }
  u32(x: number): void { this.dv.setUint32(this.pos, x >>> 0, true); this.pos += 4; }
}

interface BlockOut { code: string; size: number; write: (dv: DataView, o: number) => void }

function bytesBlock(code: string, data: Uint8Array): BlockOut {
  return { code, size: data.length, write: (dv, o) => new Uint8Array(dv.buffer, o, data.length).set(data) };
}

function f32Block(code: string, a: Float32Array): BlockOut {
  return { code, size: a.length * 4, write: (dv, o) => { for (let i = 0; i < a.length; i++) dv.setFloat32(o + i * 4, a[i], true); } };
}

function u32Block(code: string, a: Uint32Array): BlockOut {
  return { code, size: a.length * 4, write: (dv, o) => { for (let i = 0; i < a.length; i++) dv.setUint32(o + i * 4, a[i], true); } };
}

function imageBlock(code: string, img: ImageBlock, channels: number): BlockOut {
  if (img.data.length !== img.width * img.height * channels) throw new DsweatError(`${code} : taille de données incohérente`);
  return {
    code, size: 8 + img.data.length,
    write: (dv, o) => { dv.setUint32(o, img.width, true); dv.setUint32(o + 4, img.height, true); new Uint8Array(dv.buffer, o + 8, img.data.length).set(img.data); },
  };
}

/** Alignement sur 4 octets sans débordement entier signé 32 bits (évite `(n + 3) & ~3 < 0` pour `n ≥ 2^31`). */
export function pad4(n: number): number {
  return n + ((4 - (n & 3)) & 3);
}

export function encodeDsweat(f: DsweatFile): Uint8Array {
  const blocks: BlockOut[] = [];
  blocks.push(bytesBlock('META', enc.encode(f.metaJson)));
  blocks.push(f32Block('PXPS', f.positions));
  blocks.push(u32Block('PXIX', f.indices));
  if (f.cornerUV) blocks.push(f32Block('PXUV', f.cornerUV));
  const T = f.tracks;
  blocks.push({
    code: 'TRKS', size: T.count * TRACK_SIZE,
    write: (dv, o) => {
      for (let i = 0; i < T.count; i++, o += TRACK_SIZE) {
        dv.setUint32(o, T.t0[i], true); dv.setUint32(o + 4, T.t1[i], true); dv.setUint32(o + 8, T.keyStart[i], true);
        dv.setUint32(o + 12, T.keyCount[i], true); dv.setUint32(o + 16, T.id[i], true); dv.setUint16(o + 20, T.flags[i], true);
        dv.setUint8(o + 22, T.rank0[i]); dv.setUint8(o + 23, T.reserved[i]);
      }
    },
  });
  const K = f.keys;
  blocks.push({
    code: 'KEYS', size: K.count * KEY_SIZE,
    write: (dv, o) => {
      for (let i = 0; i < K.count; i++, o += KEY_SIZE) {
        dv.setUint16(o, K.tick[i], true); dv.setUint16(o + 2, K.radius[i], true); dv.setUint32(o + 4, K.tri[i], true);
        dv.setUint16(o + 8, K.u[i], true); dv.setUint16(o + 10, K.v[i], true);
        dv.setUint8(o + 12, K.stretch[i]); dv.setUint8(o + 13, K.state[i]); dv.setUint8(o + 14, K.rank[i]); dv.setUint8(o + 15, K.pend[i]);
      }
    },
  });
  const A = f.arcs;
  blocks.push({
    code: 'ARCS', size: A.count * ARC_SIZE,
    write: (dv, o) => {
      for (let i = 0; i < A.count; i++, o += ARC_SIZE) {
        dv.setUint32(o, A.t0[i], true); dv.setUint32(o + 4, A.duration[i], true); dv.setUint32(o + 8, A.tri[i], true);
        dv.setFloat32(o + 12, A.u[i], true); dv.setFloat32(o + 16, A.v[i], true);
        for (let c = 0; c < 3; c++) {
          dv.setFloat32(o + 20 + c * 4, A.offset[i * 3 + c], true); dv.setFloat32(o + 32 + c * 4, A.v0[i * 3 + c], true);
          dv.setFloat32(o + 44 + c * 4, A.g[i * 3 + c], true);
        }
        dv.setUint16(o + 56, A.radius[i], true); dv.setUint8(o + 58, A.rank[i]); dv.setUint8(o + 59, A.flags[i]);
        dv.setUint32(o + 60, A.id[i], true); dv.setUint32(o + 64, A.landTri[i], true);
      }
    },
  });
  if (f.wetMap) blocks.push(imageBlock('WETM', f.wetMap, 4));
  if (f.mask) blocks.push(imageBlock('MASK', f.mask, 1));
  for (const e of f.extra) blocks.push(bytesBlock(e.code, e.data));

  let total = 12;
  for (const b of blocks) total += 8 + pad4(b.size);
  const w = new Writer(total);
  w.ascii4(DSWEAT_MAGIC); w.u32(f.version); w.u32(blocks.length);
  for (const b of blocks) {
    if (b.code.length !== 4) throw new DsweatError(`code de bloc invalide : ${b.code}`);
    w.ascii4(b.code); w.u32(b.size);
    b.write(w.dv, w.pos);
    w.pos += pad4(b.size); // bourrage nul (tampon initialisé à 0)
  }
  return w.buf;
}

// ---------------------------------------------------------------- lecture
export function decodeDsweat(bytes: Uint8Array): DsweatFile {
  if (bytes.length < 12) throw new DsweatError('fichier tronqué (en-tête)');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (o: number) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (ascii(0) !== DSWEAT_MAGIC) throw new DsweatError('signature DSWT absente');
  const version = dv.getUint32(4, true);
  if (version < 1 || version > DSWEAT_VERSION) throw new DsweatError(`version ${version} non prise en charge (de 1 à ${DSWEAT_VERSION})`);
  const nBlocks = dv.getUint32(8, true);
  const found = new Map<string, { o: number; n: number }>();
  const extra: { code: string; data: Uint8Array }[] = [];
  const KNOWN = new Set(['META', 'PXPS', 'PXIX', 'PXUV', 'TRKS', 'KEYS', 'ARCS', 'WETM', 'MASK']);
  let o = 12;
  for (let b = 0; b < nBlocks; b++) {
    if (o + 8 > bytes.length) throw new DsweatError('fichier tronqué (en-tête de bloc)');
    const code = ascii(o), n = dv.getUint32(o + 4, true);
    const start = o + 8, padded = pad4(n);
    if (start + padded > bytes.length) throw new DsweatError(`fichier tronqué (bloc ${code})`);
    if (found.has(code)) throw new DsweatError(`bloc ${code} en double`);
    if (KNOWN.has(code)) found.set(code, { o: start, n });
    else { found.set(code, { o: start, n }); extra.push({ code, data: bytes.slice(start, start + n) }); }
    o = start + padded;
  }
  if (o !== bytes.length) throw new DsweatError('octets en trop après le dernier bloc');
  const need = (c: string) => { const r = found.get(c); if (!r) throw new DsweatError(`bloc ${c} manquant`); return r; };
  const multiple = (c: string, n: number, k: number) => { if (n % k !== 0) throw new DsweatError(`bloc ${c} : longueur ${n} non multiple de ${k}`); return n / k; };

  const m = need('META');
  let metaJson: string;
  try { metaJson = dec.decode(bytes.subarray(m.o, m.o + m.n)); } catch { throw new DsweatError('META : UTF-8 invalide'); }

  const readF32 = (c: string, r: { o: number; n: number }) => {
    const n = multiple(c, r.n, 4), a = new Float32Array(n);
    for (let i = 0; i < n; i++) a[i] = dv.getFloat32(r.o + i * 4, true);
    return a;
  };
  const ps = need('PXPS'); multiple('PXPS', ps.n, 12);
  const positions = readF32('PXPS', ps);
  const ix = need('PXIX'); const nIdx = multiple('PXIX', ix.n, 12) * 3;
  const indices = new Uint32Array(nIdx);
  for (let i = 0; i < nIdx; i++) indices[i] = dv.getUint32(ix.o + i * 4, true);
  const uvB = found.get('PXUV');
  const cornerUV = uvB ? readF32('PXUV', uvB) : null;

  const tb = need('TRKS'); const nT = multiple('TRKS', tb.n, TRACK_SIZE);
  const T = createTrackTable(nT);
  for (let i = 0, p = tb.o; i < nT; i++, p += TRACK_SIZE) {
    T.t0[i] = dv.getUint32(p, true); T.t1[i] = dv.getUint32(p + 4, true); T.keyStart[i] = dv.getUint32(p + 8, true);
    T.keyCount[i] = dv.getUint32(p + 12, true); T.id[i] = dv.getUint32(p + 16, true); T.flags[i] = dv.getUint16(p + 20, true);
    T.rank0[i] = bytes[p + 22]; T.reserved[i] = bytes[p + 23];
  }
  const kb = need('KEYS'); const nK = multiple('KEYS', kb.n, KEY_SIZE);
  const K = createKeyTable(nK);
  for (let i = 0, p = kb.o; i < nK; i++, p += KEY_SIZE) {
    K.tick[i] = dv.getUint16(p, true); K.radius[i] = dv.getUint16(p + 2, true); K.tri[i] = dv.getUint32(p + 4, true);
    K.u[i] = dv.getUint16(p + 8, true); K.v[i] = dv.getUint16(p + 10, true);
    K.stretch[i] = bytes[p + 12]; K.state[i] = bytes[p + 13]; K.rank[i] = bytes[p + 14]; K.pend[i] = bytes[p + 15];
  }
  const ab = need('ARCS'); const nA = multiple('ARCS', ab.n, ARC_SIZE);
  const A = createArcTable(nA);
  for (let i = 0, p = ab.o; i < nA; i++, p += ARC_SIZE) {
    A.t0[i] = dv.getUint32(p, true); A.duration[i] = dv.getUint32(p + 4, true); A.tri[i] = dv.getUint32(p + 8, true);
    A.u[i] = dv.getFloat32(p + 12, true); A.v[i] = dv.getFloat32(p + 16, true);
    for (let c = 0; c < 3; c++) {
      A.offset[i * 3 + c] = dv.getFloat32(p + 20 + c * 4, true); A.v0[i * 3 + c] = dv.getFloat32(p + 32 + c * 4, true);
      A.g[i * 3 + c] = dv.getFloat32(p + 44 + c * 4, true);
    }
    A.radius[i] = dv.getUint16(p + 56, true); A.rank[i] = bytes[p + 58]; A.flags[i] = bytes[p + 59];
    A.id[i] = dv.getUint32(p + 60, true); A.landTri[i] = dv.getUint32(p + 64, true);
  }
  const readImage = (c: string, channels: number): ImageBlock | null => {
    const r = found.get(c);
    if (!r) return null;
    if (r.n < 8) throw new DsweatError(`bloc ${c} tronqué`);
    const width = dv.getUint32(r.o, true), height = dv.getUint32(r.o + 4, true);
    if (r.n !== 8 + width * height * channels) throw new DsweatError(`bloc ${c} : taille incohérente`);
    return { width, height, data: bytes.slice(r.o + 8, r.o + r.n) };
  };
  const file: DsweatFile = {
    version, metaJson, positions, indices, cornerUV, tracks: T, keys: K, arcs: A,
    wetMap: readImage('WETM', 4), mask: readImage('MASK', 1), extra,
  };
  validateDsweat(file);
  return file;
}

/** Vérifie les invariants du contrat qui ne dépendent pas de l'ordre de lecture. */
export function validateDsweat(f: DsweatFile): void {
  const nVerts = f.positions.length / 3, nTris = f.indices.length / 3;
  if (!f.positions.every(Number.isFinite)) throw new DsweatError('PXPS : nombre non fini');
  if (f.cornerUV && !f.cornerUV.every(Number.isFinite)) throw new DsweatError('PXUV : nombre non fini');
  for (let i = 0; i < f.indices.length; i++) if (f.indices[i] >= nVerts) throw new DsweatError(`indice ${i} hors bornes`);
  if (f.cornerUV && f.cornerUV.length !== nTris * 6) throw new DsweatError('PXUV : taille incohérente avec PXIX');
  const T = f.tracks, K = f.keys;
  for (let i = 0; i < T.count; i++) {
    if (T.keyCount[i] < 1 || T.keyStart[i] + T.keyCount[i] > K.count) throw new DsweatError(`piste ${i} : clés hors bornes`);
    if (T.t1[i] <= T.t0[i]) throw new DsweatError(`piste ${i} : t1 ≤ t0`);
    if (T.t1[i] - T.t0[i] > 65535) throw new DsweatError(`piste ${i} : plus de 65 535 ticks`);
    const k0 = T.keyStart[i], k1 = k0 + T.keyCount[i];
    if (K.tick[k0] !== 0) throw new DsweatError(`piste ${i} : première clé hors de t0`);
    for (let k = k0 + 1; k < k1; k++) if (K.tick[k] <= K.tick[k - 1]) throw new DsweatError(`piste ${i} : clés non croissantes`);
    if (T.t0[i] + K.tick[k1 - 1] >= T.t1[i]) throw new DsweatError(`piste ${i} : clé après t1`);
  }
  for (let i = 0; i < K.count; i++) if (K.tri[i] >= nTris) throw new DsweatError(`clé ${i} : triangle hors bornes`);
  for (let i = 0; i < f.arcs.count; i++) {
    if (f.arcs.tri[i] >= nTris) throw new DsweatError(`arc ${i} : triangle hors bornes`);
    if (f.arcs.duration[i] < 1) throw new DsweatError(`arc ${i} : durée nulle`);
    const lt = f.arcs.landTri[i];
    if ((f.arcs.flags[i] & ARC_LANDED) !== 0 ? lt >= nTris : lt !== NO_TRI) throw new DsweatError(`arc ${i} : triangle d'atterrissage incohérent`);
    const { u, v, offset, v0, g } = f.arcs, o = i * 3;
    for (let c = 0; c < 3; c++) if (!Number.isFinite(u[i] + v[i] + offset[o + c] + v0[o + c] + g[o + c])) throw new DsweatError(`arc ${i} : nombre non fini`);
  }
}

/** META analysé (champs de FORMAT.md). */
export interface DsweatMeta {
  format: number;
  tickRate: number;
  loopDuration: number;
  loopTicks: number;
  forcingPeriod?: number;
  keyRate: number;
  loop: { kind: 'exact' | 'approx'; periods: number; stitched: number; looped?: number; cycle?: number };
  counts: { tracks: number; keys: number; arcs: number; maxConcurrent: number };
  mesh: { nVerts: number; nTris: number; bboxMin: number[]; bboxMax: number[]; hash: number };
  wetMean: number;
  /** part de la surface qui émet (bloc MASK présent) */
  maskMean?: number;
  /**
   * support animé pendant le bake (étape 4.2) : clip joué `cycles` fois par période de forçage, instant du clip
   * = frac(τ · tickRate / forcingPeriod · cycles) · duration. Le lecteur doit montrer la même pose au même τ.
   */
  pose?: { clip: string; duration: number; cycles: number };
  metersPerUV: number;
  /** canal d'UV du maillage de rendu qui porte PXUV et la carte WETM (étape 4.3) ; absent : 0 */
  uvChannel?: 0 | 1;
  params: Record<string, unknown>;
  units: { length: 'm'; radius: 'um'; time: 'tick' };
  [k: string]: unknown;
}

/**
 * Emplacements de copie au plus par fichier ((pistes + arcs) × copies simultanées) : limite de mise en œuvre des deux
 * lecteurs, très au-dessus de tout bake (60 s de sueur sur un corps : quelques dizaines de milliers).
 */
export const MAX_COPY_SLOTS = 1 << 24;

/** Copies simultanées possibles d'une même piste ou d'un même arc : partie entière de la plus longue vie / boucle, + 2. */
export function copiesOf(f: DsweatFile, loopTicks: number): number {
  let span = 1;
  const T = f.tracks, A = f.arcs;
  for (let j = 0; j < T.count; j++) span = Math.max(span, T.t1[j] - T.t0[j]);
  for (let j = 0; j < A.count; j++) span = Math.max(span, A.duration[j]);
  return Math.floor(span / loopTicks) + 2;
}

/**
 * Analyse META et vérifie ce dont la lecture dépend (FORMAT.md) : temps finis et positifs, `loopTicks` entier,
 * `0 ≤ t0 < loopTicks` pour les pistes et les arcs. Sans ces contrôles, un fichier abîmé boucle sans fin ou écrit
 * hors des curseurs de lecture ; le lecteur Unreal applique les mêmes règles.
 */
export function parseMeta(f: DsweatFile): DsweatMeta {
  let meta: DsweatMeta;
  try { meta = JSON.parse(f.metaJson) as DsweatMeta; } catch { throw new DsweatError('META : JSON invalide'); }
  if (typeof meta !== 'object' || meta === null) throw new DsweatError('META : objet attendu');
  for (const k of ['tickRate', 'loopDuration', 'loopTicks'] as const) {
    if (typeof meta[k] !== 'number' || !Number.isFinite(meta[k]) || meta[k] <= 0) throw new DsweatError(`META : ${k} doit être un nombre positif`);
  }
  const L = meta.loopTicks, T = f.tracks, A = f.arcs;
  if (!Number.isInteger(L)) throw new DsweatError('META : loopTicks doit être entier');
  for (let i = 0; i < T.count; i++) if (T.t0[i] >= L) throw new DsweatError(`piste ${i} : t0 ≥ loopTicks`);
  for (let i = 0; i < A.count; i++) if (A.t0[i] >= L) throw new DsweatError(`arc ${i} : t0 ≥ loopTicks`);
  if ((T.count + A.count) * copiesOf(f, L) > MAX_COPY_SLOTS) throw new DsweatError('trop de copies simultanées pour la durée de boucle');
  return meta;
}

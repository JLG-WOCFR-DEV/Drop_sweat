/**
 * Évaluateur de référence d'un fichier `.dsweat` (PLAN §6.5) : unique source de vérité du comportement de lecture.
 * Le C++ du plugin en est un portage ligne à ligne ; toute règle d'évaluation vit ici et dans docs/FORMAT.md.
 *
 * Sorties par instance (4 composantes, disposition des attributs du DropField Three.js) :
 *   posRadius     x, y, z, rayon (m)
 *   normalStretch nx, ny, nz, étirement
 *   dirPend       dx, dy, dz, facteur pendant
 *   misc          fondu, chute (0 piste, 1 arc), graine (0..1), asymétrie
 * plus l'identifiant, la nature (0 piste, 1 arc) et le temps de piste (ticks) pour le débogage et les tests.
 */
import { type DsweatFile, parseMeta, TRACK_CUT, TRACK_FADE_IN, ARC_LANDED } from './dsweat.ts';

/** Surface sur laquelle les clés sont posées (pose de repos ou pose courante d'un maillage déformé). */
export interface SurfaceSampler {
  position(tri: number, u: number, v: number, out: Float64Array): void;
  normal(tri: number, u: number, v: number, out: Float64Array): void;
}

/**
 * Échantillonneur au repos sur le proxy du fichier. Normales de sommets = somme des normales de faces pondérées
 * par l'aire, normalisée (comme le solveur), interpolées puis normalisées.
 */
export class ProxySampler implements SurfaceSampler {
  readonly pos: Float32Array;
  readonly idx: Uint32Array;
  readonly vn: Float64Array;
  constructor(positions: Float32Array, indices: Uint32Array) {
    this.pos = positions; this.idx = indices;
    const nV = positions.length / 3, N = new Float64Array(nV * 3);
    for (let t = 0; t < indices.length / 3; t++) {
      const a = indices[t * 3] * 3, b = indices[t * 3 + 1] * 3, c = indices[t * 3 + 2] * 3;
      const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
      const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
      // produit vectoriel = normale × 2·aire
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      for (const o of [a, b, c]) { N[o] += nx; N[o + 1] += ny; N[o + 2] += nz; }
    }
    for (let v = 0; v < nV; v++) {
      const l = Math.sqrt(N[v * 3] * N[v * 3] + N[v * 3 + 1] * N[v * 3 + 1] + N[v * 3 + 2] * N[v * 3 + 2]) || 1;
      N[v * 3] /= l; N[v * 3 + 1] /= l; N[v * 3 + 2] /= l;
    }
    this.vn = N;
  }
  static fromFile(f: DsweatFile): ProxySampler { return new ProxySampler(f.positions, f.indices); }
  position(tri: number, u: number, v: number, out: Float64Array): void {
    const P = this.pos, a = this.idx[tri * 3] * 3, b = this.idx[tri * 3 + 1] * 3, c = this.idx[tri * 3 + 2] * 3, w = 1 - u - v;
    out[0] = w * P[a] + u * P[b] + v * P[c]; out[1] = w * P[a + 1] + u * P[b + 1] + v * P[c + 1]; out[2] = w * P[a + 2] + u * P[b + 2] + v * P[c + 2];
  }
  normal(tri: number, u: number, v: number, out: Float64Array): void {
    const N = this.vn, a = this.idx[tri * 3] * 3, b = this.idx[tri * 3 + 1] * 3, c = this.idx[tri * 3 + 2] * 3, w = 1 - u - v;
    let x = w * N[a] + u * N[b] + v * N[c], y = w * N[a + 1] + u * N[b + 1] + v * N[c + 1], z = w * N[a + 2] + u * N[b + 2] + v * N[c + 2];
    const l = Math.sqrt(x * x + y * y + z * z) || 1;
    x /= l; y /= l; z /= l;
    out[0] = x; out[1] = y; out[2] = z;
  }
}

export interface InstanceBuffers {
  capacity: number;
  posRadius: Float32Array;
  normalStretch: Float32Array;
  dirPend: Float32Array;
  misc: Float32Array;
  id: Uint32Array;
  /** 0 piste, 1 arc */
  kind: Uint8Array;
  /** temps de piste de la copie affichée (ticks, fractionnaire) */
  time: Float64Array;
  /** identité de lecture interne stable au raccord (6.1b) : unique par (piste/arc, copie), indépendante du rang */
  source?: Int32Array;
  /** point d'appui barycentrique courant sur le proxy (6.1b) : triangle (−1 en vol) et (u, v) */
  anchorTri?: Int32Array;
  anchorUV?: Float32Array;
}

export function createInstanceBuffers(capacity: number): InstanceBuffers {
  return {
    capacity, posRadius: new Float32Array(capacity * 4), normalStretch: new Float32Array(capacity * 4),
    dirPend: new Float32Array(capacity * 4), misc: new Float32Array(capacity * 4),
    id: new Uint32Array(capacity), kind: new Uint8Array(capacity), time: new Float64Array(capacity),
    source: new Int32Array(capacity), anchorTri: new Int32Array(capacity).fill(-1), anchorUV: new Float32Array(capacity * 2),
  };
}

/** Atterrissage d'un arc (éclaboussures, particules secondaires, son). Repère local du proxy. */
export interface ImpactEvent {
  x: number; y: number; z: number;
  nx: number; ny: number; nz: number;
  vx: number; vy: number; vz: number;
  radius: number; rank: number; id: number;
}

/** Règles d'affichage partagées avec le rendu live (apps/studio/src/simBridge.ts). */
export const RANK_FADE = 0.05;
export const CUT_FADE_SECONDS = 0.3;
const RUNNING = 2;

/** Hachage entier identique à `hash32` du solveur (graine de forme d'une goutte). */
function splitmix32(a: number): number {
  a = (a + 0x9e3779b9) | 0;
  let t = a ^ (a >>> 16);
  t = Math.imul(t, 0x21f0aaad);
  t = t ^ (t >>> 15);
  t = Math.imul(t, 0x735a2d97);
  return (t ^ (t >>> 15)) >>> 0;
}
export function shapeSeed(id: number): number {
  let h = splitmix32(id | 0);
  h = splitmix32(h | 0); h = splitmix32(h | 0); h = splitmix32(h | 0);
  return (h & 0xffff) / 65535;
}

/** Recale sur le tick entier un temps qui en est à 1e-6 près (τ·tickRate n'est pas exact en flottant). */
function snapTick(t: number): number { const r = Math.floor(t + 0.5); return Math.abs(t - r) < 1e-6 ? r : t; }

export class TrackEvaluator {
  readonly file: DsweatFile;
  readonly tickRate: number;
  readonly loopTicks: number;
  /** copies simultanées possibles d'une même piste */
  readonly copies: number;
  private cursor: Int32Array;
  private lastDir: Float32Array;
  /** compteur de tours de boucle pour stabiliser l'identité des copies au raccord (6.1b) */
  private wrapCount = 0;
  private prevTt = NaN;
  private readonly p1 = new Float64Array(3);
  private readonly p2 = new Float64Array(3);
  private readonly n1 = new Float64Array(3);
  private readonly n2 = new Float64Array(3);

  constructor(file: DsweatFile) {
    this.file = file;
    const meta = parseMeta(file);
    this.tickRate = meta.tickRate;
    this.loopTicks = meta.loopTicks;
    let span = 1;
    const T = file.tracks, A = file.arcs;
    for (let j = 0; j < T.count; j++) span = Math.max(span, T.t1[j] - T.t0[j]);
    for (let j = 0; j < A.count; j++) span = Math.max(span, A.duration[j]);
    this.copies = Math.floor(span / this.loopTicks) + 2;
    this.cursor = new Int32Array(T.count * this.copies);
    this.lastDir = new Float32Array(T.count * this.copies * 3).fill(NaN);
  }

  /** Réinitialise l'historique de lecture (saut temporel explicite, redémarrage, changement d'asset). */
  resetPlayback(): void {
    this.prevTt = NaN;
    this.wrapCount = 0;
    this.lastDir.fill(NaN);
  }

  /** Borne supérieure des indices `out.source`. */
  get sourceCount(): number { return (this.file.tracks.count + this.file.arcs.count) * this.copies; }

  /**
   * Instances visibles à l'instant de boucle `tauSeconds` (ramené dans [0, T)). Avec `prevTauSeconds`, les arcs
   * atterris dans `(prevTau, tau]` (modulo T, au plus un tour) sont ajoutés à `impacts`.
   */
  evaluate(tauSeconds: number, intensity: number, sampler: SurfaceSampler, out: InstanceBuffers,
    prevTauSeconds?: number, impacts?: ImpactEvent[]): number {
    const L = this.loopTicks, rate = this.tickRate;
    let tt = snapTick((tauSeconds * rate) % L); if (tt < 0) tt += L;
    if (tt >= L) tt -= L;
    if (this.prevTt === this.prevTt) {
      const d = tt - this.prevTt;
      if (d < -L * 0.5) this.wrapCount++;
      else if (d > L * 0.5) this.wrapCount--;
    }
    this.prevTt = tt;
    let n = 0;
    n = this.evalTracks(tt, intensity, sampler, out, n);
    n = this.evalArcs(tt, intensity, sampler, out, n);
    if (prevTauSeconds !== undefined && impacts) {
      let pt = snapTick((prevTauSeconds * rate) % L); if (pt < 0) pt += L;
      if (pt >= L) pt -= L;
      let span = tt - pt; if (span < 0) span += L;
      if (span > 0) this.collectImpacts(pt, span, sampler, impacts);
    }
    return n;
  }

  /** Emplacement de copie stable au raccord de boucle (0..copies-1). */
  private stableCopySlot(c: number): number {
    const m = (this.wrapCount - c) % this.copies;
    return m < 0 ? m + this.copies : m;
  }

  /** Indice de la clé active (dernière clé de tick ≤ rel) ; curseur amorti, dichotomie après un saut. */
  private keyAt(j: number, c: number, rel: number): number {
    const T = this.file.tracks, K = this.file.keys.tick;
    const k0 = T.keyStart[j], k1 = k0 + T.keyCount[j];
    const slot = j * this.copies + c;
    let k = this.cursor[slot];
    if (k < k0 || k >= k1 || K[k] > rel || (k + 8 < k1 && K[k + 8] <= rel)) {
      let lo = k0, hi = k1 - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (K[m] <= rel) lo = m; else hi = m - 1; }
      k = lo;
    } else {
      while (k + 1 < k1 && K[k + 1] <= rel) k++;
    }
    this.cursor[slot] = k;
    return k;
  }

  private evalTracks(tt: number, intensity: number, sampler: SurfaceSampler, out: InstanceBuffers, n: number): number {
    const L = this.loopTicks, rate = this.tickRate;
    const T = this.file.tracks, K = this.file.keys;
    const p1 = this.p1, p2 = this.p2, n1 = this.n1, n2 = this.n2;
    const cutTicks = CUT_FADE_SECONDS * rate;
    for (let j = 0; j < T.count && n < out.capacity; j++) {
      const t0 = T.t0[j], t1 = T.t1[j];
      let c = tt >= t0 ? 0 : Math.ceil((t0 - tt) / L);
      for (let tk = tt + c * L; tk < t1 && n < out.capacity; c++, tk += L) {
        const rel = tk - t0;
        const k = this.keyAt(j, c, rel);
        const last = T.keyStart[j] + T.keyCount[j] - 1;
        const k2 = k < last ? k + 1 : k;
        const f = k2 === k ? 0 : (rel - K.tick[k]) / (K.tick[k2] - K.tick[k]);
        const rank = (K.rank[k] + (K.rank[k2] - K.rank[k]) * f) / 255;
        if (rank >= intensity) continue;
        let u1 = K.u[k] / 65535, v1 = K.v[k] / 65535, u2 = K.u[k2] / 65535, v2 = K.v[k2] / 65535;
        if (u1 + v1 > 1) { const s = 1 / (u1 + v1); u1 *= s; v1 *= s; }
        if (u2 + v2 > 1) { const s = 1 / (u2 + v2); u2 *= s; v2 *= s; }
        sampler.position(K.tri[k], u1, v1, p1); sampler.normal(K.tri[k], u1, v1, n1);
        sampler.position(K.tri[k2], u2, v2, p2); sampler.normal(K.tri[k2], u2, v2, n2);
        const x = p1[0] + (p2[0] - p1[0]) * f, y = p1[1] + (p2[1] - p1[1]) * f, z = p1[2] + (p2[2] - p1[2]) * f;
        let nx = n1[0] + (n2[0] - n1[0]) * f, ny = n1[1] + (n2[1] - n1[1]) * f, nz = n1[2] + (n2[2] - n1[2]) * f;
        const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1; nx /= nl; ny /= nl; nz /= nl;
        let radius = ((K.radius[k] + (K.radius[k2] - K.radius[k]) * f) * 1e-6);
        const stretch = 1 + (K.stretch[k] + (K.stretch[k2] - K.stretch[k]) * f) / 64;
        const pend = (K.pend[k] + (K.pend[k2] - K.pend[k]) * f) / 255;
        const state = K.state[k];
        // direction : du point de la clé vers celui de la suivante, dans le plan tangent ; sinon la précédente
        const source = j * this.copies + this.stableCopySlot(c);
        const ds = j * this.copies * 3 + c * 3;
        let dx = p2[0] - p1[0], dy = p2[1] - p1[1], dz = p2[2] - p1[2];
        const dn = dx * nx + dy * ny + dz * nz;
        dx -= dn * nx; dy -= dn * ny; dz -= dn * nz;
        const dl = Math.sqrt(dx * dx + dy * dy + dz * dz);
        const D = this.lastDir;
        if (dl > 1e-9) { dx /= dl; dy /= dl; dz /= dl; D[ds] = dx; D[ds + 1] = dy; D[ds + 2] = dz; }
        else if (D[ds] === D[ds]) { dx = D[ds]; dy = D[ds + 1]; dz = D[ds + 2]; }
        else { dx = 0; dy = -1; dz = 0; }
        let fade = Math.min(1, (intensity - rank) / RANK_FADE);
        if ((T.flags[j] & TRACK_CUT) !== 0) radius *= Math.min(1, (t1 - tk) / cutTicks);
        if ((T.flags[j] & TRACK_FADE_IN) !== 0) radius *= Math.min(1, (tk - t0 + 1) / cutTicks);
        const asym = state === RUNNING ? Math.min(0.45, 0.24 * (stretch - 1)) : 0;
        if (fade > 1) fade = 1;
        const sameTri = K.tri[k] === K.tri[k2];
        const aTri = sameTri || f < 0.5 ? K.tri[k] : K.tri[k2];
        const aU = sameTri ? u1 + (u2 - u1) * f : (f < 0.5 ? u1 : u2);
        const aV = sameTri ? v1 + (v2 - v1) * f : (f < 0.5 ? v1 : v2);
        this.write(out, n++, x, y, z, radius, nx, ny, nz, stretch, dx, dy, dz, pend, fade, 0, shapeSeed(T.id[j]), asym, T.id[j], 0, tk, source, aTri, aU, aV);
      }
    }
    return n;
  }

  private evalArcs(tt: number, intensity: number, sampler: SurfaceSampler, out: InstanceBuffers, n: number): number {
    const L = this.loopTicks, rate = this.tickRate, A = this.file.arcs, p = this.p1;
    for (let j = 0; j < A.count && n < out.capacity; j++) {
      const rank = A.rank[j] / 255;
      if (rank >= intensity) continue;
      const t0 = A.t0[j], t1 = t0 + A.duration[j];
      let c = tt >= t0 ? 0 : Math.ceil((t0 - tt) / L);
      for (let tk = tt + c * L; tk < t1 && n < out.capacity; c++, tk += L) {
        const s = (tk - t0) / rate;
        sampler.position(A.tri[j], A.u[j], A.v[j], p);
        const o = j * 3;
        const x = p[0] + A.offset[o] + A.v0[o] * s + 0.5 * A.g[o] * s * s;
        const y = p[1] + A.offset[o + 1] + A.v0[o + 1] * s + 0.5 * A.g[o + 1] * s * s;
        const z = p[2] + A.offset[o + 2] + A.v0[o + 2] * s + 0.5 * A.g[o + 2] * s * s;
        const sv = s + 0.5 / rate;
        const vx = A.v0[o] + A.g[o] * sv, vy = A.v0[o + 1] + A.g[o + 1] * sv, vz = A.v0[o + 2] + A.g[o + 2] * sv;
        const sp = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1;
        const source = (this.file.tracks.count + j) * this.copies + this.stableCopySlot(c);
        this.write(out, n++, x, y, z, A.radius[j] * 1e-6, vx / sp, vy / sp, vz / sp, 1 + Math.min(1.5, sp * 0.4),
          1, 0, 0, 0, 1, 1, shapeSeed(A.id[j]), 0, A.id[j], 1, tk, source, -1, 0, 0);
      }
    }
    return n;
  }

  private collectImpacts(pt: number, span: number, sampler: SurfaceSampler, impacts: ImpactEvent[]): void {
    const L = this.loopTicks, rate = this.tickRate, A = this.file.arcs, p = this.p1, nn = this.n1;
    for (let j = 0; j < A.count; j++) {
      if ((A.flags[j] & ARC_LANDED) === 0) continue;
      const te = A.t0[j] + A.duration[j];
      let d = (te - pt) % L; if (d < 0) d += L;
      if (d <= 0 || d > span) continue;
      const s = A.duration[j] / rate, o = j * 3;
      sampler.position(A.tri[j], A.u[j], A.v[j], p);
      sampler.normal(A.landTri[j], 1 / 3, 1 / 3, nn);
      impacts.push({
        x: p[0] + A.offset[o] + A.v0[o] * s + 0.5 * A.g[o] * s * s,
        y: p[1] + A.offset[o + 1] + A.v0[o + 1] * s + 0.5 * A.g[o + 1] * s * s,
        z: p[2] + A.offset[o + 2] + A.v0[o + 2] * s + 0.5 * A.g[o + 2] * s * s,
        nx: nn[0], ny: nn[1], nz: nn[2],
        vx: A.v0[o] + A.g[o] * s, vy: A.v0[o + 1] + A.g[o + 1] * s, vz: A.v0[o + 2] + A.g[o + 2] * s,
        radius: A.radius[j] * 1e-6, rank: A.rank[j] / 255, id: A.id[j],
      });
    }
  }

  private write(out: InstanceBuffers, i: number, x: number, y: number, z: number, r: number, nx: number, ny: number, nz: number,
    stretch: number, dx: number, dy: number, dz: number, pend: number, fade: number, falling: number, seed: number, asym: number,
    id: number, kind: number, time: number, source: number, aTri: number, aU: number, aV: number): void {
    const o = i * 4;
    out.posRadius[o] = x; out.posRadius[o + 1] = y; out.posRadius[o + 2] = z; out.posRadius[o + 3] = r;
    out.normalStretch[o] = nx; out.normalStretch[o + 1] = ny; out.normalStretch[o + 2] = nz; out.normalStretch[o + 3] = stretch;
    out.dirPend[o] = dx; out.dirPend[o + 1] = dy; out.dirPend[o + 2] = dz; out.dirPend[o + 3] = pend;
    out.misc[o] = fade; out.misc[o + 1] = falling; out.misc[o + 2] = seed; out.misc[o + 3] = asym;
    out.id[i] = id; out.kind[i] = kind; out.time[i] = time;
    if (out.source) out.source[i] = source;
    if (out.anchorTri) out.anchorTri[i] = aTri;
    if (out.anchorUV) { out.anchorUV[i * 2] = aU; out.anchorUV[i * 2 + 1] = aV; }
  }
}

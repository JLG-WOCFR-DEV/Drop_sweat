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
import { type DsweatFile, parseMeta, copiesOf, TRACK_CUT, TRACK_FADE_IN, ARC_LANDED } from './dsweat.ts';

/** Surface sur laquelle les clés sont posées (pose de repos ou pose courante d'un maillage déformé). */
export interface SurfaceSampler {
  position(tri: number, u: number, v: number, out: Float64Array): void;
  normal(tri: number, u: number, v: number, out: Float64Array): void;
}

const samplers = new WeakMap<DsweatFile, ProxySampler>();

/**
 * Échantillonneur au repos sur le proxy du fichier. Normales de sommets = somme des normales de faces pondérées
 * par l'aire (`vn`, pour le skinning) ; normales par coin (`cn`, lot 7.1b) filtrées par angle de pliure (`dot > 0,5`,
 * 60°) pour ne pas lisser à travers les deux faces d'une feuille mince.
 */
export class ProxySampler implements SurfaceSampler {
  readonly pos: Float32Array;
  readonly idx: Uint32Array;
  readonly vn: Float64Array;
  readonly cn: Float64Array;
  constructor(positions: Float32Array, indices: Uint32Array) {
    this.pos = positions; this.idx = indices;
    const nV = positions.length / 3, nT = indices.length / 3;
    const N = new Float64Array(nV * 3);
    const fn = new Float64Array(nT * 3), fw = new Float64Array(nT * 3);
    const start = new Int32Array(nV + 1);
    for (let t = 0; t < nT; t++) {
      const i0 = indices[t * 3], i1 = indices[t * 3 + 1], i2 = indices[t * 3 + 2];
      start[i0 + 1]++; start[i1 + 1]++; start[i2 + 1]++;
      const a = i0 * 3, b = i1 * 3, c = i2 * 3;
      const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
      const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
      // produit vectoriel = normale × 2·aire
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      fw[t * 3] = nx; fw[t * 3 + 1] = ny; fw[t * 3 + 2] = nz;
      const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      fn[t * 3] = nx / l; fn[t * 3 + 1] = ny / l; fn[t * 3 + 2] = nz / l;
      for (const o of [a, b, c]) { N[o] += nx; N[o + 1] += ny; N[o + 2] += nz; }
    }
    for (let v = 0; v < nV; v++) {
      const l = Math.sqrt(N[v * 3] * N[v * 3] + N[v * 3 + 1] * N[v * 3 + 1] + N[v * 3 + 2] * N[v * 3 + 2]) || 1;
      N[v * 3] /= l; N[v * 3 + 1] /= l; N[v * 3 + 2] /= l;
    }
    this.vn = N;
    for (let v = 0; v < nV; v++) start[v + 1] += start[v];
    const list = new Int32Array(nT * 3);
    const cur = start.slice();
    for (let t = 0; t < nT; t++) {
      list[cur[indices[t * 3]]++] = t;
      list[cur[indices[t * 3 + 1]]++] = t;
      list[cur[indices[t * 3 + 2]]++] = t;
    }
    const cn = new Float64Array(nT * 9);
    for (let t = 0; t < nT; t++) {
      const t3 = t * 3, fnx = fn[t3], fny = fn[t3 + 1], fnz = fn[t3 + 2];
      for (let k = 0; k < 3; k++) {
        const v = indices[t3 + k];
        let sx = 0, sy = 0, sz = 0;
        for (let p = start[v], pe = start[v + 1]; p < pe; p++) {
          const o = list[p], o3 = o * 3;
          if (fnx * fn[o3] + fny * fn[o3 + 1] + fnz * fn[o3 + 2] > 0.5) {
            sx += fw[o3]; sy += fw[o3 + 1]; sz += fw[o3 + 2];
          }
        }
        const l = Math.sqrt(sx * sx + sy * sy + sz * sz) || 1;
        const c = (t3 + k) * 3;
        cn[c] = sx / l; cn[c + 1] = sy / l; cn[c + 2] = sz / l;
      }
    }
    this.cn = cn;
  }
  /** Un seul échantillonneur par fichier, partagé par ses lecteurs : ses tableaux ne changent jamais. */
  static fromFile(f: DsweatFile): ProxySampler {
    let s = samplers.get(f);
    if (!s) samplers.set(f, s = new ProxySampler(f.positions, f.indices));
    return s;
  }
  position(tri: number, u: number, v: number, out: Float64Array): void {
    const P = this.pos, a = this.idx[tri * 3] * 3, b = this.idx[tri * 3 + 1] * 3, c = this.idx[tri * 3 + 2] * 3, w = 1 - u - v;
    out[0] = w * P[a] + u * P[b] + v * P[c]; out[1] = w * P[a + 1] + u * P[b + 1] + v * P[c + 1]; out[2] = w * P[a + 2] + u * P[b + 2] + v * P[c + 2];
  }
  normal(tri: number, u: number, v: number, out: Float64Array): void {
    const N = this.cn, a = tri * 9, b = a + 3, c = a + 6, w = 1 - u - v;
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
/** en dessous de cette part de son rayon en un seul tick, une goutte vient de lâcher une part de son eau */
export const DRIP_RATIO = 0.9;
/**
 * Un segment va d'une clé à la suivante. Partie commune, `SEG` flottants simples, donc deux lignes de cache par goutte :
 * 0 point, 3 direction d'écoulement, 6 normale (valables seulement pour une goutte posée) ; 9 à 16 rang, rayon, étirement et
 * pendance, chacun suivi de son écart jusqu'à la clé suivante ; 17 tick, 18 tick suivant (infini après la dernière clé),
 * 19 graine, 20 asymétrie permise, 21 goutte en mouvement, 22 u, 23 v.
 * Partie des gouttes en mouvement, `MOVE` flottants doubles : 0 point, 3 écart, 6 normale, 9 écart, 12 u1, v1, u2, v2.
 * Une goutte est posée quand point et normale sont égaux aux deux clés : c'est le cas de 19 gouttes sur 20.
 */
const SEG = 24, MOVE = 16;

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

interface TrackIndex {
  /** pistes visibles à un moment de chaque tranche de `width` ticks, par indice croissant : `track[start[b] … start[b + 1]]` */
  width: number; start: Uint32Array; track: Uint32Array;
  /** place de chaque (piste, copie) : deux gouttes visibles en même temps n'ont jamais la même */
  seat: Uint32Array; seats: number;
}
/** un seul index par fichier, partagé par tous ses lecteurs */
const indexes = new WeakMap<DsweatFile, TrackIndex>();

function trackIndex(f: DsweatFile, L: number, rate: number, copies: number): TrackIndex {
  const known = indexes.get(f);
  if (known) return known;
  // une tranche par seconde, 256 au plus
  const T = f.tracks, width = Math.max(rate, L / 256), buckets = Math.ceil(L / width), start = new Uint32Array(buckets + 1), last = new Int32Array(buckets);
  const visit = (put: (b: number, j: number) => void): void => {
    last.fill(-1);
    for (let j = 0; j < T.count; j++) {
      // un tick de marge : `tt + c·L` est arrondi
      for (let from = T.t0[j] - 1, to = T.t1[j]; to >= 0; from -= L, to -= L) {
        const b1 = Math.min(buckets - 1, Math.floor(to / width));
        for (let b = Math.max(0, Math.floor(from / width)); b <= b1; b++) if (last[b] !== j) { last[b] = j; put(b, j); }
      }
    }
  };
  visit((b) => { start[b + 1]++; });
  for (let b = 0; b < buckets; b++) start[b + 1] += start[b];
  const track = new Uint32Array(start[buckets]), next = start.slice();
  visit((b, j) => { track[next[b]++] = j; });
  // places : les copies passent par ordre d'arrivée, chacune reprend la place d'une copie déjà finie s'il y en a une
  const slots = T.count * copies, seat = new Uint32Array(slots), free: number[] = [];
  // tri numérique natif : tick × slots + emplacement (exact jusqu'à 2^53 ; au-delà deux gouttes peuvent partager une place, `segTag` le voit)
  const arrive = new Float64Array(slots), leave = new Float64Array(slots);
  let m = 0;
  for (let j = 0, s = 0; j < T.count; j++) {
    for (let c = 0; c < copies; c++, s++) {
      const to = T.t1[j] - c * L;
      if (to <= 0) continue; // cette copie n'existe jamais
      arrive[m] = Math.max(0, T.t0[j] - c * L) * slots + s; leave[m++] = Math.min(to, L) * slots + s;
    }
  }
  arrive.subarray(0, m).sort(); leave.subarray(0, m).sort();
  let seats = 0, done = 0;
  for (let i = 0; i < m; i++) {
    const at = Math.floor(arrive[i] / slots);
    while (Math.floor(leave[done] / slots) <= at) free.push(seat[leave[done++] % slots]);
    seat[arrive[i] % slots] = free.pop() ?? seats++;
  }
  const index = { width, start, track, seat, seats };
  indexes.set(f, index);
  return index;
}

export class TrackEvaluator {
  readonly file: DsweatFile;
  readonly tickRate: number;
  readonly loopTicks: number;
  /** copies simultanées possibles d'une même piste */
  readonly copies: number;
  private lastDir: Float32Array;
  private readonly index: TrackIndex;
  /** segment courant (entre deux clés) de chaque place : `segTag` dit à quelle (piste, copie) il est, `segKey` sa clé */
  private readonly segTag: Int32Array;
  private readonly segKey: Int32Array;
  private readonly seg: Float32Array;
  private readonly move: Float64Array;
  private segSampler: SurfaceSampler | null = null;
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
    const T = file.tracks;
    this.copies = copiesOf(file, this.loopTicks);
    this.index = trackIndex(file, this.loopTicks, this.tickRate, this.copies);
    const size = this.index.seats;
    this.segTag = new Int32Array(size).fill(-1);
    this.segKey = new Int32Array(size);
    this.seg = new Float32Array(size * SEG);
    this.move = new Float64Array(size * MOVE);
    this.lastDir = new Float32Array(T.count * this.copies * 3).fill(NaN);
  }

  /** Réinitialise l'historique de lecture (saut temporel explicite, redémarrage, changement d'asset). */
  resetPlayback(): void {
    this.prevTt = NaN;
    this.wrapCount = 0;
    this.lastDir.fill(NaN);
    this.segTag.fill(-1); // les gouttes posées gardent leur direction dans leur segment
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

  /** `source` que portera l'arc `j` à son départ, quand il est encore à venir (col, lot 6.4d.3). */
  upcomingArcSource(j: number): number {
    const slot = this.stableCopySlot(this.prevTt > this.file.arcs.t0[j] ? -1 : 0);
    return (this.file.tracks.count + j) * this.copies + slot;
  }

  /** Indice de la clé active (dernière clé de tick ≤ rel), cherché depuis `hint` ; dichotomie après un saut. */
  private keyAt(j: number, hint: number, rel: number): number {
    const T = this.file.tracks, K = this.file.keys.tick;
    const k0 = T.keyStart[j], k1 = k0 + T.keyCount[j];
    let k = hint;
    if (k < k0 || k >= k1 || K[k] > rel || (k + 8 < k1 && K[k + 8] <= rel)) {
      let lo = k0, hi = k1 - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (K[m] <= rel) lo = m; else hi = m - 1; }
      k = lo;
    } else {
      while (k + 1 < k1 && K[k + 1] <= rel) k++;
    }
    return k;
  }

  /** Range à la place `e` les valeurs des clés du segment qui part de `k` (disposition : SEG et MOVE). */
  private loadKeys(j: number, k: number, e: number): void {
    const T = this.file.tracks, K = this.file.keys, S = this.seg, V = this.move, o = e * SEG, m = e * MOVE;
    const k2 = k < T.keyStart[j] + T.keyCount[j] - 1 ? k + 1 : k;
    let u1 = K.u[k] / 65535, v1 = K.v[k] / 65535, u2 = K.u[k2] / 65535, v2 = K.v[k2] / 65535;
    if (u1 + v1 > 1) { const s = 1 / (u1 + v1); u1 *= s; v1 *= s; }
    if (u2 + v2 > 1) { const s = 1 / (u2 + v2); u2 *= s; v2 *= s; }
    S[o + 9] = K.rank[k]; S[o + 10] = K.rank[k2] - K.rank[k];
    // une part se détache (6.4d.3) : le reliquat arrive d'un tick à l'autre, au premier instant de l'arc ; jusque-là la goutte est entière
    const drip = K.tick[k2] - K.tick[k] === 1 && K.radius[k2] < DRIP_RATIO * K.radius[k];
    S[o + 11] = K.radius[k]; S[o + 12] = drip ? 0 : K.radius[k2] - K.radius[k];
    S[o + 13] = K.stretch[k]; S[o + 14] = K.stretch[k2] - K.stretch[k];
    S[o + 15] = K.pend[k]; S[o + 16] = drip ? 0 : K.pend[k2] - K.pend[k];
    S[o + 17] = K.tick[k]; S[o + 18] = k2 === k ? Infinity : K.tick[k2];
    S[o + 19] = shapeSeed(T.id[j]); S[o + 20] = K.state[k] === RUNNING ? 1 : 0;
    S[o + 21] = K.tri[k] === K.tri[k2] && u1 === u2 && v1 === v2 ? 0 : 1;
    S[o + 22] = u1; S[o + 23] = v1;
    V[m + 12] = u1; V[m + 13] = v1; V[m + 14] = u2; V[m + 15] = v2;
  }

  /** Range à la place `e` la surface sous le segment qui part de `k` : aux deux clés, ou une seule fois si la goutte est posée. */
  private loadSurface(k: number, slot: number, e: number, sampler: SurfaceSampler): void {
    const tri = this.file.keys.tri, S = this.seg, V = this.move, o = e * SEG, m = e * MOVE, p1 = this.p1, n1 = this.n1;
    sampler.position(tri[k], V[m + 12], V[m + 13], p1); sampler.normal(tri[k], V[m + 12], V[m + 13], n1);
    if (S[o + 21] === 0) {
      const D = this.lastDir, ds = slot * 3, known = D[ds] === D[ds];
      const nl = Math.sqrt(n1[0] * n1[0] + n1[1] * n1[1] + n1[2] * n1[2]) || 1;
      // + 0 : jamais de zéro négatif, comme dans l'interpolation
      S[o] = p1[0] + 0; S[o + 1] = p1[1] + 0; S[o + 2] = p1[2] + 0;
      S[o + 3] = known ? D[ds] : 0; S[o + 4] = known ? D[ds + 1] : -1; S[o + 5] = known ? D[ds + 2] : 0;
      S[o + 6] = (n1[0] + 0) / nl; S[o + 7] = (n1[1] + 0) / nl; S[o + 8] = (n1[2] + 0) / nl;
      return;
    }
    const p2 = this.p2, n2 = this.n2, k2 = k + 1; // une goutte en mouvement a toujours une clé suivante
    sampler.position(tri[k2], V[m + 14], V[m + 15], p2); sampler.normal(tri[k2], V[m + 14], V[m + 15], n2);
    for (let i = 0; i < 3; i++) {
      V[m + i] = p1[i]; V[m + 3 + i] = p2[i] - p1[i]; V[m + 6 + i] = n1[i]; V[m + 9 + i] = n2[i] - n1[i];
    }
  }

  private evalTracks(tt: number, intensity: number, sampler: SurfaceSampler, out: InstanceBuffers, n: number): number {
    const L = this.loopTicks, rate = this.tickRate, copies = this.copies, cap = out.capacity;
    const { t0: T0, t1: T1, flags: trackFlags, id: trackId } = this.file.tracks, D = this.lastDir;
    const { posRadius: PR, normalStretch: NS, dirPend: DP, misc: M, id: ids, kind, time, source, anchorTri, anchorUV } = out;
    const cutTicks = CUT_FADE_SECONDS * rate;
    // support immobile : la surface d'un segment reste valable d'une image à l'autre ; support animé : elle est relue à chaque image
    const fixed = sampler instanceof ProxySampler;
    if (this.segSampler !== sampler) { this.segSampler = sampler; this.segTag.fill(-1); }
    const K = this.file.keys, S = this.seg, V = this.move, tag = this.segTag, key = this.segKey;
    const { width, start, track, seat } = this.index, b = Math.floor(tt / width);
    for (let q = start[b], end = start[b + 1]; q < end && n < cap; q++) {
      const j = track[q], t0 = T0[j], t1 = T1[j];
      let c = tt >= t0 ? 0 : Math.ceil((t0 - tt) / L);
      for (let tk = tt + c * L; tk < t1 && n < cap; c++, tk += L) {
        const rel = tk - t0, slot = j * copies + c, e = seat[slot], o = e * SEG;
        // emplacement stable au raccord pour l'identité et lastDir (lot 7.1b piste 6c)
        const stableSlot = j * copies + this.stableCopySlot(c);
        if (tag[e] !== stableSlot || rel < S[o + 17] || rel >= S[o + 18]) {
          key[e] = this.keyAt(j, key[e], rel); tag[e] = stableSlot;
          this.loadKeys(j, key[e], e);
          if (fixed) this.loadSurface(key[e], stableSlot, e, sampler);
        }
        const ka = S[o + 17], f = (rel - ka) / (S[o + 18] - ka);
        const rank = (S[o + 9] + S[o + 10] * f) / 255;
        if (rank >= intensity) continue;
        if (!fixed) this.loadSurface(key[e], stableSlot, e, sampler);
        let radius = ((S[o + 11] + S[o + 12] * f) * 1e-6);
        const stretch = 1 + (S[o + 13] + S[o + 14] * f) / 64;
        const pend = (S[o + 15] + S[o + 16] * f) / 255;
        const i = n++, w = i * 4;
        if (S[o + 21] === 0) {
          PR[w] = S[o]; PR[w + 1] = S[o + 1]; PR[w + 2] = S[o + 2];
          DP[w] = S[o + 3]; DP[w + 1] = S[o + 4]; DP[w + 2] = S[o + 5];
          NS[w] = S[o + 6]; NS[w + 1] = S[o + 7]; NS[w + 2] = S[o + 8];
          if (anchorTri) anchorTri[i] = K.tri[key[e]];
          if (anchorUV) { anchorUV[i * 2] = S[o + 22]; anchorUV[i * 2 + 1] = S[o + 23]; }
        } else {
          const m = e * MOVE, ex = V[m + 3], ey = V[m + 4], ez = V[m + 5];
          let nx = V[m + 6] + V[m + 9] * f, ny = V[m + 7] + V[m + 10] * f, nz = V[m + 8] + V[m + 11] * f;
          const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1; nx /= nl; ny /= nl; nz /= nl;
          // direction : du point de la clé vers celui de la suivante, dans le plan tangent ; sinon la précédente
          const ds = stableSlot * 3, dn = ex * nx + ey * ny + ez * nz;
          let dx = ex - dn * nx, dy = ey - dn * ny, dz = ez - dn * nz;
          const dl = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (dl > 1e-9) { dx /= dl; dy /= dl; dz /= dl; D[ds] = dx; D[ds + 1] = dy; D[ds + 2] = dz; }
          else if (D[ds] === D[ds]) { dx = D[ds]; dy = D[ds + 1]; dz = D[ds + 2]; }
          else { dx = 0; dy = -1; dz = 0; }
          PR[w] = V[m] + ex * f; PR[w + 1] = V[m + 1] + ey * f; PR[w + 2] = V[m + 2] + ez * f;
          DP[w] = dx; DP[w + 1] = dy; DP[w + 2] = dz;
          NS[w] = nx; NS[w + 1] = ny; NS[w + 2] = nz;
          // point d'appui : interpolé dans un même triangle, sinon celui de la clé la plus proche
          const k = key[e], tri1 = K.tri[k], tri2 = K.tri[k + 1], sameTri = tri1 === tri2, first = f < 0.5;
          if (anchorTri) anchorTri[i] = sameTri || first ? tri1 : tri2;
          if (anchorUV) {
            const u1 = V[m + 12], v1 = V[m + 13], u2 = V[m + 14], v2 = V[m + 15];
            anchorUV[i * 2] = sameTri ? u1 + (u2 - u1) * f : (first ? u1 : u2);
            anchorUV[i * 2 + 1] = sameTri ? v1 + (v2 - v1) * f : (first ? v1 : v2);
          }
        }
        const flags = trackFlags[j];
        if ((flags & TRACK_CUT) !== 0) radius *= Math.min(1, (t1 - tk) / cutTicks);
        if ((flags & TRACK_FADE_IN) !== 0) radius *= Math.min(1, (tk - t0 + 1) / cutTicks);
        PR[w + 3] = radius; NS[w + 3] = stretch; DP[w + 3] = pend;
        M[w] = Math.min(1, (intensity - rank) / RANK_FADE); M[w + 1] = 0; M[w + 2] = S[o + 19];
        M[w + 3] = S[o + 20] === 0 ? 0 : Math.min(0.45, 0.24 * (stretch - 1));
        ids[i] = trackId[j]; kind[i] = 0; time[i] = tk;
        if (source) source[i] = stableSlot;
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

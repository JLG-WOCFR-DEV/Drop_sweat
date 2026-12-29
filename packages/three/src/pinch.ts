// Col d'une goutte qui se détache (lot 6.4d.3, docs/SHAPE.md « Col ») : passe facultative sur les instances déjà évaluées.
// Le fichier donne à l'avance le départ de chaque arc : la goutte s'étire avant, un col la relie à son reliquat, puis se rompt.
// Port C++ : DropSweatPinch.cpp. Ces durées sont une exagération artistique, pas un calcul physique.
import type { DsweatFile, InstanceBuffers, SurfaceSampler, TrackEvaluator } from '@drop-sweat/format';
import { DRIP_RATIO, ProxySampler, RANK_FADE, shapeSeed } from '@drop-sweat/format';
import { dropShapeConsts, type DropShapeInstance, type DropShapeParams } from './dropShape.ts';

/** Phases, en multiples de la durée du col : étirement avant le départ (au plus, au moins), retour sur la trajectoire, arrondi, rétraction. */
const STRETCH = 2.25, STRETCH_MIN = 1, HOLD = 3, ROUND = 1.5, RETRACT = 2;
/** rayon de la boule naissante (part du rayon final), distance de la boule entière au support (en rayons), étirement de la boule à la rupture, pendance au plus */
const BUD = 0.25, CLEAR = 0.95, PULL = 1.25, PEND_MAX = 3.6;

/** Chaque arc et la goutte qui l'a lâché, triés par piste. */
interface Links {
  count: number; arc: Uint32Array; track: Uint32Array;
  /** première clé du reliquat */
  key: Uint32Array;
  /** départ de l'arc, dans l'horloge de la piste */
  tick: Uint32Array;
  /** attente avant le départ, à moins d'un rayon du point de chute (ticks, support au repos) */
  hang: Uint32Array;
  /** liens de la piste j : trackStart[j] à trackStart[j + 1] ; lien d'un arc, ou −1 */
  trackStart: Uint32Array; ofArc: Int32Array;
}
const cache = new WeakMap<DsweatFile, Links>();

export function pinchLinks(f: DsweatFile, loopTicks: number): Links {
  const known = cache.get(f);
  if (known) return known;
  const { tracks: T, keys: K, arcs: A } = f, byTick = new Map<number, number[]>();
  for (let a = 0; a < A.count; a++) {
    const t = A.t0[a] % loopTicks, l = byTick.get(t);
    if (l) l.push(a); else byTick.set(t, [a]);
  }
  const rest = ProxySampler.fromFile(f), P = new Float64Array(3), Q = new Float64Array(3);
  const rows: [number, number, number, number, number][] = [], trackStart = new Uint32Array(T.count + 1), ofArc = new Int32Array(A.count).fill(-1);
  const at = (a: number, k: number) => A.tri[a] === K.tri[k] && Math.abs(A.u[a] * 65535 - K.u[k]) < 1.5 && Math.abs(A.v[a] * 65535 - K.v[k]) < 1.5;
  for (let j = 0; j < T.count; j++) {
    for (let k = T.keyStart[j] + 1, end = T.keyStart[j] + T.keyCount[j]; k < end; k++) {
      if (K.tick[k] - K.tick[k - 1] !== 1 || K.radius[k] === 0 || K.radius[k] >= DRIP_RATIO * K.radius[k - 1]) continue;
      const tick = T.t0[j] + K.tick[k];
      const a = byTick.get(tick % loopTicks)?.find((c) => ofArc[c] < 0 && (at(c, k - 1) || at(c, k)));
      if (a === undefined) continue;
      let hang = 0;
      rest.position(K.tri[k - 1], K.u[k - 1] / 65535, K.v[k - 1] / 65535, P);
      for (let b = k - 1; b >= T.keyStart[j]; b--) {
        rest.position(K.tri[b], K.u[b] / 65535, K.v[b] / 65535, Q);
        if (Math.hypot(Q[0] - P[0], Q[1] - P[1], Q[2] - P[2]) > K.radius[k - 1] * 1e-6) break;
        hang = K.tick[k] - K.tick[b];
      }
      ofArc[a] = rows.length;
      rows.push([a, j, k, tick, hang]);
    }
    trackStart[j + 1] = rows.length;
  }
  const col = (i: number) => Uint32Array.from(rows, (r) => r[i]);
  const links = { count: rows.length, arc: col(0), track: col(1), key: col(2), tick: col(3), hang: col(4), trackStart, ofArc };
  cache.set(f, links);
  return links;
}

const smooth = (x: number) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

export class PinchRelease {
  /** durée du col (s) ; 0 : aucun effet. Valeur conseillée : 0,04 */
  seconds = 0;
  /** forme des gouttes, celle du matériau */
  readonly shape: DropShapeParams;
  private readonly ev: TrackEvaluator;
  /** lus au premier usage ; le lecteur les calcule au chargement, sauf si le col est coupé */
  private links!: Links;
  /** étirement de chaque lien (ticks) pour la durée `usableFor` ; 0 : chute dessinée sans col */
  private stretch!: Float64Array;
  private usableFor = 0;
  private readonly P = new Float64Array(3);
  private readonly N = new Float64Array(3);
  private readonly G = new Float64Array(3);
  /** boule courante, depuis l'ancre : centre, axe, étirement, rayon */
  private readonly C = new Float64Array(3);
  private readonly D = new Float64Array(3);
  private S = 1;
  private R = 0;
  private readonly tip = new Float64Array(3);
  private readonly inst: DropShapeInstance = { a: 0, seed: 0.5, stretch: 1, pend: 0, asym: 0, falling: false, gT: 0, gB: 0, gN: 0 };

  constructor(ev: TrackEvaluator, shape: DropShapeParams) {
    this.ev = ev; this.shape = shape;
  }

  /**
   * Liens dessinés : toutes les phases tiennent dans la vie du reliquat et de la chute, sans chevaucher la chute d'avant, et la
   * goutte pend déjà au début de l'étirement. Une goutte qui arrive en courant et tombe aussitôt reste sans col.
   */
  private select(p: number): void {
    this.links ??= pinchLinks(this.ev.file, this.ev.loopTicks);
    this.stretch ??= new Float64Array(this.links.count);
    const { count, arc, track, tick, hang } = this.links, { tracks: T, arcs: A } = this.ev.file;
    this.usableFor = p;
    for (let l = 0; l < count; l++) {
      const j = track[l], s = Math.min(STRETCH * p, hang[l]);
      this.stretch[l] = s >= STRETCH_MIN * p && A.duration[arc[l]] >= HOLD * p && T.t1[j] - tick[l] >= (1 + RETRACT) * p
        && (l === 0 || track[l - 1] !== j || tick[l] - tick[l - 1] >= (1 + RETRACT) * p + s) ? s : 0;
    }
  }

  /** Nombre de chutes dessinées avec un col, pour la durée courante. */
  get usableCount(): number {
    this.select(this.seconds * this.ev.tickRate);
    return this.stretch.reduce((c, s) => c + (s > 0 ? 1 : 0), 0);
  }

  /** Pointe d'une goutte posée (forme de docs/SHAPE.md à s = 0), depuis son point d'appui, pour la normale `N` et la gravité `G`. */
  private apex(a: number, seed: number, pend: number, out: Float64Array): number {
    const N = this.N, G = this.G, i = this.inst;
    const gn = N[0] * G[0] + N[1] * G[1] + N[2] * G[2];
    i.a = a; i.seed = seed; i.pend = pend; i.gN = gn; i.gT = Math.sqrt(Math.max(0, 1 - gn * gn));
    const c = dropShapeConsts(i, this.shape), z = c.h1 * (1 + c.eN), d = i.gT > 1e-9 ? (c.k * z + c.eT * c.h1) / i.gT : 0;
    for (let x = 0; x < 3; x++) out[x] = N[x] * z + (G[x] - gn * N[x]) * d;
    return c.h1;
  }

  /** Boule à `q` durées de col du départ ; `e` : avancée de l'étirement ; `tip` : pointe de la goutte entière. */
  private bulb(l: number, q: number, e: number, p: number): void {
    const A = this.ev.file.arcs, a = this.links.arc[l], o = a * 3, G = this.G, C = this.C, D = this.D, rate = this.ev.tickRate, r = A.radius[a] * 1e-6, N = this.N;
    // la goutte s'allonge jusqu'à ce que la boule entière tienne sous le support
    const gn = N[0] * G[0] + N[1] * G[1] + N[2] * G[2], deep = N[0] * this.tip[0] + N[1] * this.tip[1] + N[2] * this.tip[2] - gn * r;
    const low = Math.min(r, Math.max(0, CLEAR * r - deep)) * Math.max(0, gn) * (q <= 0 ? e : 1) - r;
    if (q <= 0) {
      this.R = r * (BUD + (1 - BUD) * e); this.S = 1;
      for (let x = 0; x < 3; x++) { C[x] = this.tip[x] + G[x] * (low + r - this.R); D[x] = G[x]; }
      return;
    }
    // temps retenu : départ sans vitesse, retour sur la trajectoire du fichier à HOLD durées
    const x5 = Math.min(1, q / HOLD), w = q < HOLD ? (HOLD * p * x5 * x5 * (2 - x5)) / rate : (q * p) / rate, back = 1 - smooth(x5);
    let vl = 0;
    for (let x = 0; x < 3; x++) {
      C[x] = A.offset[o + x] + A.v0[o + x] * w + 0.5 * A.g[o + x] * w * w + (this.tip[x] + G[x] * low - A.offset[o + x]) * back;
      D[x] = A.v0[o + x] + A.g[o + x] * (w + 0.5 / rate); vl += D[x] * D[x];
    }
    const sp = Math.sqrt(vl), turn = smooth(q / (1 + ROUND)), round = smooth((q - 1) / ROUND);
    let dl = 0;
    for (let x = 0; x < 3; x++) { D[x] = G[x] * (1 - turn) + (sp > 0 ? D[x] / sp : G[x]) * turn; dl += D[x] * D[x]; }
    dl = Math.sqrt(dl) || 1;
    for (let x = 0; x < 3; x++) D[x] /= dl;
    const pull = 1 + (PULL - 1) * smooth(q), free = 1 + Math.min(1.5, sp * 0.4);
    this.S = pull + (free - pull) * round;
    // tirée à volume constant
    this.R = r * (Math.pow(pull, -1 / 3) * (1 - round) + round);
  }

  /** Pendance qui amène la pointe du reliquat (rayon `a`) dans la boule courante, au contact à la rupture. */
  private reach(a: number, seed: number, q: number): number {
    const N = this.N, G = this.G, C = this.C, t = this.P;
    const h1 = this.apex(a, seed, 0, t), gn = N[0] * G[0] + N[1] * G[1] + N[2] * G[2], up = Math.max(0, gn);
    const goal = C[0] * G[0] + C[1] * G[1] + C[2] * G[2] - this.R * this.S * smooth(q);
    const rest = t[0] * G[0] + t[1] * G[1] + t[2] * G[2];
    return Math.min(PEND_MAX, Math.max(0, (goal - rest) / Math.max(1e-9, 1.2 * h1 * (up * up + 1 - gn * gn))));
  }

  private gravity(a: number): void {
    const g = this.ev.file.arcs.g, o = a * 3, l = Math.hypot(g[o], g[o + 1], g[o + 2]) || 1;
    this.G[0] = g[o] / l; this.G[1] = g[o + 1] / l; this.G[2] = g[o + 2] / l;
  }

  /** Reprend les `n` instances de `out` ; renvoie le nouveau nombre (boules naissantes ajoutées à la fin, dans la capacité). */
  apply(out: InstanceBuffers, n: number, intensity: number, sampler: SurfaceSampler): number {
    const p = this.seconds * this.ev.tickRate;
    if (!(p > 0) || !out.source) return n;
    if (this.usableFor !== p) this.select(p);
    const { arc, key, tick, trackStart, ofArc } = this.links, { tracks: T, keys: K, arcs: A } = this.ev.file, copies = this.ev.copies;
    const { posRadius: PR, normalStretch: NS, dirPend: DP, misc: M, source, time, kind } = out, { P, N, C, D, tip } = this;
    let m = n;
    for (let i = 0; i < n; i++) {
      const w = i * 4, s = Math.floor(source[i] / copies);
      if (kind[i] === 1) {
        // goutte en vol : retenue, étirée, puis rendue à sa trajectoire
        const j = s - T.count, l = ofArc[j];
        if (l < 0 || this.stretch[l] === 0) continue;
        const q = (time[i] - A.t0[j]) / p;
        if (q >= HOLD) continue;
        this.gravity(j);
        sampler.normal(A.tri[j], A.u[j], A.v[j], N);
        const k = key[l] - 1;
        this.apex(K.radius[k] * 1e-6, shapeSeed(T.id[this.links.track[l]]), K.pend[k] / 255, tip);
        this.bulb(l, Math.max(q, 1e-6), 1, p);
        sampler.position(A.tri[j], A.u[j], A.v[j], P);
        for (let x = 0; x < 3; x++) { PR[w + x] = P[x] + C[x]; NS[w + x] = D[x]; }
        PR[w + 3] = this.R; NS[w + 3] = this.S;
        continue;
      }
      // goutte posée : le lien dont la fenêtre contient cet instant
      let l = trackStart[s];
      const end = trackStart[s + 1];
      while (l < end && (this.stretch[l] === 0 || time[i] >= tick[l] + (1 + RETRACT) * p)) l++;
      if (l === end || time[i] <= tick[l] - this.stretch[l]) continue;
      const a = arc[l], rank = A.rank[a] / 255;
      if (rank >= intensity) continue; // la goutte qui tombe n'est pas dessinée
      const q = (time[i] - tick[l]) / p, sq = this.stretch[l] / p, grow = smooth(1 + q / sq), k = key[l], before = q < 0, seed = M[w + 2];
      this.gravity(a);
      N[0] = NS[w]; N[1] = NS[w + 1]; N[2] = NS[w + 2];
      if (before) this.apex(PR[w + 3], seed, DP[w + 3], tip);
      else this.apex(K.radius[k - 1] * 1e-6, seed, K.pend[k - 1] / 255, tip);
      this.bulb(l, Math.min(q, 1), grow, p);
      // la base passe du rayon entier à celui du reliquat, jusqu'à la rupture
      const e = smooth((q + sq) / (sq + 1)), drop = (K.radius[k - 1] - K.radius[k]) * 1e-6;
      const radius = Math.max(0, PR[w + 3] + (before ? -drop * e : drop * (1 - e)));
      const pend = this.reach(radius, seed, Math.min(q, 1));
      const mix = before ? grow : 1 - smooth((q - 1) / RETRACT);
      PR[w + 3] = radius; DP[w + 3] += (pend - DP[w + 3]) * mix;
      if (!before || m >= out.capacity) continue;
      // boule naissante, cachée dans la goutte ; elle finit au point d'accroche de l'arc
      sampler.position(A.tri[a], A.u[a], A.v[a], P);
      const o = m * 4;
      for (let x = 0; x < 3; x++) { PR[o + x] = PR[w + x] + (P[x] - PR[w + x]) * grow + C[x]; NS[o + x] = D[x]; }
      PR[o + 3] = this.R; NS[o + 3] = this.S;
      DP[o] = 0; DP[o + 1] = 0; DP[o + 2] = 1; DP[o + 3] = 0;
      M[o] = Math.min(1, (intensity - rank) / RANK_FADE); M[o + 1] = 1; M[o + 2] = shapeSeed(A.id[a]); M[o + 3] = 0;
      out.id[m] = A.id[a]; kind[m] = 1; time[m] = A.t0[a] + time[i] - tick[l]; source[m] = this.ev.upcomingArcSource(a);
      if (out.anchorTri) out.anchorTri[m] = -1;
      if (out.anchorUV) { out.anchorUV[m * 2] = 0; out.anchorUV[m * 2 + 1] = 0; }
      m++;
    }
    return m;
  }
}

/**
 * Transition d'absorption des fusions, au rendu seulement (le solveur fond deux gouttes en un tick et n'en dépend pas).
 *
 * Durée : `DropParams.mergeBlend` secondes (défaut 0,1) quand la survivante est immobile après la fusion, raccourcie
 * linéairement avec sa vitesse, nulle (fusion instantanée) à partir de `MERGE_BLEND_SPEED` (5 cm/s). Une goutte
 * rapide qui en ramasse une autre la recouvre en un ou deux ticks : l'absorption instantanée ne se voit pas, alors
 * qu'un fantôme resterait en arrière d'elle. Une goutte lente qui touche une voisine, ou deux gouttes immobiles qui
 * grossissent jusqu'à se toucher, montrent la transition, et la survivante avance assez peu pendant celle-ci pour
 * couvrir le trajet du fantôme. Pendant la transition :
 * - la goutte absorbée reste affichée comme un fantôme qui glisse vers le point où était la survivante à la fusion
 *   (interpolation linéaire de la position) en rétrécissant linéairement jusqu'à un rayon nul. Cible fixe : deux clés
 *   du fichier la représentent exactement ;
 * - la survivante affiche son rayon vrai diminué d'un déficit qui décroît linéairement jusqu'à zéro : au départ, le
 *   rayon affiché est celui d'avant la fusion. Le déficit est retranché au rayon vrai plutôt que de suivre une droite
 *   fixe, si bien qu'une perte de volume pendant la transition (arc qui se détache, perle) se voit tout de suite.
 * Une fusion en chaîne repart du rayon affiché.
 *
 * Instants : l'état du solveur après le tick `t − 1` est l'instant `t` (`sim.tick` après `step()`). Une fusion
 * pendant le pas qui mène à l'instant `m`, de durée `n` ticks, donne f = (t − m) / n : f = 0 à `m` (rendu d'avant la
 * fusion), f = 1 à `m + n` (rayon nul pour le fantôme, rayon vrai pour la survivante).
 *
 * Le même objet sert au rendu live (`fillFromSim` de @drop-sweat/three) et au bake, qui en tire les clés : le fichier
 * et le live montrent la même transition.
 */
import { RUNNING, TICK_RATE, type SimListener } from '@drop-sweat/core';

/** Durée en ticks de la transition (`DropParams.mergeBlend`, s). */
export function mergeBlendTicks(seconds: number): number { return Math.max(0, Math.round(seconds * TICK_RATE)); }
/** Étirement d'une goutte absorbée à la fin de sa transition (elle s'allonge vers la survivante). */
export const MERGE_GHOST_STRETCH = 1.6;
/** Vitesse de la survivante (m/s) à partir de laquelle la fusion reste instantanée. */
export const MERGE_BLEND_SPEED = 0.05;
const stretchOf = (sp: number) => 1 + Math.min(2.2, sp / 0.08);

/** Ce que la transition lit du solveur (`DropSim` et `WasmDropSim`). */
export interface MergeBlendSim {
  readonly tick: number;
  readonly tri: Int32Array;
  readonly u: Float64Array;
  readonly v: Float64Array;
  readonly vel: Float64Array;
  readonly vol: Float64Array;
  readonly state: Uint8Array;
  readonly id: Uint32Array;
  readonly rank: Float64Array;
  readonly pend: Float64Array;
  readonly rad: Float64Array;
  readonly birth: Int32Array;
  radiusOf(vol: number): number;
}

export interface MergeGhost {
  /** identifiant de la goutte absorbée */
  readonly id: number;
  /** instant de la fusion (f = 0) et durée de la transition en ticks (f = 1 à t0 + n) */
  readonly t0: number; readonly n: number;
  /** point de surface de l'absorbée à la fusion */
  readonly tri: number; readonly u: number; readonly v: number;
  /** rayon affiché, étirement, état en glisse, rang et pendant de l'absorbée à la fusion */
  readonly r: number; readonly str: number; readonly run: boolean; readonly rank: number; readonly pend: number;
  /** cible : point de surface de la survivante à la fusion */
  readonly tt: number; readonly tu: number; readonly tv: number;
}

export class MergeBlend {
  /** durée en ticks d'une transition à survivante immobile (0 : pas de transition) */
  readonly ticks: number;
  /** fantômes en cours (f ∈ [0, 1]), à jour après `update()` */
  readonly ghosts: MergeGhost[] = [];
  private readonly sim: MergeBlendSim;
  /** survivantes en rampe : emplacement → identifiant, déficit de rayon à la fusion, instant de la fusion, durée */
  private readonly ramps = new Map<number, { id: number; d: number; t0: number; n: number }>();

  constructor(sim: MergeBlendSim, seconds: number) {
    this.sim = sim;
    this.ticks = mergeBlendTicks(seconds);
  }

  /** progression du fantôme `g` à l'instant `t` */
  progress(g: MergeGhost, t: number = this.sim.tick): number { return (t - g.t0) / g.n; }

  /** durée de la transition (ticks) pour une survivante de vitesse `speed` (m/s) */
  durationFor(speed: number): number { return Math.round(this.ticks * Math.max(0, 1 - speed / MERGE_BLEND_SPEED)); }

  /** Rayon affiché de la goutte `i`, de volume `vol`, à l'instant `t`. */
  radiusAt(i: number, vol: number, t: number): number {
    const r = this.sim.radiusOf(vol);
    if (!this.ramps.size) return r;
    const q = this.ramps.get(i);
    if (!q) return r;
    const f = (t - q.t0) / q.n;
    if (q.id !== this.sim.id[i] || f >= 1) { this.ramps.delete(i); return r; }
    return Math.max(0, r - q.d * (1 - Math.max(0, f)));
  }

  /** vrai si au moins une goutte survivante a une rampe de rayon en cours */
  get hasRamps(): boolean { return this.ramps.size > 0; }

  /** Rayon affiché de la goutte vivante `i` à l'instant courant (`sim.rad[i]` évite `dCbrt` hors fusion). */
  displayRadius(i: number): number {
    const r = this.sim.rad[i];
    if (!this.ramps.size) return r;
    const q = this.ramps.get(i);
    if (!q) return r;
    const f = (this.sim.tick - q.t0) / q.n;
    if (q.id !== this.sim.id[i] || f >= 1) { this.ramps.delete(i); return r; }
    return Math.max(0, r - q.d * (1 - Math.max(0, f)));
  }

  /** `SimListener.onMerge` : appelé par le solveur après `vol[s] = vs + vk`, avant la mort de `k`. */
  onMerge(s: number, k: number): void {
    const sim = this.sim;
    // vitesse de la survivante après la fusion (moyenne pondérée par les volumes, calculée par le solveur)
    const sx = sim.vel[s * 3], sy = sim.vel[s * 3 + 1], sz = sim.vel[s * 3 + 2];
    const n = this.durationFor(Math.sqrt(sx * sx + sy * sy + sz * sz));
    // rapide : fusion instantanée, la rampe en cours de la survivante continue
    if (n <= 0) { this.ramps.delete(k); return; }
    const m = sim.tick + 1, vk = sim.vol[k];
    const pre = this.radiusAt(s, sim.vol[s] - vk, m), rk = this.radiusAt(k, vk, m);
    this.ramps.delete(k);
    this.ramps.set(s, { id: sim.id[s], d: Math.max(0, sim.radiusOf(sim.vol[s]) - pre), t0: m, n });
    if (sim.birth[k] === sim.tick) return; // née pendant ce pas : jamais affichée
    const vx = sim.vel[k * 3], vy = sim.vel[k * 3 + 1], vz = sim.vel[k * 3 + 2], run = sim.state[k] === RUNNING;
    this.ghosts.push({
      id: sim.id[k], t0: m, n, tri: sim.tri[k], u: sim.u[k], v: sim.v[k],
      r: rk, str: run ? stretchOf(Math.hypot(vx, vy, vz)) : 1, run, rank: sim.rank[k], pend: sim.pend[k],
      tt: sim.tri[s], tu: sim.u[s], tv: sim.v[s],
    });
  }

  /** À l'instant courant : fantômes terminés (f > 1) retirés. */
  update(): void {
    const G = this.ghosts, t = this.sim.tick;
    let w = 0;
    for (let j = 0; j < G.length; j++) if (t - G[j].t0 <= G[j].n) G[w++] = G[j];
    G.length = w;
  }

  /** Écouteur prêt à brancher, composé avec `extra` (dépôts d'humidité, etc.). */
  listener(extra: SimListener = {}): SimListener {
    return { ...extra, onMerge: (s, k) => { extra.onMerge?.(s, k); this.onMerge(s, k); } };
  }
}

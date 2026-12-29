/**
 * Enregistrement d'une boucle sans raccord (PLAN §6.1, §6.2) et assemblage du fichier `.dsweat`.
 *
 * Conventions de temps (voir docs/FORMAT.md) : l'état du solveur après `step()` au tick N représente l'instant N.
 * Une goutte née pendant le pas k apparaît à k + 1 ; une goutte morte pendant le pas k a sa dernière image à k
 * (`t1 = k + 1`, exclu). Un arc parti pendant le pas k a `t0 = k` (s = 0 à cet instant).
 *
 * Fenêtre : les pistes dont l'apparition tombe dans ]0, T] (pas start … start + T − 1) et les arcs partis dans
 * [0, T[. Une apparition à T est ramenée à 0 (même instant de boucle). Les gouttes héritées de la période précédente
 * ne sont pas enregistrées : elles sont représentées par la suite des pistes nées dans la période (copie k = 1 de la
 * règle de visibilité), simulées au-delà de T.
 */
import {
  DropSim, DEAD, RUNNING, loopTicksOf, fingerprint, TICK_RATE,
  type DropParams, type Proxy, type SimListener,
} from '@drop-sweat/core';
import {
  createTrackTable, createKeyTable, createArcTable, encodeDsweat, TRACK_CUT, TRACK_FROM_ARC, TRACK_LOOPED, TRACK_FADE_IN, ARC_LANDED, NO_TRI,
  quantRadius, quantBary, quantUnit8, quantStretch, type DsweatFile,
} from '@drop-sweat/format';
import { WetMapRasterizer } from './WetMapRasterizer.ts';
import { poseTiming, poseTimeAt, type PoseSource } from './pose.ts';
import { MergeBlend, MERGE_GHOST_STRETCH, type MergeGhost } from './mergeBlend.ts';

export interface BakeOptions {
  /** résolution de la carte d'humidité (0 = pas de carte) */
  wetRes?: number;
  /** mètres par unité d'UV (métadonnée de l'atlas) */
  metersPerUV?: number;
  /** limite de durée d'une piste en boucle exacte, en périodes (au-delà : coupée) */
  maxTrackPeriods?: number;
  onProgress?: (msg: string) => void;
  /** support animé (étape 4.2) : pose lue avant chaque tick, clip calé sur la période de forçage (voir pose.ts) */
  pose?: PoseSource;
  /** canal d'UV du maillage de rendu qui porte les UV du proxy (étape 4.3 : 1 = atlas dédié aux traînées) */
  uvChannel?: 0 | 1;
  /**
   * Solveur à utiliser (étape 4.6) : par défaut `DropSim` (TypeScript). `WasmDropSim` de `@drop-sweat/sim-wasm`
   * (portage Rust) donne le même fichier au bit près, plus vite.
   */
  createSim?: (px: Proxy, params: Partial<DropParams>) => BakeSim;
}

/** Ce que le bake utilise du solveur : `DropSim` et `WasmDropSim` le fournissent tous deux. */
export interface BakeSim {
  readonly p: DropParams;
  readonly tick: number;
  readonly cap: number;
  readonly arcCap: number;
  readonly used: number;
  readonly alive: number;
  readonly arcUsed: number;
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
  readonly arcP0: Float64Array;
  readonly arcV0: Float64Array;
  readonly arcVol: Float64Array;
  readonly arcRank: Float64Array;
  readonly arcId: Uint32Array;
  readonly gravity: readonly number[];
  listener: SimListener | null;
  step(): void;
  setPose(deformed: ArrayLike<number> | null): void;
  resetForcing(): void;
  loopHash(): number;
  radiusOf(vol: number): number;
  position(i: number, out: number[] | Float64Array): void;
  /** libère les ressources du solveur (module WebAssembly) ; facultatif */
  dispose?(): void;
}

export interface BakeReport {
  kind: 'exact' | 'approx';
  periods: number;
  /** nombre de périodes de forçage dans la boucle (exacte) */
  cycle: number;
  /** pistes coupées (fondu) */
  stitched: number;
  /** pistes bouclées (boucle approchée : gouttes immobiles sur toute la dernière période) */
  looped: number;
  loopTicks: number;
  tracks: number;
  keys: number;
  arcs: number;
  maxConcurrent: number;
  bytes: number;
  ms: number;
  hashes: number[];
  /** support animé : nom du clip, durée (s), nombre de clips par période, étirement du temps du clip */
  pose?: { clip: string; duration: number; cycles: number; stretch: number };
}

export interface BakeResult {
  file: DsweatFile; bytes: Uint8Array; report: BakeReport; raster: WetMapRasterizer | null;
  /** par piste / arc du fichier : tick relatif (depuis le début de l'enregistrement) de son temps 0 ; outillage et tests */
  trackOffset: Int32Array; arcOffset: Int32Array;
}

/** Étirement affiché d'une goutte en glisse (identique au Studio live). */
export function stretchOfSpeed(sp: number): number { return 1 + Math.min(2.2, sp / 0.08); }

export function bakeLoop(px: Proxy, params: Partial<DropParams>, opts: BakeOptions = {}): BakeResult {
  const t0ms = performance.now();
  const log = opts.onProgress ?? (() => {});
  const sim: BakeSim = opts.createSim ? opts.createSim(px, params) : new DropSim(px, params);
  const p = sim.p;
  const P = loopTicksOf(p.loopDuration); // période du forçage
  const keyInterval = Math.max(1, Math.floor(TICK_RATE / p.keyRate + 0.5));
  // support animé : pose de l'instant `tick` (début du pas) appliquée avant chaque `step()`
  const pose = opts.pose ?? null;
  const timing = pose ? poseTiming(pose.duration, P / TICK_RATE) : null;
  const poseBuf = pose ? new Float32Array(px.nVerts * 3) : null;
  const step = pose
    ? () => { pose.sample(poseTimeAt(sim.tick, P, timing!.cycles, pose.duration), poseBuf!); sim.setPose(poseBuf); sim.step(); }
    : () => sim.step();
  if (pose && timing!.stretch !== 1) log(`clip « ${pose.name} » : ${timing!.cycles} × ${pose.duration.toFixed(3)} s par période, temps étiré de ${((timing!.stretch - 1) * 100).toFixed(2)} %`);

  // ---------------------------------------------------------------- 1. convergence
  // L'état détermine la suite : si le hachage de fin de période n égale celui de la période n − m, la dynamique
  // est entrée dans un cycle de m périodes (m = 1 : cas du PLAN §6.1). La boucle exacte dure alors m·T, bornée
  // à 60 s (et à 65 535 ticks, limite des décalages de clés).
  const maxCycle = Math.max(1, Math.min(Math.floor((60 * TICK_RATE) / P), Math.floor(65535 / P)));
  const hashes: number[] = [];
  let exact = false;
  let periods = 0;
  let cycle = 1;
  for (; periods < p.maxPeriods; periods++) {
    sim.resetForcing();
    for (let k = 0; k < P; k++) step();
    const h = sim.loopHash();
    hashes.push(h);
    log(`période ${periods + 1} : ${h.toString(16)} (${sim.alive} gouttes)`);
    const n = hashes.length - 1;
    let m = 0;
    for (let j = n - 1; j >= 0 && n - j <= maxCycle; j--) if (hashes[j] === h) { m = n - j; break; }
    if (m > 0) { exact = true; cycle = m; periods++; break; }
  }
  const T = cycle * P; // durée de la boucle enregistrée

  // ---------------------------------------------------------------- 2. enregistrement
  const start = sim.tick;
  const cap = sim.cap;
  // boucle approchée : 4T laisse aux descendances nées tard (perles, atterrissages) une vie visible complète
  const capTicks = Math.min(65535, exact ? (opts.maxTrackPeriods ?? 8) * T : 4 * T);
  // Boucle approchée : une piste plus longue que T aurait deux copies visibles ensemble (temps τ et τ + T),
  // superposées si la goutte est immobile ; elle est réduite à sa dernière période à l'assemblage (§ 3). Boucle
  // exacte : la périodicité exclut ces doublons, seule la limite des décalages de clés s'applique.
  const maxSpan = 65535;

  // pistes
  const trT0: number[] = [], trT1: number[] = [], trId: number[] = [], trFlags: number[] = [], trRank0: number[] = [];
  const trLastTick: number[] = [], trLastRad: number[] = [], trLastState: number[] = [];
  const trForce: number[] = [];
  // Transition d'absorption (mergeBlend.ts, la même que le rendu live) : rayons affichés de `blend` pour toutes les
  // gouttes ; la piste d'une absorbée reste ouverte `blend.ticks` de plus, avec une clé à la fusion et une clé finale
  // de rayon nul sur la survivante (`ghosts` : fantômes en attente de leur clé finale).
  const blend = new MergeBlend(sim, p.mergeBlend ?? 0);
  const trGhost: number[] = [];
  const ghosts: { tr: number; end: number; g: MergeGhost }[] = [];
  // compression des gouttes immobiles (« swing-door ») : pentes admissibles du rayon depuis la dernière clé
  const swLo: number[] = [], swHi: number[] = [];
  const RAD_TOL = 0.02;
  // gouttes en glisse : échantillons depuis la dernière clé [t, x, y, z, r, s]…, position monde de la clé
  const POS_TOL = 1e-4, STR_TOL = 0.1, MAX_GAP = keyInterval;
  const runBuf: number[][] = [];
  const kwX: number[] = [], kwY: number[] = [], kwZ: number[] = [], kwS: number[] = [];
  const W = [0, 0, 0];
  const world = (t: number, u: number, v: number, out: number[]) => {
    const T3 = px.tri, Pp = px.pos, a = T3[t * 3] * 3, b = T3[t * 3 + 1] * 3, c = T3[t * 3 + 2] * 3, w = 1 - u - v;
    out[0] = w * Pp[a] + u * Pp[b] + v * Pp[c]; out[1] = w * Pp[a + 1] + u * Pp[b + 1] + v * Pp[c + 1]; out[2] = w * Pp[a + 2] + u * Pp[b + 2] + v * Pp[c + 2];
  };
  // dernier échantillon (instant, tri, u, v, rayon, étirement, état, rang, pendant)
  const sTick: number[] = [], sTri: number[] = [], sU: number[] = [], sV: number[] = [], sRad: number[] = [];
  const sStr: number[] = [], sState: number[] = [], sRank: number[] = [], sPend: number[] = [];
  // clés (en ordre d'émission ; regroupées par piste à la fin)
  const kTrack: number[] = [], kTick: number[] = [], kRad: number[] = [], kTri: number[] = [], kU: number[] = [], kV: number[] = [];
  const kStr: number[] = [], kState: number[] = [], kRank: number[] = [], kPend: number[] = [];
  const trackOf = new Int32Array(cap).fill(-1);
  let openTracks = 0;

  // arcs
  const arT0: number[] = [], arDur: number[] = [], arTri: number[] = [], arU: number[] = [], arV: number[] = [];
  const arOff: number[] = [], arV0: number[] = [], arG: number[] = [], arRad: number[] = [], arRank: number[] = [];
  const arId: number[] = [], arFlags: number[] = [], arLand: number[] = [];
  const DT = 1 / TICK_RATE;
  const arcOf = new Int32Array(sim.arcCap).fill(-1);
  let openArcs = 0;

  let recording = true; // accepte de nouvelles naissances
  const raster = opts.wetRes && px.cornerUV ? new WetMapRasterizer(px, opts.wetRes, opts.wetRes, 0.002) : null;
  // en boucle approchée, les dépôts sont mis en tampon par blocs puis rastérisés uniquement sur la fenêtre gardée de
  // chaque piste (lot 7.1b piste 6a : aucun dépôt fantôme issu d'une période supprimée)
  const DEP_CHUNK = 65536;
  interface DepChunk { tr: Int32Array; rel: Int32Array; x: Float64Array; y: Float64Array; z: Float64Array; r: Float64Array; len: number; }
  const depChunks: DepChunk[] = [];
  const pushDep = (tr: number, rel: number, x: number, y: number, z: number, r: number) => {
    let ch = depChunks[depChunks.length - 1];
    if (!ch || ch.len === DEP_CHUNK) {
      ch = { tr: new Int32Array(DEP_CHUNK), rel: new Int32Array(DEP_CHUNK), x: new Float64Array(DEP_CHUNK), y: new Float64Array(DEP_CHUNK), z: new Float64Array(DEP_CHUNK), r: new Float64Array(DEP_CHUNK), len: 0 };
      depChunks.push(ch);
    }
    const i = ch.len++;
    ch.tr[i] = tr; ch.rel[i] = rel; ch.x[i] = x; ch.y[i] = y; ch.z[i] = z; ch.r[i] = r;
  };

  const pushKey = (tr: number) => {
    kTrack.push(tr); kTick.push(sTick[tr] - trT0[tr]); kRad.push(sRad[tr]); kTri.push(sTri[tr]); kU.push(sU[tr]); kV.push(sV[tr]);
    kStr.push(sStr[tr]); kState.push(sState[tr]); kRank.push(sRank[tr]); kPend.push(sPend[tr]);
    trLastTick[tr] = sTick[tr]; trLastRad[tr] = sRad[tr]; trLastState[tr] = sState[tr]; trForce[tr] = 0;
    swLo[tr] = -Infinity; swHi[tr] = Infinity;
    world(sTri[tr], sU[tr], sV[tr], W);
    kwX[tr] = W[0]; kwY[tr] = W[1]; kwZ[tr] = W[2]; kwS[tr] = sStr[tr];
    runBuf[tr] = [];
  };
  /**
   * Clé sur le dernier échantillon s'il n'en a pas (clôt un segment). Segment immobile : rayon ramené sur la droite
   * admissible la plus proche (pente bornée par les échantillons depuis la dernière clé), sans quoi la droite vers la
   * valeur exacte peut sortir de la tolérance entre les deux clés.
   */
  const flushPrev = (tr: number) => {
    if (sTick[tr] <= trLastTick[tr]) return;
    if (swLo[tr] > -Infinity || swHi[tr] < Infinity) {
      const dtp = sTick[tr] - trLastTick[tr];
      const sp = (sRad[tr] - trLastRad[tr]) / dtp;
      sRad[tr] = trLastRad[tr] + Math.min(swHi[tr], Math.max(swLo[tr], sp)) * dtp;
    }
    pushKey(tr);
  };
  const sample = (i: number, tr: number, now: number) => {
    sTick[tr] = now; sTri[tr] = sim.tri[i]; sU[tr] = sim.u[i]; sV[tr] = sim.v[i]; sRad[tr] = blend.displayRadius(i); // rayon affiché par le rendu live
    const st = sim.state[i];
    const vx = sim.vel[i * 3], vy = sim.vel[i * 3 + 1], vz = sim.vel[i * 3 + 2];
    sStr[tr] = st === RUNNING ? stretchOfSpeed(Math.sqrt(vx * vx + vy * vy + vz * vz)) : 1;
    sState[tr] = st; sRank[tr] = sim.rank[i]; sPend[tr] = sim.pend[i];
  };
  const closeTrack = (tr: number, t1: number, cut: boolean) => {
    flushPrev(tr);
    trT1[tr] = t1;
    if (cut) trFlags[tr] |= TRACK_CUT;
    openTracks--;
  };

  const listener: SimListener = {
    onBirth(i, from) {
      trackOf[i] = -1;
      // le fichier contient les lignées des gouttes émises pendant la période enregistrée : émission avant T,
      // puis toute leur descendance (perles, atterrissages, éclaboussures), quel qu'en soit l'instant. Une goutte
      // ou un arc n'y apparaît donc jamais sans son origine.
      const tracked = from === -1 ? recording : from >= 0 ? trackOf[from] >= 0 : arcOf[-2 - from] >= 0;
      if (!tracked) return;
      const tr = trT0.length;
      const appear = sim.tick + 1 - start;
      trT0.push(appear); trT1.push(0); trId.push(sim.id[i]); trFlags.push(0); trRank0.push(sim.rank[i]);
      trLastTick.push(-1); trLastRad.push(0); trLastState.push(0); trForce.push(1); swLo.push(-Infinity); swHi.push(Infinity);
      trGhost.push(0);
      kwX.push(0); kwY.push(0); kwZ.push(0); kwS.push(1); runBuf.push([]);
      sTick.push(-1); sTri.push(0); sU.push(0); sV.push(0); sRad.push(0); sStr.push(1); sState.push(0); sRank.push(0); sPend.push(0);
      trackOf[i] = tr; openTracks++;
    },
    onDeath(i) {
      const tr = trackOf[i];
      trackOf[i] = -1;
      if (tr < 0 || trGhost[tr]) return; // absorbée en transition : piste fermée par sa clé finale
      // née et morte dans le même pas : jamais visible
      if (sTick[tr] < 0) { trT1[tr] = trT0[tr]; openTracks--; return; }
      closeTrack(tr, sim.tick + 1 - start, false);
    },
    onMerge(s, k) {
      const trs = trackOf[s], trk = trackOf[k];
      if (trs >= 0) trForce[trs] = 1;
      const n0 = blend.ghosts.length;
      blend.onMerge(s, k);
      // absorbée du fichier, déjà affichée : clé à la fusion (instant m), piste prolongée jusqu'à la clé finale
      if (trk < 0 || sTick[trk] < 0 || blend.ghosts.length === n0) return;
      const g = blend.ghosts[n0], m = g.t0 - start;
      flushPrev(trk);
      sTick[trk] = m; sTri[trk] = g.tri; sU[trk] = g.u; sV[trk] = g.v; sRad[trk] = g.r;
      sStr[trk] = g.str; sState[trk] = sim.state[k]; sRank[trk] = g.rank; sPend[trk] = g.pend;
      pushKey(trk);
      trGhost[trk] = 1;
      ghosts.push({ tr: trk, end: Math.min(m + g.n, trT0[trk] + maxSpan - 1), g });
    },
    onArcStart(a, from) {
      const trf = trackOf[from];
      if (trf >= 0) trForce[trf] = 1;
      arcOf[a] = -1;
      // départ pendant le pas k : l'arc est visible à partir de l'instant k + 1 (s = DT dans le solveur). Le fichier
      // compte s depuis ce premier instant : le décalage et la vitesse absorbent ce pas.
      const k0 = sim.tick - start;
      if (trf < 0 || k0 < 0) return; // arc d'une goutte hors du fichier
      const ai = arT0.length;
      const t = sim.tri[from], u = sim.u[from], v = sim.v[from];
      const P = [0, 0, 0];
      sim.position(from, P);
      const g = sim.gravity, o = a * 3;
      arT0.push(k0 + 1); arDur.push(0); arTri.push(t); arU.push(u); arV.push(v);
      for (let c = 0; c < 3; c++) {
        arOff.push(sim.arcP0[o + c] - P[c] + sim.arcV0[o + c] * DT + 0.5 * g[c] * DT * DT);
        arV0.push(sim.arcV0[o + c] + g[c] * DT);
      }
      arG.push(g[0], g[1], g[2]);
      arId.push(sim.arcId[a]); arFlags.push(0); arLand.push(NO_TRI);
      arRad.push(Math.cbrt((3 * sim.arcVol[a]) / (4 * Math.PI))); arRank.push(sim.arcRank[a]);
      arcOf[a] = ai; openArcs++;
    },
    onArcEnd(a, landed) {
      const ai = arcOf[a];
      arcOf[a] = -1;
      if (landed >= 0 && trackOf[landed] >= 0) trFlags[trackOf[landed]] |= TRACK_FROM_ARC;
      if (ai < 0) return;
      // fin pendant le pas k' : dernier instant visible k', l'impact a lieu à k' + 1
      arDur[ai] = sim.tick + 1 - start - arT0[ai];
      if (landed >= 0) { arFlags[ai] = ARC_LANDED; arLand[ai] = sim.tri[landed]; }
      openArcs--;
    },
    onDeposit(x, y, z, r, tick, drop) {
      // dépôts des seules gouttes enregistrées : en boucle exacte, rastérisés au fil de l'eau ; en boucle approchée,
      // mis en tampon et rejoués seulement sur la fenêtre conservée [pl.t0, pl.t1[ de chaque piste (lot 7.1b piste 6a)
      if (!raster) return;
      const tr = trackOf[drop];
      if (tr < 0) return;
      const rel = tick + 1 - start;
      if (rel < 1) return;
      if (exact) raster.deposit(x, y, z, r, rel / TICK_RATE);
      else pushDep(tr, rel, x, y, z, r);
    },
  };
  sim.listener = listener;
  const endGhost = (e: (typeof ghosts)[number]) => {
    const tr = e.tr, g = e.g;
    sTick[tr] = e.end; sTri[tr] = g.tt; sU[tr] = g.tu; sV[tr] = g.tv; sRad[tr] = 0; sStr[tr] = MERGE_GHOST_STRETCH;
    pushKey(tr);
    trT1[tr] = e.end + 1; // le format veut t1 après la dernière clé : une image de rayon nul, invisible
    openTracks--;
  };

  for (let k = 0; ; k++) {
    if (k % P === 0) sim.resetForcing(); // forçage périodique, y compris au-delà de T
    if (k === T) recording = false;
    step();
    const now = sim.tick - start;
    // fantômes : cible suivie tant que la survivante vit ; clé finale (rayon nul) à la fin de la transition
    blend.update();
    if (ghosts.length) {
      let gw = 0;
      for (const e of ghosts) if (now >= e.end) endGhost(e); else ghosts[gw++] = e;
      ghosts.length = gw;
    }
    // échantillons et clés
    for (let i = 0; i < sim.used; i++) {
      const tr = trackOf[i];
      if (tr < 0) continue;
      const st = sim.state[i];
      if (st === DEAD) continue;
      const first = trLastTick[tr] < 0;
      const disc = !first && (trForce[tr] === 1 || st !== sState[tr]);
      if (disc) flushPrev(tr);
      else if (!first && st !== RUNNING) {
        // immobile : le rayon entre deux clés est interpolé linéairement ; une clé n'est posée (sur l'échantillon
        // précédent) que lorsque plus aucune droite issue de la dernière clé ne passe à RAD_TOL près de tous
        // les échantillons depuis cette clé
        const r = blend.displayRadius(i), tol = RAD_TOL * r;
        let dt = now - trLastTick[tr];
        let lo = Math.max(swLo[tr], (r - tol - trLastRad[tr]) / dt), hi = Math.min(swHi[tr], (r + tol - trLastRad[tr]) / dt);
        if (lo > hi) {
          flushPrev(tr);
          dt = now - trLastTick[tr];
          lo = (r - tol - trLastRad[tr]) / dt; hi = (r + tol - trLastRad[tr]) / dt;
        }
        swLo[tr] = lo; swHi[tr] = hi;
      } else if (!first) {
        // en glisse : la clé suivante est posée sur l'échantillon précédent dès que l'interpolation linéaire
        // (position monde, rayon, étirement) entre la dernière clé et l'échantillon courant s'écarte d'un
        // échantillon intermédiaire de plus que les tolérances, ou après MAX_GAP ticks
        sim.position(i, W);
        const r = blend.displayRadius(i);
        const vx = sim.vel[i * 3], vy = sim.vel[i * 3 + 1], vz = sim.vel[i * 3 + 2];
        const sc = stretchOfSpeed(Math.sqrt(vx * vx + vy * vy + vz * vz));
        const ta = trLastTick[tr], span = now - ta;
        const B = runBuf[tr];
        let ok = span <= MAX_GAP;
        for (let q = 0; ok && q < B.length; q += 6) {
          const f = (B[q] - ta) / span;
          const ex = kwX[tr] + f * (W[0] - kwX[tr]) - B[q + 1], ey = kwY[tr] + f * (W[1] - kwY[tr]) - B[q + 2], ez = kwZ[tr] + f * (W[2] - kwZ[tr]) - B[q + 3];
          if (ex * ex + ey * ey + ez * ez > POS_TOL * POS_TOL) ok = false;
          else if (Math.abs(trLastRad[tr] + f * (r - trLastRad[tr]) - B[q + 4]) > RAD_TOL * B[q + 4]) ok = false;
          else if (Math.abs(kwS[tr] + f * (sc - kwS[tr]) - B[q + 5]) > STR_TOL) ok = false;
        }
        if (!ok) flushPrev(tr);
        runBuf[tr].push(now, W[0], W[1], W[2], r, sc);
      }
      sample(i, tr, now);
      if (now + 1 - trT0[tr] >= maxSpan) { closeTrack(tr, now + 1, true); trackOf[i] = -1; continue; }
      const due = first || disc;
      if (due) pushKey(tr);
    }
    if (k + 1 >= T && openTracks === 0 && openArcs === 0) break;
    if (now >= capTicks) {
      for (let i = 0; i < sim.used; i++) {
        const tr = trackOf[i];
        if (tr >= 0 && sim.state[i] !== DEAD) { closeTrack(tr, now + 1, true); trackOf[i] = -1; }
      }
      for (let a = 0; a < sim.arcUsed; a++) {
        const ai = arcOf[a];
        if (ai >= 0) { arDur[ai] = now + 1 - arT0[ai]; arcOf[a] = -1; openArcs--; }
      }
      break;
    }
  }
  for (const g of ghosts) endGhost(g); // arrêt à capTicks
  ghosts.length = 0;
  sim.listener = null;
  sim.dispose?.();

  // ---------------------------------------------------------------- 3. assemblage
  // pistes visibles seulement, apparition ramenée modulo T (descendances nées après T)
  const keep: number[] = [];
  for (let tr = 0; tr < trT0.length; tr++) if (trT1[tr] > trT0[tr]) keep.push(tr);
  const keysOf: number[][] = trT0.map(() => []);
  for (let k = 0; k < kTrack.length; k++) keysOf[kTrack[k]].push(k);
  // clé brute : [tick de piste, rayon, tri, u, v, étirement, état, rang, pendant]
  type RawKey = [number, number, number, number, number, number, number, number, number];
  const rawKey = (k: number): RawKey => [kTick[k], kRad[k], kTri[k], kU[k], kV[k], kStr[k], kState[k], kRank[k], kPend[k]];
  /** état au tick de piste t, comme l'évaluateur (clé active, interpolée vers la suivante ; position d'une goutte immobile) */
  const stateAt = (ks: RawKey[], t: number): RawKey => {
    let i = 0;
    while (i + 1 < ks.length && ks[i + 1][0] <= t) i++;
    const a = ks[i], b = i + 1 < ks.length ? ks[i + 1] : a;
    const f = b[0] === a[0] ? 0 : (t - a[0]) / (b[0] - a[0]);
    return [t, a[1] + (b[1] - a[1]) * f, a[2], a[3], a[4], a[5] + (b[5] - a[5]) * f, a[6], a[7] + (b[7] - a[7]) * f, a[8] + (b[8] - a[8]) * f];
  };
  // Boucle approchée, piste plus longue que T (voir maxSpan) : seule sa dernière période est gardée, la plus visible
  // (grosse goutte, départ en glisse, traînée, mort naturelle) :
  // - bouclée si la goutte est encore là à la fin de l'enregistrement et immobile au même point sur toute cette
  //   période : visible à tout instant ; sur la dernière seconde, l'état rejoint celui du début (raccord sans saut) ;
  // - sinon fenêtre de fin de vie avec fondu d'entrée (la goutte apparaît comme une goutte de condensation).
  const BLEND = Math.min(TICK_RATE, T >> 2);
  let looped = 0;
  const plan = keep.map((tr) => {
    let ks = keysOf[tr].map(rawKey);
    let t0 = trT0[tr], t1 = trT1[tr], flags = trFlags[tr];
    if (!exact && t1 - t0 > T) {
      const w = t1 - t0 - T;
      const atW = stateAt(ks, w);
      const tail = ks.filter((k) => k[0] > w);
      const alive = (flags & TRACK_CUT) !== 0 && t1 === capTicks + 1;
      const still = alive && atW[6] !== RUNNING && tail.every((k) => k[2] === atW[2] && k[3] === atW[3] && k[4] === atW[4] && k[6] !== RUNNING);
      if (still) {
        const end = T - 1, b = end - BLEND;
        const body = tail.filter((k) => k[0] < w + b).map((k): RawKey => [k[0] - w, ...k.slice(1)] as RawKey);
        const atB = stateAt(ks, w + b);
        ks = [[0, ...atW.slice(1)] as RawKey, ...body, [b, ...atB.slice(1)] as RawKey, [end, ...atW.slice(1)] as RawKey];
        t0 += w; t1 = t0 + T; flags = (flags & ~TRACK_CUT) | TRACK_LOOPED; looped++;
      } else {
        // la clé de départ reprend le point de la clé active à w : exact si une clé tombe à w ou si la goutte ne bouge
        // pas jusqu'à la suivante ; sinon (glisse, fantôme de fusion) la fenêtre commence à la clé suivante, un peu
        // plus courte que T, plutôt que de décaler la goutte de sa vraie position
        const nx = tail[0];
        const moving = nx && !ks.some((k) => k[0] === w) && (nx[2] !== atW[2] || nx[3] !== atW[3] || nx[4] !== atW[4]);
        const w0 = moving ? nx[0] : w;
        ks = moving
          ? tail.map((k): RawKey => [k[0] - w0, ...k.slice(1)] as RawKey)
          : [[0, ...atW.slice(1)] as RawKey, ...tail.map((k): RawKey => [k[0] - w, ...k.slice(1)] as RawKey)];
        t0 += w0; flags = (flags & ~TRACK_FROM_ARC) | TRACK_FADE_IN;
      }
    }
    return { tr, ks, t0, t1, flags };
  });
  let nKeys = 0;
  for (const pl of plan) nKeys += pl.ks.length;
  const tracks = createTrackTable(plan.length);
  const keys = createKeyTable(nKeys);
  let kk = 0, stitched = 0;
  const trackOffset = new Int32Array(plan.length);
  plan.forEach((pl, j) => {
    const shift = Math.floor(pl.t0 / T) * T;
    trackOffset[j] = shift;
    tracks.t0[j] = pl.t0 - shift; tracks.t1[j] = pl.t1 - shift;
    tracks.keyStart[j] = kk; tracks.keyCount[j] = pl.ks.length;
    tracks.id[j] = trId[pl.tr]; tracks.flags[j] = pl.flags; tracks.rank0[j] = quantUnit8(trRank0[pl.tr]);
    if (pl.flags & TRACK_CUT) stitched++;
    for (const k of pl.ks) {
      keys.tick[kk] = k[0]; keys.radius[kk] = quantRadius(k[1]); keys.tri[kk] = k[2];
      keys.u[kk] = quantBary(k[3]); keys.v[kk] = quantBary(k[4]); keys.stretch[kk] = quantStretch(k[5]);
      keys.state[kk] = k[6]; keys.rank[kk] = quantUnit8(k[7]); keys.pend[kk] = quantUnit8(k[8]);
      kk++;
    }
  });
  const arcKeep: number[] = [];
  for (let a = 0; a < arT0.length; a++) if (arDur[a] > 0) arcKeep.push(a);
  const arcs = createArcTable(arcKeep.length);
  const arcOffset = new Int32Array(arcKeep.length);
  arcKeep.forEach((a, j) => {
    arcOffset[j] = arT0[a] - (arT0[a] % T);
    arcs.t0[j] = arT0[a] % T; // modulo T : arcs de descendances, apparition à T ≡ 0
    arcs.duration[j] = arDur[a]; arcs.tri[j] = arTri[a]; arcs.u[j] = arU[a]; arcs.v[j] = arV[a];
    for (let c = 0; c < 3; c++) {
      arcs.offset[j * 3 + c] = arOff[a * 3 + c]; arcs.v0[j * 3 + c] = arV0[a * 3 + c]; arcs.g[j * 3 + c] = arG[a * 3 + c];
    }
    arcs.radius[j] = quantRadius(arRad[a]); arcs.rank[j] = quantUnit8(arRank[a]);
    arcs.flags[j] = arFlags[a]; arcs.id[j] = arId[a]; arcs.landTri[j] = arLand[a];
  });

  // instances simultanées maximales sur la boucle
  const diff = new Int32Array(T + 1);
  const addSpan = (a: number, b: number) => {
    // [a, b[ en temps de piste → intervalles de τ ∈ [0, T[
    for (let k = 0; a - k * T < T && b - k * T > 0; k++) {
      const lo = Math.max(0, a - k * T), hi = Math.min(T, b - k * T);
      if (hi > lo) { diff[lo]++; diff[hi]--; }
    }
  };
  for (let j = 0; j < tracks.count; j++) addSpan(tracks.t0[j], tracks.t1[j]);
  for (let j = 0; j < arcs.count; j++) addSpan(arcs.t0[j], arcs.t0[j] + arcs.duration[j]);
  let cur = 0, maxConcurrent = 0;
  for (let t = 0; t < T; t++) { cur += diff[t]; if (cur > maxConcurrent) maxConcurrent = cur; }

  // carte d'humidité
  let wetMap: DsweatFile['wetMap'] = null, wetMean = 0;
  if (raster) {
    if (!exact && depChunks.length) {
      const keepT0 = new Int32Array(trT0.length).fill(-1);
      const keepT1 = new Int32Array(trT0.length).fill(-1);
      for (const pl of plan) { keepT0[pl.tr] = pl.t0; keepT1[pl.tr] = pl.t1; }
      for (const ch of depChunks) {
        for (let i = 0; i < ch.len; i++) {
          const tr = ch.tr[i], rel = ch.rel[i];
          if (keepT0[tr] >= 0 && rel >= keepT0[tr] && rel < keepT1[tr]) {
            raster.deposit(ch.x[i], ch.y[i], ch.z[i], ch.r[i], rel / TICK_RATE);
          }
        }
      }
      depChunks.length = 0;
    }
    raster.applyDilation();
    const { image, mean } = encodeWetMap(raster, T / TICK_RATE, p.dryTime);
    wetMap = image; wetMean = mean;
  }
  // masque d'émission (étape 4.1) : écrit seulement s'il n'est pas uniformément plein, aux dimensions de la carte
  const mask = raster ? encodeMask(px, raster) : null;

  const fp = fingerprint(px);
  const meta = {
    format: 1,
    tickRate: TICK_RATE,
    loopDuration: T / TICK_RATE,
    forcingPeriod: P,
    loopTicks: T,
    keyRate: p.keyRate,
    loop: { kind: exact ? 'exact' : 'approx', periods, stitched, looped, cycle },
    counts: { tracks: tracks.count, keys: keys.count, arcs: arcs.count, maxConcurrent },
    mesh: { nVerts: px.nVerts, nTris: px.nTris, bboxMin: fp.bboxMin, bboxMax: fp.bboxMax, hash: fp.hash },
    wetMean,
    ...(mask ? { maskMean: mask.mean } : {}),
    ...(pose ? { pose: { clip: pose.name, duration: pose.duration, cycles: timing!.cycles } } : {}),
    metersPerUV: opts.metersPerUV ?? 0,
    ...(opts.uvChannel ? { uvChannel: opts.uvChannel } : {}),
    // omettre les paramètres lents quand l'amplitude vaut 0 pour garder les fichiers existants identiques à l'octet (lot 7.1c)
    params: p.wanderSlowAmp !== 0 ? p : (({ wanderSlowAmp: _a, wanderSlowFreq: _f, ...rest }) => rest)(p),
    units: { length: 'm', radius: 'um', time: 'tick' },
  };
  const file: DsweatFile = {
    version: 1,
    metaJson: JSON.stringify(meta),
    positions: Float32Array.from(px.pos),
    indices: Uint32Array.from(px.tri),
    cornerUV: px.cornerUV ? Float32Array.from(px.cornerUV) : null,
    tracks, keys, arcs, wetMap, mask: mask?.image ?? null, extra: [],
  };
  const bytes = encodeDsweat(file);
  const report: BakeReport = {
    kind: exact ? 'exact' : 'approx', periods, cycle, stitched, looped, loopTicks: T,
    tracks: tracks.count, keys: keys.count, arcs: arcs.count, maxConcurrent, bytes: bytes.length,
    ms: performance.now() - t0ms, hashes,
    ...(pose ? { pose: { clip: pose.name, duration: pose.duration, cycles: timing!.cycles, stretch: timing!.stretch } } : {}),
  };
  log(`boucle ${report.kind}${exact ? ` (cycle de ${cycle} période${cycle > 1 ? 's' : ''})` : ''} après ${periods} périodes : ${report.tracks} pistes, ${report.keys} clés, ${report.arcs} arcs, ${(bytes.length / 1e6).toFixed(2)} Mo`);
  return { file, bytes, report, raster, trackOffset, arcOffset };
}

/**
 * Carte RGBA8 du fichier (FORMAT.md, WETM) depuis le rasteriseur (instants en secondes dans [0, T[) et
 * humidité moyenne sur la boucle (20 instants, texels couverts).
 */
export function encodeWetMap(raster: WetMapRasterizer, loopSeconds: number, dryTime: number): { image: { width: number; height: number; data: Uint8Array }; mean: number } {
  const { width, height } = raster;
  const src = raster.data;
  const data = new Uint8Array(width * height * 4);
  const q = (x: number) => { const v = Math.floor(x * 255 + 0.5); return v < 0 ? 0 : v > 255 ? 255 : v; };
  for (let i = 0; i < width * height; i++) {
    const f1 = src[i * 4 + 2], f2 = src[i * 4 + 3];
    const t1 = f1 > 0 ? (((src[i * 4] % loopSeconds) + loopSeconds) % loopSeconds) / loopSeconds : 0;
    const t2 = f2 > 0 ? (((src[i * 4 + 1] % loopSeconds) + loopSeconds) % loopSeconds) / loopSeconds : 0;
    // instants modulo T : 255 ≡ T ≡ 0
    data[i * 4] = q(t1) % 255; data[i * 4 + 1] = q(t2) % 255; data[i * 4 + 2] = q(f1); data[i * 4 + 3] = q(f2);
  }
  let sum = 0, n = 0;
  const idx = raster.texIndex;
  for (let s = 0; s < 20; s++) {
    const tau = (s / 20) * loopSeconds;
    for (let k = 0; k < idx.length; k++) {
      const o = idx[k] * 4;
      let w = 0;
      for (let pp = 0; pp < 2; pp++) {
        const f = data[o + 2 + pp] / 255;
        if (f <= 0) continue;
        const t = (data[o + pp] / 255) * loopSeconds;
        const age = (((tau - t) % loopSeconds) + loopSeconds) % loopSeconds;
        const ww = f * Math.max(0, Math.min(1, 1 - age / dryTime));
        if (ww > w) w = ww;
      }
      sum += w; n++;
    }
  }
  return { image: { width, height, data }, mean: n ? sum / n : 0 };
}

/**
 * Bloc MASK (FORMAT.md) : masque d'émission par sommet du proxy rendu en R8 dans l'atlas, mêmes texels et même marge
 * que WETM, texels hors atlas à 0. `null` si le masque vaut 1 partout (fichier identique à un bake sans masque).
 * `mean` : moyenne pondérée par l'aire des triangles.
 */
export function encodeMask(px: Proxy, raster: WetMapRasterizer): { image: { width: number; height: number; data: Uint8Array }; mean: number } | null {
  let full = true;
  for (let v = 0; v < px.nVerts; v++) if (!(px.mask[v] >= 1)) { full = false; break; }
  if (full) return null;
  const f = raster.sampleVertexField(px, px.mask, 0);
  const data = new Uint8Array(f.length);
  for (let i = 0; i < f.length; i++) { const q = Math.floor(f[i] * 255 + 0.5); data[i] = q < 0 ? 0 : q > 255 ? 255 : q; }
  let sum = 0;
  for (let t = 0; t < px.nTris; t++) sum += px.area[t] * (px.mask[px.tri[t * 3]] + px.mask[px.tri[t * 3 + 1]] + px.mask[px.tri[t * 3 + 2]]) / 3;
  return { image: { width: raster.width, height: raster.height, data }, mean: px.totalArea > 0 ? sum / px.totalArea : 0 };
}

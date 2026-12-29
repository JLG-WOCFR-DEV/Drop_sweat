import type { Proxy } from '../mesh/proxy.ts';
import { Rng, hash32 } from '../rng.ts';
import { dCos, dSin, dTan, dCbrt, dExp } from '../detmath.ts';
import { valueNoise3, periodicNoise1 } from '../noise.ts';
import { WetGrid } from './wetgrid.ts';
import { type DropParams, withDefaults } from './params.ts';

export const DEAD = 0, PINNED = 1, RUNNING = 2, HANGING = 3;
const CAT_MOVER = 1, CAT_BIG = 2;
/**
 * Les gouttes immobiles (accrochage, suspension, paires à fusionner) ne sont réévaluées qu'un tick sur
 * STATIC_PHASE (puissance de 2), en quinconce : phase = (indice + tick) mod STATIC_PHASE. Ce qui les fait
 * changer (croissance, séchage, pose) est lent ; le retard maximal est de 3 ticks (25 ms).
 */
export const STATIC_PHASE = 4;
export const TICK_RATE = 120;
export const DT = 1 / TICK_RATE;

/** Causes de disparition d'une goutte (pour l'enregistreur). */
export const DIE_MERGED = 1, DIE_EVAPORATED = 2, DIE_DETACHED = 3, DIE_CAPACITY = 4;

/**
 * Observateur facultatif : le bake s'y branche pour enregistrer pistes, clés et arcs.
 * Le solveur n'en dépend pas pour son comportement.
 */
export interface SimListener {
  /** naissance de `i` ; `from` : −1 émission, ≥ 0 goutte mère (perle, éclaboussure), ≤ −2 arc `−2 − from` (atterrissage) */
  onBirth?(i: number, from: number): void;
  onDeath?(i: number, cause: number, into: number): void;
  onMerge?(survivor: number, victim: number): void;
  onArcStart?(a: number, fromDrop: number): void;
  onArcEnd?(a: number, landedDrop: number): void;
  /** dépôt d'humidité de la goutte `drop` (points espacés le long de son trajet) */
  onDeposit?(x: number, y: number, z: number, r: number, tick: number, drop: number): void;
}

export interface VolumeLedger {
  /** volume total entré (sites + croissance + pluie) */
  emitted: number;
  /** dépôt net en film de surface (pertes de film moins perles ré-émises) */
  deposited: number;
  /** évaporation physique (phase grow) */
  evaporated: number;
  /** volume sorti du support (arcs hors délai + éclaboussures sorties par bord libre) */
  exited: number;
  /** suppressions numériques sous volMin (phase cleanup) */
  culled: number;
  /** restes d'impact non placés (splashBeads = 0 avec landKeep < 1, reliquat < 2·volMin, saturation capacité) */
  impactRemainder: number;
}

/**
 * Solveur de gouttes contraintes à la surface (PLAN §4.3–§4.5). Déterministe : pas de temps fixe,
 * ordre d'itération canonique, maths de `detmath`, générateurs `Rng` par flux.
 * Portage Rust identique au bit près : crates/drop-sweat-sim (étape 4.6). Toute modification du comportement doit y
 * être reportée (puis `pnpm build:wasm` ; packages/sim-wasm/test/parity.test.ts le vérifie).
 */
export class DropSim {
  readonly px: Proxy;
  p: DropParams;
  tick = 0;

  // ---- état des gouttes (tableaux parallèles)
  readonly cap: number;
  readonly tri: Int32Array;
  readonly u: Float64Array;
  readonly v: Float64Array;
  readonly vel: Float64Array; // 3 par goutte, tangent, repère objet (repos)
  readonly vol: Float64Array;
  readonly state: Uint8Array;
  readonly id: Uint32Array;
  readonly rank: Float64Array;
  readonly site: Int32Array;
  readonly travel: Float64Array;
  readonly nextBead: Float64Array;
  readonly lost: Float64Array;
  readonly depAcc: Float64Array;
  readonly parent: Int32Array; // goutte mère (perle) : pas de fusion tant qu'elles se touchent
  readonly birth: Int32Array;
  readonly edgeOut: Float64Array; // direction de sortie d'un bord libre (3), nulle sinon
  readonly pend: Float64Array; // 0..1 pour le rendu
  /** rayon de contact, tenu à jour à chaque changement de volume */
  readonly rad: Float64Array;
  private free: Int32Array;
  private freeTop = 0;
  /** nombre de cases utilisées (high-water mark) */
  used = 0;
  alive = 0;
  private nextId = 1;

  // ---- arcs (gouttes en chute libre)
  readonly arcCap: number;
  readonly arcAlive: Uint8Array;
  readonly arcP0: Float64Array;
  readonly arcV0: Float64Array;
  readonly arcPrev: Float64Array;
  readonly arcVol: Float64Array;
  readonly arcRank: Float64Array;
  readonly arcTick0: Int32Array;
  readonly arcTri: Int32Array; // triangle d'origine (ignoré au premier pas)
  readonly arcId: Uint32Array;
  arcUsed = 0;
  arcCount = 0;

  // ---- sites d'émission (sueur)
  siteCount = 0;
  siteTri = new Int32Array(0);
  siteU = new Float64Array(0);
  siteV = new Float64Array(0);
  siteFactor = new Float64Array(0);
  siteDrop = new Int32Array(0);
  siteWait = new Int32Array(0);
  siteMask = new Float64Array(0);

  // ---- pluie
  rainAlias: { prob: Float64Array; alias: Int32Array; tris: Int32Array; total: number } | null = null;
  exposure: Float64Array | null = null;
  rainAccum = 0;

  readonly wet: WetGrid;
  readonly ledger: VolumeLedger = { emitted: 0, deposited: 0, evaporated: 0, exited: 0, culled: 0, impactRemainder: 0 };
  readonly stats = { emitted: 0, merged: 0, detached: 0, landed: 0, beads: 0, edgeEscapes: 0, shellJumps: 0, maxCrossings: 0, rejectedRain: 0 };
  listener: SimListener | null = null;

  // ---- constantes dérivées
  private cTheta = 1;
  private kv = 1;
  private cosEdge = 0;
  private g = [0, -9.81, 0];
  private gLen = 9.81;
  /** normales de pose (si setPose) */
  private poseN: Float64Array | null = null;
  readonly vertexNormal: Float64Array;

  // ---- générateurs (un flux par usage)
  readonly rngEmit: Rng;
  readonly rngDyn: Rng;

  constructor(px: Proxy, params: Partial<DropParams> = {}, opts: { recordWet?: boolean } = {}) {
    this.px = px;
    this.p = withDefaults(params);
    const cap = (this.cap = this.p.maxDrops);
    this.tri = new Int32Array(cap); this.u = new Float64Array(cap); this.v = new Float64Array(cap);
    this.vel = new Float64Array(cap * 3); this.vol = new Float64Array(cap); this.state = new Uint8Array(cap);
    this.id = new Uint32Array(cap); this.rank = new Float64Array(cap); this.site = new Int32Array(cap).fill(-1);
    this.travel = new Float64Array(cap); this.nextBead = new Float64Array(cap); this.lost = new Float64Array(cap);
    this.depAcc = new Float64Array(cap); this.parent = new Int32Array(cap).fill(-1); this.birth = new Int32Array(cap);
    this.edgeOut = new Float64Array(cap * 3); this.pend = new Float64Array(cap); this.rad = new Float64Array(cap);
    this.free = new Int32Array(cap);
    const ac = (this.arcCap = Math.max(256, cap >> 2));
    this.arcAlive = new Uint8Array(ac); this.arcP0 = new Float64Array(ac * 3); this.arcV0 = new Float64Array(ac * 3);
    this.arcPrev = new Float64Array(ac * 3); this.arcVol = new Float64Array(ac); this.arcRank = new Float64Array(ac);
    this.arcTick0 = new Int32Array(ac); this.arcTri = new Int32Array(ac); this.arcId = new Uint32Array(ac);
    this.rngEmit = new Rng(this.p.seed, 1);
    this.rngDyn = new Rng(this.p.seed, 2);
    this.wet = new WetGrid(this.p.wetCell * 1e-3, DT, this.p.dryTime, !!opts.recordWet);
    this.vertexNormal = computeVertexNormals(px);
    this.applyParams();
    this.buildSites();
    this.buildRain();
  }

  /** Recalcule les constantes dérivées (après modification de `p` sans toucher aux sites). */
  applyParams(): void {
    const th = (this.p.contactAngle * Math.PI) / 180;
    const tau = dTan(th / 2);
    this.cTheta = (Math.PI * tau * (3 + tau * tau)) / 6;
    this.kv = 1 - dExp(-DT / Math.max(1e-6, this.p.velTau));
    this.cosEdge = dCos((this.p.edgeAngle * Math.PI) / 180);
    this.setGravity(this.p.gravity[0], this.p.gravity[1], this.p.gravity[2]);
    this.wet.dryTime = this.p.dryTime;
  }

  /** Gravité courante (repère objet, repos) ; c'est aussi celle des arcs. */
  get gravity(): readonly number[] { return this.g; }

  setGravity(x: number, y: number, z: number): void {
    this.g[0] = x; this.g[1] = y; this.g[2] = z;
    this.gLen = Math.sqrt(x * x + y * y + z * z);
  }

  /** Pose animée : positions déformées du proxy (3 par sommet) ou null pour revenir au repos. */
  setPose(deformed: ArrayLike<number> | null): void {
    if (!deformed) { this.poseN = null; return; }
    const px = this.px, nT = px.nTris;
    const N = this.poseN ?? (this.poseN = new Float64Array(nT * 3));
    for (let t = 0; t < nT; t++) {
      const a = px.tri[t * 3] * 3, b = px.tri[t * 3 + 1] * 3, c = px.tri[t * 3 + 2] * 3;
      const ux = deformed[b] - deformed[a], uy = deformed[b + 1] - deformed[a + 1], uz = deformed[b + 2] - deformed[a + 2];
      const vx = deformed[c] - deformed[a], vy = deformed[c + 1] - deformed[a + 1], vz = deformed[c + 2] - deformed[a + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      nx /= l; ny /= l; nz /= l;
      // gravité exprimée dans le repère déformé puis ramenée au repère de repos :
      // on stocke la gravité effective g' = a·e1 + b·e2 + c·n (calculée dans gravityAt)
      const ul = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1;
      const e1x = ux / ul, e1y = uy / ul, e1z = uz / ul;
      const e2x = ny * e1z - nz * e1y, e2y = nz * e1x - nx * e1z, e2z = nx * e1y - ny * e1x;
      const gx = this.g[0], gy = this.g[1], gz = this.g[2];
      const ga = gx * e1x + gy * e1y + gz * e1z, gb = gx * e2x + gy * e2y + gz * e2z, gc = gx * nx + gy * ny + gz * nz;
      const o = t * 3;
      N[o] = ga * px.e1[o] + gb * px.e2[o] + gc * px.n[o];
      N[o + 1] = ga * px.e1[o + 1] + gb * px.e2[o + 1] + gc * px.n[o + 1];
      N[o + 2] = ga * px.e1[o + 2] + gb * px.e2[o + 2] + gc * px.n[o + 2];
    }
  }

  /** Gravité de pose déjà calculée par triangle (3 par triangle, repère de repos) ; évite un second parcours des triangles. */
  setPoseGravity(poseG: Float64Array | null): void {
    this.poseN = poseG;
  }

  /** Gravité effective dans le repère de repos du triangle t. */
  private gravityAt(t: number, out: number[]): void {
    if (this.poseN) { out[0] = this.poseN[t * 3]; out[1] = this.poseN[t * 3 + 1]; out[2] = this.poseN[t * 3 + 2]; return; }
    out[0] = this.g[0]; out[1] = this.g[1]; out[2] = this.g[2];
  }

  // =====================================================================
  // Sites d'émission (PLAN §4.2.5) : disque de Poisson par lancer de fléchettes
  // =====================================================================
  buildSites(): void {
    const p = this.p, px = this.px;
    if (p.mode === 'rain' || px.nTris === 0) { this.siteCount = 0; return; }
    // table cumulée aire × masque moyen ; l'effectif voulu suit la surface réellement masquée (lot 7.1b)
    const cdf = new Float64Array(px.nTris);
    let acc = 0;
    for (let t = 0; t < px.nTris; t++) {
      const m = (px.mask[px.tri[t * 3]] + px.mask[px.tri[t * 3 + 1]] + px.mask[px.tri[t * 3 + 2]]) / 3;
      acc += px.area[t] * m; cdf[t] = acc;
    }
    const want = Math.floor(acc * p.siteDensity + 0.5);
    if (want <= 0 || acc <= 0) { this.siteCount = 0; return; }
    const rng = new Rng(p.seed, 10);
    const r = 0.7 / Math.sqrt(p.siteDensity);
    const tris: number[] = [], us: number[] = [], vs: number[] = [], xs: number[] = [];
    const grid = new Map<number, number[]>();
    const cellKey = (x: number, y: number, z: number) => hash32(x, y, z);
    const darts = want * 4;
    const pt = [0, 0, 0];
    for (let d = 0; d < darts && tris.length < want; d++) {
      const target = rng.float() * acc;
      let lo = 0, hi = px.nTris - 1;
      while (lo < hi) { const m = (lo + hi) >> 1; if (cdf[m] < target) lo = m + 1; else hi = m; }
      let a = rng.float(), b = rng.float();
      if (a + b > 1) { a = 1 - a; b = 1 - b; }
      const t = lo;
      baryPos(px, t, a, b, pt);
      const cx = Math.floor(pt[0] / r), cy = Math.floor(pt[1] / r), cz = Math.floor(pt[2] / r);
      let ok = true;
      for (let dx = -1; dx <= 1 && ok; dx++) for (let dy = -1; dy <= 1 && ok; dy++) for (let dz = -1; dz <= 1 && ok; dz++) {
        const l = grid.get(cellKey(cx + dx, cy + dy, cz + dz));
        if (!l) continue;
        for (const s of l) {
          const ex = xs[s * 3] - pt[0], ey = xs[s * 3 + 1] - pt[1], ez = xs[s * 3 + 2] - pt[2];
          if (ex * ex + ey * ey + ez * ez < r * r) { ok = false; break; }
        }
      }
      if (!ok) continue;
      const s = tris.length;
      tris.push(t); us.push(a); vs.push(b); xs.push(pt[0], pt[1], pt[2]);
      const k = cellKey(cx, cy, cz);
      let l = grid.get(k); if (!l) grid.set(k, (l = [])); l.push(s);
    }
    const n = (this.siteCount = tris.length);
    this.siteTri = Int32Array.from(tris); this.siteU = Float64Array.from(us); this.siteV = Float64Array.from(vs);
    this.siteFactor = new Float64Array(n); this.siteDrop = new Int32Array(n).fill(-1); this.siteWait = new Int32Array(n);
    this.siteMask = new Float64Array(n);
    for (let s = 0; s < n; s++) {
      this.siteFactor[s] = rng.range(0.3, 1.7);
      // départ décalé : les sites ne démarrent pas tous ensemble
      this.siteWait[s] = Math.floor(rng.float() * p.siteDelayMax * TICK_RATE);
      const t = tris[s], w = 1 - us[s] - vs[s];
      this.siteMask[s] = w * px.mask[px.tri[t * 3]] + us[s] * px.mask[px.tri[t * 3 + 1]] + vs[s] * px.mask[px.tri[t * 3 + 2]];
    }
  }

  /** Pluie (PLAN §4.5) : table d'alias pondérée par aire × orientation × exposition. */
  buildRain(): void {
    const p = this.p, px = this.px;
    if (p.mode === 'sweat') { this.rainAlias = null; return; }
    const rd = p.rainDir, rl = Math.sqrt(rd[0] * rd[0] + rd[1] * rd[1] + rd[2] * rd[2]) || 1;
    const dx = rd[0] / rl, dy = rd[1] / rl, dz = rd[2] / rl;
    if (!this.exposure) this.exposure = computeExposure(px, dx, dy, dz);
    const w: number[] = [], tris: number[] = [];
    let total = 0;
    for (let t = 0; t < px.nTris; t++) {
      const facing = -(px.n[t * 3] * dx + px.n[t * 3 + 1] * dy + px.n[t * 3 + 2] * dz);
      if (facing <= 0) continue;
      const m = (px.mask[px.tri[t * 3]] + px.mask[px.tri[t * 3 + 1]] + px.mask[px.tri[t * 3 + 2]]) / 3;
      const ww = px.area[t] * facing * this.exposure[t] * m;
      if (ww <= 0) continue;
      w.push(ww); tris.push(t); total += ww;
    }
    if (total <= 0) { this.rainAlias = null; return; }
    this.rainAlias = { ...buildAlias(w), tris: Int32Array.from(tris), total };
  }

  /** Remplace la direction de pluie et l'exposition calculée, puis reconstruit la table d'échantillonnage. */
  setRain(dir: [number, number, number], exposure: Float64Array): void {
    this.p.rainDir = [dir[0], dir[1], dir[2]];
    this.exposure = exposure;
    this.buildRain();
  }

  // =====================================================================
  // Gestion des cases
  // =====================================================================
  /**
   * Case libre de plus petit indice (tas binaire). L'indice d'une case influe sur la dynamique (phase des gouttes
   * immobiles, priorités de fusion) : une pile LIFO garderait la mémoire de l'ordre des morts et empêcherait la
   * boucle de converger ; le plus petit indice ne dépend que de l'ensemble des cases occupées.
   */
  private alloc(): number {
    if (this.freeTop > 0) {
      const H = this.free, top = H[0], n = --this.freeTop;
      if (n > 0) {
        const x = H[n];
        let k = 0;
        for (;;) {
          let c = 2 * k + 1;
          if (c >= n) break;
          if (c + 1 < n && H[c + 1] < H[c]) c++;
          if (H[c] >= x) break;
          H[k] = H[c]; k = c;
        }
        H[k] = x;
      }
      return top;
    }
    if (this.used < this.cap) return this.used++;
    return -1;
  }
  /** origine de la prochaine naissance, transmise à l'écouteur (voir `SimListener.onBirth`) */
  private birthFrom = -1;
  spawn(tri: number, u: number, v: number, vol: number, rank: number, state = PINNED): number {
    const i = this.alloc();
    if (i < 0) return -1;
    this.tri[i] = tri; this.u[i] = u; this.v[i] = v;
    this.vel[i * 3] = this.vel[i * 3 + 1] = this.vel[i * 3 + 2] = 0;
    this.vol[i] = vol; this.rad[i] = this.radiusOf(vol); this.state[i] = state; this.id[i] = this.nextId++; this.rank[i] = rank;
    this.site[i] = -1; this.travel[i] = 0; this.lost[i] = 0; this.depAcc[i] = 0; this.parent[i] = -1;
    this.nextBead[i] = this.drawBeadSpacing(i);
    this.birth[i] = this.tick; this.pend[i] = 0;
    this.edgeOut[i * 3] = this.edgeOut[i * 3 + 1] = this.edgeOut[i * 3 + 2] = 0;
    this.alive++;
    this.listener?.onBirth?.(i, this.birthFrom);
    return i;
  }
  private kill(i: number, cause: number, into = -1): void {
    if (this.state[i] === DEAD) return;
    this.listener?.onDeath?.(i, cause, into);
    this.state[i] = DEAD;
    // libère le lien mère-perle : aucune perle ne garde l'indice d'une case morte ou réutilisée (lot 7.1b)
    for (let b = 0; b < this.used; b++) if (this.parent[b] === i) this.parent[b] = -1;
    const s = this.site[i];
    if (s >= 0 && this.siteDrop[s] === i) this.releaseSite(s);
    this.site[i] = -1;
    const H = this.free;
    let k = this.freeTop++;
    while (k > 0) {
      const pk = (k - 1) >> 1;
      if (H[pk] <= i) break;
      H[k] = H[pk]; k = pk;
    }
    H[k] = i;
    this.alive--;
  }
  private releaseSite(s: number): void {
    this.siteDrop[s] = -1;
    this.siteWait[s] = Math.floor(this.lerpRand(this.p.siteDelayMin, this.p.siteDelayMax, 0x51e, s, 0) * TICK_RATE);
  }
  private drawBeadSpacing(i: number): number {
    return this.lerpRand(this.p.beadSpacingMin, this.p.beadSpacingMax, 0xbead, i, 0) * 1e-3;
  }
  /**
   * Tirage local à un événement : fonction de (graine, sel, a, b, phase de boucle). Contrairement à un flux
   * séquentiel, une perturbation ailleurs sur la surface ne décale pas les tirages suivants, ce qui permet à la
   * boucle de converger (PLAN §6.1).
   */
  private lerpRand(lo: number, hi: number, salt: number, a: number, b: number): number {
    const h = hash32(this.p.seed ^ salt, a, b, this.tick % this.loopTicks);
    return lo + (hi - lo) * ((h >>> 8) / 16777216);
  }

  /** Rayon de contact d'un volume. */
  radiusOf(vol: number): number { return dCbrt(vol / this.cTheta); }
  volumeOf(radius: number): number { return this.cTheta * radius * radius * radius; }

  /** Position de repos de la goutte i. */
  position(i: number, out: number[] | Float64Array): void { baryPos(this.px, this.tri[i], this.u[i], this.v[i], out); }

  // =====================================================================
  // Un tick (PLAN §4.4)
  // =====================================================================
  step(): void {
    this.emit();
    this.grow();
    this.move();
    this.updateArcs();
    this.merge();
    this.cleanup();
    this.tick++;
  }

  // ---- 1. émission
  private emit(): void {
    const p = this.p;
    // sueur : un site libre fait naître une goutte quand son attente est écoulée
    for (let s = 0; s < this.siteCount; s++) {
      if (this.siteDrop[s] >= 0) continue;
      if (this.siteWait[s] > 0) { this.siteWait[s]--; continue; }
      const v0 = this.volumeOf(0.05e-3);
      const i = this.spawn(this.siteTri[s], this.siteU[s], this.siteV[s], v0, s / this.siteCount);
      if (i < 0) break;
      this.site[i] = s; this.siteDrop[s] = i;
      this.ledger.emitted += v0; this.stats.emitted++;
    }
    // pluie : débit physique (6.2a : E[V] = (π/3)·(a³ + a²b + ab² + b³) pour r uniforme sur [a, b])
    const ra = this.rainAlias;
    if (ra && p.rainRate > 0) {
      const rMin = p.rainRadiusMin * 1e-3, rMax = p.rainRadiusMax * 1e-3;
      const meanVol = (Math.PI / 3) * (rMin * rMin * rMin + rMin * rMin * rMax + rMin * rMax * rMax + rMax * rMax * rMax);
      // ra.total = aire projetée exposée (m²)
      this.rainAccum += ((p.rainRate / 3.6e6) * ra.total * DT) / meanVol;
      while (this.rainAccum >= 1) {
        this.rainAccum -= 1;
        const k = sampleAlias(ra, this.rngEmit);
        const t = ra.tris[k];
        let a = this.rngEmit.float(), b = this.rngEmit.float();
        if (a + b > 1) { a = 1 - a; b = 1 - b; }
        const rr = this.rngEmit.range(rMin, rMax);
        const vol = (4 / 3) * Math.PI * rr * rr * rr;
        const rank = this.rngEmit.float();
        const i = this.spawn(t, a, b, vol, rank);
        if (i < 0) { this.stats.rejectedRain++; break; }
        this.ledger.emitted += vol; this.stats.emitted++;
      }
    }
  }

  // ---- 2. croissance et évaporation
  private grow(): void {
    const p = this.p;
    for (let i = 0; i < this.used; i++) {
      if (this.state[i] === DEAD) continue;
      const s = this.site[i];
      if (s >= 0) {
        const add = p.growthRate * this.siteFactor[s] * this.siteMask[s] * DT;
        this.vol[i] += add; this.ledger.emitted += add;
      }
      const a = this.rad[i];
      let ev = p.evaporation * a * a * DT;
      if (ev > this.vol[i]) ev = this.vol[i];
      this.vol[i] -= ev; this.ledger.evaporated += ev;
      this.rad[i] = this.radiusOf(this.vol[i]);
    }
  }

  // ---- 3 à 6. forces, accrochage, déplacement, détachement
  private readonly tmpG = [0, 0, 0];
  private readonly tmpP = [0, 0, 0];
  private move(): void {
    const p = this.p, px = this.px, wet = this.wet;
    const pinR2 = sq(p.pinRadius * 1e-3);
    const hangR2 = sq(p.hangRadius * 1e-3);
    // vent périodique exact : phase calculée sur le tick modulo la boucle, nombre entier de cycles par boucle
    const LT = this.loopTicks;
    const cycles = Math.max(1, Math.floor(p.gustFreq * p.loopDuration + 0.5));
    const gust = 1 + p.gustAmp * periodicNoise1(((this.tick % LT) / LT) * cycles, cycles, p.seed);
    const wx = p.wind[0] * gust, wy = p.wind[1] * gust, wz = p.wind[2] * gust;
    const g = this.tmpG, P = this.tmpP;
    const phaseMask = STATIC_PHASE - 1;
    for (let i = 0; i < this.used; i++) {
      const st0 = this.state[i];
      if (st0 === DEAD) continue;
      if (st0 !== RUNNING && ((i + this.tick) & phaseMask) !== 0) continue;
      const t = this.tri[i], o = t * 3;
      const nx = px.n[o], ny = px.n[o + 1], nz = px.n[o + 2];
      this.gravityAt(t, g);
      const gl = Math.sqrt(g[0] * g[0] + g[1] * g[1] + g[2] * g[2]) || this.gLen || 9.81;
      const fx = g[0] + wx, fy = g[1] + wy, fz = g[2] + wz;
      const fn = fx * nx + fy * ny + fz * nz;
      let tx = fx - fn * nx, ty = fy - fn * ny, tz = fz - fn * nz;
      // bord libre ou arête de surplomb : la composante qui pousse hors du bord est bloquée et ne fait plus glisser (lot 7.1b)
      const eo = i * 3;
      const hasEo = this.edgeOut[eo] !== 0 || this.edgeOut[eo + 1] !== 0 || this.edgeOut[eo + 2] !== 0;
      if (hasEo) {
        const fe = tx * this.edgeOut[eo] + ty * this.edgeOut[eo + 1] + tz * this.edgeOut[eo + 2];
        if (fe > 0) {
          tx -= fe * this.edgeOut[eo];
          ty -= fe * this.edgeOut[eo + 1];
          tz -= fe * this.edgeOut[eo + 2];
        }
      }
      const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
      const slope = tl / gl;
      let cosB = (g[0] * nx + g[1] * ny + g[2] * nz) / gl;
      if (hasEo) {
        const ge = (g[0] * this.edgeOut[eo] + g[1] * this.edgeOut[eo + 1] + g[2] * this.edgeOut[eo + 2]) / gl;
        if (ge > cosB) cosB = ge;
      }
      if (cosB < 0) cosB = 0;
      this.position(i, P);
      let a = this.rad[i];
      const w = wet.sample(P[0], P[1], P[2], this.tick);
      const Dc = pinR2 * (1 + (p.wetPinScale - 1) * w);
      let D = a * a * slope;
      this.pend[i] = cosB * Math.min(1, (a * a * cosB) / hangR2);

      // --- détachement sous un surplomb ou par un bord
      if (a * a * cosB > hangR2) {
        this.detach(i, P, a, p.detachFraction);
        if (this.state[i] === DEAD) continue;
        // reliquat : recalculer rayon, D et pendance avant l'accrochage du même tick (lot 7.1b)
        a = this.rad[i];
        D = a * a * slope;
        this.pend[i] = cosB * Math.min(1, (a * a * cosB) / hangR2);
      }

      // --- accrochage (hystérésis)
      let st = this.state[i];
      if (st !== RUNNING && D > Dc) {
        st = RUNNING;
        const s = this.site[i];
        if (s >= 0) { this.releaseSite(s); this.site[i] = -1; }
        wet.deposit(P[0], P[1], P[2], a * p.trailWidth, this.tick, nx, ny, nz);
        this.listener?.onDeposit?.(P[0], P[1], P[2], a * p.trailWidth, this.tick, i);
      } else if (st === RUNNING && D < p.stopFactor * Dc) {
        st = cosB > 0.5 ? HANGING : PINNED;
      }
      this.state[i] = st;
      if (st === RUNNING && this.site[i] >= 0) { this.releaseSite(this.site[i]); this.site[i] = -1; }
      if (st !== RUNNING) {
        this.vel[i * 3] = this.vel[i * 3 + 1] = this.vel[i * 3 + 2] = 0;
        continue;
      }

      // --- direction : pente + déviation organique + attirance vers le mouillé
      let bx: number, by: number, bz: number;
      if (tl > 1e-12) { bx = tx / tl; by = ty / tl; bz = tz / tl; }
      else {
        const vl = Math.sqrt(sq(this.vel[i * 3]) + sq(this.vel[i * 3 + 1]) + sq(this.vel[i * 3 + 2]));
        if (vl < 1e-12) { this.state[i] = PINNED; continue; }
        bx = this.vel[i * 3] / vl; by = this.vel[i * 3 + 1] / vl; bz = this.vel[i * 3 + 2] / vl;
      }
      const lx = ny * bz - nz * by, ly = nz * bx - nx * bz, lz = nx * by - ny * bx;
      let wander = p.wanderAmp * valueNoise3(P[0] * p.wanderFreq, P[1] * p.wanderFreq, P[2] * p.wanderFreq, p.seed);
      if (p.wanderSlowAmp !== 0) {
        wander += p.wanderSlowAmp * valueNoise3(P[0] * p.wanderSlowFreq, P[1] * p.wanderSlowFreq, P[2] * p.wanderSlowFreq, (p.seed | 0) ^ 0x51a7);
      }
      let attract = 0;
      if (p.wetAttract !== 0) {
        // sondes de part et d'autre, juste devant la goutte : au bord de la goutte (a) et au-delà (3 a)
        const fxp = P[0] + 1.5 * a * bx, fyp = P[1] + 1.5 * a * by, fzp = P[2] + 1.5 * a * bz;
        const tk = this.tick;
        const wl = wet.sample(fxp + 3 * a * lx, fyp + 3 * a * ly, fzp + 3 * a * lz, tk) + wet.sample(fxp + a * lx, fyp + a * ly, fzp + a * lz, tk);
        const wr = wet.sample(fxp - 3 * a * lx, fyp - 3 * a * ly, fzp - 3 * a * lz, tk) + wet.sample(fxp - a * lx, fyp - a * ly, fzp - a * lz, tk);
        let d = wl - wr; if (d > 1) d = 1; if (d < -1) d = -1;
        attract = p.wetAttract * d;
      }
      const k = wander + attract;
      let dx = bx + lx * k, dy = by + ly * k, dz = bz + lz * k;
      const dl = Math.sqrt(dx * dx + dy * dy + dz * dz);
      dx /= dl; dy /= dl; dz /= dl;
      let U = (p.mobility * (D - Dc)) / pinR2;
      if (U < 0) U = 0;
      if (U > p.maxSpeed) U = p.maxSpeed;
      const vo = i * 3;
      this.vel[vo] += (U * dx - this.vel[vo]) * this.kv;
      this.vel[vo + 1] += (U * dy - this.vel[vo + 1]) * this.kv;
      this.vel[vo + 2] += (U * dz - this.vel[vo + 2]) * this.kv;
      // reste tangent au triangle courant
      const vn = this.vel[vo] * nx + this.vel[vo + 1] * ny + this.vel[vo + 2] * nz;
      this.vel[vo] -= vn * nx; this.vel[vo + 1] -= vn * ny; this.vel[vo + 2] -= vn * nz;
      const speed = Math.sqrt(sq(this.vel[vo]) + sq(this.vel[vo + 1]) + sq(this.vel[vo + 2]));

      // --- déplacement sur la surface
      const sx = P[0], sy = P[1], sz = P[2];
      const moved = this.walk(i, this.vel[vo] * DT, this.vel[vo + 1] * DT, this.vel[vo + 2] * DT, a);
      if (this.state[i] === DEAD) continue;
      // arrêté net sur un bord ou une pointe (vitesse annulée par le bord bloquant) : bascule en HANGING / PINNED (lot 7.1b)
      if ((this.edgeOut[eo] !== 0 || this.edgeOut[eo + 1] !== 0 || this.edgeOut[eo + 2] !== 0)
        && sq(this.vel[vo]) + sq(this.vel[vo + 1]) + sq(this.vel[vo + 2]) <= sq(0.05 * speed)) {
        const no2 = this.tri[i] * 3;
        let cosB2 = (g[0] * px.n[no2] + g[1] * px.n[no2 + 1] + g[2] * px.n[no2 + 2]) / gl;
        const ge2 = (g[0] * this.edgeOut[eo] + g[1] * this.edgeOut[eo + 1] + g[2] * this.edgeOut[eo + 2]) / gl;
        if (ge2 > cosB2) cosB2 = ge2;
        this.state[i] = cosB2 > 0.5 ? HANGING : PINNED;
        this.vel[vo] = this.vel[vo + 1] = this.vel[vo + 2] = 0;
        continue;
      }

      // --- perte de volume (film) et dépôt d'humidité
      let loss = p.filmThickness * (2 * a * p.trailWidth) * moved * (1 - p.wetLossReduce * w);
      if (loss > this.vol[i]) loss = this.vol[i];
      this.vol[i] -= loss; this.lost[i] += loss; this.ledger.deposited += loss;
      this.rad[i] = this.radiusOf(this.vol[i]);
      this.travel[i] += moved;
      // dépôts le long du segment parcouru, espacés d'au plus r/2 (pas de traînée « perlée » aux grandes vitesses)
      if (moved > 0) {
        const rr = a * p.trailWidth;
        const spacing = Math.max(2.5e-4, rr * 0.5);
        this.position(i, P);
        const ex = P[0] - sx, ey = P[1] - sy, ez = P[2] - sz;
        const seg = Math.sqrt(ex * ex + ey * ey + ez * ez);
        let d = spacing - this.depAcc[i];
        const no = this.tri[i] * 3;
        // grille d'humidité : la capsule du segment parcouru ; rasteriseur (écouteur) : points espacés
        wet.depositSegment(sx, sy, sz, P[0], P[1], P[2], rr, this.tick, px.n[no], px.n[no + 1], px.n[no + 2]);
        const L = this.listener;
        while (d <= seg) {
          if (L?.onDeposit) {
            const f = seg > 0 ? d / seg : 1;
            L.onDeposit(sx + ex * f, sy + ey * f, sz + ez * f, rr, this.tick, i);
          }
          d += spacing;
        }
        this.depAcc[i] = seg - (d - spacing);
      }
      // --- perles de traînée
      if (this.travel[i] >= this.nextBead[i] && speed > p.beadMinSpeed) {
        const bv = p.beadFraction * this.lost[i];
        this.travel[i] = 0; this.lost[i] = 0; this.nextBead[i] = this.drawBeadSpacing(i);
        if (bv > p.volMin * 2) {
          this.birthFrom = i;
          const b = this.spawn(this.tri[i], this.u[i], this.v[i], bv, this.rank[i], PINNED);
          this.birthFrom = -1;
          if (b >= 0) { this.parent[b] = i; this.ledger.deposited -= bv; this.stats.beads++; }
        }
      }
    }
  }

  /**
   * Marche sur la surface (PLAN §4.5) : déplacement 3D tangent (dx, dy, dz) depuis la goutte i.
   * Renvoie la distance parcourue. Peut tuer la goutte (arête vive → arc).
   */
  private readonly wA = [0, 0, 0];
  private readonly wD = [0, 0, 0];
  private readonly wGNb = [0, 0, 0];
  private readonly wGT = [0, 0, 0];
  walk(i: number, dx: number, dy: number, dz: number, a: number): number {
    const px = this.px, p = this.p;
    let t = this.tri[i];
    let u = this.u[i], v = this.v[i];
    let rx = dx, ry = dy, rz = dz;
    let travelled = 0;
    const vo = i * 3;
    const eo = i * 3;
    this.edgeOut[eo] = this.edgeOut[eo + 1] = this.edgeOut[eo + 2] = 0;
    let crossings = 0;
    let boundJ = -1; // sommet opposé au bord libre que l'on longe (ignoré tant qu'on reste dans ce triangle)
    let blocked = 0; // nombre de bords bloquants touchés dans ce pas (2 = pointe / coin)
    for (; crossings < 32; crossings++) {
      const o = t * 3;
      const ddx = rx * px.e1[o] + ry * px.e1[o + 1] + rz * px.e1[o + 2];
      const ddy = rx * px.e2[o] + ry * px.e2[o + 1] + rz * px.e2[o + 2];
      const len = Math.sqrt(ddx * ddx + ddy * ddy);
      if (len < 1e-15) break;
      const dv = ddy / px.y2[t];
      const du = (ddx - dv * px.x2[t]) / px.l1[t];
      const W = this.wA, dW = this.wD;
      W[0] = 1 - u - v; W[1] = u; W[2] = v;
      dW[0] = -du - dv; dW[1] = du; dW[2] = dv;
      let tc = 1, j = -1;
      for (let k = 0; k < 3; k++) {
        if (dW[k] < 0 && k !== boundJ) {
          const tk = -W[k] / dW[k];
          if (tk < tc) { tc = tk; j = k; }
        }
      }
      if (tc < 0) tc = 0;
      if (j < 0) {
        u += du; v += dv;
        travelled += len;
        break;
      }
      // avance jusqu'à l'arête opposée au sommet j
      u += du * tc; v += dv * tc;
      travelled += len * tc;
      const remain = 1 - tc;
      rx *= remain; ry *= remain; rz *= remain;
      const k = (j + 1) % 3; // arête k : de v_k à v_(k+1)
      const Wk = k === 0 ? 1 - u - v : k === 1 ? u : v;
      const k1 = (k + 1) % 3;
      const Wk1 = k1 === 0 ? 1 - u - v : k1 === 1 ? u : v;
      const sum = Wk + Wk1;
      const s = sum > 0 ? Wk1 / sum : 0.5; // paramètre le long de l'arête, de v_k vers v_(k+1)
      const va = px.tri[o + k], vb = px.tri[o + k1];
      const nb = px.nbTri[o + k];
      // arête : direction unitaire, normales
      let Ex = px.pos[vb * 3] - px.pos[va * 3], Ey = px.pos[vb * 3 + 1] - px.pos[va * 3 + 1], Ez = px.pos[vb * 3 + 2] - px.pos[va * 3 + 2];
      const El = Math.sqrt(Ex * Ex + Ey * Ey + Ez * Ez); Ex /= El; Ey /= El; Ez /= El;
      // direction sortante dans le plan de t
      let mx = px.n[o + 1] * Ez - px.n[o + 2] * Ey, my = px.n[o + 2] * Ex - px.n[o] * Ez, mz = px.n[o] * Ey - px.n[o + 1] * Ex;
      const vj = px.tri[o + j] * 3;
      if ((px.pos[vj] - px.pos[va * 3]) * mx + (px.pos[vj + 1] - px.pos[va * 3 + 1]) * my + (px.pos[vj + 2] - px.pos[va * 3 + 2]) * mz > 0) { mx = -mx; my = -my; mz = -mz; }

      if (nb < 0) {
        // --- bord libre : saut de coque, sinon glisse le long du bord
        const P = this.tmpP;
        baryPos(px, t, u, v, P);
        const vl = Math.sqrt(sq(this.vel[vo]) + sq(this.vel[vo + 1]) + sq(this.vel[vo + 2]));
        if (px.shells > 1 && vl > 1e-9) {
          const qx = P[0] + (this.vel[vo] / vl) * a, qy = P[1] + (this.vel[vo + 1] / vl) * a, qz = P[2] + (this.vel[vo + 2] / vl) * a;
          const h = px.bvh.closestPoint(qx, qy, qz, a, t, px.shell, px.shell[t]);
          if (h) {
            t = h.tri; u = h.u; v = h.v;
            projectTangent(this.vel, vo, px.n, t * 3, true);
            this.stats.shellJumps++;
            rx = ry = rz = 0;
            break;
          }
        }
        this.edgeOut[eo] = mx; this.edgeOut[eo + 1] = my; this.edgeOut[eo + 2] = mz;
        // rentre de ε
        const eps = 1e-9;
        if (j === 0) { u -= eps / 2; v -= eps / 2; } else if (j === 1) u += eps; else v += eps;
        if (++blocked >= 2) { this.vel[vo] = this.vel[vo + 1] = this.vel[vo + 2] = 0; break; }
        // ne garde que la composante le long du bord
        const rv = rx * Ex + ry * Ey + rz * Ez;
        rx = rv * Ex; ry = rv * Ey; rz = rv * Ez;
        const vv = this.vel[vo] * Ex + this.vel[vo + 1] * Ey + this.vel[vo + 2] * Ez;
        this.vel[vo] = vv * Ex; this.vel[vo + 1] = vv * Ey; this.vel[vo + 2] = vv * Ez;
        boundJ = j;
        continue;
      }

      // --- arête vive convexe : la goutte s'échappe
      const speed = Math.sqrt(sq(this.vel[vo]) + sq(this.vel[vo + 1]) + sq(this.vel[vo + 2]));
      if (px.edgeConvex[o + k] && px.edgeCos[o + k] < this.cosEdge && speed > p.edgeEscapeSpeed) {
        this.tri[i] = t; this.u[i] = u; this.v[i] = v;
        const P = this.tmpP;
        baryPos(px, t, u, v, P);
        this.stats.edgeEscapes++;
        this.detach(i, P, a, 1);
        return travelled;
      }

      // --- passage au voisin
      const no = nb * 3, ke = px.nbEdge[o + k];
      const ke1 = (ke + 1) % 3, kopp = (ke + 2) % 3;
      let wke: number, wke1: number;
      if (px.tri[no + ke] === vb) { wke = s; wke1 = 1 - s; } else { wke = 1 - s; wke1 = s; }
      const eps = 1e-9;
      const Wn = [0, 0, 0];
      Wn[ke] = wke * (1 - eps); Wn[ke1] = wke1 * (1 - eps); Wn[kopp] = eps;
      // direction entrante dans le plan du voisin
      let qx = px.n[no + 1] * Ez - px.n[no + 2] * Ey, qy = px.n[no + 2] * Ex - px.n[no] * Ez, qz = px.n[no] * Ey - px.n[no + 1] * Ex;
      const vopp = px.tri[no + kopp] * 3;
      if ((px.pos[vopp] - px.pos[va * 3]) * qx + (px.pos[vopp + 1] - px.pos[va * 3 + 1]) * qy + (px.pos[vopp + 2] - px.pos[va * 3 + 2]) * qz < 0) { qx = -qx; qy = -qy; qz = -qz; }
      // arête vive convexe sous edgeEscapeSpeed (bord de feuille mince ou surplomb, lot 7.1b) : si la gravité sur le
      // voisin repousse vers la même arête (g_nb · q <= 0), la goutte resterait en ping-pong entre les deux faces ;
      // elle se cale au bord sur la face la plus tournée vers la gravité et ne glisse plus que le long de l'arête.
      if (px.edgeConvex[o + k] && px.edgeCos[o + k] < this.cosEdge) {
        this.gravityAt(nb, this.wGNb);
        if (this.wGNb[0] * qx + this.wGNb[1] * qy + this.wGNb[2] * qz <= 0) {
          this.gravityAt(t, this.wGT);
          const gnNb = this.wGNb[0] * px.n[no] + this.wGNb[1] * px.n[no + 1] + this.wGNb[2] * px.n[no + 2];
          const gnT = this.wGT[0] * px.n[o] + this.wGT[1] * px.n[o + 1] + this.wGT[2] * px.n[o + 2];
          if (gnNb > gnT) {
            t = nb; u = Wn[1]; v = Wn[2];
            this.edgeOut[eo] = -qx; this.edgeOut[eo + 1] = -qy; this.edgeOut[eo + 2] = -qz;
            boundJ = kopp;
          } else {
            this.edgeOut[eo] = mx; this.edgeOut[eo + 1] = my; this.edgeOut[eo + 2] = mz;
            if (j === 0) { u -= eps / 2; v -= eps / 2; } else if (j === 1) u += eps; else v += eps;
            boundJ = j;
          }
          if (++blocked >= 2) { this.vel[vo] = this.vel[vo + 1] = this.vel[vo + 2] = 0; break; }
          const rv = rx * Ex + ry * Ey + rz * Ez;
          rx = rv * Ex; ry = rv * Ey; rz = rv * Ez;
          const vv = this.vel[vo] * Ex + this.vel[vo + 1] * Ey + this.vel[vo + 2] * Ez;
          this.vel[vo] = vv * Ex; this.vel[vo + 1] = vv * Ey; this.vel[vo + 2] = vv * Ez;
          continue;
        }
      }
      // rotation autour de l'arête : composante le long de E conservée, composante sortante reportée sur l'entrante
      const rE = rx * Ex + ry * Ey + rz * Ez, rM = rx * mx + ry * my + rz * mz;
      rx = rE * Ex + rM * qx; ry = rE * Ey + rM * qy; rz = rE * Ez + rM * qz;
      const vE = this.vel[vo] * Ex + this.vel[vo + 1] * Ey + this.vel[vo + 2] * Ez;
      const vM = this.vel[vo] * mx + this.vel[vo + 1] * my + this.vel[vo + 2] * mz;
      this.vel[vo] = vE * Ex + vM * qx; this.vel[vo + 1] = vE * Ey + vM * qy; this.vel[vo + 2] = vE * Ez + vM * qz;
      t = nb; u = Wn[1]; v = Wn[2];
      boundJ = -1;
    }
    if (crossings > this.stats.maxCrossings) this.stats.maxCrossings = crossings;
    // garde-fou numérique
    if (u < 0) u = 0; if (v < 0) v = 0;
    if (u + v > 1) { const sc = 1 / (u + v); u *= sc; v *= sc; }
    this.tri[i] = t; this.u[i] = u; this.v[i] = v;
    return travelled;
  }

  /** Une fraction du volume quitte la surface et devient un arc balistique. */
  private detach(i: number, P: number[], a: number, fraction: number): void {
    const px = this.px, t = this.tri[i];
    const ai = this.allocArc();
    const vo = i * 3;
    const fv = this.vol[i] * fraction;
    if (ai < 0) return;
    // 6.2c : si le reliquat est trop faible (< 2·volMin), le transférer intégralement dans l'arc avant onArcStart
    const fullDetach = fraction >= 1 || this.vol[i] - fv < this.p.volMin * 2;
    const arcV = fullDetach ? this.vol[i] : fv;
    const o = ai * 3;
    const h = a * 0.6;
    // départ légèrement hors de la surface : côté de la normale, ou vers l'extérieur du bord libre s'il porte la chute (lot 7.1b)
    const eo = i * 3;
    const ex = this.edgeOut[eo], ey = this.edgeOut[eo + 1], ez = this.edgeOut[eo + 2];
    let ox = px.n[t * 3], oy = px.n[t * 3 + 1], oz = px.n[t * 3 + 2];
    if (ex !== 0 || ey !== 0 || ez !== 0) {
      this.gravityAt(t, this.wGT);
      if (this.wGT[0] * ex + this.wGT[1] * ey + this.wGT[2] * ez > this.wGT[0] * ox + this.wGT[1] * oy + this.wGT[2] * oz) {
        ox = ex; oy = ey; oz = ez;
      }
    }
    this.arcP0[o] = P[0] + ox * h; this.arcP0[o + 1] = P[1] + oy * h; this.arcP0[o + 2] = P[2] + oz * h;
    this.arcV0[o] = this.vel[vo]; this.arcV0[o + 1] = this.vel[vo + 1]; this.arcV0[o + 2] = this.vel[vo + 2];
    this.arcPrev[o] = this.arcP0[o]; this.arcPrev[o + 1] = this.arcP0[o + 1]; this.arcPrev[o + 2] = this.arcP0[o + 2];
    this.arcVol[ai] = arcV; this.arcRank[ai] = this.rank[i]; this.arcTick0[ai] = this.tick; this.arcTri[ai] = t;
    this.arcId[ai] = this.nextId++;
    this.stats.detached++;
    this.listener?.onArcStart?.(ai, i);
    if (fullDetach) {
      this.vol[i] = 0;
      this.kill(i, DIE_DETACHED);
    } else {
      this.vol[i] -= arcV;
      this.rad[i] = this.radiusOf(this.vol[i]);
      this.state[i] = HANGING;
      this.vel[vo] = this.vel[vo + 1] = this.vel[vo + 2] = 0;
    }
  }

  private arcFree: number[] = [];
  private allocArc(): number {
    let a: number;
    if (this.arcFree.length) a = this.arcFree.pop()!;
    else if (this.arcUsed < this.arcCap) a = this.arcUsed++;
    else return -1;
    this.arcAlive[a] = 1; this.arcCount++;
    return a;
  }
  private freeArc(a: number): void { this.arcAlive[a] = 0; this.arcCount--; this.arcFree.push(a); }

  /** Position d'un arc à l'instant `tick` (repère objet). */
  arcPosition(a: number, tick: number, out: number[] | Float64Array): void {
    const s = (tick - this.arcTick0[a]) * DT, o = a * 3, g = this.g;
    out[0] = this.arcP0[o] + this.arcV0[o] * s + 0.5 * g[0] * s * s;
    out[1] = this.arcP0[o + 1] + this.arcV0[o + 1] * s + 0.5 * g[1] * s * s;
    out[2] = this.arcP0[o + 2] + this.arcV0[o + 2] * s + 0.5 * g[2] * s * s;
  }

  // ---- 7. arcs
  private readonly tmpA = [0, 0, 0];
  private updateArcs(): void {
    const p = this.p, px = this.px;
    const Q = this.tmpA;
    for (let a = 0; a < this.arcUsed; a++) {
      if (!this.arcAlive[a]) continue;
      const o = a * 3;
      this.arcPosition(a, this.tick + 1, Q);
      const first = this.tick === this.arcTick0[a];
      const hit = px.bvh.segmentHit(this.arcPrev[o], this.arcPrev[o + 1], this.arcPrev[o + 2], Q[0], Q[1], Q[2], first ? this.arcTri[a] : -1);
      if (hit) {
        this.land(a, hit.tri, hit.u, hit.v, hit.t);
        continue;
      }
      this.arcPrev[o] = Q[0]; this.arcPrev[o + 1] = Q[1]; this.arcPrev[o + 2] = Q[2];
      if ((this.tick + 1 - this.arcTick0[a]) * DT > p.maxFallTime) {
        this.ledger.exited += this.arcVol[a];
        this.listener?.onArcEnd?.(a, -1);
        this.freeArc(a);
      }
    }
  }

  /**
   * Marche géométrique pure d'une perle d'éclaboussure en mètres sur la surface contiguë (6.2b) :
   * traverse les triangles contigus, sans détachement secondaire ni saut de coque ; sort par un bord libre
   * (`tri = -1`, volume compté en `exited`) et s'arrête sur un pli marqué (`edgeCos <= 0.3`).
   */
  private walkSplash(t0: number, u0: number, v0: number, dx: number, dy: number, dz: number): { tri: number; u: number; v: number } {
    const px = this.px;
    let t = t0, u = u0, v = v0;
    let rx = dx, ry = dy, rz = dz;
    const W = this.wA, dW = this.wD;
    for (let crossings = 0; crossings < 64; crossings++) {
      const o = t * 3;
      const ddx = rx * px.e1[o] + ry * px.e1[o + 1] + rz * px.e1[o + 2];
      const ddy = rx * px.e2[o] + ry * px.e2[o + 1] + rz * px.e2[o + 2];
      const len = Math.sqrt(ddx * ddx + ddy * ddy);
      if (len < 1e-15) break;
      const dv = ddy / px.y2[t];
      const du = (ddx - dv * px.x2[t]) / px.l1[t];
      W[0] = 1 - u - v; W[1] = u; W[2] = v;
      dW[0] = -du - dv; dW[1] = du; dW[2] = dv;
      let tc = 1, j = -1;
      for (let k = 0; k < 3; k++) {
        if (dW[k] < 0) {
          const tk = -W[k] / dW[k];
          if (tk < tc) { tc = tk; j = k; }
        }
      }
      if (tc < 0) tc = 0;
      if (j < 0) {
        u += du; v += dv;
        break;
      }
      u += du * tc; v += dv * tc;
      const remain = 1 - tc;
      rx *= remain; ry *= remain; rz *= remain;
      const k = (j + 1) % 3;
      const nb = px.nbTri[o + k];
      if (nb < 0) return { tri: -1, u: 0, v: 0 }; // bord libre : la perle quitte le support (exited)
      if (px.edgeCos[o + k] <= 0.3) {
        // pli marqué (≥ ~72,5°, ex. corniche 90° ou tranche de feuille) : reste sur la face d'impact
        const eps = 1e-6;
        if (j === 0) { u -= eps / 2; v -= eps / 2; } else if (j === 1) u += eps; else v += eps;
        break;
      }
      const Wk = k === 0 ? 1 - u - v : k === 1 ? u : v;
      const k1 = (k + 1) % 3;
      const Wk1 = k1 === 0 ? 1 - u - v : k1 === 1 ? u : v;
      const sum = Wk + Wk1;
      const s = sum > 0 ? Wk1 / sum : 0.5;
      const va = px.tri[o + k], vb = px.tri[o + k1];
      let Ex = px.pos[vb * 3] - px.pos[va * 3], Ey = px.pos[vb * 3 + 1] - px.pos[va * 3 + 1], Ez = px.pos[vb * 3 + 2] - px.pos[va * 3 + 2];
      const El = Math.sqrt(Ex * Ex + Ey * Ey + Ez * Ez); Ex /= El; Ey /= El; Ez /= El;
      let mx = px.n[o + 1] * Ez - px.n[o + 2] * Ey, my = px.n[o + 2] * Ex - px.n[o] * Ez, mz = px.n[o] * Ey - px.n[o + 1] * Ex;
      const vj = px.tri[o + j] * 3;
      if ((px.pos[vj] - px.pos[va * 3]) * mx + (px.pos[vj + 1] - px.pos[va * 3 + 1]) * my + (px.pos[vj + 2] - px.pos[va * 3 + 2]) * mz > 0) { mx = -mx; my = -my; mz = -mz; }
      const no = nb * 3, ke = px.nbEdge[o + k];
      const ke1 = (ke + 1) % 3, kopp = (ke + 2) % 3;
      let wke: number, wke1: number;
      if (px.tri[no + ke] === vb) { wke = s; wke1 = 1 - s; } else { wke = 1 - s; wke1 = s; }
      const eps = 1e-9;
      const Wn = [0, 0, 0];
      Wn[ke] = wke * (1 - eps); Wn[ke1] = wke1 * (1 - eps); Wn[kopp] = eps;
      let qx = px.n[no + 1] * Ez - px.n[no + 2] * Ey, qy = px.n[no + 2] * Ex - px.n[no] * Ez, qz = px.n[no] * Ey - px.n[no + 1] * Ex;
      const vopp = px.tri[no + kopp] * 3;
      if ((px.pos[vopp] - px.pos[va * 3]) * qx + (px.pos[vopp + 1] - px.pos[va * 3 + 1]) * qy + (px.pos[vopp + 2] - px.pos[va * 3 + 2]) * qz < 0) { qx = -qx; qy = -qy; qz = -qz; }
      const rE = rx * Ex + ry * Ey + rz * Ez, rM = rx * mx + ry * my + rz * mz;
      rx = rE * Ex + rM * qx; ry = rE * Ey + rM * qy; rz = rE * Ez + rM * qz;
      t = nb; u = Wn[1]; v = Wn[2];
    }
    if (u < 0) u = 0; if (v < 0) v = 0;
    if (u + v > 1) { const sc = 1 / (u + v); u *= sc; v *= sc; }
    return { tri: t, u, v };
  }

  private land(a: number, t: number, u: number, v: number, _frac: number): void {
    const p = this.p;
    const vol = this.arcVol[a];
    const keep = vol * p.landKeep;
    this.birthFrom = -2 - a;
    const i = this.spawn(t, u, v, keep, this.arcRank[a], PINNED);
    this.birthFrom = i >= 0 ? i : -1; // éclaboussures : filles de la goutte atterrie
    let rest = vol - (i >= 0 ? keep : 0);
    if (i >= 0) {
      // vitesse d'impact projetée sur la surface, amortie
      const s = (this.tick + 1 - this.arcTick0[a]) * DT, o = a * 3, g = this.g;
      this.vel[i * 3] = (this.arcV0[o] + g[0] * s) * 0.3;
      this.vel[i * 3 + 1] = (this.arcV0[o + 1] + g[1] * s) * 0.3;
      this.vel[i * 3 + 2] = (this.arcV0[o + 2] + g[2] * s) * 0.3;
      projectTangent(this.vel, i * 3, this.px.n, t * 3, false);
    }
    this.stats.landed++;
    this.listener?.onArcEnd?.(a, i);
    // éclaboussures en unités physiques (6.2b) : repère tangent canonique ne dépendant que de la normale, marche en mètres
    const n = p.splashBeads;
    if (n > 0 && rest > p.volMin * 2) {
      const no = t * 3;
      const nx = this.px.n[no], ny = this.px.n[no + 1], nz = this.px.n[no + 2];
      let rx = 0, ry = 1, rz = 0;
      if (Math.abs(ny) > 0.9) { rx = 1; ry = 0; rz = 0; }
      let t1x = ry * nz - rz * ny, t1y = rz * nx - rx * nz, t1z = rx * ny - ry * nx;
      const t1l = Math.sqrt(t1x * t1x + t1y * t1y + t1z * t1z) || 1;
      t1x /= t1l; t1y /= t1l; t1z /= t1l;
      const t2x = ny * t1z - nz * t1y, t2y = nz * t1x - nx * t1z, t2z = nx * t1y - ny * t1x;
      const rImp = this.radiusOf(vol);
      for (let k = 0; k < n && rest > p.volMin * 2; k++) {
        const share = k === n - 1 ? rest : rest * this.lerpRand(0.2, 0.6, 0x5a1, a, k * 3);
        const ang = this.lerpRand(0, 2 * Math.PI, 0x5a1, a, k * 3 + 1);
        const dist = rImp * this.lerpRand(1.8, 4.5, 0x5a1, a, k * 3 + 2);
        const ca = dCos(ang), sa = dSin(ang);
        const dx = dist * (ca * t1x + sa * t2x);
        const dy = dist * (ca * t1y + sa * t2y);
        const dz = dist * (ca * t1z + sa * t2z);
        const dst = this.walkSplash(t, u, v, dx, dy, dz);
        if (dst.tri < 0) {
          this.ledger.exited += share;
          rest -= share;
          continue;
        }
        const b = this.spawn(dst.tri, dst.u, dst.v, share, this.arcRank[a], PINNED);
        if (b < 0) break;
        if (i >= 0) this.parent[b] = i;
        rest -= share;
      }
    }
    this.birthFrom = -1;
    if (rest > 0) this.ledger.impactRemainder += rest;
    this.freeArc(a);
  }

  // ---- 8. fusion (grille de hachage 3D en position de repos)
  private mergeKeys = new Int32Array(0);
  private mergeKeysB = new Int32Array(0);
  private mergeHash = new Int32Array(0);
  private mergePos = new Float64Array(0);
  private mergeRad = new Float64Array(0);
  private mergeId = new Int32Array(0);
  private mergeTri = new Int32Array(0);
  private mergeU = new Float64Array(0);
  private mergeV = new Float64Array(0);
  private mergeCat = new Uint8Array(0);
  private mergeRel = new Uint8Array(0);
  private readonly mergeHist = new Int32Array(64);
  private readonly gridA = new MergeGrid();
  private readonly gridB = new MergeGrid();
  private readonly gridBM = new MergeGrid();
  /*
   * Recherche des paires à fusionner. Deux grilles de hachage :
   *  A (cellule 2·rRef, rRef = max(pinRadius, 90e centile des rayons)) : petites gouttes (R ≤ rRef), paires petite–petite ;
   *  B (cellule 2·rMax·mergeFactor) : toutes les gouttes, parcourue par les grosses (≤ ~10 %) pour leurs paires.
   * Une goutte « mobile » est une goutte dont la position a changé depuis la passe précédente
   * (ou nouvelle dans son emplacement). Les paires immobiles–immobiles ne peuvent fusionner que par
   * croissance, lente : elles sont examinées un tick sur STATIC_PHASE (phase = (i + tick) mod STATIC_PHASE).
   * Toute paire impliquant une goutte mobile est examinée à chaque tick. Chaque paire a un seul
   * « propriétaire » (voir les règles dans la boucle), d'où un ordre déterministe et aucune paire vue deux fois.
   * Ordre de visite : propriétaires par indice croissant ; pour chacun, cellules voisines dans l'ordre (dx, dy, dz) ;
   * dans une cellule, partenaires par indice croissant.
   *
   * Accélérations sans effet sur le résultat (étape 4.6, empreintes et hachages de référence inchangés) :
   *  - grilles rangées par tri par comptage (tableaux contigus, positions et clés recopiées) au lieu de listes chaînées ;
   *  - une grosse goutte immobile hors de sa phase parcourt la sous-grille B des seules gouttes mobiles ;
   *  - position de repos recalculée seulement si (triangle, u, v) ou l'identifiant ont changé (le proxy est fixe) ;
   *  - élagage : pour une goutte sans lien mère–perle, une tranche, une rangée ou une cellule voisine plus loin que la
   *    plus grande portée de fusion possible, (R[i] + rayon maximal courant)·mergeFactor, ne contient aucune paire qui
   *    fusionnerait ; elle est sautée. Les rayons maximaux courants suivent la croissance des survivantes pendant la
   *    passe ; une région sautée n'a rien fusionné, la portée y est donc restée la même. Marge relative de 1e-6 contre
   *    les arrondis des bornes de cellule. Une paire liée se défait quand elle est visitée sans contact : une goutte
   *    liée parcourt toujours tout son voisinage ;
   *  - préfiltre de tryMerge : hors de portée et sans lien, une paire ne fait rien.
   */
  private merge(): void {
    const p = this.p;
    const n = this.used;
    if (this.mergePos.length < n * 3) {
      const c = this.cap;
      this.mergePos = new Float64Array(c * 3); this.mergeRad = new Float64Array(c);
      this.mergeKeys = new Int32Array(c * 3); this.mergeKeysB = new Int32Array(c * 3); this.mergeHash = new Int32Array(c);
      this.mergeTri = new Int32Array(c); this.mergeU = new Float64Array(c); this.mergeV = new Float64Array(c);
      this.mergeId = new Int32Array(c).fill(-1); this.mergeCat = new Uint8Array(c); this.mergeRel = new Uint8Array(c);
    }
    const P = this.mergePos, R = this.mergeRad, ID = this.mergeId, C = this.mergeCat, REL = this.mergeRel;
    const state = this.state, parent = this.parent;
    const mf = p.mergeFactor;
    const tmp = this.tmpP;
    // position de repos : fonction de (tri, u, v) seulement (le proxy ne change pas) ; recalculée si l'un d'eux a changé
    const TRI = this.tri, U = this.u, V = this.v, IDS = this.id, MT = this.mergeTri, MU = this.mergeU, MV = this.mergeV;
    let rMax = 0, alive = 0;
    for (let i = 0; i < n; i++) {
      REL[i] = 0;
      if (state[i] === DEAD) continue;
      const idv = IDS[i], t = TRI[i], uu = U[i], vv = V[i];
      let moved = false;
      if (ID[i] !== idv || MT[i] !== t || MU[i] !== uu || MV[i] !== vv) {
        this.position(i, tmp);
        const o = i * 3;
        moved = ID[i] !== idv || P[o] !== tmp[0] || P[o + 1] !== tmp[1] || P[o + 2] !== tmp[2];
        P[o] = tmp[0]; P[o + 1] = tmp[1]; P[o + 2] = tmp[2];
        ID[i] = idv; MT[i] = t; MU[i] = uu; MV[i] = vv;
      }
      const r = this.rad[i];
      R[i] = r;
      if (r > rMax) rMax = r;
      C[i] = moved ? CAT_MOVER : 0;
      alive++;
    }
    for (let i = 0; i < n; i++) {
      const q = parent[i];
      if (q >= 0 && state[i] !== DEAD) { REL[i] = 1; if (q < n) REL[q] = 1; }
    }
    // rayon de référence = max(pinRadius, 90e centile des rayons) : au plus ~10 % de grosses gouttes passent
    // par la grille B, les autres se contentent d'un voisinage de 3×3×3 petites cellules
    const hist = this.mergeHist;
    hist.fill(0);
    const HB = hist.length;
    if (rMax > 0) for (let i = 0; i < n; i++) {
      if (state[i] === DEAD) continue;
      const b = Math.floor((R[i] / rMax) * HB);
      hist[b >= HB ? HB - 1 : b]++;
    }
    let acc = 0, hb = 0;
    const want = Math.ceil(alive * 0.9);
    while (hb < HB - 1 && acc + hist[hb] < want) acc += hist[hb++];
    const rRef = Math.max(2e-4, p.pinRadius * 1e-3, ((hb + 1) / HB) * rMax);
    let nBig = 0;
    for (let i = 0; i < n; i++) {
      if (state[i] === DEAD) continue;
      if (R[i] > rRef) { C[i] |= CAT_BIG; nBig++; }
    }
    if (rMax <= 0) return;

    let hsize = 1; while (hsize < n * 2) hsize <<= 1;
    const mask = hsize - 1;
    // grille A : petites gouttes seulement (taille de cellule élargie si mergeFactor > 1, lot 7.1b)
    const cell = 2 * rRef * Math.max(1, mf);
    const K = this.mergeKeys, HS = this.mergeHash;
    const A = this.gridA;
    A.begin(hsize, this.cap);
    for (let i = 0; i < n; i++) {
      if (state[i] === DEAD || (C[i] & CAT_BIG) !== 0) { HS[i] = -1; continue; }
      const cx = Math.floor(P[i * 3] / cell), cy = Math.floor(P[i * 3 + 1] / cell), cz = Math.floor(P[i * 3 + 2] / cell);
      K[i * 3] = cx; K[i * 3 + 1] = cy; K[i * 3 + 2] = cz;
      const h = cellHash(cx, cy, cz) & mask;
      HS[i] = h; A.start[h]++;
    }
    A.fill(n, HS, K, P);
    // grille B : toutes les gouttes, cellule assez grande pour toute paire impliquant une grosse
    const cellB = Math.max(cell, 2 * rMax * mf);
    const KB = this.mergeKeysB;
    const B = this.gridB, BM = this.gridBM;
    if (nBig > 0) {
      B.begin(hsize, this.cap);
      for (let i = 0; i < n; i++) {
        if (state[i] === DEAD) { HS[i] = -1; continue; }
        const cx = Math.floor(P[i * 3] / cellB), cy = Math.floor(P[i * 3 + 1] / cellB), cz = Math.floor(P[i * 3 + 2] / cellB);
        KB[i * 3] = cx; KB[i * 3 + 1] = cy; KB[i * 3 + 2] = cz;
        const h = cellHash(cx, cy, cz) & mask;
        HS[i] = h; B.start[h]++;
      }
      B.fill(n, HS, KB, P);
      // sous-grille B des seules gouttes mobiles, même cellule et même ordre : une grosse goutte immobile hors de sa
      // phase n'a de paires qu'avec elles
      BM.begin(hsize, this.cap);
      for (let i = 0; i < n; i++) {
        if (HS[i] < 0) continue;
        if ((C[i] & CAT_MOVER) === 0) HS[i] = -1; else BM.start[HS[i]]++;
      }
      BM.fill(n, HS, KB, P);
    }

    let rAll = rMax, rSmall = rRef;
    const SAFE = mf * (1 + 1e-6);
    const tick = this.tick;
    const phaseMask = STATIC_PHASE - 1;
    for (let i = 0; i < n; i++) {
      if (state[i] === DEAD) continue;
      const ci = C[i];
      const mv = (ci & CAT_MOVER) !== 0, big = (ci & CAT_BIG) !== 0;
      const inPhase = ((i + tick) & phaseMask) === 0;
      if (!big && !mv && !inPhase) continue;
      const rel = REL[i] !== 0;
      const xi = P[i * 3], yi = P[i * 3 + 1], zi = P[i * 3 + 2];
      // Grosse goutte : propriétaire de toutes ses paires (grille B, 27 cellules), à chaque tick ;
      // paire grosse–grosse : plus petit indice ; paire immobile–immobile : seulement en phase.
      // Petite goutte : paires petite–petite seulement (grille A). Immobile : en phase, demi-voisinage,
      // partenaires immobiles ; mobile : à chaque tick, 27 cellules, immobiles quelconques et mobiles d'indice supérieur.
      const G = big ? (!mv && !inPhase ? BM : B) : A, KK = big ? KB : K, cs = big ? cellB : cell;
      const SI = G.idx, SK = G.keys, SP = G.pos, ST = G.start;
      const cx = KK[i * 3], cy = KK[i * 3 + 1], cz = KK[i * 3 + 2];
      // carrés des distances aux faces de la cellule de i, diminuées de la marge
      const tol = cs * 1e-9;
      let g = xi - cx * cs - tol; const gx0 = g > 0 ? g * g : 0;
      g = (cx + 1) * cs - xi - tol; const gx1 = g > 0 ? g * g : 0;
      g = yi - cy * cs - tol; const gy0 = g > 0 ? g * g : 0;
      g = (cy + 1) * cs - yi - tol; const gy1 = g > 0 ? g * g : 0;
      g = zi - cz * cs - tol; const gz0 = g > 0 ? g * g : 0;
      g = (cz + 1) * cs - zi - tol; const gz1 = g > 0 ? g * g : 0;
      let reach2 = Infinity;
      if (!rel) { const r = (R[i] + (big ? rAll : rSmall)) * SAFE; reach2 = r * r; }
      const half = !big && !mv;
      outer: for (let dx = half ? 0 : -1; dx <= 1; dx++) {
        const sx = dx < 0 ? gx0 : dx > 0 ? gx1 : 0;
        if (sx > reach2) continue;
        for (let dy = half && dx === 0 ? 0 : -1; dy <= 1; dy++) {
          const sxy = sx + (dy < 0 ? gy0 : dy > 0 ? gy1 : 0);
          if (sxy > reach2) continue;
          for (let dz = half && dx === 0 && dy === 0 ? 0 : -1; dz <= 1; dz++) {
            if (sxy + (dz < 0 ? gz0 : dz > 0 ? gz1 : 0) > reach2) continue;
            const sameCell = dx === 0 && dy === 0 && dz === 0;
            const kx = cx + dx, ky = cy + dy, kz = cz + dz;
            const h = cellHash(kx, ky, kz) & mask;
            for (let q = ST[h], qe = ST[h + 1]; q < qe; q++) {
              if (SK[q * 3] !== kx || SK[q * 3 + 1] !== ky || SK[q * 3 + 2] !== kz) continue;
              const j = SI[q];
              if (j === i) continue;
              const cj = C[j];
              if (big) {
                if ((cj & CAT_BIG) !== 0 && j < i) continue;
                if (!mv && (cj & CAT_MOVER) === 0 && !inPhase) continue;
              } else {
                const jm = (cj & CAT_MOVER) !== 0;
                if (mv) { if (jm && j < i) continue; }
                else { if (jm || (sameCell && j < i)) continue; }
              }
              if (state[j] === DEAD) continue;
              const ex = SP[q * 3] - xi, ey = SP[q * 3 + 1] - yi, ez = SP[q * 3 + 2] - zi;
              const lim = (R[i] + R[j]) * mf;
              if (ex * ex + ey * ey + ez * ez >= lim * lim && (!rel || (parent[i] !== j && parent[j] !== i))) continue;
              const res = this.tryMerge(i, j, P, R, mf);
              if (res === 0) continue;
              const sv = res === 1 ? i : j;
              if (R[sv] > rAll) rAll = R[sv];
              if ((C[sv] & CAT_BIG) === 0 && R[sv] > rSmall) rSmall = R[sv];
              if (res === 2) break outer;
              if (!rel) { const r = (R[i] + (big ? rAll : rSmall)) * SAFE; reach2 = r * r; }
            }
          }
        }
      }
    }
  }

  /** Examine la paire (i, j) ; 0 : rien, 1 : i absorbe j, 2 : i est absorbée. */
  private tryMerge(i: number, j: number, P: Float64Array, R: Float64Array, mf: number): number {
    const px = this.px, parent = this.parent, state = this.state;
    const ex = P[j * 3] - P[i * 3], ey = P[j * 3 + 1] - P[i * 3 + 1], ez = P[j * 3 + 2] - P[i * 3 + 2];
    const d2 = ex * ex + ey * ey + ez * ez;
    const sr = R[i] + R[j];
    if (parent[i] === j || parent[j] === i) {
      // la perle se sépare de sa mère dès qu'elles ne se touchent plus
      if (d2 > sr * sr) { if (parent[i] === j) parent[i] = -1; else parent[j] = -1; }
      return 0;
    }
    const lim = sr * mf;
    if (d2 >= lim * lim) return 0;
    const ti = this.tri[i] * 3, tj = this.tri[j] * 3;
    if (px.n[ti] * px.n[tj] + px.n[ti + 1] * px.n[tj + 1] + px.n[ti + 2] * px.n[tj + 2] <= 0.3) return 0;
    // la plus volumineuse survit (égalité : plus petit identifiant)
    const iWins = this.vol[i] > this.vol[j] || (this.vol[i] === this.vol[j] && this.id[i] < this.id[j]);
    const s = iWins ? i : j, k = iWins ? j : i;
    const vs = this.vol[s], vk = this.vol[k], vt = vs + vk;
    for (let c = 0; c < 3; c++) this.vel[s * 3 + c] = (this.vel[s * 3 + c] * vs + this.vel[k * 3 + c] * vk) / vt;
    projectTangent(this.vel, s * 3, px.n, this.tri[s] * 3, false);
    this.vol[s] = vt;
    if (this.rank[k] < this.rank[s]) this.rank[s] = this.rank[k];
    if (state[k] === RUNNING && state[s] !== RUNNING) state[s] = RUNNING;
    this.lost[s] += this.lost[k];
    this.listener?.onMerge?.(s, k);
    this.vol[k] = 0;
    this.kill(k, DIE_MERGED, s);
    this.stats.merged++;
    R[s] = this.rad[s] = this.radiusOf(vt);
    return k === i ? 2 : 1;
  }

  // ---- 9. nettoyage
  private cleanup(): void {
    const vmin = this.p.volMin;
    for (let i = 0; i < this.used; i++) {
      if (this.state[i] === DEAD) continue;
      if (this.vol[i] < vmin) { this.ledger.culled += this.vol[i]; this.vol[i] = 0; this.kill(i, DIE_EVAPORATED); }
    }
  }

  /** Volume présent (gouttes + arcs). */
  liveVolume(): number {
    let s = 0;
    for (let i = 0; i < this.used; i++) if (this.state[i] !== DEAD) s += this.vol[i];
    for (let a = 0; a < this.arcUsed; a++) if (this.arcAlive[a]) s += this.arcVol[a];
    return s;
  }

  /**
   * Durée de boucle en ticks : arrondie à un multiple de STATIC_PHASE (la quinconce des gouttes immobiles dépend
   * du tick ; elle doit être identique d'une période à l'autre).
   */
  get loopTicks(): number { return loopTicksOf(this.p.loopDuration); }

  /**
   * Forçage périodique (PLAN §6.1) : à appeler au début de chaque période. Les générateurs d'émission et de
   * dynamique repartent de la même graine et le reliquat du débit de pluie est remis à zéro : le calendrier
   * d'émission est identique d'une période à l'autre.
   */
  resetForcing(): void {
    this.rngEmit.reset(this.p.seed, 1);
    this.rngDyn.reset(this.p.seed, 2);
    this.rainAccum = 0;
  }

  /**
   * Hachage de convergence de boucle : tout l'état qui influence la suite (gouttes case par case, pile des cases
   * libres, arcs, sites, humidité en âge relatif), sans horloge ni identifiants ni générateurs (remis à zéro
   * par `resetForcing`). Deux fins de période de même hachage donnent la même période suivante.
   */
  loopHash(): number {
    const buf = new DataView(new ArrayBuffer(8));
    let h = 0x811c9dc5 >>> 0;
    const byte = (b: number) => { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; };
    const i32 = (x: number) => { byte(x & 255); byte((x >>> 8) & 255); byte((x >>> 16) & 255); byte((x >>> 24) & 255); };
    const f64 = (x: number) => { buf.setFloat64(0, x, true); for (let k = 0; k < 8; k++) byte(buf.getUint8(k)); };
    // l'ensemble des cases libres est déjà décrit par les états DEAD ; l'ordre interne du tas est sans effet
    i32(this.used); i32(this.freeTop);
    for (let i = 0; i < this.used; i++) {
      if (this.state[i] === DEAD) continue;
      i32(i); i32(this.tri[i]); f64(this.u[i]); f64(this.v[i]);
      f64(this.vel[i * 3]); f64(this.vel[i * 3 + 1]); f64(this.vel[i * 3 + 2]);
      f64(this.vol[i]); byte(this.state[i]); f64(this.rank[i]); i32(this.site[i]);
      f64(this.travel[i]); f64(this.nextBead[i]); f64(this.lost[i]); f64(this.depAcc[i]); i32(this.parent[i]);
      f64(this.edgeOut[i * 3]); f64(this.edgeOut[i * 3 + 1]); f64(this.edgeOut[i * 3 + 2]); f64(this.pend[i]);
    }
    i32(this.arcUsed);
    for (const a of this.arcFree) i32(a);
    for (let a = 0; a < this.arcUsed; a++) {
      if (!this.arcAlive[a]) continue;
      i32(a); i32(this.tick - this.arcTick0[a]); i32(this.arcTri[a]); f64(this.arcVol[a]); f64(this.arcRank[a]);
      for (let c = 0; c < 3; c++) { f64(this.arcP0[a * 3 + c]); f64(this.arcV0[a * 3 + c]); f64(this.arcPrev[a * 3 + c]); }
    }
    for (let s = 0; s < this.siteCount; s++) { i32(this.siteDrop[s]); i32(this.siteWait[s]); }
    i32(this.wet.ageHash(this.tick));
    return h >>> 0;
  }

  /** Hachage FNV-1a de l'état (PLAN §4.1.8). `withClock = false` ignore tick et identifiants (boucle). */
  stateHash(withClock = true): number {
    const buf = new DataView(new ArrayBuffer(8));
    let h = 0x811c9dc5 >>> 0;
    const byte = (b: number) => { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; };
    const i32 = (x: number) => { byte(x & 255); byte((x >>> 8) & 255); byte((x >>> 16) & 255); byte((x >>> 24) & 255); };
    const f64 = (x: number) => { buf.setFloat64(0, x, true); for (let k = 0; k < 8; k++) byte(buf.getUint8(k)); };
    if (withClock) i32(this.tick);
    for (let i = 0; i < this.used; i++) {
      if (this.state[i] === DEAD) continue;
      i32(i); i32(this.tri[i]); f64(this.u[i]); f64(this.v[i]);
      f64(this.vel[i * 3]); f64(this.vel[i * 3 + 1]); f64(this.vel[i * 3 + 2]);
      f64(this.vol[i]); byte(this.state[i]); f64(this.rank[i]); i32(this.site[i]);
      if (withClock) i32(this.id[i]);
    }
    for (let a = 0; a < this.arcUsed; a++) {
      if (!this.arcAlive[a]) continue;
      i32(a); f64(this.arcP0[a * 3]); f64(this.arcP0[a * 3 + 1]); f64(this.arcP0[a * 3 + 2]); f64(this.arcVol[a]);
    }
    for (let s = 0; s < this.siteCount; s++) { i32(this.siteDrop[s]); i32(this.siteWait[s]); }
    for (const x of this.rngEmit.state()) i32(x);
    for (const x of this.rngDyn.state()) i32(x);
    return h >>> 0;
  }
}

/** Durée de boucle en ticks, multiple de STATIC_PHASE. */
export function loopTicksOf(loopDuration: number): number {
  const t = Math.floor(loopDuration * TICK_RATE + 0.5);
  return Math.max(STATIC_PHASE, Math.floor(t / STATIC_PHASE + 0.5) * STATIC_PHASE);
}

// =====================================================================
// Utilitaires
// =====================================================================
function sq(x: number): number { return x * x; }
/**
 * Grille de hachage rangée par tri par comptage (fusion) : l'alvéole h occupe [start[h], start[h + 1]), indices
 * croissants, avec clés de cellule et positions recopiées pour un parcours contigu.
 */
class MergeGrid {
  start = new Int32Array(0);
  idx = new Int32Array(0);
  keys = new Int32Array(0);
  pos = new Float64Array(0);
  private hsize = 0;
  /** Remet les compteurs à zéro ; l'appelant compte ensuite ses gouttes dans start[h]. */
  begin(hsize: number, cap: number): void {
    if (this.start.length < hsize + 1) this.start = new Int32Array(hsize + 1);
    if (this.idx.length < cap) { this.idx = new Int32Array(cap); this.keys = new Int32Array(cap * 3); this.pos = new Float64Array(cap * 3); }
    this.start.fill(0, 0, hsize + 1);
    this.hsize = hsize;
  }
  /** Range les gouttes i < n d'alvéole H[i] ≥ 0 (comptées dans start) avec leurs clés K et positions P. */
  fill(n: number, H: Int32Array, K: Int32Array, P: Float64Array): void {
    const st = this.start, hs = this.hsize, I = this.idx, SK = this.keys, SP = this.pos;
    for (let h = 1; h <= hs; h++) st[h] += st[h - 1];
    for (let i = n - 1; i >= 0; i--) {
      const h = H[i];
      if (h < 0) continue;
      const q = --st[h];
      I[q] = i;
      SK[q * 3] = K[i * 3]; SK[q * 3 + 1] = K[i * 3 + 1]; SK[q * 3 + 2] = K[i * 3 + 2];
      SP[q * 3] = P[i * 3]; SP[q * 3 + 1] = P[i * 3 + 1]; SP[q * 3 + 2] = P[i * 3 + 2];
    }
  }
}

/** hachage de cellule bon marché (grilles spatiales) */
export function cellHash(x: number, y: number, z: number): number {
  // les bits bas de x·k ne dépendent que des bits bas de x : finaliseur (murmur3 fmix32) indispensable avant masquage
  let h = Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791);
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return h >>> 0;
}

export function baryPos(px: Proxy, t: number, u: number, v: number, out: number[] | Float64Array): void {
  const a = px.tri[t * 3] * 3, b = px.tri[t * 3 + 1] * 3, c = px.tri[t * 3 + 2] * 3, P = px.pos;
  const w = 1 - u - v;
  out[0] = w * P[a] + u * P[b] + v * P[c];
  out[1] = w * P[a + 1] + u * P[b + 1] + v * P[c + 1];
  out[2] = w * P[a + 2] + u * P[b + 2] + v * P[c + 2];
}

/** Projette le vecteur (3 composantes à l'offset o) dans le plan de normale n[no..]. */
function projectTangent(vec: Float64Array, o: number, n: Float64Array, no: number, keepNorm: boolean): void {
  const l0 = keepNorm ? Math.sqrt(vec[o] * vec[o] + vec[o + 1] * vec[o + 1] + vec[o + 2] * vec[o + 2]) : 0;
  const d = vec[o] * n[no] + vec[o + 1] * n[no + 1] + vec[o + 2] * n[no + 2];
  vec[o] -= d * n[no]; vec[o + 1] -= d * n[no + 1]; vec[o + 2] -= d * n[no + 2];
  if (keepNorm) {
    const l1 = Math.sqrt(vec[o] * vec[o] + vec[o + 1] * vec[o + 1] + vec[o + 2] * vec[o + 2]);
    if (l1 > 1e-15) { const s = l0 / l1; vec[o] *= s; vec[o + 1] *= s; vec[o + 2] *= s; }
  }
}

export function computeVertexNormals(px: Proxy): Float64Array {
  const N = new Float64Array(px.nVerts * 3);
  for (let t = 0; t < px.nTris; t++) for (let k = 0; k < 3; k++) {
    const v = px.tri[t * 3 + k] * 3;
    N[v] += px.n[t * 3] * px.area[t]; N[v + 1] += px.n[t * 3 + 1] * px.area[t]; N[v + 2] += px.n[t * 3 + 2] * px.area[t];
  }
  for (let v = 0; v < px.nVerts; v++) {
    const l = Math.sqrt(sq(N[v * 3]) + sq(N[v * 3 + 1]) + sq(N[v * 3 + 2])) || 1;
    N[v * 3] /= l; N[v * 3 + 1] /= l; N[v * 3 + 2] /= l;
  }
  return N;
}

/**
 * Normales par coin de triangle (3 par triangle, 9 flottants, lot 7.1b) : n'additionne les faces incidentes que
 * lorsque leur normale est à moins de 60° (dot > 0,5), pour ne pas lisser à travers les deux faces d'une feuille mince.
 */
export function computeCornerNormals(px: Proxy): Float64Array {
  const nV = px.nVerts, nT = px.nTris, tri = px.tri, fn = px.n, area = px.area;
  const start = new Int32Array(nV + 1);
  for (let i = 0; i < nT * 3; i++) start[tri[i] + 1]++;
  for (let v = 0; v < nV; v++) start[v + 1] += start[v];
  const list = new Int32Array(nT * 3);
  const cur = start.slice();
  for (let t = 0; t < nT; t++) {
    list[cur[tri[t * 3]]++] = t;
    list[cur[tri[t * 3 + 1]]++] = t;
    list[cur[tri[t * 3 + 2]]++] = t;
  }
  const out = new Float64Array(nT * 9);
  for (let t = 0; t < nT; t++) {
    const t3 = t * 3, fnx = fn[t3], fny = fn[t3 + 1], fnz = fn[t3 + 2];
    for (let k = 0; k < 3; k++) {
      const v = tri[t3 + k];
      let sx = 0, sy = 0, sz = 0;
      for (let p = start[v], pe = start[v + 1]; p < pe; p++) {
        const o = list[p], o3 = o * 3;
        if (fnx * fn[o3] + fny * fn[o3 + 1] + fnz * fn[o3 + 2] > 0.5) {
          const w = area[o];
          sx += fn[o3] * w; sy += fn[o3 + 1] * w; sz += fn[o3 + 2] * w;
        }
      }
      const l = Math.sqrt(sx * sx + sy * sy + sz * sz) || 1;
      const c = (t3 + k) * 3;
      out[c] = sx / l; out[c + 1] = sy / l; out[c + 2] = sz / l;
    }
  }
  return out;
}

/** Exposition à la pluie par triangle (PLAN §4.2.6) : fraction de 4 rayons qui ne touchent rien. */
export function computeExposure(px: Proxy, dx: number, dy: number, dz: number): Float64Array {
  const ex = new Float64Array(px.nTris);
  computeExposureRange(px, dx, dy, dz, ex, 0, px.nTris);
  return ex;
}

/** Exposition des triangles [t0, t1) seulement (calcul découpé sur plusieurs images, mode live). */
export function computeExposureRange(px: Proxy, dx: number, dy: number, dz: number, ex: Float64Array, t0: number, t1: number): void {
  const offs = [[1 / 3, 1 / 3], [0.6, 0.2], [0.2, 0.6], [0.2, 0.2]];
  const P = [0, 0, 0];
  for (let t = t0; t < t1; t++) {
    let free = 0;
    for (const [u, v] of offs) {
      baryPos(px, t, u, v, P);
      const o = t * 3;
      const ox = P[0] + px.n[o] * 1e-4, oy = P[1] + px.n[o + 1] * 1e-4, oz = P[2] + px.n[o + 2] * 1e-4;
      if (!px.bvh.raycast(ox, oy, oz, -dx, -dy, -dz, 1e3, t)) free++;
    }
    ex[t] = free / offs.length;
  }
}

/** Table d'alias de Vose (déterministe). */
export function buildAlias(w: number[]): { prob: Float64Array; alias: Int32Array } {
  const n = w.length;
  let sum = 0; for (const x of w) sum += x;
  const prob = new Float64Array(n), alias = new Int32Array(n);
  const scaled = w.map((x) => (x * n) / sum);
  const small: number[] = [], large: number[] = [];
  for (let i = n - 1; i >= 0; i--) (scaled[i] < 1 ? small : large).push(i);
  while (small.length && large.length) {
    const s = small.pop()!, l = large.pop()!;
    prob[s] = scaled[s]; alias[s] = l;
    scaled[l] = scaled[l] + scaled[s] - 1;
    (scaled[l] < 1 ? small : large).push(l);
  }
  while (large.length) { const l = large.pop()!; prob[l] = 1; alias[l] = l; }
  while (small.length) { const s = small.pop()!; prob[s] = 1; alias[s] = s; }
  return { prob, alias };
}
export function sampleAlias(t: { prob: Float64Array; alias: Int32Array }, rng: Rng): number {
  const n = t.prob.length;
  const k = Math.floor(rng.float() * n);
  return rng.float() < t.prob[k] ? k : t.alias[k];
}

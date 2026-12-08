/**
 * Grille d'humidité clairsemée en position de repos (PLAN §4.6).
 * Cases cubiques de côté `cell`, regroupées en briques de 4×4×4 cases contiguës en mémoire ; les briques
 * sont rangées dans une table de hachage à adressage ouvert sur tableaux typés (aucune Map/Set).
 * Une traînée et les lectures voisines tombent dans la même brique : peu de défauts de cache.
 * Lecture : w = clamp(1 − (tick − tickCell)·dt / dryTime, 0, 1) ; tickCell = NEVER : case jamais mouillée.
 * (Un dépôt remet toujours la case à 1 : seul le tick du dernier dépôt est stocké.)
 */
const BRICK = 64; // 4×4×4
const NEVER = -2147483648;

export class WetGrid {
  cell: number;
  dryTime: number;
  /** nombre de cases mouillées conservées */
  size = 0;
  /** nombre de briques allouées */
  bricks = 0;
  private cap: number;
  private readonly minCap: number;
  private mask: number;
  /** clés de briques entrelacées (x, y, z, occupé) */
  private keys: Int32Array;
  private tk: Int32Array;
  /** mode enregistrement : deux derniers passages distincts (ticks), −1 = aucun */
  private rec: boolean;
  private p1: Int32Array | null = null;
  private p2: Int32Array | null = null;
  private dt: number;
  /** dernière brique trouvée (les accès successifs sont très souvent dans la même brique) */
  private lbx = 0x7fffffff; private lby = 0; private lbz = 0; private lslot = -1;

  constructor(cellMeters: number, dt: number, dryTime: number, record = false, capacityBricks = 1 << 10) {
    this.dt = dt; this.dryTime = dryTime;
    this.cell = cellMeters;
    this.rec = record;
    this.cap = capacityBricks; this.minCap = capacityBricks; this.mask = capacityBricks - 1;
    this.keys = new Int32Array(capacityBricks * 4);
    this.tk = new Int32Array(capacityBricks * BRICK).fill(NEVER);
    if (record) { this.p1 = new Int32Array(capacityBricks * BRICK).fill(-1); this.p2 = new Int32Array(capacityBricks * BRICK).fill(-1); }
  }

  private static h(x: number, y: number, z: number): number {
    let h = Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841) ^ Math.imul(z, 0xcb1ab31f);
    // finaliseur complet (murmur3 fmix32) : avec un sondage linéaire, un mélange partiel crée des grappes
    h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
    return h >>> 0;
  }

  /** emplacement de la brique, ou −1 − (emplacement libre où l'insérer) */
  private find(x: number, y: number, z: number): number {
    if (x === this.lbx && y === this.lby && z === this.lbz) return this.lslot;
    let i = WetGrid.h(x, y, z) & this.mask;
    const k = this.keys;
    while (k[i * 4 + 3] !== 0) {
      if (k[i * 4] === x && k[i * 4 + 1] === y && k[i * 4 + 2] === z) {
        this.lbx = x; this.lby = y; this.lbz = z; this.lslot = i;
        return i;
      }
      i = (i + 1) & this.mask;
    }
    return -1 - i;
  }

  private static local(ix: number, iy: number, iz: number): number {
    return ((ix & 3) << 4) | ((iy & 3) << 2) | (iz & 3);
  }

  /**
   * Table pleine : reconstruction. Hors mode enregistrement, les cases sèches (lecture = 0) sont effacées,
   * les briques vides abandonnées et la capacité choisie pour une charge ≤ 0,2 : la table suit la surface
   * mouillée récente au lieu de grossir sans fin. En mode enregistrement, tout est gardé et la capacité double.
   */
  private grow(tick: number): void {
    const oKeys = this.keys, oTk = this.tk, oP1 = this.p1, oP2 = this.p2, oCap = this.cap;
    const k = this.dt / this.dryTime;
    let cap = oCap * 2;
    if (!this.rec) {
      let live = 0;
      for (let b = 0; b < oCap; b++) {
        if (oKeys[b * 4 + 3] === 0) continue;
        const o = b * BRICK;
        for (let c = 0; c < BRICK; c++) {
          if (oTk[o + c] !== NEVER && 1 - (tick - oTk[o + c]) * k > 0) { live++; break; }
        }
      }
      cap = this.minCap;
      while (live * 10 > cap * 2) cap *= 2;
    }
    this.cap = cap; this.mask = cap - 1; this.size = 0; this.bricks = 0; this.lbx = 0x7fffffff; this.lslot = -1;
    this.keys = new Int32Array(cap * 4); this.tk = new Int32Array(cap * BRICK).fill(NEVER);
    if (this.rec) { this.p1 = new Int32Array(cap * BRICK).fill(-1); this.p2 = new Int32Array(cap * BRICK).fill(-1); }
    for (let b = 0; b < oCap; b++) {
      if (oKeys[b * 4 + 3] === 0) continue;
      const o = b * BRICK;
      let n = 0;
      for (let c = 0; c < BRICK; c++) {
        if (oTk[o + c] === NEVER) continue;
        if (!this.rec && 1 - (tick - oTk[o + c]) * k <= 0) continue;
        n++;
      }
      if (n === 0 && !this.rec) continue;
      const f = -1 - this.find(oKeys[b * 4], oKeys[b * 4 + 1], oKeys[b * 4 + 2]);
      this.setKey(f, oKeys[b * 4], oKeys[b * 4 + 1], oKeys[b * 4 + 2]);
      const d = f * BRICK;
      for (let c = 0; c < BRICK; c++) {
        const t = oTk[o + c];
        if (t === NEVER || (!this.rec && 1 - (tick - t) * k <= 0)) continue;
        this.tk[d + c] = t; this.size++;
        if (this.rec) { this.p1![d + c] = oP1![o + c]; this.p2![d + c] = oP2![o + c]; }
      }
    }
  }

  private setKey(i: number, x: number, y: number, z: number): void {
    const k = this.keys; k[i * 4] = x; k[i * 4 + 1] = y; k[i * 4 + 2] = z; k[i * 4 + 3] = 1;
    this.bricks++;
  }

  /** Humidité au point (x, y, z) à l'instant `tick`. */
  sample(x: number, y: number, z: number, tick: number): number {
    const c = this.cell;
    const ix = Math.floor(x / c), iy = Math.floor(y / c), iz = Math.floor(z / c);
    const s = this.find(ix >> 2, iy >> 2, iz >> 2);
    if (s < 0) return 0;
    const i = s * BRICK + WetGrid.local(ix, iy, iz);
    const t = this.tk[i];
    if (t === NEVER) return 0;
    const w = 1 - ((tick - t) * this.dt) / this.dryTime;
    return w <= 0 ? 0 : w >= 1 ? 1 : w;
  }

  /** Mouille les cases dont le centre est à moins de r du point (et, si n est donnée, que le plan tangent traverse). */
  deposit(x: number, y: number, z: number, r: number, tick: number, nx = 0, ny = 0, nz = 0): void {
    this.depositSegment(x, y, z, x, y, z, r, tick, nx, ny, nz);
  }

  /**
   * Mouille la capsule de rayon r autour du segment [a, b] : chaque case une seule fois (au lieu d'une suite
   * de boules qui se recouvrent). Les cases contenant a et b sont toujours mouillées. Avec une normale n,
   * seules les cases que le plan tangent (passant par a) traverse ; une boule 3D remplirait 2 à 3 couches
   * de cases que les lectures, faites sur la surface, ne consultent jamais.
   */
  depositSegment(ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number, tick: number, nx = 0, ny = 0, nz = 0): void {
    const c = this.cell;
    const A = this.sA, E = this.sE, N = this.sN, LO = this.sLo, HI = this.sHi, I = this.sI;
    A[0] = ax; A[1] = ay; A[2] = az;
    E[0] = bx - ax; E[1] = by - ay; E[2] = bz - az;
    N[0] = nx; N[1] = ny; N[2] = nz;
    for (let k = 0; k < 3; k++) {
      const lo = Math.min(A[k], A[k] + E[k]), hi = Math.max(A[k], A[k] + E[k]);
      LO[k] = Math.floor((lo - r) / c); HI[k] = Math.floor((hi + r) / c);
    }
    const anx = Math.abs(nx), any = Math.abs(ny), anz = Math.abs(nz);
    const slab = 0.5 * c * (anx + any + anz);
    // boucle interne sur l'axe dominant de la normale : l'intervalle traversé par le plan tangent y est calculé
    const wA = anz >= anx && anz >= any ? 2 : any >= anx ? 1 : 0;
    const uA = wA === 0 ? 1 : 0, vA = wA === 2 ? 1 : 2;
    const useN = slab > 0 && Math.abs(N[wA]) > 1e-6;
    const hax = Math.floor(ax / c), hay = Math.floor(ay / c), haz = Math.floor(az / c);
    const hbx = Math.floor(bx / c), hby = Math.floor(by / c), hbz = Math.floor(bz / c);
    const ex = E[0], ey = E[1], ez = E[2];
    const ee = ex * ex + ey * ey + ez * ez;
    const r2 = r * r;
    const nw = N[wA];
    for (let iu = LO[uA]; iu <= HI[uA]; iu++) {
      const qu = (iu + 0.5) * c - A[uA];
      for (let iv = LO[vA]; iv <= HI[vA]; iv++) {
        const qv = (iv + 0.5) * c - A[vA];
        let w0 = LO[wA], w1 = HI[wA];
        if (useN) {
          // |N[u]·qu + N[v]·qv + nw·qw| ≤ slab, qw = (iw + 0.5)·c − A[w]
          const rest = N[uA] * qu + N[vA] * qv;
          const qa = (-slab - rest) / nw, qb = (slab - rest) / nw;
          const lo = Math.ceil((Math.min(qa, qb) + A[wA]) / c - 0.5), hi = Math.floor((Math.max(qa, qb) + A[wA]) / c - 0.5);
          if (lo > w0) w0 = lo;
          if (hi < w1) w1 = hi;
        }
        for (let iw = w0; iw <= w1; iw++) {
          I[uA] = iu; I[vA] = iv; I[wA] = iw;
          const ix = I[0], iy = I[1], iz = I[2];
          const qx = (ix + 0.5) * c - ax, qy = (iy + 0.5) * c - ay, qz = (iz + 0.5) * c - az;
          let t = ee > 0 ? (qx * ex + qy * ey + qz * ez) / ee : 0;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const dx = qx - t * ex, dy = qy - t * ey, dz = qz - t * ez;
          if (dx * dx + dy * dy + dz * dz > r2) continue;
          this.touch(ix, iy, iz, tick);
        }
      }
    }
    // les cases contenant les extrémités sont toujours mouillées (rayon plus petit qu'une case)
    this.touch(hax, hay, haz, tick);
    if (hbx !== hax || hby !== hay || hbz !== haz) this.touch(hbx, hby, hbz, tick);
  }

  private readonly sA = new Float64Array(3);
  private readonly sE = new Float64Array(3);
  private readonly sN = new Float64Array(3);
  private readonly sLo = new Int32Array(3);
  private readonly sHi = new Int32Array(3);
  private readonly sI = new Int32Array(3);

  private touch(ix: number, iy: number, iz: number, tick: number): void {
    const bx = ix >> 2, by = iy >> 2, bz = iz >> 2;
    let s = this.find(bx, by, bz);
    if (s < 0) {
      if ((this.bricks + 1) * 10 > this.cap * 4) { this.grow(tick); s = this.find(bx, by, bz); }
      s = -1 - s;
      this.setKey(s, bx, by, bz);
    }
    const i = s * BRICK + WetGrid.local(ix, iy, iz);
    if (this.tk[i] === NEVER) this.size++;
    this.tk[i] = tick;
    if (this.rec) {
      const p1 = this.p1!, p2 = this.p2!;
      const minSep = Math.ceil(0.5 / this.dt);
      if (p1[i] < 0 || tick - p1[i] > minSep) { p2[i] = p1[i]; p1[i] = tick; } else p1[i] = tick;
    }
  }

  clear(): void {
    this.keys.fill(0); this.tk.fill(NEVER); this.size = 0; this.bricks = 0;
    this.lbx = 0x7fffffff; this.lslot = -1;
    if (this.rec) { this.p1!.fill(-1); this.p2!.fill(-1); }
  }

  /**
   * Hachage indépendant de l'ordre de la table (somme de hachages par case) des cases encore humides, avec leur
   * âge relatif (tick − tickCell) : deux grilles de même humidité apparente ont le même hachage.
   */
  ageHash(tick: number): number {
    const k = this.keys, dry = this.dryTime / this.dt;
    let sum = 0;
    for (let b = 0; b < this.cap; b++) {
      if (k[b * 4 + 3] === 0) continue;
      for (let c = 0; c < BRICK; c++) {
        const t = this.tk[b * BRICK + c];
        if (t === NEVER) continue;
        const age = tick - t;
        if (age >= dry) continue;
        let h = Math.imul(k[b * 4], 0x8da6b343) ^ Math.imul(k[b * 4 + 1], 0xd8163841) ^ Math.imul(k[b * 4 + 2], 0xcb1ab31f);
        h ^= Math.imul(c + 1, 0x9e3779b1) ^ Math.imul(age, 0x85ebca6b);
        h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
        sum = (sum + (h >>> 0)) >>> 0;
      }
    }
    return sum;
  }

  /** Hachage du contenu : briques dans l'ordre de la table, cases dans l'ordre local ; déterministe. */
  hashInto(h: number, mix: (h: number, x: number) => number): number {
    const k = this.keys;
    for (let b = 0; b < this.cap; b++) {
      if (k[b * 4 + 3] === 0) continue;
      for (let c = 0; c < BRICK; c++) {
        const i = b * BRICK + c;
        if (this.tk[i] === NEVER) continue;
        h = mix(h, k[b * 4]); h = mix(h, k[b * 4 + 1]); h = mix(h, k[b * 4 + 2]); h = mix(h, c); h = mix(h, this.tk[i]);
      }
    }
    return h;
  }
}

/**
 * Grille d'humidité clairsemée en position de repos (PLAN §4.6).
 * Table de hachage à adressage ouvert sur tableaux typés ; aucune itération sur Map/Set.
 * Lecture : w = clamp(value − (tick − tickCell)·dt / dryTime, 0, 1).
 */
export class WetGrid {
  cell: number;
  private cap: number;
  private mask: number;
  private kx: Int32Array;
  private ky: Int32Array;
  private kz: Int32Array;
  private used: Uint8Array;
  private val: Float32Array;
  private tk: Int32Array;
  /** mode enregistrement : deux derniers passages distincts (ticks), −1 = aucun */
  private rec: boolean;
  private p1: Int32Array | null = null;
  private p2: Int32Array | null = null;
  size = 0;
  private dt: number;
  dryTime: number;

  constructor(cellMeters: number, dt: number, dryTime: number, record = false, capacity = 1 << 14) {
    this.dt = dt; this.dryTime = dryTime;
    this.cell = cellMeters;
    this.rec = record;
    this.cap = capacity;
    this.mask = capacity - 1;
    this.kx = new Int32Array(capacity); this.ky = new Int32Array(capacity); this.kz = new Int32Array(capacity);
    this.used = new Uint8Array(capacity);
    this.val = new Float32Array(capacity);
    this.tk = new Int32Array(capacity);
    if (record) { this.p1 = new Int32Array(capacity).fill(-1); this.p2 = new Int32Array(capacity).fill(-1); }
  }

  private static h(x: number, y: number, z: number): number {
    let h = Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841) ^ Math.imul(z, 0xcb1ab31f);
    h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12;
    return h >>> 0;
  }

  private find(x: number, y: number, z: number): number {
    let i = WetGrid.h(x, y, z) & this.mask;
    while (this.used[i]) {
      if (this.kx[i] === x && this.ky[i] === y && this.kz[i] === z) return i;
      i = (i + 1) & this.mask;
    }
    return -1 - i;
  }

  private grow(): void {
    const old = { kx: this.kx, ky: this.ky, kz: this.kz, used: this.used, val: this.val, tk: this.tk, p1: this.p1, p2: this.p2, cap: this.cap };
    this.cap *= 2; this.mask = this.cap - 1;
    this.kx = new Int32Array(this.cap); this.ky = new Int32Array(this.cap); this.kz = new Int32Array(this.cap);
    this.used = new Uint8Array(this.cap); this.val = new Float32Array(this.cap); this.tk = new Int32Array(this.cap);
    if (this.rec) { this.p1 = new Int32Array(this.cap).fill(-1); this.p2 = new Int32Array(this.cap).fill(-1); }
    for (let j = 0; j < old.cap; j++) {
      if (!old.used[j]) continue;
      const f = -1 - this.find(old.kx[j], old.ky[j], old.kz[j]);
      this.used[f] = 1; this.kx[f] = old.kx[j]; this.ky[f] = old.ky[j]; this.kz[f] = old.kz[j];
      this.val[f] = old.val[j]; this.tk[f] = old.tk[j];
      if (this.rec) { this.p1![f] = old.p1![j]; this.p2![f] = old.p2![j]; }
    }
  }

  /** Humidité au point (x, y, z) à l'instant `tick`. */
  sample(x: number, y: number, z: number, tick: number): number {
    const i = this.find(Math.floor(x / this.cell), Math.floor(y / this.cell), Math.floor(z / this.cell));
    if (i < 0) return 0;
    const w = this.val[i] - ((tick - this.tk[i]) * this.dt) / this.dryTime;
    return w <= 0 ? 0 : w >= 1 ? 1 : w;
  }

  /** Mouille toutes les cellules dont le centre est à moins de r du point. */
  deposit(x: number, y: number, z: number, r: number, tick: number): void {
    const c = this.cell;
    const x0 = Math.floor((x - r) / c), x1 = Math.floor((x + r) / c);
    const y0 = Math.floor((y - r) / c), y1 = Math.floor((y + r) / c);
    const z0 = Math.floor((z - r) / c), z1 = Math.floor((z + r) / c);
    const r2 = r * r;
    const minSep = Math.ceil(0.5 / this.dt);
    for (let ix = x0; ix <= x1; ix++) for (let iy = y0; iy <= y1; iy++) for (let iz = z0; iz <= z1; iz++) {
      const cx = (ix + 0.5) * c - x, cy = (iy + 0.5) * c - y, cz = (iz + 0.5) * c - z;
      if (cx * cx + cy * cy + cz * cz > r2 && !(ix === Math.floor(x / c) && iy === Math.floor(y / c) && iz === Math.floor(z / c))) continue;
      let i = this.find(ix, iy, iz);
      if (i < 0) {
        if ((this.size + 1) * 10 > this.cap * 6) { this.grow(); i = this.find(ix, iy, iz); }
        i = -1 - i;
        this.used[i] = 1; this.kx[i] = ix; this.ky[i] = iy; this.kz[i] = iz; this.size++;
      }
      this.val[i] = 1; this.tk[i] = tick;
      if (this.rec) {
        const p1 = this.p1!, p2 = this.p2!;
        if (p1[i] < 0 || tick - p1[i] > minSep) { p2[i] = p1[i]; p1[i] = tick; } else p1[i] = tick;
      }
    }
  }

  clear(): void {
    this.used.fill(0); this.size = 0;
    if (this.rec) { this.p1!.fill(-1); this.p2!.fill(-1); }
  }

  /** Hachage du contenu (pour stateHash) : ordre des cases de la table, déterministe. */
  hashInto(h: number, mix: (h: number, x: number) => number): number {
    for (let i = 0; i < this.cap; i++) if (this.used[i]) { h = mix(h, this.kx[i]); h = mix(h, this.ky[i]); h = mix(h, this.kz[i]); h = mix(h, this.tk[i]); }
    return h;
  }
}

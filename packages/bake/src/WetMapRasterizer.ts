import type { Proxy } from '@drop-sweat/core';

/**
 * Carte de traînées (PLAN §6.3) : chaque texel du maillage connaît sa position de repos ;
 * un dépôt (sphère) écrit les texels proches. Deux passages par texel (instant, force).
 * Le même code sert l'aperçu live (Float32, secondes) et le bake.
 */
/** profil d'un dépôt, en rayons de traînée */
const EDGE_IN = 0.55, EDGE_OUT = 1.15;

/** hachage spatial interne (ne sert qu'à indexer les seaux ; la distance exacte dd ≤ r² tranche) */
function cellHash(ix: number, iy: number, iz: number, mask: number): number {
  return (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) & mask;
}

export class WetMapRasterizer {
  readonly width: number;
  readonly height: number;
  /** RGBA float : R = t1, G = t2 (s), B = f1, A = f2 */
  readonly data: Float32Array;
  /** texels couverts : indice et position de repos (ordre d'origine pour encodeWetMap) */
  readonly texIndex: Int32Array;
  readonly texPos: Float32Array;
  private cell: number;
  private tableSize: number;
  private cellStart: Int32Array;
  private sortedIdx: Int32Array;
  private sortedPos: Float32Array;
  /** couples (destination, source) pour la dilatation */
  private dilate: Int32Array;
  dirty = false;
  /** séparation minimale entre deux passages distincts (s) */
  minSeparation = 0.5;

  constructor(px: Proxy, width: number, height: number, cellSize = 0.002) {
    this.width = width; this.height = height; this.cell = cellSize;
    this.data = new Float32Array(width * height * 4);
    this.clear();
    if (!px.cornerUV) throw new Error('WetMapRasterizer : le proxy n\'a pas d\'UV');
    const idx: number[] = [];
    const pos: number[] = [];
    const covered = new Int32Array(width * height).fill(-1);
    forEachUVTexel(px, width, height, (ti, t, u, v) => {
      if (covered[ti] >= 0) return;
      covered[ti] = idx.length;
      const a3 = px.tri[t * 3] * 3, b3 = px.tri[t * 3 + 1] * 3, c3 = px.tri[t * 3 + 2] * 3;
      const w = 1 - u - v;
      idx.push(ti);
      pos.push(w * px.pos[a3] + u * px.pos[b3] + v * px.pos[c3], w * px.pos[a3 + 1] + u * px.pos[b3 + 1] + v * px.pos[c3 + 1], w * px.pos[a3 + 2] + u * px.pos[b3 + 2] + v * px.pos[c3 + 2]);
    });
    this.texIndex = Int32Array.from(idx);
    this.texPos = Float32Array.from(pos);
    // regroupement par cellule 3D : copie rangée dans l'ordre des seaux (accès séquentiel dans `deposit`)
    const n = idx.length;
    let ts = 1; while (ts < n * 2) ts <<= 1;
    this.tableSize = ts;
    const mask = ts - 1;
    const h = new Int32Array(n);
    const start = new Int32Array(ts + 1);
    for (let i = 0; i < n; i++) {
      const b = cellHash(Math.floor(pos[i * 3] / cellSize), Math.floor(pos[i * 3 + 1] / cellSize), Math.floor(pos[i * 3 + 2] / cellSize), mask);
      h[i] = b;
      start[b + 1]++;
    }
    for (let b = 1; b <= ts; b++) start[b] += start[b - 1];
    const fill = start.subarray(0, ts).slice();
    const sortedIdx = new Int32Array(n);
    const sortedPos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const dst = fill[h[i]]++;
      sortedIdx[dst] = idx[i];
      sortedPos[dst * 3] = pos[i * 3];
      sortedPos[dst * 3 + 1] = pos[i * 3 + 1];
      sortedPos[dst * 3 + 2] = pos[i * 3 + 2];
    }
    this.sortedIdx = sortedIdx;
    this.sortedPos = sortedPos;
    this.cellStart = start;
    // dilatation : texels non couverts à ≤ 4 texels d'un texel couvert
    const dil: number[] = [];
    const R = 4;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (covered[y * width + x] >= 0) continue;
      let best = -1, bd = Infinity;
      for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
        if (covered[yy * width + xx] < 0) continue;
        const d = dx * dx + dy * dy;
        if (d < bd) { bd = d; best = yy * width + xx; }
      }
      if (best >= 0) dil.push(y * width + x, best);
    }
    this.dilate = Int32Array.from(dil);
  }

  get coveredTexels(): number { return this.texIndex.length; }

  /**
   * Champ par sommet du proxy (ex. masque d'émission) rendu dans l'espace UV, mêmes texels couverts et même marge que
   * la carte d'humidité : interpolation barycentrique, premier triangle gagnant, texels hors atlas à `outside`.
   */
  sampleVertexField(px: Proxy, field: ArrayLike<number>, outside = 0): Float32Array {
    const { width, height } = this;
    const out = new Float32Array(width * height).fill(outside);
    const done = new Uint8Array(width * height);
    forEachUVTexel(px, width, height, (ti, t, u, v) => {
      if (done[ti]) return;
      done[ti] = 1;
      out[ti] = (1 - u - v) * field[px.tri[t * 3]] + u * field[px.tri[t * 3 + 1]] + v * field[px.tri[t * 3 + 2]];
    });
    const L = this.dilate;
    for (let k = 0; k < L.length; k += 2) out[L[k]] = out[L[k + 1]];
    return out;
  }

  clear(): void {
    const d = this.data;
    for (let i = 0; i < this.width * this.height; i++) { d[i * 4] = -1e6; d[i * 4 + 1] = -1e6; d[i * 4 + 2] = 0; d[i * 4 + 3] = 0; }
    this.dirty = true;
  }

  /**
   * Mouille les texels autour de (x, y, z) à l'instant `time` (s) : force pleine jusqu'à EDGE_IN·r, puis décroissance
   * lisse jusqu'à 0 en EDGE_OUT·r. Un bord franc, une fois filtré bilinéairement, dessine les texels en escalier.
   */
  deposit(x: number, y: number, z: number, r0: number, time: number, strength = 1): void {
    const r = r0 * EDGE_OUT, inner = EDGE_IN / EDGE_OUT;
    const c = this.cell, mask = this.tableSize - 1;
    const d = this.data, P = this.sortedPos, cellStart = this.cellStart, texIndex = this.sortedIdx;
    const minSep = this.minSeparation;
    const x0 = Math.floor((x - r) / c), x1 = Math.floor((x + r) / c);
    const y0 = Math.floor((y - r) / c), y1 = Math.floor((y + r) / c);
    const z0 = Math.floor((z - r) / c), z1 = Math.floor((z + r) / c);
    const r2 = r * r;
    for (let ix = x0; ix <= x1; ix++) {
      const hx = Math.imul(ix, 73856093);
      for (let iy = y0; iy <= y1; iy++) {
        const hxy = hx ^ Math.imul(iy, 19349663);
        for (let iz = z0; iz <= z1; iz++) {
          const b = (hxy ^ Math.imul(iz, 83492791)) & mask;
          const s = cellStart[b], e = cellStart[b + 1];
          for (let k = s; k < e; k++) {
            const k3 = k * 3;
            const ex = P[k3] - x, ey = P[k3 + 1] - y, ez = P[k3 + 2] - z;
            const dd = ex * ex + ey * ey + ez * ez;
            if (dd > r2) continue;
            const xr = Math.sqrt(dd / r2);
            let f = strength;
            if (xr > inner) { const t = (xr - inner) / (1 - inner); f *= 1 - t * t * (3 - 2 * t); }
            if (f <= 0) continue;
            const o = texIndex[k] * 4;
            const f1 = d[o + 2], f2 = d[o + 3];
            // un frôlement faible ne chasse pas deux vraies traînées (lot 7.1b piste 6b)
            if (f1 <= 0) {
              d[o] = time; d[o + 2] = f;
            } else if (time - d[o] <= minSep) {
              d[o] = time; if (f > f1) d[o + 2] = f;
            } else if (f2 <= 0 || (f >= f2 && f2 <= f1)) {
              d[o + 1] = d[o]; d[o + 3] = f1; d[o] = time; d[o + 2] = f;
            } else if (f >= f1) {
              d[o] = time; d[o + 2] = f;
            }
          }
        }
      }
    }
    this.dirty = true;
  }

  /** Recopie les texels couverts dans la marge (évite les coutures au filtrage). */
  applyDilation(): void {
    const d = this.data, L = this.dilate;
    for (let k = 0; k < L.length; k += 2) {
      const o = L[k] * 4, s = L[k + 1] * 4;
      d[o] = d[s]; d[o + 1] = d[s + 1]; d[o + 2] = d[s + 2]; d[o + 3] = d[s + 3];
    }
  }
}

/**
 * Parcourt les texels dont le centre tombe dans un triangle de l'atlas (tolérance 1e-4), triangle par triangle :
 * `cb(indice du texel, triangle, u, v)` (barycentriques du proxy). Un texel partagé est visité une fois par triangle ;
 * l'appelant garde le premier.
 */
export function forEachUVTexel(px: Proxy, width: number, height: number, cb: (ti: number, t: number, u: number, v: number) => void): void {
  if (!px.cornerUV) throw new Error("WetMapRasterizer : le proxy n'a pas d'UV");
  const uv = px.cornerUV;
  for (let t = 0; t < px.nTris; t++) {
    const ax = uv[t * 6] * width, ay = uv[t * 6 + 1] * height;
    const bx = uv[t * 6 + 2] * width, by = uv[t * 6 + 3] * height;
    const cx = uv[t * 6 + 4] * width, cy = uv[t * 6 + 5] * height;
    const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(det) < 1e-12) continue;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(width - 1, Math.ceil(Math.max(ax, bx, cx)));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(height - 1, Math.ceil(Math.max(ay, by, cy)));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const px_ = x + 0.5, py_ = y + 0.5;
      const u = ((px_ - ax) * (cy - ay) - (cx - ax) * (py_ - ay)) / det;
      const v = ((bx - ax) * (py_ - ay) - (px_ - ax) * (by - ay)) / det;
      const e = -1e-4;
      if (u < e || v < e || u + v > 1 - e) continue;
      cb(y * width + x, t, u, v);
    }
  }
}

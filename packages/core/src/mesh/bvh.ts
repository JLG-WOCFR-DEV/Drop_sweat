/**
 * BVH plat écrit à la main (PLAN §4.2.4) : découpe à la médiane de l'axe le plus long,
 * feuilles ≤ 4 triangles. Requêtes : rayon, segment, point le plus proche.
 */
export interface RayHit { tri: number; t: number; u: number; v: number; }

export class Bvh {
  /** bornes par nœud : minx, miny, minz, maxx, maxy, maxz */
  readonly bounds: Float64Array;
  /** nœud interne : left = enfant gauche, right = enfant droit ; feuille : left = −1 − début, right = nombre */
  readonly left: Int32Array;
  readonly right: Int32Array;
  readonly triOrder: Int32Array;
  nodeCount = 0;
  readonly pos: Float64Array;
  readonly tri: Uint32Array;

  constructor(pos: Float64Array, tri: Uint32Array) {
    this.pos = pos; this.tri = tri;
    const n = tri.length / 3;
    const cap = Math.max(1, 2 * n);
    this.bounds = new Float64Array(cap * 6);
    this.left = new Int32Array(cap);
    this.right = new Int32Array(cap);
    this.triOrder = new Int32Array(n);
    const cent = new Float64Array(n * 3);
    for (let t = 0; t < n; t++) {
      for (let k = 0; k < 3; k++) {
        const a = tri[t * 3] * 3 + k, b = tri[t * 3 + 1] * 3 + k, c = tri[t * 3 + 2] * 3 + k;
        cent[t * 3 + k] = (pos[a] + pos[b] + pos[c]) / 3;
      }
      this.triOrder[t] = t;
    }
    if (n > 0) this.build(0, n, cent);
  }

  private build(start: number, end: number, cent: Float64Array): number {
    const node = this.nodeCount++;
    const b = this.bounds, o = node * 6;
    b[o] = b[o + 1] = b[o + 2] = Infinity;
    b[o + 3] = b[o + 4] = b[o + 5] = -Infinity;
    let cmin0 = Infinity, cmin1 = Infinity, cmin2 = Infinity, cmax0 = -Infinity, cmax1 = -Infinity, cmax2 = -Infinity;
    for (let i = start; i < end; i++) {
      const t = this.triOrder[i];
      for (let k = 0; k < 3; k++) {
        const v = this.tri[t * 3 + k] * 3;
        for (let a = 0; a < 3; a++) {
          const x = this.pos[v + a];
          if (x < b[o + a]) b[o + a] = x;
          if (x > b[o + 3 + a]) b[o + 3 + a] = x;
        }
      }
      const c0 = cent[t * 3], c1 = cent[t * 3 + 1], c2 = cent[t * 3 + 2];
      if (c0 < cmin0) cmin0 = c0; if (c0 > cmax0) cmax0 = c0;
      if (c1 < cmin1) cmin1 = c1; if (c1 > cmax1) cmax1 = c1;
      if (c2 < cmin2) cmin2 = c2; if (c2 > cmax2) cmax2 = c2;
    }
    const count = end - start;
    if (count <= 4) { this.left[node] = -1 - start; this.right[node] = count; return node; }
    const ex = [cmax0 - cmin0, cmax1 - cmin1, cmax2 - cmin2];
    const axis = ex[0] >= ex[1] && ex[0] >= ex[2] ? 0 : ex[1] >= ex[2] ? 1 : 2;
    const sub = Array.from(this.triOrder.subarray(start, end));
    sub.sort((p, q) => cent[p * 3 + axis] - cent[q * 3 + axis] || p - q);
    this.triOrder.set(sub, start);
    const mid = start + (count >> 1);
    const l = this.build(start, mid, cent);
    const r = this.build(mid, end, cent);
    this.left[node] = l; this.right[node] = r;
    return node;
  }

  /** Premier impact d'un rayon dans ]tMin, tMax]. `skipTri` est ignoré. */
  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, tMax: number, skipTri = -1, tMin = 1e-9): RayHit | null {
    if (this.nodeCount === 0 || (dx === 0 && dy === 0 && dz === 0)) return null;
    const idx = dx !== 0 ? 1 / dx : 0, idy = dy !== 0 ? 1 / dy : 0, idz = dz !== 0 ? 1 / dz : 0;
    let best: RayHit | null = null;
    let bestT = tMax;
    const stack: number[] = [0];
    const P = this.pos, T = this.tri;
    while (stack.length) {
      const node = stack.pop()!;
      const o = node * 6, b = this.bounds;
      let tn = -Infinity, tf = Infinity;
      if (dx !== 0) {
        const t0 = (b[o] - ox) * idx, t1 = (b[o + 3] - ox) * idx;
        tn = Math.min(t0, t1); tf = Math.max(t0, t1);
      } else if (ox < b[o] || ox > b[o + 3]) continue;
      if (dy !== 0) {
        const t0 = (b[o + 1] - oy) * idy, t1 = (b[o + 4] - oy) * idy;
        tn = Math.max(tn, Math.min(t0, t1)); tf = Math.min(tf, Math.max(t0, t1));
      } else if (oy < b[o + 1] || oy > b[o + 4]) continue;
      if (dz !== 0) {
        const t0 = (b[o + 2] - oz) * idz, t1 = (b[o + 5] - oz) * idz;
        tn = Math.max(tn, Math.min(t0, t1)); tf = Math.min(tf, Math.max(t0, t1));
      } else if (oz < b[o + 2] || oz > b[o + 5]) continue;
      if (!(tf >= tn) || tf < 0 || tn > bestT) continue;
      const L = this.left[node];
      if (L >= 0) { stack.push(this.right[node], L); continue; }
      const s = -1 - L, cnt = this.right[node];
      for (let i = s; i < s + cnt; i++) {
        const t = this.triOrder[i];
        if (t === skipTri) continue;
        const a = T[t * 3] * 3, bb = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3;
        const e1x = P[bb] - P[a], e1y = P[bb + 1] - P[a + 1], e1z = P[bb + 2] - P[a + 2];
        const e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
        const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (det > -1e-18 && det < 1e-18) continue;
        const inv = 1 / det;
        const sx = ox - P[a], sy = oy - P[a + 1], sz = oz - P[a + 2];
        const u = (sx * px + sy * py + sz * pz) * inv;
        if (u < 0 || u > 1) continue;
        const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
        const v = (dx * qx + dy * qy + dz * qz) * inv;
        if (v < 0 || u + v > 1) continue;
        const tt = (e2x * qx + e2y * qy + e2z * qz) * inv;
        if (tt > tMin && (tt < bestT || (tt === bestT && best !== null && t < best.tri))) { bestT = tt; best = { tri: t, t: tt, u, v }; }
      }
    }
    return best;
  }

  /** Impact sur le segment a → b. t ∈ [0, 1]. */
  segmentHit(ax: number, ay: number, az: number, bx: number, by: number, bz: number, skipTri = -1): RayHit | null {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (len < 1e-15) return null;
    const h = this.raycast(ax, ay, az, dx / len, dy / len, dz / len, len, skipTri);
    if (h) h.t /= len;
    return h;
  }

  /**
   * Triangle le plus proche de p à moins de maxDist (hors `excludeTri` et hors coque `excludeShell`).
   * Renvoie le triangle, la distance et les barycentriques (u = poids de v1, v = poids de v2).
   */
  closestPoint(px: number, py: number, pz: number, maxDist: number, excludeTri = -1, shell?: Int32Array, excludeShell = -1): { tri: number; dist: number; u: number; v: number } | null {
    if (this.nodeCount === 0) return null;
    let best: { tri: number; dist: number; u: number; v: number } | null = null;
    let bestD2 = maxDist * maxDist;
    const stack: number[] = [0];
    const out = [0, 0, 0];
    while (stack.length) {
      const node = stack.pop()!;
      const o = node * 6, b = this.bounds;
      let d2 = 0;
      for (let a = 0; a < 3; a++) {
        const p = a === 0 ? px : a === 1 ? py : pz;
        if (p < b[o + a]) { const e = b[o + a] - p; d2 += e * e; } else if (p > b[o + 3 + a]) { const e = p - b[o + 3 + a]; d2 += e * e; }
      }
      if (d2 > bestD2) continue;
      const L = this.left[node];
      if (L >= 0) { stack.push(this.right[node], L); continue; }
      const s = -1 - L, cnt = this.right[node];
      for (let i = s; i < s + cnt; i++) {
        const t = this.triOrder[i];
        if (t === excludeTri || (shell && excludeShell >= 0 && shell[t] === excludeShell)) continue;
        closestOnTri(this.pos, this.tri, t, px, py, pz, out);
        const u = out[1], v = out[2], w = 1 - u - v;
        const a3 = this.tri[t * 3] * 3, b3 = this.tri[t * 3 + 1] * 3, c3 = this.tri[t * 3 + 2] * 3;
        const qx = w * this.pos[a3] + u * this.pos[b3] + v * this.pos[c3];
        const qy = w * this.pos[a3 + 1] + u * this.pos[b3 + 1] + v * this.pos[c3 + 1];
        const qz = w * this.pos[a3 + 2] + u * this.pos[b3 + 2] + v * this.pos[c3 + 2];
        const ex = qx - px, ey = qy - py, ez = qz - pz;
        const dd = ex * ex + ey * ey + ez * ez;
        if (dd < bestD2 || (dd === bestD2 && best !== null && t < best.tri)) { bestD2 = dd; best = { tri: t, dist: Math.sqrt(dd), u, v }; }
      }
    }
    return best;
  }
}

/** Point le plus proche sur un triangle (Ericson, Real-Time Collision Detection 5.1.5). out = [_, u, v]. */
export function closestOnTri(P: Float64Array, T: Uint32Array, t: number, px: number, py: number, pz: number, out: number[]): void {
  const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3;
  const abx = P[b] - P[a], aby = P[b + 1] - P[a + 1], abz = P[b + 2] - P[a + 2];
  const acx = P[c] - P[a], acy = P[c + 1] - P[a + 1], acz = P[c + 2] - P[a + 2];
  const apx = px - P[a], apy = py - P[a + 1], apz = pz - P[a + 2];
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) { out[1] = 0; out[2] = 0; return; }
  const bpx = px - P[b], bpy = py - P[b + 1], bpz = pz - P[b + 2];
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) { out[1] = 1; out[2] = 0; return; }
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { out[1] = d1 / (d1 - d3); out[2] = 0; return; }
  const cpx = px - P[c], cpy = py - P[c + 1], cpz = pz - P[c + 2];
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) { out[1] = 0; out[2] = 1; return; }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { out[1] = 0; out[2] = d2 / (d2 - d6); return; }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); out[1] = 1 - w; out[2] = w; return; }
  const denom = 1 / (va + vb + vc);
  out[1] = vb * denom; out[2] = vc * denom;
}

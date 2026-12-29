// Chaussure montante de démonstration (lot 7.6b) : volumes simples fondus ensemble, puis maillage régulier (« surface
// nets »). Pointe vers +X, semelle en y = 0, 30 cm de long. Mètres.
type V3 = [number, number, number];
const len = (x: number, y: number, z = 0) => Math.sqrt(x * x + y * y + z * z);
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
/** réunion fondue sur k mètres */
const join = (a: number, b: number, k: number) => { const h = clamp(0.5 + 0.5 * (b - a) / k, 0, 1); return b + (a - b) * h - k * h * (1 - h); };
/** segment épais dont le rayon varie de ra à rb */
const limb = (p: V3, a: V3, b: V3, ra: number, rb: number) => {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], q = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const t = clamp((q[0] * d[0] + q[1] * d[1] + q[2] * d[2]) / (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]), 0, 1);
  return len(q[0] - d[0] * t, q[1] - d[1] * t, q[2] - d[2] * t) - (ra + (rb - ra) * t);
};

function shoe(p: V3): number {
  const [x, y, z] = p;
  // semelle : contour talon, cambrure, avant-pied, extrudé
  const outline = join(limb([x, 0, z], [-0.108, 0, 0], [0.02, 0, 0.004], 0.037, 0.034), limb([x, 0, z], [0.03, 0, 0.004], [0.105, 0, 0], 0.044, 0.045), 0.03);
  const arch = Math.max(0, 1 - ((x + 0.022) / 0.034) ** 2) * 0.012; // vide sous la cambrure
  const slab = Math.max(outline, Math.abs(y - 0.013 - arch / 2) - (0.013 - arch / 2)) - 0.0025;
  // tige
  const foot = join(limb(p, [-0.1, 0.045, 0], [-0.02, 0.05, 0], 0.034, 0.036), limb(p, [-0.02, 0.05, 0.002], [0.1, 0.034, 0], 0.037, 0.036), 0.02);
  const instep = limb(p, [0.045, 0.048, 0], [-0.045, 0.115, 0], 0.034, 0.04);
  const shaft = limb(p, [-0.066, 0.09, 0], [-0.075, 0.23, 0], 0.041, 0.052);
  let upper = join(join(foot, instep, 0.03), shaft, 0.03);
  upper = Math.max(upper, y - 0.19, 0.02 - y);
  // col roulé, ouverture
  upper = join(upper, Math.max(len(len(x + 0.073, z) - 0.047, y - 0.187) - 0.0065, -1), 0.006);
  upper = Math.max(upper, -Math.max(limb(p, [-0.068, 0.12, 0], [-0.075, 0.24, 0], 0.034, 0.046), 0.11 - y));
  // coutures du bout et du talon
  upper += 0.0012 * Math.max(0, 1 - Math.abs(x - 0.06 + 3 * z * z / 0.05) / 0.003) + 0.0012 * Math.max(0, 1 - Math.abs(x + 0.098 - (y - 0.03) * 0.25) / 0.003);
  // lacets
  for (let i = 0; i < 5; i++) {
    const t = i / 4, cx = 0.052 - 0.085 * t, cy = 0.074 + 0.077 * t, s = i % 2 ? 1 : -1;
    upper = join(upper, limb(p, [cx - 0.006 * s, cy, -0.021], [cx + 0.006 * s, cy, 0.021], 0.0036, 0.0036), 0.002);
  }
  return Math.min(join(upper, slab, 0.004), slab);
}

/** triangles non indexés, normales du volume */
export function makeShoe(cell = 0.0032): { pos: Float32Array; nor: Float32Array } {
  const lo: V3 = [-0.16, -0.012, -0.066], hi: V3 = [0.166, 0.206, 0.066];
  const n = lo.map((l, i) => Math.ceil((hi[i] - l) / cell) + 1) as V3;
  const id = (i: number, j: number, k: number) => (k * n[1] + j) * n[0] + i;
  const at = (i: number, j: number, k: number): V3 => [lo[0] + i * cell, lo[1] + j * cell, lo[2] + k * cell];
  const D = new Float32Array(n[0] * n[1] * n[2]);
  for (let k = 0; k < n[2]; k++) for (let j = 0; j < n[1]; j++) for (let i = 0; i < n[0]; i++) D[id(i, j, k)] = shoe(at(i, j, k));
  // un sommet par cellule traversée : moyenne des croisements sur ses 12 arêtes
  const vert = new Map<number, V3>();
  for (let k = 0; k < n[2] - 1; k++) for (let j = 0; j < n[1] - 1; j++) for (let i = 0; i < n[0] - 1; i++) {
    const s: V3 = [0, 0, 0]; let c = 0;
    for (let e = 0; e < 12; e++) {
      const ax = e >> 2, a = [0, 0, 0], b = [0, 0, 0];
      a[(ax + 1) % 3] = b[(ax + 1) % 3] = e & 1; a[(ax + 2) % 3] = b[(ax + 2) % 3] = (e >> 1) & 1; b[ax] = 1;
      const da = D[id(i + a[0], j + a[1], k + a[2])], db = D[id(i + b[0], j + b[1], k + b[2])];
      if (da < 0 === db < 0) continue;
      const t = da / (da - db); c++;
      for (let d = 0; d < 3; d++) s[d] += a[d] + (b[d] - a[d]) * t;
    }
    if (c) vert.set(id(i, j, k), [lo[0] + (i + s[0] / c) * cell, lo[1] + (j + s[1] / c) * cell, lo[2] + (k + s[2] / c) * cell]);
  }
  const pos: number[] = [], nor: number[] = [];
  const push = (p: V3) => {
    const h = 6e-4;
    const g = [0, 1, 2].map((d) => { const a = [...p] as V3, b = [...p] as V3; a[d] += h; b[d] -= h; return shoe(a) - shoe(b); });
    const l = len(g[0], g[1], g[2]) || 1;
    pos.push(...p); nor.push(g[0] / l, g[1] / l, g[2] / l);
  };
  for (let k = 1; k < n[2] - 1; k++) for (let j = 1; j < n[1] - 1; j++) for (let i = 1; i < n[0] - 1; i++) for (let ax = 0; ax < 3; ax++) {
    const o = [i, j, k], e = [i, j, k]; e[ax]++;
    const da = D[id(i, j, k)], db = D[id(e[0], e[1], e[2])];
    if (da < 0 === db < 0) continue;
    const q = [[1, 1], [0, 1], [0, 0], [1, 0]].map(([a, b]) => { const c = [...o]; c[(ax + 1) % 3] -= a; c[(ax + 2) % 3] -= b; return vert.get(id(c[0], c[1], c[2]))!; });
    if (da > 0) q.reverse();
    for (const t of [0, 1, 2, 0, 2, 3]) push(q[t]);
  }
  return { pos: new Float32Array(pos), nor: new Float32Array(nor) };
}

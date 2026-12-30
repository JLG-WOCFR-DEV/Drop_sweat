// Croûte de boue autour d'une semelle (lot 7.6f) : le bas du maillage, découpé finement. Chaque sommet garde sa place sur le
// support ; le matériau le pousse le long de sa normale quand la boue augmente. Sans three.js : sert aussi à `pnpm mud:crust`.
import { Bvh, valueNoise3 } from '@drop-sweat/core';

export interface MudCrustOptions {
  /** hauteur du sol dans le repère du maillage au repos, en mètres (axe Y) ; défaut : le bas du maillage */
  ground?: number;
  /** hauteur la plus grande de la croûte au-dessus du sol, en mètres */
  height?: number;
  /** côté des triangles, en mètres */
  cell?: number;
  seed?: number;
}

export interface MudCrustInput {
  positions: ArrayLike<number>;
  indices?: ArrayLike<number> | null;
  /** 4 os et 4 poids par sommet */
  joints?: ArrayLike<number> | null;
  weights?: ArrayLike<number> | null;
}

export interface MudCrust {
  positions: Float32Array;
  /** direction de la poussée */
  normals: Float32Array;
  /** xyzw : repère de la pente */
  tangents: Float32Array;
  /** pente du niveau le long de la tangente et de la bitangente, par mètre */
  slopes: Float32Array;
  /** (niveau, axe de la tangente) : la croûte existe là où le niveau dépasse le seuil donné par la boue ; axe 1 : normale vers le haut ou le bas */
  levels: Float32Array;
  indices: Uint32Array;
  joints: Uint16Array | null;
  weights: Float32Array | null;
}

/** seuil du niveau quand la boue vaut 1 : en dessous, la croûte ne paraît jamais (`CRUST` de mudCrust.ts et du HLSL) */
export const CRUST_FULL = 0.35;

type V3 = [number, number, number];
const unit = (v: V3): V3 => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export function makeMudCrust(input: MudCrustInput, opts: MudCrustOptions = {}): MudCrust {
  const P = input.positions, n0 = P.length / 3;
  let ground = opts.ground ?? Infinity;
  if (opts.ground === undefined) for (let i = 1; i < P.length; i += 3) ground = Math.min(ground, P[i]);
  const height = opts.height ?? 0.045, cell = opts.cell ?? 0.002, seed = opts.seed ?? 1;

  // sommets réunis par petites cases : une arête vive s'épaissit sans se fendre, un maillage très fin s'allège
  const pos: V3[] = [], bones: Map<number, number>[] = [], size: number[] = [], key = new Map<string, number>(), weld = new Uint32Array(n0);
  const skin = input.joints && input.weights ? { j: input.joints, w: input.weights } : null;
  for (let i = 0; i < n0; i++) {
    const p: V3 = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]], k = p.map((x) => Math.floor(x / (cell * 0.8))).join();
    let at = key.get(k);
    if (at === undefined) {
      key.set(k, at = pos.length);
      pos.push([0, 0, 0]); bones.push(new Map()); size.push(0);
    }
    for (let d = 0; d < 3; d++) pos[at][d] += p[d];
    if (skin) for (let c = i * 4; c < i * 4 + 4; c++) if (skin.w[c] > 0) bones[at].set(skin.j[c], (bones[at].get(skin.j[c]) ?? 0) + skin.w[c]);
    size[at]++;
    weld[i] = at;
  }
  pos.forEach((p, i) => { for (let d = 0; d < 3; d++) p[d] /= size[i]; for (const [j, w] of bones[i]) bones[i].set(j, w / size[i]); });
  let tri: [number, number, number][] = [];
  const all: number[] = [];
  const count = input.indices ? input.indices.length : n0;
  for (let i = 0; i + 2 < count; i += 3) {
    const t = [0, 1, 2].map((c) => weld[input.indices ? input.indices[i + c] : i + c]) as [number, number, number];
    if (t[0] === t[1] || t[1] === t[2] || t[2] === t[0]) continue;
    all.push(...t);
    if (Math.min(pos[t[0]][1], pos[t[1]][1], pos[t[2]][1]) < ground + height) tri.push(t);
  }

  const solid = new Bvh(new Float64Array(pos.flat()), new Uint32Array(all));

  // toute arête trop longue est coupée en deux : la décision ne dépend que d'elle, donc les deux triangles voisins s'accordent
  const long2 = (cell * 1.4) ** 2;
  for (let again = true; again;) {
    again = false;
    const mid = new Map<number, number>(), half = (a: number, b: number): number => {
      const pa = pos[a], pb = pos[b];
      if ((pa[0] - pb[0]) ** 2 + (pa[1] - pb[1]) ** 2 + (pa[2] - pb[2]) ** 2 <= long2) return -1;
      const k = Math.min(a, b) * 0x4000000 + Math.max(a, b);
      let m = mid.get(k);
      if (m === undefined) {
        mid.set(k, m = pos.length);
        pos.push([(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, (pa[2] + pb[2]) / 2]);
        const w = new Map<number, number>();
        for (const s of [bones[a], bones[b]]) for (const [j, x] of s) w.set(j, (w.get(j) ?? 0) + x / 2);
        bones.push(w);
      }
      return m;
    };
    const next: typeof tri = [];
    for (const t of tri) {
      if (Math.min(pos[t[0]][1], pos[t[1]][1], pos[t[2]][1]) > ground + height) continue;
      const m = [half(t[0], t[1]), half(t[1], t[2]), half(t[2], t[0])], cut = m.filter((x) => x >= 0).length;
      if (!cut) { next.push(t); continue; }
      again = true;
      if (cut === 3) { next.push([t[0], m[0], m[2]], [m[0], t[1], m[1]], [m[2], m[1], t[2]], [m[0], m[1], m[2]]); continue; }
      const r = cut === 1 ? m.findIndex((x) => x >= 0) : (m.findIndex((x) => x < 0) + 1) % 3;
      const a = t[r], b = t[(r + 1) % 3], c = t[(r + 2) % 3], ab = m[r], bc = m[(r + 1) % 3];
      if (cut === 1) next.push([a, ab, c], [ab, b, c]);
      else next.push([ab, b, bc], [a, ab, bc], [a, bc, c]);
    }
    tri = next;
  }

  // normales des sommets, puis lissées : la croûte arrondit les arêtes du support
  const face = tri.map((t) => {
    const [a, b, c] = t.map((i) => pos[i]);
    return cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
  });
  let nor: V3[] = pos.map(() => [0, 0, 0]);
  tri.forEach((t, f) => { for (const i of t) for (let d = 0; d < 3; d++) nor[i][d] += face[f][d]; });
  nor = nor.map(unit);
  for (let pass = 0; pass < 3; pass++) {
    const s: V3[] = nor.map((v) => [...v]);
    for (const t of tri) for (const i of t) for (const k of t) if (k !== i) for (let d = 0; d < 3; d++) s[i][d] += nor[k][d] * 0.5;
    nor = s.map(unit);
  }
  // près du sol la boue s'étale vers l'extérieur, jamais dessous
  nor = nor.map((v, i) => { const k = Math.min(1, Math.max(0, (pos[i][1] - ground) / 0.01)); return unit([v[0], Math.max(v[1], -k), v[2]]); });

  // niveau : fort en bas, bord haut irrégulier, mottes de 14, 6 et 3,5 mm
  const level = (x: number, y: number, z: number): number => {
    const noise = (size: number, s: number) => valueNoise3((x * 0.8 + z * 0.6) / size, (y + x * 0.37) / size, (z * 0.8 - x * 0.6) / size, seed + s);
    // le bord haut va du ras du sol à `height` : la terre s'accroche par paquets
    const reach = Math.min(1, Math.max(0, 0.5 + 0.9 * noise(0.04, 1)));
    return 0.95 - 0.9 * (y - ground) / (height * (0.25 + 0.75 * reach)) + 0.5 * reach - 0.35 + 0.5 * noise(0.013, 2) + 0.32 * noise(0.006, 3) + 0.18 * noise(0.0035, 4);
  };
  const lv = pos.map((p) => level(p[0], p[1], p[2]));

  // dessous de la semelle : seul le bord reste, à trois triangles du flanc
  const near = new Uint8Array(pos.length);
  const down = tri.map((_, f) => face[f][1] < -0.7 * Math.hypot(...face[f]));
  tri.forEach((t, f) => { if (!down[f]) for (const i of t) near[i] = 1; });
  for (let ring = 0; ring < 2; ring++) {
    const add: number[] = [];
    for (const t of tri) if (t.some((i) => near[i])) add.push(...t);
    for (const i of add) near[i] = 1;
  }
  // doublure et dessus de la semelle intérieure : la boue ne les atteint pas. Dehors, au moins 4 rayons sur 10 s'éloignent.
  const open = new Map<number, boolean>(), outside = (i: number): boolean => {
    let r = open.get(i);
    if (r === undefined) {
      const p = pos[i], n = nor[i], t = unit(cross(n, Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), b = cross(n, t);
      let free = 0;
      for (let k = 0; k < 10; k++) {
        const up = (k + 0.5) / 10, s = Math.sqrt(1 - up * up), a = k * 2.399963, x = Math.cos(a) * s, y = Math.sin(a) * s;
        const d = [0, 1, 2].map((c) => t[c] * x + b[c] * y + n[c] * up);
        if (!solid.raycast(p[0] + n[0] * 5e-4, p[1] + n[1] * 5e-4, p[2] + n[2] * 5e-4, d[0], d[1], d[2], 0.25, -1, 5e-4)) free++;
      }
      open.set(i, r = free >= 4);
    }
    return r;
  };
  const candidates = tri.filter((t) => t.every((i) => near[i]) && t.some((i) => lv[i] > CRUST_FULL - 0.1) && t.some(outside));
  // un paquet qui ne touche pas la croûte du bas aurait l'air collé là : seuls restent ceux qui descendent à moins de 15 mm du sol
  const root = pos.map((_, i) => i), low = Float64Array.from(pos, (p) => p[1] - ground), find = (i: number): number => { while (root[i] !== i) i = root[i] = root[root[i]]; return i; };
  const high = (i: number) => lv[i] > CRUST_FULL;
  for (const t of candidates) for (let c = 0; c < 3; c++) {
    const a = find(t[c]), b = find(t[(c + 1) % 3]);
    if (a !== b && high(t[c]) && high(t[(c + 1) % 3])) { root[a] = b; low[b] = Math.min(low[a], low[b]); }
  }
  const kept = candidates.filter((t) => t.every((i) => !high(i) || low[find(i)] < 0.015));

  // la tangente change d'axe là où la normale devient verticale : un sommet partagé par deux axes est dédoublé
  const map = new Map<number, number>(), order: number[] = [];
  const indices = new Uint32Array(kept.length * 3);
  kept.forEach((t, f) => {
    const axis = Math.abs(t.reduce((s, i) => s + nor[i][1], 0)) < 2.4 ? 0 : 1;
    t.forEach((i, c) => { const id = i * 2 + axis; let k = map.get(id); if (k === undefined) { map.set(id, k = order.length); order.push(id); } indices[f * 3 + c] = k; });
  });
  const m = order.length, out: MudCrust = {
    positions: new Float32Array(m * 3), normals: new Float32Array(m * 3), tangents: new Float32Array(m * 4), slopes: new Float32Array(m * 2), levels: new Float32Array(m * 2),
    indices, joints: skin ? new Uint16Array(m * 4) : null, weights: skin ? new Float32Array(m * 4) : null,
  };
  order.forEach((id, k) => {
    const i = id >> 1, axis = id & 1, p = pos[i], n = nor[i], t = unit(axis ? cross(n, [0, 0, 1]) : [n[2], 0, -n[0]]), b = cross(n, t), h = 5e-4;
    const slope = (d: V3) => (level(p[0] + d[0] * h, p[1] + d[1] * h, p[2] + d[2] * h) - level(p[0] - d[0] * h, p[1] - d[1] * h, p[2] - d[2] * h)) / (2 * h);
    out.positions.set(p, k * 3); out.normals.set(n, k * 3); out.tangents.set([...t, 1], k * 4);
    out.slopes.set([slope(t), slope(b)], k * 2); out.levels.set([lv[i], axis], k * 2);
    if (out.joints && out.weights) {
      const top = [...bones[i]].sort((x, y) => y[1] - x[1] || x[0] - y[0]).slice(0, 4), sum = top.reduce((s, x) => s + x[1], 0) || 1;
      top.forEach(([j, w], c) => { out.joints![k * 4 + c] = j; out.weights![k * 4 + c] = w / sum; });
    }
  });
  return out;
}

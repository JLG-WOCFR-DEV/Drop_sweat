// Plante générée par code (jalon 5.2, PLAN §13.2) : tige effilée, feuilles en spirale (137,5°), pétioles, limbes
// ovales acuminés (pointe d'égouttement) avec nervure en gouttière, arqués vers la pointe. Chaque limbe est une coque
// fermée en lentille (épaisseur nulle au bord, `thickness` au centre) : des gouttes vivent dessus et dessous,
// contournent le bord et pendent à la pointe. Unités : mètres, Y vers le haut, pied de la tige en (0, 0, 0).
// Attribut `dsLeaf` par sommet : (s le long de la nervure 0..1, t en travers −1..1, face : 1 dessus, −1 dessous,
// 0 tige ou pétiole) pour le matériau. Géométrie indexée, sans UV (l'atlas est fait par la scène).
import * as THREE from 'three/webgpu';
import { attribute, smoothstep, fract, max, vec3, mix, float, mx_noise_float, positionLocal } from 'three/tsl';

export interface PlantOptions {
  /** longueur d'arête visée, m (le proxy du solveur en dépend) */
  edge?: number;
  /** nombre de feuilles */
  leaves?: number;
  /** hauteur de la tige, m */
  height?: number;
  /** épaisseur du limbe au centre, m */
  thickness?: number;
  seed?: number;
}

type V3 = [number, number, number];

class Builder {
  pos: number[] = [];
  leaf: number[] = [];
  idx: number[] = [];
  vert(p: V3, s: number, t: number, face: number): number {
    this.pos.push(p[0], p[1], p[2]);
    this.leaf.push(s, t, face);
    return this.pos.length / 3 - 1;
  }
  /** grille (ni × nj) de sommets déjà créés, rangés par lignes ; flip inverse l'orientation */
  grid(ids: number[][], flip: boolean, wrapJ = false): void {
    const ni = ids.length, nj = ids[0].length;
    for (let i = 0; i < ni - 1; i++) for (let j = 0; j < (wrapJ ? nj : nj - 1); j++) {
      const j1 = (j + 1) % nj;
      const a = ids[i][j], b = ids[i][j1], c = ids[i + 1][j], d = ids[i + 1][j1];
      if (flip) this.idx.push(a, b, c, b, d, c); else this.idx.push(a, c, b, b, c, d);
    }
  }
}

const rnd = (seed: number) => {
  let x = seed >>> 0 || 1;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
};
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** Tube le long d'une courbe (rayons par point), bouché aux deux bouts. */
function tube(B: Builder, pts: V3[], radii: number[], edge: number): void {
  const n = Math.max(6, Math.round((2 * Math.PI * Math.max(...radii)) / edge));
  const rings: number[][] = [];
  let ref: V3 = [1, 0, 0];
  for (let i = 0; i < pts.length; i++) {
    const t = norm(sub(pts[Math.min(i + 1, pts.length - 1)], pts[Math.max(i - 1, 0)]));
    if (Math.abs(t[0]) > 0.9) ref = [0, 0, 1];
    const u = norm(cross(t, ref)), v = cross(t, u);
    const ring: number[] = [];
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2;
      ring.push(B.vert(add(add(pts[i], u, Math.cos(a) * radii[i]), v, Math.sin(a) * radii[i]), 0, 0, 0));
    }
    rings.push(ring);
  }
  B.grid(rings, true, true);
  // bouchons en éventail
  const c0 = B.vert(pts[0], 0, 0, 0), c1 = B.vert(pts[pts.length - 1], 0, 0, 0);
  const r0 = rings[0], r1 = rings[rings.length - 1];
  for (let k = 0; k < n; k++) {
    B.idx.push(c0, r0[(k + 1) % n], r0[k]);
    B.idx.push(c1, r1[k], r1[(k + 1) % n]);
  }
}

/**
 * Limbe : nervure partant de `base` dans la direction horizontale `dir`, élévation e0 → e1 (radians) le long de la
 * longueur L, demi-largeur max W/2. Coque fermée.
 */
function blade(B: Builder, base: V3, dir: V3, L: number, W: number, e0: number, e1: number, th: number, edge: number, roll: number): void {
  const ns = Math.max(12, Math.round(L / edge));
  const nt = Math.max(4, Math.round(W / 2 / edge)) * 2; // pair : une colonne sur la nervure
  const side: V3 = norm(cross([0, 1, 0], dir)); // horizontal, perpendiculaire à dir
  // nervure : intégration de l'élévation
  const mid: V3[] = [base];
  const tan: V3[] = [];
  for (let i = 0; i <= ns; i++) {
    const s = i / ns;
    const e = e0 + (e1 - e0) * Math.pow(s, 1.3);
    const t: V3 = norm(add([dir[0] * Math.cos(e), Math.sin(e), dir[2] * Math.cos(e)], [0, 0, 0]));
    tan.push(t);
    if (i < ns) mid.push(add(mid[i], t, L / ns));
  }
  // demi-largeur : ovale acuminé (pointe effilée), base étroite
  const half = (s: number) => (W / 2) * Math.pow(Math.max(0, Math.sin(Math.PI * Math.pow(s, 0.72))), 1.35);
  const surf = (i: number, j: number): { p: V3; n: V3; t: number; s: number } => {
    const s = i / ns, t = (j / nt) * 2 - 1;
    const T = tan[i];
    const S = norm(add(side, T, -(side[0] * T[0] + side[1] * T[1] + side[2] * T[2])));
    const U = norm(cross(T, S)); // normale « dessus » de la nervure (vers le haut)
    const Ur: V3 = norm(add(U, S, Math.sin(roll) * 0.3));
    const w = half(s), z = t * w, az = Math.abs(z);
    // gouttière en V vers la nervure, bords légèrement rabattus, ondulation du bord
    const lift = 0.28 * az - 0.45 * az * Math.pow(Math.abs(t), 3) + 0.0012 * (w / (W / 2)) * Math.sin(s * 55 + roll * 9) * Math.pow(Math.abs(t), 3);
    const p = add(add(mid[i], S, z), Ur, lift);
    return { p, n: Ur, t, s };
  };
  // nappe moyenne puis normales géométriques par différences
  const P: V3[][] = [];
  for (let i = 0; i <= ns; i++) { const row: V3[] = []; for (let j = 0; j <= nt; j++) row.push(surf(i, j).p); P.push(row); }
  const top: number[][] = [], bot: number[][] = [];
  for (let i = 0; i <= ns; i++) {
    const rt: number[] = [], rb: number[] = [];
    for (let j = 0; j <= nt; j++) {
      const s = i / ns, t = (j / nt) * 2 - 1;
      const du = sub(P[Math.min(i + 1, ns)][j], P[Math.max(i - 1, 0)][j]);
      const dv = sub(P[i][Math.min(j + 1, nt)], P[i][Math.max(j - 1, 0)]);
      let n = cross(dv, du);
      if (Math.hypot(n[0], n[1], n[2]) < 1e-12) n = surf(i, j).n;
      n = norm(n);
      // la normale « dessus » doit regarder du côté de U
      if (n[0] * surf(i, j).n[0] + n[1] * surf(i, j).n[1] + n[2] * surf(i, j).n[2] < 0) n = [-n[0], -n[1], -n[2]];
      const h = (th / 2) * Math.sqrt(Math.max(0, 1 - t * t)) * Math.sqrt(half(s) / (W / 2));
      // bord, ou lentille trop fine pour être soudée sans confondre les deux faces : sommet commun
      const edgeRow = j === 0 || j === nt || i === 0 || i === ns || h < 4e-5;
      const pt = add(P[i][j], n, h), pb = add(P[i][j], n, -h);
      const it = B.vert(pt, s, t, 1);
      rt.push(it);
      // bord : sommet commun aux deux faces (la coque se referme sans bande de bord)
      rb.push(edgeRow ? it : B.vert(pb, s, t, -1));
    }
    top.push(rt); bot.push(rb);
  }
  // triangles des deux faces ; un triangle dont les trois sommets sont communs (lentille nulle) existerait deux fois,
  // en sens opposés : on omet les deux copies, la coque se referme sur la rangée précédente
  for (let i = 0; i < ns; i++) for (let j = 0; j < nt; j++) {
    const a = top[i][j], b = top[i][j + 1], c = top[i + 1][j], d = top[i + 1][j + 1];
    const A = bot[i][j], Bv = bot[i][j + 1], C = bot[i + 1][j], D = bot[i + 1][j + 1];
    if (!(a === A && c === C && b === Bv)) { B.idx.push(a, c, b); B.idx.push(A, Bv, C); }
    if (!(b === Bv && c === C && d === D)) { B.idx.push(b, c, d); B.idx.push(Bv, D, C); }
  }
}

/** Géométrie indexée de la plante. */
export function createPlantGeometry(opts: PlantOptions = {}): THREE.BufferGeometry {
  const edge = opts.edge ?? 0.0035;
  const H = opts.height ?? 0.3;
  const nLeaves = opts.leaves ?? 7;
  const th = opts.thickness ?? 0.0006;
  const R = rnd(opts.seed ?? 7);
  const B = new Builder();
  // tige : légère courbe, rayon 4 → 2,4 mm
  const stem: V3[] = [], sr: number[] = [];
  const nStem = Math.round(H / (edge * 2));
  const stemAt = (y: number): V3 => [0.012 * Math.sin(y * 9), y, 0.008 * Math.sin(y * 6 + 1)];
  for (let i = 0; i <= nStem; i++) { const y = (i / nStem) * H; stem.push(stemAt(y)); sr.push(0.004 - 0.0016 * (i / nStem)); }
  tube(B, stem, sr, edge);
  for (let k = 0; k < nLeaves; k++) {
    const f = nLeaves === 1 ? 0.5 : k / (nLeaves - 1);
    const y = H * (0.3 + 0.66 * f);
    const az = k * 2.39996 + 0.4; // 137,5°
    const dir: V3 = [Math.cos(az), 0, Math.sin(az)];
    const sAt = stemAt(y);
    const L = 0.085 + 0.045 * (1 - f) + 0.015 * R(); // feuilles du bas plus grandes
    const W = L * (0.46 + 0.06 * R());
    // pétiole : du bord de la tige vers le départ du limbe, monte un peu
    const pl = 0.025 + 0.015 * (1 - f);
    const p0 = add(sAt, dir, 0.002);
    const pe: V3 = add(add(p0, dir, pl), [0, 1, 0], pl * 0.45);
    const pts: V3[] = [], rr: number[] = [];
    const np = Math.max(3, Math.round(pl / (edge * 1.5)));
    for (let i = 0; i <= np; i++) {
      const u = i / np;
      pts.push(add(add(p0, sub(pe, p0), u), [0, 1, 0], -0.004 * u * (1 - u)));
      rr.push(0.0016 - 0.0004 * u);
    }
    tube(B, pts, rr, edge);
    // limbe : part de la fin du pétiole (légèrement en retrait pour qu'ils se touchent)
    const e0 = (0.45 + 0.2 * R()) * (1 - 0.4 * f) + 0.15;
    const e1 = -0.75 - 0.35 * R();
    blade(B, add(pe, dir, -0.001), dir, L, W, e0, e1, th, edge, (R() - 0.5) * 0.6);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(B.pos), 3));
  g.setAttribute('dsLeaf', new THREE.BufferAttribute(new Float32Array(B.leaf), 3));
  g.setIndex(B.idx);
  g.computeVertexNormals();
  return g;
}

/**
 * Couleur de la plante (nœud TSL, linéaire), d'après l'attribut `dsLeaf` : limbe vert soutenu dessus, plus pâle
 * dessous ; nervure médiane et nervures secondaires plus claires, inclinées vers la pointe ; tige et pétioles
 * vert-brun ; grain de bruit en espace objet. Partagée par le Studio et la démo.
 */
export function plantColorNode() {
  const lf = attribute('dsLeaf', 'vec3');
  const at = lf.y.abs();
  const midrib = smoothstep(0.05, 0.0, at);
  const lateral = smoothstep(0.08, 0.0, fract(lf.x.sub(at.mul(0.32)).mul(11)).sub(0.5).abs().sub(0.42).max(0)).mul(smoothstep(0.02, 0.12, at)).mul(smoothstep(1.0, 0.8, at));
  const veins = max(midrib, lateral.mul(0.6));
  const top = vec3(0.03, 0.09, 0.018), under = vec3(0.08, 0.15, 0.045), stem = vec3(0.07, 0.1, 0.03);
  const blade = mix(under, top, lf.z.mul(0.5).add(0.5));
  const isLeaf = lf.z.abs();
  const grain = float(1).add(mx_noise_float(positionLocal.mul(900)).mul(0.12));
  const leafCol = mix(blade, vec3(0.14, 0.22, 0.06), veins.mul(0.6)).mul(grain);
  return mix(stem.mul(grain), leafCol, isLeaf);
}

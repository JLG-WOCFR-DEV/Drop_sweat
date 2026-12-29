// Carte de boue répétable (lot 7.6a) : des paquets lancés un par un sur un panneau vertical, une seule fois, hors ligne.
// R = ordre du premier impact, G = épaisseur, B = fissures. Le matériau salit un point quand son réglage dépasse R.
// Ni sin, ni exp, ni pow : seulement + − × ÷ et √, donc la même carte à l'octet sur toutes les machines.
import { Rng, hash32 } from '../../packages/core/src/index.ts';

export interface MudOptions {
  seed?: number;
  /** côté de la carte, en texels */
  size?: number;
  /** côté du panneau, en mètres */
  meters?: number;
  /** paquets lancés sur le panneau */
  packets?: number;
}

export interface MudMap {
  size: number;
  /** ordre du premier impact, 0..1 ; égalisé : la part salie au réglage m vaut m */
  order: Float32Array;
  /** épaisseur finale, en mètres */
  thickness: Float32Array;
  /** 0 au centre d'une fissure, 1 loin d'elle : la fissure s'élargit quand le séchage avance */
  crack: Float32Array;
  /** part du panneau touchée au moins une fois */
  covered: number;
}

/** épaisseur codée par G = 255, en mètres (THICKNESS de `mud.ts` et de `DropSweatMaterialCode.h`) */
export const MUD_THICKNESS = 4e-3;
/** côté des grandes plaques de boue sèche, et des petites qui les redivisent, en mètres */
const PLATE = 0.034, SUBPLATE = 0.014;
/** distance à la fissure codée par B = 255, en mètres */
const CRACK_RANGE = 5e-3;
/** part de l'épaisseur ajoutée par un paquet qui tombe sur de la boue déjà posée */
const LATER = 0.22;
/** retard du bord d'une tache sur son centre, en part de l'ordre qui reste */
const GROW = 0.07;
const G = 9.81;

const smooth = (t: number) => { const x = t < 0 ? 0 : t > 1 ? 1 : t; return x * x * (3 - 2 * x); };
const wrap = (i: number, n: number) => ((i % n) + n) % n;

/** bruit de valeur −1..1, répété tous les `period` pas */
function noise(x: number, y: number, period: number, seed: number): number {
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = smooth(x - x0), fy = smooth(y - y0);
  const at = (i: number, j: number) => hash32(wrap(i, period), wrap(j, period), seed) / 2147483648 - 1;
  const a = at(x0, y0), b = at(x0 + 1, y0), c = at(x0, y0 + 1), d = at(x0 + 1, y0 + 1);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

export function makeMud(o: MudOptions = {}): MudMap {
  const size = o.size ?? 1024, meters = o.meters ?? 1, packets = o.packets ?? 40000, seed = o.seed ?? 1;
  const n = size * size, texel = meters / size;
  const rng = new Rng(seed);
  const order = new Float32Array(n).fill(1), thickness = new Float32Array(n), hit = new Uint8Array(n);
  let touched = 0;

  /**
   * Dépose une tache : `shape` donne la distance signée au bord (m, négative dedans), l'épaisseur et l'avance (0 à
   * l'endroit sali en premier, 1 au dernier) au point (x, y),
   * relatif au centre, y vers le haut. `now` est la part déjà salie : l'ordre monte de `now` à 1 en travers du bord, sur
   * deux texels, donc le contour reste lisse quel que soit le réglage. À l'intérieur, l'ordre monte un peu avec
   * l'avance : là où le réglage varie dans l'espace (masque de hauteur), la tache rétrécit au lieu d'être coupée net.
   */
  const splat = (cx: number, cy: number, x0: number, x1: number, y0: number, y1: number, now: number, shape: (x: number, y: number) => void) => {
    const i0 = Math.floor((cx + x0) / texel) - 1, i1 = Math.ceil((cx + x1) / texel) + 1;
    const j0 = Math.floor((cy + y0) / texel) - 1, j1 = Math.ceil((cy + y1) / texel) + 1;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      shape((i + 0.5) * texel - cx, (j + 0.5) * texel - cy);
      const t = edge / texel;
      if (t >= 1) continue;
      const k = wrap(j, size) * size + wrap(i, size);
      const inside = now + (1 - now) * GROW * late;
      const v = inside + (1 - inside) * Math.max(0, (t + 1) / 2);
      if (v < order[k]) order[k] = v;
      if (t >= 0) continue;
      // le premier paquet donne la forme ; les suivants s'étalent sur de la boue encore molle et épaississent moins
      thickness[k] += hit[k] ? LATER * height : height;
      if (!hit[k]) { hit[k] = 1; touched++; }
    }
  };
  let edge = 0, height = 0, late = 0;

  for (let p = 0; p < packets; p++) {
    const now = touched / n;
    // diamètre du paquet : 2 à 24 mm, densité ∝ D⁻³ (chaque échelle salit la même surface)
    const D = 2e-3 / Math.sqrt(1 - rng.float() * (1 - (2 / 24) ** 2));
    // tir balistique vers le panneau : distance, vitesse, pente vers le haut et de côté
    const far = rng.range(0.4, 1.8), speed = rng.range(3, 9), up = rng.range(0, 1.1), side = rng.range(-0.7, 0.7);
    const vn = speed / Math.sqrt(1 + up * up + side * side);
    const vx = vn * side, vy = vn * up - G * far / vn;
    const v = Math.sqrt(vn * vn + vx * vx + vy * vy), vt = Math.sqrt(vx * vx + vy * vy);
    const ux = vt > 0 ? vx / vt : 0, uy = vt > 0 ? vy / vt : -1;
    // largeur : la boue s'étale plus quand elle arrive vite ; longueur : largeur ÷ sin(incidence)
    const spread = Math.min(3.2, 1.2 + 0.55 * Math.sqrt(v));
    const rb = 0.5 * D * spread, ra = rb * Math.min(2.6, v / vn);
    const mean = 0.667 * D * D * D / (4 * ra * rb); // volume du paquet ÷ aire de l'ellipse
    const cx = rng.float() * meters, cy = rng.float() * meters, id = rng.nextU32();
    // doigts sur le pourtour : plus nets pour un gros paquet rapide
    const fingers = Math.min(0.34, 0.08 + 0.02 * v + 9 * D), lobes = 1.5 + rng.float() * 2.5;
    const reach = ra * (1 + fingers);
    splat(cx, cy, -reach, reach, -reach, reach, now, (x, y) => {
      const a = (x * ux + y * uy) / ra, b = (y * ux - x * uy) / rb;
      const s = Math.sqrt(a * a + b * b), q = 1 / Math.max(s, 1e-6);
      // plus long et plus pointu dans le sens du mouvement
      const rim = 1 + fingers * (0.65 * noise(a * q * lobes + 40, b * q * lobes + 40, 4096, id) + 0.35 * noise(a * q * lobes * 2.7, b * q * lobes * 2.7, 4096, id + 1)) - 0.12 * (a * q < 0 ? 0 : 1) * (b * q) * (b * q);
      const r = s / rim;
      edge = (r - 1) * rim * s * q * (s > 1e-6 ? Math.sqrt(x * x + y * y) / s : rb);
      late = r * r;
      // creux au centre, bourrelet près du bord, bord arrondi
      height = mean * (0.75 + 0.75 * smooth((r - 0.35) / 0.4)) * Math.sqrt(Math.max(0, 1 - r * r * r * r));
    });

    // éclats : projetés vers l'avant, plus loin quand l'impact est rasant et rapide
    const count = Math.min(9, Math.floor(D * 1000 * (0.12 + 0.05 * v) * rng.float()));
    for (let e = 0; e < count; e++) {
      const along = rng.range(-0.5, 1) + 1.2 * (vt / v), across = rng.range(-1, 1);
      const l = Math.sqrt(along * along + across * across) || 1, dist = ra * rng.range(1.25, 2.9);
      const dx = (along * ux - across * uy) / l, dy = (along * uy + across * ux) / l;
      const r0 = Math.max(0.7 * texel, rb * rng.range(0.05, 0.2)), long = r0 * rng.range(1, 2.4);
      splat(cx + dx * dist, cy + dy * dist, -long, long, -long, long, now, (x, y) => {
        const a = (x * dx + y * dy) / long, b = (y * dx - x * dy) / r0, s = Math.sqrt(a * a + b * b);
        edge = (s - 1) * r0;
        late = s * s;
        height = 0.7 * r0 * Math.max(0, 1 - s * s);
      });
    }

    // coulure : seulement si la couche dépasse ce que la boue retient sur un mur, courte, terminée par une goutte
    const excess = mean / 0.9e-3 - 1;
    if (excess > 0 && rng.float() < 0.6) {
      const len = rb + Math.min(0.055, 0.02 * excess * rng.range(0.5, 1.5)), w = rb * rng.range(0.1, 0.2) + 0.6e-3;
      const ox = cx + rng.range(-0.45, 0.45) * rb;
      splat(ox, cy, -3 * w, 3 * w, -len - 2 * w, 0, now, (x, y) => {
        const t = -y / len, x1 = x - w * 1.2 * smooth(t * 2) * noise(-y * 90 + 9, 0.5, 4096, id + 2);
        const half = w * (1.15 - 0.45 * smooth(t * 1.6) + 0.45 * smooth((t - 0.75) * 5));
        const over = Math.max(0, -y - len);
        const d = Math.sqrt(x1 * x1 + over * over);
        edge = y > 0 ? texel * 2 : d - half;
        const q = d / half;
        late = 1 + 1.5 * t; // la coulure descend après l'impact
        height = 0.55 * w * Math.max(0, 1 - q * q) * (0.6 + 0.5 * smooth((t - 0.7) * 4));
      });
    }
  }

  // grain : sable et mottes pris dans la boue
  const grain = [[160, 0.06e-3], [90, 0.10e-3], [40, 0.12e-3]] as const;
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    let h = 0;
    for (const [c, a] of grain) h += a * noise((i + 0.5) * c / size, (j + 0.5) * c / size, c, seed + c);
    const k = j * size + i;
    // jamais moins qu'un voile : au réglage 1, le support ne transparaît plus
    thickness[k] = Math.max(0.15e-3, thickness[k] + h);
  }
  soften(thickness, size);
  equalize(order);
  return { size, order, thickness, crack: cracks(size, meters, seed), covered: touched / n };
}

/** Moyenne 1 2 1 dans les deux sens : sans elle, le relief montre les texels en gros plan. */
function soften(v: Float32Array, size: number): void {
  const t = new Float32Array(v.length);
  for (const [a, b] of [[1, size], [size, 1]] as const) {
    for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) t[j * b + i * a] = (v[wrap(j - 1, size) * b + i * a] + 2 * v[j * b + i * a] + v[wrap(j + 1, size) * b + i * a]) / 4;
    v.set(t);
  }
}

/** Remplace chaque valeur par son rang : la part salie devient égale au réglage. L'ordre des taches ne change pas. */
function equalize(v: Float32Array): void {
  const bins = 65536, h = new Float64Array(bins + 1);
  const bin = (x: number) => Math.min(bins - 1, Math.floor(x * bins));
  for (let i = 0; i < v.length; i++) h[bin(v[i]) + 1]++;
  for (let b = 0; b < bins; b++) h[b + 1] += h[b];
  for (let i = 0; i < v.length; i++) v[i] = h[bin(v[i])] / v.length;
}

/**
 * Plaques de boue sèche : cellules de Voronoï répétables, redivisées par de petites cellules qui s'arrêtent aux grandes
 * fissures (jonctions en T). Les petites fissures s'ouvrent plus tard.
 */
function cracks(size: number, meters: number, seed: number): Float32Array {
  const out = new Float32Array(size * size), texel = meters / size;
  const grid = (cell: number, salt: number) => {
    const c = Math.max(3, Math.round(meters / cell)), X = new Float64Array(c * c), Y = new Float64Array(c * c);
    for (let j = 0; j < c; j++) for (let i = 0; i < c; i++) {
      X[j * c + i] = (i + 0.08 + 0.84 * (hash32(i, j, seed, salt) / 4294967296)) * meters / c;
      Y[j * c + i] = (j + 0.08 + 0.84 * (hash32(i, j, seed, salt + 1) / 4294967296)) * meters / c;
    }
    return { c, X, Y };
  };
  const big = grid(PLATE, 11), small = grid(SUBPLATE, 21);
  /** plus proche graine admise, puis distance à la frontière la plus proche */
  const cell = (g: typeof big, x: number, y: number, keep: ((k: number) => boolean) | null) => {
    const ci = Math.floor(x / meters * g.c), cj = Math.floor(y / meters * g.c);
    let best = 1e9, id = -1, bx = 0, by = 0;
    const seeds: number[] = [];
    for (let j = cj - 2; j <= cj + 2; j++) for (let i = ci - 2; i <= ci + 2; i++) {
      const wi = wrap(i, g.c), wj = wrap(j, g.c), k = wj * g.c + wi;
      if (keep && !keep(k)) continue;
      const dx = g.X[k] + (i - wi) * meters / g.c - x, dy = g.Y[k] + (j - wj) * meters / g.c - y, d = dx * dx + dy * dy;
      seeds.push(dx, dy);
      if (d < best) { best = d; id = k; bx = dx; by = dy; }
    }
    let d = 1e9;
    for (let s = 0; s < seeds.length; s += 2) {
      const ex = seeds[s] - bx, ey = seeds[s + 1] - by, l = Math.sqrt(ex * ex + ey * ey);
      if (l > 1e-9) d = Math.min(d, ((bx + seeds[s]) * ex + (by + seeds[s + 1]) * ey) / (2 * l));
    }
    return { id, d };
  };
  const owner = new Int32Array(small.c * small.c);
  for (let k = 0; k < owner.length; k++) owner[k] = cell(big, small.X[k], small.Y[k], null).id;
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    // bords tordus : une fissure n'est jamais droite
    const u = (i + 0.5) / size, v = (j + 0.5) / size;
    const x = (i + 0.5) * texel + 3.2e-3 * noise(u * 90, v * 90, 90, seed + 5) + 1.1e-3 * noise(u * 300, v * 300, 300, seed + 6);
    const y = (j + 0.5) * texel + 3.2e-3 * noise(u * 90, v * 90, 90, seed + 7) + 1.1e-3 * noise(u * 300, v * 300, 300, seed + 8);
    const a = cell(big, x, y, null), b = cell(small, x, y, (k) => owner[k] === a.id);
    out[j * size + i] = Math.min(1, a.d / CRACK_RANGE, 0.3 + b.d / CRACK_RANGE);
  }
  return out;
}

/** RVB 8 bits, première ligne en haut du panneau. */
export function mudPixels(m: MudMap): Uint8Array {
  const { size } = m, px = new Uint8Array(size * size * 3);
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const s = (size - 1 - j) * size + i, d = (j * size + i) * 3;
    px[d] = Math.min(254, Math.floor(m.order[s] * 255));
    px[d + 1] = Math.min(255, Math.round(m.thickness[s] / MUD_THICKNESS * 255));
    px[d + 2] = Math.round(m.crack[s] * 255);
  }
  return px;
}

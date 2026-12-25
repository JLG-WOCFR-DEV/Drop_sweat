/**
 * Choix du canal d'UV de la carte de traînées (étape 4.3), partagé par le Studio et le bake en ligne de commande
 * (étape 4.4) : les deux prennent ainsi la même décision, avec la même densité de texels, sur le même maillage.
 *
 * Les UV de texture (canal 0) servent si elles sont propres ; sinon le second canal s'il l'est ; sinon un atlas par
 * projection de boîte (`atlasChannel`, sans chevauchement, densité uniforme) est écrit dans le second canal — ou dans
 * le premier s'il n'y a pas d'UV du tout (glTF numérote les TEXCOORD_n sans trou) — et le maillage doit être dédoublé
 * aux coutures de l'atlas (`atlas.remap` : sommet source de chaque nouveau sommet, tous les attributs le suivent).
 */
import { atlasChannel, buildProxy, type AtlasChannel } from '@drop-sweat/core';
import { auditUVs, type UVAudit } from './uvAudit.ts';

export interface UVSource {
  positions: Float32Array;
  indices?: ArrayLike<number>;
  uv0?: Float32Array | null;
  uv1?: Float32Array | null;
}

export interface UVChoice {
  /** canal qui porte la carte de traînées */
  channel: 0 | 1;
  /** contrôle des UV de texture (canal 0 ; `missing` s'il n'y en a pas) */
  audit: UVAudit;
  /** atlas généré (null : UV du fichier utilisées telles quelles) */
  atlas: AtlasChannel | null;
  /** mètres par unité d'UV du canal retenu */
  metersPerUV: number;
  /** remarque affichable (vide si les UV de texture servent telles quelles) */
  note: string;
}

/** `force` : canal imposé sans contrôle (captures : montrer l'effet d'UV superposées). */
export function chooseUVChannel(src: UVSource, force?: 0 | 1 | null): UVChoice {
  const { positions, indices } = src;
  const uvOf = (c: 0 | 1) => (c ? src.uv1 : src.uv0) ?? null;
  const audit = (c: 0 | 1) => {
    const uv = uvOf(c);
    return uv ? auditUVs(buildProxy({ positions, indices, uvs: uv })) : null;
  };
  const a0 = audit(0) ?? auditUVs(buildProxy({ positions, indices }));
  if (force !== undefined && force !== null && uvOf(force)) {
    const note = `canal d'UV ${force} imposé${force === 0 && !a0.ok ? ` : ${a0.reasons.join(', ')}` : ''}`;
    return { channel: force, audit: a0, atlas: null, metersPerUV: metersPerUVOf(positions, indices, uvOf(force)!), note };
  }
  if (a0.ok) return { channel: 0, audit: a0, atlas: null, metersPerUV: metersPerUVOf(positions, indices, src.uv0!), note: '' };
  const a1 = audit(1);
  if (a1?.ok) return { channel: 1, audit: a0, atlas: null, metersPerUV: metersPerUVOf(positions, indices, src.uv1!), note: `UV0 écartées (${a0.reasons.join(', ')}) : traînées dans UV1` };
  const atlas = atlasChannel(positions, indices, 1024);
  const channel: 0 | 1 = src.uv0 ? 1 : 0;
  const why = a0.missing ? 'UV absents' : `UV0 inutilisables (${a0.reasons.join(', ')})`;
  const lost = channel === 1 && src.uv1 ? ', UV1 d\'origine remplacées' : '';
  const note = `${why} : atlas de ${atlas.charts} cartes généré dans UV${channel} (${positions.length / 3} → ${atlas.remap.length} sommets${lost})`;
  return { channel, audit: a0, atlas, metersPerUV: atlas.metersPerUV, note };
}

/**
 * Mètres par unité d'UV : racine du rapport des aires 3D et UV (densité moyenne de texels). Même ordre d'opérations
 * que l'ancien calcul du Studio sur les `Vector3` de three (valeur identique au bit près).
 */
export function metersPerUVOf(positions: ArrayLike<number>, indices: ArrayLike<number> | undefined, uvs: ArrayLike<number>): number {
  const P = positions, U = uvs;
  const n = indices ? indices.length : P.length / 3;
  let A3 = 0, A2 = 0;
  for (let i = 0; i < n; i += 3) {
    const i0 = indices ? indices[i] : i, i1 = indices ? indices[i + 1] : i + 1, i2 = indices ? indices[i + 2] : i + 2;
    const ax = P[i1 * 3] - P[i0 * 3], ay = P[i1 * 3 + 1] - P[i0 * 3 + 1], az = P[i1 * 3 + 2] - P[i0 * 3 + 2];
    const bx = P[i2 * 3] - P[i0 * 3], by = P[i2 * 3 + 1] - P[i0 * 3 + 1], bz = P[i2 * 3 + 2] - P[i0 * 3 + 2];
    const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
    A3 += Math.sqrt(cx * cx + cy * cy + cz * cz) / 2;
    const ux = U[i1 * 2] - U[i0 * 2], uy = U[i1 * 2 + 1] - U[i0 * 2 + 1], vx = U[i2 * 2] - U[i0 * 2], vy = U[i2 * 2 + 1] - U[i0 * 2 + 1];
    A2 += Math.abs(ux * vy - uy * vx) / 2;
  }
  return A2 > 0 ? Math.sqrt(A3 / A2) : 1;
}

/**
 * Étirement des UV par axe : mètres par unité de U et de V, en multiples de `metersPerUV`. Médianes pondérées par
 * l'aire : la zone la plus étendue du support est juste, les petites zones étirées autrement ne la faussent pas. À moins
 * de 10 % d'écart entre les deux axes : [1, 1] exactement (plan, atlas : jusqu'à 6 % mesurés, rendu inchangé). `uvs` par
 * sommet, ou par coin de triangle avec `corners` (bloc PXUV). Même calcul dans FDropSweatFile::UVStretch (Unreal).
 */
export function uvStretchOf(positions: ArrayLike<number>, indices: ArrayLike<number> | undefined, uvs: ArrayLike<number>, metersPerUV: number, corners = false): [number, number] {
  const P = positions, U = uvs, n = indices ? indices.length : P.length / 3;
  // histogrammes en log2 : 64 classes par octave (précision 0,5 %), de 2⁻²⁰ à 2²⁰ m
  const BINS = 2560, hu = new Float64Array(BINS), hv = new Float64Array(BINS);
  const bin = (x: number) => Math.min(BINS - 1, Math.max(0, Math.floor((Math.log2(x) + 20) * 64)));
  let total = 0;
  for (let i = 0; i + 2 < n; i += 3) {
    const i0 = indices ? indices[i] : i, i1 = indices ? indices[i + 1] : i + 1, i2 = indices ? indices[i + 2] : i + 2;
    const t0 = corners ? i : i0, t1 = corners ? i + 1 : i1, t2 = corners ? i + 2 : i2;
    const ax = P[i1 * 3] - P[i0 * 3], ay = P[i1 * 3 + 1] - P[i0 * 3 + 1], az = P[i1 * 3 + 2] - P[i0 * 3 + 2];
    const bx = P[i2 * 3] - P[i0 * 3], by = P[i2 * 3 + 1] - P[i0 * 3 + 1], bz = P[i2 * 3 + 2] - P[i0 * 3 + 2];
    const ux = U[t1 * 2] - U[t0 * 2], uy = U[t1 * 2 + 1] - U[t0 * 2 + 1], vx = U[t2 * 2] - U[t0 * 2], vy = U[t2 * 2 + 1] - U[t0 * 2 + 1];
    const area = Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx), det = Math.abs(ux * vy - uy * vx);
    if (!(area > 0 && det > 0)) continue;
    // |∂P/∂U| et |∂P/∂V|
    hu[bin(Math.hypot(ax * vy - bx * uy, ay * vy - by * uy, az * vy - bz * uy) / det)] += area;
    hv[bin(Math.hypot(bx * ux - ax * vx, by * ux - ay * vx, bz * ux - az * vx) / det)] += area;
    total += area;
  }
  if (!(total > 0 && metersPerUV > 0)) return [1, 1];
  const median = (h: Float64Array) => {
    let k = 0;
    for (let s = h[0]; s < total / 2 && k < BINS - 1; s += h[++k]);
    return Math.pow(2, (k + 0.5) / 64 - 20);
  };
  const mu = median(hu), mv = median(hv);
  return Math.abs(mv / mu - 1) > 0.1 ? [mu / metersPerUV, mv / metersPerUV] : [1, 1];
}

/** Aire de la surface (unités du maillage au carré) ; triangles indexés ou suite de triangles. */
export function surfaceArea(positions: ArrayLike<number>, indices?: ArrayLike<number>): number {
  const P = positions, n = indices ? indices.length : P.length / 3;
  let A = 0;
  for (let i = 0; i + 2 < n; i += 3) {
    const a = (indices ? indices[i] : i) * 3, b = (indices ? indices[i + 1] : i + 1) * 3, c = (indices ? indices[i + 2] : i + 2) * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    A += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  return A;
}

/**
 * Score du choix automatique du support (Studio, bake en ligne de commande) : un maillage skinné passe avant les
 * autres, puis la plus grande aire. L'aire et non le nombre de sommets : sur une tête, l'intérieur de la bouche ou
 * les yeux peuvent compter plus de sommets que la peau.
 */
export function supportScore(area: number, skinned: boolean): number {
  return area + (skinned ? 1e12 : 0);
}

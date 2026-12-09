/**
 * Contrôle des UV d'un support (étape 4.3) : la carte de traînées (WETM) demande un atlas sans chevauchement, dans
 * [0, 1], où chaque texel ne désigne qu'un point de la surface. Les UV de texture d'un modèle de jeu ne le sont
 * souvent pas (symétrie repliée, motif répété, UV absents) : on les mesure ici pour décider d'un dépliage dédié.
 */
import type { Proxy } from '@drop-sweat/core';
import { forEachUVTexel } from './WetMapRasterizer.ts';

export interface UVAudit {
  /** pas d'UV du tout */
  missing: boolean;
  /** part des texels couverts revendiqués par plus d'un triangle (UV superposées : traînées dupliquées) */
  overlap: number;
  /** part des coins hors de [0, 1] (UV répétées : repliées par l'échantillonnage) */
  outOfRange: number;
  /** part de l'aire 3D portée par des triangles d'aire UV nulle (aucun texel) */
  degenerate: number;
  /** part de l'atlas couverte */
  coverage: number;
  /** dispersion de la densité de texels : rapport des centiles 95 et 5 de sqrt(aire UV / aire 3D), pondérés par l'aire */
  densitySpread: number;
  /** part des arêtes intérieures qui sont des coutures d'UV (bords de cartes) */
  seams: number;
  /** mètres par unité d'UV (densité moyenne) */
  metersPerUV: number;
  /** verdict : utilisables pour la carte de traînées */
  ok: boolean;
  /** raisons du refus, en clair */
  reasons: string[];
}

/** Seuils du verdict : au-delà, les traînées seraient dupliquées ou perdues de façon visible. */
export const UV_LIMITS = { overlap: 0.01, outOfRange: 0.001, degenerate: 0.01 };

export function auditUVs(px: Proxy, res = 512): UVAudit {
  const empty: UVAudit = { missing: true, overlap: 0, outOfRange: 0, degenerate: 0, coverage: 0, densitySpread: 0, seams: 0, metersPerUV: 0, ok: false, reasons: ['pas d\'UV'] };
  const uv = px.cornerUV;
  if (!uv) return empty;
  // chevauchement : nombre de triangles par texel
  const hits = new Uint8Array(res * res);
  forEachUVTexel(px, res, res, (i) => { if (hits[i] < 255) hits[i]++; });
  let covered = 0, multi = 0;
  for (let i = 0; i < hits.length; i++) if (hits[i]) { covered++; if (hits[i] > 1) multi++; }
  // coins hors de [0, 1], triangles dégénérés, densité
  let out = 0, degArea = 0, A3 = 0, A2 = 0;
  const dens: number[] = [], w: number[] = [];
  for (let t = 0; t < px.nTris; t++) {
    for (let k = 0; k < 6; k++) { const x = uv[t * 6 + k]; if (x < -1e-6 || x > 1 + 1e-6) { out++; break; } }
    const ux = uv[t * 6 + 2] - uv[t * 6], uy = uv[t * 6 + 3] - uv[t * 6 + 1], vx = uv[t * 6 + 4] - uv[t * 6], vy = uv[t * 6 + 5] - uv[t * 6 + 1];
    const a2 = Math.abs(ux * vy - uy * vx) / 2, a3 = px.area[t];
    A3 += a3; A2 += a2;
    if (a2 < 1e-14) { degArea += a3; continue; }
    dens.push(Math.sqrt(a2 / a3)); w.push(a3);
  }
  // centiles pondérés par l'aire
  const order = dens.map((_, i) => i).sort((a, b) => dens[a] - dens[b]);
  const pct = (p: number) => {
    let acc = 0; const tot = w.reduce((s, x) => s + x, 0);
    for (const i of order) { acc += w[i]; if (acc >= p * tot) return dens[i]; }
    return dens[order[order.length - 1]] ?? 0;
  };
  // coutures : arête intérieure dont les deux côtés n'ont pas les mêmes UV aux deux extrémités
  let interior = 0, seam = 0;
  for (let t = 0; t < px.nTris; t++) for (let k = 0; k < 3; k++) {
    const nb = px.nbTri[t * 3 + k];
    if (nb < 0 || nb < t) continue;
    interior++;
    const j = px.nbEdge[t * 3 + k];
    // demi-arête k de t : coins k → k+1 ; chez le voisin, arête j parcourue en sens inverse : coins j+1 → j
    const a = t * 6 + k * 2, b = t * 6 + ((k + 1) % 3) * 2, c = nb * 6 + ((j + 1) % 3) * 2, d = nb * 6 + j * 2;
    const same = (p: number, q: number) => Math.abs(uv[p] - uv[q]) < 1e-6 && Math.abs(uv[p + 1] - uv[q + 1]) < 1e-6;
    if (!(same(a, c) && same(b, d))) seam++;
  }
  const r: UVAudit = {
    missing: false,
    overlap: covered ? multi / covered : 0,
    outOfRange: px.nTris ? out / px.nTris : 0,
    degenerate: A3 > 0 ? degArea / A3 : 0,
    coverage: covered / (res * res),
    densitySpread: pct(0.05) > 0 ? pct(0.95) / pct(0.05) : Infinity,
    seams: interior ? seam / interior : 0,
    metersPerUV: A2 > 0 ? Math.sqrt(A3 / A2) : 0,
    ok: true, reasons: [],
  };
  if (r.overlap > UV_LIMITS.overlap) r.reasons.push(`UV superposées (${(r.overlap * 100).toFixed(1)} % des texels)`);
  if (r.outOfRange > UV_LIMITS.outOfRange) r.reasons.push(`UV hors de [0, 1] (${(r.outOfRange * 100).toFixed(1)} % des triangles)`);
  if (r.degenerate > UV_LIMITS.degenerate) r.reasons.push(`triangles sans aire UV (${(r.degenerate * 100).toFixed(1)} % de la surface)`);
  r.ok = r.reasons.length === 0;
  return r;
}

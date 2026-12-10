import type { Proxy } from './proxy.ts';
import { valueNoise3 } from '../noise.ts';

export interface FrostSeedOptions {
  /** angle dièdre (degrés) au-delà duquel une arête est vive et amorce le gel */
  edgeAngle?: number;
  /** distance (m) au-delà de laquelle l'avance donnée par les arêtes est perdue */
  reach?: number;
  /** taille (m) des taches du bruit de nucléation */
  noiseScale?: number;
  /** direction du ciel, repère objet (normalisée ici) */
  up?: [number, number, number];
  seed?: number;
}

/**
 * Seuil de gel par sommet du proxy (PLAN §13.4), dans [0,05 ; 0,95] : une zone gèle quand `frost` dépasse son seuil.
 * Le gel part des arêtes vives et des bords (refroidis des deux côtés), puis des faces tournées vers le ciel
 * (rayonnement nocturne), avec des taches de nucléation (bruit de valeur). Distance aux arêtes : géodésique le long
 * des arêtes du proxy (Dijkstra multi-sources). Rendu seulement : n'entre ni dans le solveur ni dans le fichier.
 */
export function frostSeed(px: Proxy, opts: FrostSeedOptions = {}): Float32Array {
  const nV = px.nVerts, nT = px.nTris, P = px.pos, T = px.tri;
  const cosEdge = Math.cos(((opts.edgeAngle ?? 60) * Math.PI) / 180);
  const reach = opts.reach ?? 0.015;
  const ns = opts.noiseScale ?? 0.012;
  const up = opts.up ?? [0, 1, 0];
  const ul = Math.hypot(up[0], up[1], up[2]) || 1;
  const seed = opts.seed ?? 1;
  // normales de sommet (pondérées par l'aire)
  const vn = new Float64Array(nV * 3);
  for (let t = 0; t < nT; t++) {
    for (let k = 0; k < 3; k++) {
      const v = T[t * 3 + k] * 3;
      vn[v] += px.n[t * 3] * px.area[t]; vn[v + 1] += px.n[t * 3 + 1] * px.area[t]; vn[v + 2] += px.n[t * 3 + 2] * px.area[t];
    }
  }
  // sources : sommets des arêtes de bord ou vives
  const dist = new Float64Array(nV).fill(Infinity);
  for (let t = 0; t < nT; t++) for (let e = 0; e < 3; e++) {
    const nb = px.nbTri[t * 3 + e];
    let sharp = nb < 0;
    if (!sharp && nb > t) {
      const d = px.n[t * 3] * px.n[nb * 3] + px.n[t * 3 + 1] * px.n[nb * 3 + 1] + px.n[t * 3 + 2] * px.n[nb * 3 + 2];
      sharp = d < cosEdge;
    }
    if (sharp) { dist[T[t * 3 + e]] = 0; dist[T[t * 3 + ((e + 1) % 3)]] = 0; }
  }
  // voisinage par sommet (arêtes uniques)
  const deg = new Int32Array(nV + 1);
  for (let t = 0; t < nT; t++) for (let e = 0; e < 3; e++) deg[T[t * 3 + e] + 1] += 2;
  for (let v = 0; v < nV; v++) deg[v + 1] += deg[v];
  const adj = new Int32Array(deg[nV]), fill = deg.slice(0, nV);
  for (let t = 0; t < nT; t++) for (let e = 0; e < 3; e++) {
    const a = T[t * 3 + e], b = T[t * 3 + ((e + 1) % 3)];
    adj[fill[a]++] = b; adj[fill[b]++] = a;
  }
  // Dijkstra multi-sources, tas binaire (bornée à 3 × reach)
  const heap: number[] = [], key: number[] = [];
  const push = (v: number, d: number) => {
    heap.push(v); key.push(d);
    let i = heap.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (key[p] <= key[i]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; [key[p], key[i]] = [key[i], key[p]]; i = p; }
  };
  const pop = (): [number, number] => {
    const v = heap[0], d = key[0], lv = heap.pop()!, ld = key.pop()!;
    if (heap.length) {
      heap[0] = lv; key[0] = ld;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < heap.length && key[l] < key[m]) m = l;
        if (r < heap.length && key[r] < key[m]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]]; [key[m], key[i]] = [key[i], key[m]]; i = m;
      }
    }
    return [v, d];
  };
  for (let v = 0; v < nV; v++) if (dist[v] === 0) push(v, 0);
  const cap = 3 * reach;
  while (heap.length) {
    const [v, d] = pop();
    if (d > dist[v] || d > cap) continue;
    for (let k = deg[v]; k < deg[v + 1]; k++) {
      const w = adj[k];
      const nd = d + Math.hypot(P[v * 3] - P[w * 3], P[v * 3 + 1] - P[w * 3 + 1], P[v * 3 + 2] - P[w * 3 + 2]);
      if (nd < dist[w]) { dist[w] = nd; push(w, nd); }
    }
  }
  const out = new Float32Array(nV);
  for (let v = 0; v < nV; v++) {
    const l = Math.hypot(vn[v * 3], vn[v * 3 + 1], vn[v * 3 + 2]) || 1;
    const sky = (vn[v * 3] * up[0] + vn[v * 3 + 1] * up[1] + vn[v * 3 + 2] * up[2]) / (l * ul);
    const edge = Math.min(1, dist[v] / reach);
    const x = P[v * 3] / ns, y = P[v * 3 + 1] / ns, z = P[v * 3 + 2] / ns;
    const noise = 0.6 * valueNoise3(x, y, z, seed) + 0.4 * valueNoise3(x * 2.7, y * 2.7, z * 2.7, seed + 1);
    const s = 0.12 + 0.45 * edge + 0.22 * (0.5 - 0.5 * sky) + 0.22 * noise;
    out[v] = Math.min(0.95, Math.max(0.05, s));
  }
  return out;
}

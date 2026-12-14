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

export interface FrostBase {
  readonly nVerts: number;
  /** contribution géométrique (arêtes vives + bruit de nucléation), indépendante de l'orientation `up` */
  readonly base: Float32Array;
  /** normales unitaires de sommet (3 flottants par sommet), repère objet du proxy */
  readonly vn: Float32Array;
}

/**
 * Données géométriques réutilisables pour le givre (PLAN §14.3, 6.1c) : normales de sommet, distance géodésique
 * aux arêtes vives et de bord (Dijkstra multi-sources) et bruit de nucléation. Ne dépend pas de la direction du ciel
 * `up` et peut donc être partagé entre plusieurs instances d'orientations différentes.
 */
export function frostGeometryBase(px: Proxy, opts: Omit<FrostSeedOptions, 'up'> = {}): FrostBase {
  const nV = px.nVerts, nT = px.nTris, P = px.pos, T = px.tri;
  const cosEdge = Math.cos(((opts.edgeAngle ?? 60) * Math.PI) / 180);
  const reach = opts.reach ?? 0.015;
  const ns = opts.noiseScale ?? 0.012;
  const seed = opts.seed ?? 1;
  // normales de sommet (pondérées par l'aire)
  const vn64 = new Float64Array(nV * 3);
  for (let t = 0; t < nT; t++) {
    for (let k = 0; k < 3; k++) {
      const v = T[t * 3 + k] * 3;
      vn64[v] += px.n[t * 3] * px.area[t]; vn64[v + 1] += px.n[t * 3 + 1] * px.area[t]; vn64[v + 2] += px.n[t * 3 + 2] * px.area[t];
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
  const base = new Float32Array(nV);
  const vn = new Float32Array(nV * 3);
  for (let v = 0; v < nV; v++) {
    const l = Math.hypot(vn64[v * 3], vn64[v * 3 + 1], vn64[v * 3 + 2]) || 1;
    vn[v * 3] = vn64[v * 3] / l; vn[v * 3 + 1] = vn64[v * 3 + 1] / l; vn[v * 3 + 2] = vn64[v * 3 + 2] / l;
    const edge = Math.min(1, dist[v] / reach);
    const x = P[v * 3] / ns, y = P[v * 3 + 1] / ns, z = P[v * 3 + 2] / ns;
    const noise = 0.6 * valueNoise3(x, y, z, seed) + 0.4 * valueNoise3(x * 2.7, y * 2.7, z * 2.7, seed + 1);
    base[v] = 0.12 + 0.45 * edge + 0.22 * noise;
  }
  return { nVerts: nV, base, vn };
}

/** Combine la base géométrique avec l'exposition au ciel `up` (repère objet) en < 0,2 ms. */
export function frostSeedFromBase(fb: FrostBase, up: [number, number, number] = [0, 1, 0], out?: Float32Array): Float32Array {
  const ul = Math.hypot(up[0], up[1], up[2]) || 1;
  const ux = up[0] / ul, uy = up[1] / ul, uz = up[2] / ul;
  const nV = fb.nVerts, B = fb.base, N = fb.vn;
  const res = out && out.length === nV ? out : new Float32Array(nV);
  for (let v = 0; v < nV; v++) {
    const sky = N[v * 3] * ux + N[v * 3 + 1] * uy + N[v * 3 + 2] * uz;
    const s = B[v] + 0.22 * (0.5 - 0.5 * sky);
    res[v] = Math.min(0.95, Math.max(0.05, s));
  }
  return res;
}

/**
 * Seuil de gel par sommet du proxy (PLAN §13.4), dans [0,05 ; 0,95] : une zone gèle quand `frost` dépasse son seuil.
 * Le gel part des arêtes vives et des bords (refroidis des deux côtés), puis des faces tournées vers le ciel
 * (rayonnement nocturne), avec des taches de nucléation (bruit de valeur). Distance aux arêtes : géodésique le long
 * des arêtes du proxy (Dijkstra multi-sources). Rendu seulement : n'entre ni dans le solveur ni dans le fichier.
 */
export function frostSeed(px: Proxy, opts: FrostSeedOptions = {}): Float32Array {
  return frostSeedFromBase(frostGeometryBase(px, opts), opts.up ?? [0, 1, 0]);
}

import { Bvh } from './bvh.ts';

/**
 * Maillage proxy soudé (PLAN §4.2) : la simulation se fait dessus, jamais sur le maillage de rendu.
 * Convention barycentrique : un point d'un triangle (v0, v1, v2) est (1−u−v)·v0 + u·v1 + v·v2.
 * Demi-arête k du triangle t : de v_k à v_(k+1)%3, opposée au sommet (k+2)%3.
 */
export interface ProxyInput {
  positions: ArrayLike<number>;
  /** absent : maillage non indexé (3 sommets par triangle) */
  indices?: ArrayLike<number>;
  /** UV par sommet source (2 par sommet) */
  uvs?: ArrayLike<number>;
  /** poids d'émission par sommet source (0..1) */
  mask?: ArrayLike<number>;
}

export interface Proxy {
  nVerts: number;
  nTris: number;
  /** positions de repos, 3 par sommet */
  pos: Float64Array;
  tri: Uint32Array;
  /** sommet source de chaque coin (3 par triangle) */
  cornerSource: Uint32Array;
  /** un sommet source par sommet proxy */
  proxyToSource: Uint32Array;
  /** UV par coin (6 par triangle) si fournies */
  cornerUV: Float32Array | null;
  /** masque par sommet proxy (1 si absent) */
  mask: Float32Array;
  /** voisin par demi-arête (−1 : bord) et indice de l'arête chez le voisin */
  nbTri: Int32Array;
  nbEdge: Int8Array;
  nonManifoldEdges: number;
  boundaryEdges: number;
  /** repère par triangle : e1 (le long de v0→v1), e2, normale n */
  e1: Float64Array;
  e2: Float64Array;
  n: Float64Array;
  area: Float64Array;
  /** coordonnées 2D dans le repère : v1 = (l1, 0), v2 = (x2, y2) */
  l1: Float64Array;
  x2: Float64Array;
  y2: Float64Array;
  /** cosinus de l'angle entre les normales de part et d'autre de la demi-arête (1 = plat ; bord : −1) */
  edgeCos: Float64Array;
  /** 1 si l'arête est convexe (saillante), 0 sinon */
  edgeConvex: Uint8Array;
  /** coque connexe par triangle */
  shell: Int32Array;
  shells: number;
  bvh: Bvh;
  bboxMin: [number, number, number];
  bboxMax: [number, number, number];
  diag: number;
  totalArea: number;
  removedTris: number;
}

export function buildProxy(input: ProxyInput): Proxy {
  const P = input.positions;
  const nSrc = Math.floor(P.length / 3);
  const idx: ArrayLike<number> = input.indices ?? Uint32Array.from({ length: nSrc }, (_, i) => i);
  let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < nSrc; i++) for (let a = 0; a < 3; a++) { const x = P[i * 3 + a]; if (x < mn[a]) mn[a] = x; if (x > mx[a]) mx[a] = x; }
  const ddx = mx[0] - mn[0], ddy = mx[1] - mn[1], ddz = mx[2] - mn[2];
  const dg = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz) || 1;
  const eps = Math.max(1e-6, 1e-6 * dg);

  // --- soudure : grille de pas eps, recherche dans les 27 cases voisines
  const cell = new Map<string, number[]>();
  const srcToProxy = new Uint32Array(nSrc);
  const pos: number[] = [];
  const p2s: number[] = [];
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  for (let i = 0; i < nSrc; i++) {
    const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
    const cx = Math.floor(x / eps), cy = Math.floor(y / eps), cz = Math.floor(z / eps);
    let found = -1;
    for (let dx = -1; dx <= 1 && found < 0; dx++) for (let dy = -1; dy <= 1 && found < 0; dy++) for (let dz = -1; dz <= 1 && found < 0; dz++) {
      const l = cell.get(key(cx + dx, cy + dy, cz + dz));
      if (!l) continue;
      for (const j of l) {
        const ex = pos[j * 3] - x, ey = pos[j * 3 + 1] - y, ez = pos[j * 3 + 2] - z;
        if (ex * ex + ey * ey + ez * ez <= eps * eps) { found = j; break; }
      }
    }
    if (found < 0) {
      found = p2s.length;
      pos.push(x, y, z); p2s.push(i);
      const k = key(cx, cy, cz);
      let l = cell.get(k); if (!l) cell.set(k, (l = [])); l.push(found);
    }
    srcToProxy[i] = found;
  }
  const nVerts = p2s.length;
  const posA = Float64Array.from(pos);

  // --- triangles valides
  const triL: number[] = [], cs: number[] = [];
  let removed = 0;
  const nIn = Math.floor(idx.length / 3);
  for (let t = 0; t < nIn; t++) {
    const s0 = idx[t * 3], s1 = idx[t * 3 + 1], s2 = idx[t * 3 + 2];
    const a = srcToProxy[s0], b = srcToProxy[s1], c = srcToProxy[s2];
    if (a === b || b === c || a === c) { removed++; continue; }
    const ux = posA[b * 3] - posA[a * 3], uy = posA[b * 3 + 1] - posA[a * 3 + 1], uz = posA[b * 3 + 2] - posA[a * 3 + 2];
    const vx = posA[c * 3] - posA[a * 3], vy = posA[c * 3 + 1] - posA[a * 3 + 1], vz = posA[c * 3 + 2] - posA[a * 3 + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (0.5 * Math.sqrt(nx * nx + ny * ny + nz * nz) < 1e-14) { removed++; continue; }
    triL.push(a, b, c); cs.push(s0, s1, s2);
  }
  const nTris = triL.length / 3;
  const tri = Uint32Array.from(triL);
  const cornerSource = Uint32Array.from(cs);
  let cornerUV: Float32Array | null = null;
  if (input.uvs) {
    cornerUV = new Float32Array(nTris * 6);
    for (let c = 0; c < nTris * 3; c++) { cornerUV[c * 2] = input.uvs[cornerSource[c] * 2]; cornerUV[c * 2 + 1] = input.uvs[cornerSource[c] * 2 + 1]; }
  }
  const mask = new Float32Array(nVerts).fill(1);
  if (input.mask) for (let v = 0; v < nVerts; v++) mask[v] = input.mask[p2s[v]];

  // --- repères
  const e1 = new Float64Array(nTris * 3), e2 = new Float64Array(nTris * 3), n = new Float64Array(nTris * 3);
  const area = new Float64Array(nTris), l1 = new Float64Array(nTris), x2 = new Float64Array(nTris), y2 = new Float64Array(nTris);
  let totalArea = 0;
  for (let t = 0; t < nTris; t++) {
    const a = tri[t * 3] * 3, b = tri[t * 3 + 1] * 3, c = tri[t * 3 + 2] * 3;
    const ux = posA[b] - posA[a], uy = posA[b + 1] - posA[a + 1], uz = posA[b + 2] - posA[a + 2];
    const vx = posA[c] - posA[a], vy = posA[c + 1] - posA[a + 1], vz = posA[c + 2] - posA[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
    area[t] = 0.5 * nl; totalArea += area[t];
    nx /= nl; ny /= nl; nz /= nl;
    const ul = Math.sqrt(ux * ux + uy * uy + uz * uz);
    const ax = ux / ul, ay = uy / ul, az = uz / ul;
    const bx = ny * az - nz * ay, by = nz * ax - nx * az, bz = nx * ay - ny * ax;
    e1[t * 3] = ax; e1[t * 3 + 1] = ay; e1[t * 3 + 2] = az;
    e2[t * 3] = bx; e2[t * 3 + 1] = by; e2[t * 3 + 2] = bz;
    n[t * 3] = nx; n[t * 3 + 1] = ny; n[t * 3 + 2] = nz;
    l1[t] = ul;
    x2[t] = vx * ax + vy * ay + vz * az;
    y2[t] = vx * bx + vy * by + vz * bz;
  }

  // --- adjacence
  const edgeMap = new Map<number, number[]>();
  for (let t = 0; t < nTris; t++) for (let k = 0; k < 3; k++) {
    const a = tri[t * 3 + k], b = tri[t * 3 + ((k + 1) % 3)];
    const key2 = Math.min(a, b) * nVerts + Math.max(a, b);
    let l = edgeMap.get(key2); if (!l) edgeMap.set(key2, (l = [])); l.push(t * 3 + k);
  }
  const nbTri = new Int32Array(nTris * 3).fill(-1);
  const nbEdge = new Int8Array(nTris * 3).fill(-1);
  let nonManifold = 0, boundary = 0;
  for (let t = 0; t < nTris; t++) for (let k = 0; k < 3; k++) {
    const a = tri[t * 3 + k], b = tri[t * 3 + ((k + 1) % 3)];
    const l = edgeMap.get(Math.min(a, b) * nVerts + Math.max(a, b))!;
    if (l.length === 1) { boundary++; continue; }
    if (l.length > 2) nonManifold++;
    // voisin dont la normale est la plus proche (orientation la plus continue)
    let best = -1, bestDot = -Infinity;
    for (const he of l) {
      const o = (he / 3) | 0;
      if (o === t) continue;
      const d = n[t * 3] * n[o * 3] + n[t * 3 + 1] * n[o * 3 + 1] + n[t * 3 + 2] * n[o * 3 + 2];
      if (d > bestDot || (d === bestDot && he < best)) { bestDot = d; best = he; }
    }
    if (best >= 0) { nbTri[t * 3 + k] = (best / 3) | 0; nbEdge[t * 3 + k] = best % 3; }
  }

  // --- pliure par demi-arête (cosinus entre normales ; convexe si le voisin passe derrière le plan)
  const edgeCos = new Float64Array(nTris * 3);
  const edgeConvex = new Uint8Array(nTris * 3);
  for (let t = 0; t < nTris; t++) for (let k = 0; k < 3; k++) {
    const o = nbTri[t * 3 + k];
    if (o < 0) { edgeCos[t * 3 + k] = -1; edgeConvex[t * 3 + k] = 1; continue; }
    edgeCos[t * 3 + k] = Math.max(-1, Math.min(1, n[t * 3] * n[o * 3] + n[t * 3 + 1] * n[o * 3 + 1] + n[t * 3 + 2] * n[o * 3 + 2]));
    const opp = tri[o * 3 + ((nbEdge[t * 3 + k] + 2) % 3)] * 3, v0 = tri[t * 3] * 3;
    const side = (posA[opp] - posA[v0]) * n[t * 3] + (posA[opp + 1] - posA[v0 + 1]) * n[t * 3 + 1] + (posA[opp + 2] - posA[v0 + 2]) * n[t * 3 + 2];
    edgeConvex[t * 3 + k] = side <= 0 ? 1 : 0;
  }

  // --- coques connexes
  const shell = new Int32Array(nTris).fill(-1);
  let shells = 0;
  const stack: number[] = [];
  for (let t0 = 0; t0 < nTris; t0++) {
    if (shell[t0] >= 0) continue;
    shell[t0] = shells; stack.push(t0);
    while (stack.length) {
      const t = stack.pop()!;
      for (let k = 0; k < 3; k++) { const o = nbTri[t * 3 + k]; if (o >= 0 && shell[o] < 0) { shell[o] = shells; stack.push(o); } }
    }
    shells++;
  }

  return {
    nVerts, nTris, pos: posA, tri, cornerSource, proxyToSource: Uint32Array.from(p2s), cornerUV, mask,
    nbTri, nbEdge, nonManifoldEdges: nonManifold, boundaryEdges: boundary,
    e1, e2, n, area, l1, x2, y2, edgeCos, edgeConvex, shell, shells,
    bvh: new Bvh(posA, tri),
    bboxMin: [mn[0], mn[1], mn[2]], bboxMax: [mx[0], mx[1], mx[2]], diag: dg, totalArea, removedTris: removed,
  };
}

/** Position 3D d'un point barycentrique (u, v) du triangle t. */
export function baryToPos(px: Proxy, t: number, u: number, v: number, out: Float64Array | number[], pos: Float64Array = px.pos): void {
  const a = px.tri[t * 3] * 3, b = px.tri[t * 3 + 1] * 3, c = px.tri[t * 3 + 2] * 3;
  const w = 1 - u - v;
  out[0] = w * pos[a] + u * pos[b] + v * pos[c];
  out[1] = w * pos[a + 1] + u * pos[b + 1] + v * pos[c + 1];
  out[2] = w * pos[a + 2] + u * pos[b + 2] + v * pos[c + 2];
}

/** Empreinte du maillage (PLAN §4.2.7) : sert à vérifier qu'un .dsweat est rejoué sur le bon maillage. */
export interface Fingerprint { nVerts: number; bboxMin: number[]; bboxMax: number[]; hash: number; }
export function fingerprint(px: Proxy): Fingerprint {
  const q = px.diag * 1e-5;
  const keys: [number, number, number][] = [];
  for (let v = 0; v < px.nVerts; v++) keys.push([Math.floor(px.pos[v * 3] / q + 0.5), Math.floor(px.pos[v * 3 + 1] / q + 0.5), Math.floor(px.pos[v * 3 + 2] / q + 0.5)]);
  keys.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  let h = 0x811c9dc5;
  const mix = (x: number) => { for (let i = 0; i < 4; i++) { h ^= (x >>> (i * 8)) & 0xff; h = Math.imul(h, 0x01000193) >>> 0; } };
  for (const k of keys) { mix(k[0] | 0); mix(k[1] | 0); mix(k[2] | 0); }
  return { nVerts: px.nVerts, bboxMin: [...px.bboxMin], bboxMax: [...px.bboxMax], hash: h >>> 0 };
}

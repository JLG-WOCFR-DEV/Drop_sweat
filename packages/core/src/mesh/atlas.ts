/**
 * Dépliage UV par projection sur 6 axes (« box projection » par îlots connexes).
 * Sert aux scènes de test et aux maillages sans UV propres (PLAN étape 4.3).
 * Entrée non indexée : 3 sommets par triangle. Sortie : UV par sommet (coin) dans [0,1]²,
 * sans chevauchement, densité de texels uniforme.
 */
export interface AtlasResult {
  uvs: Float32Array;
  /** longueur en mètres couverte par 1 unité d'UV */
  metersPerUV: number;
  charts: number;
}

export function boxAtlas(positions: Float32Array, resolutionHint = 1024, padTexels = 4): AtlasResult {
  const nTri = positions.length / 9;
  const cls = new Uint8Array(nTri);
  // classe = axe dominant signé de la normale
  for (let t = 0; t < nTri; t++) {
    const o = t * 9;
    const ux = positions[o + 3] - positions[o], uy = positions[o + 4] - positions[o + 1], uz = positions[o + 5] - positions[o + 2];
    const vx = positions[o + 6] - positions[o], vy = positions[o + 7] - positions[o + 1], vz = positions[o + 8] - positions[o + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
    if (ax >= ay && ax >= az) cls[t] = nx >= 0 ? 0 : 1;
    else if (ay >= az) cls[t] = ny >= 0 ? 2 : 3;
    else cls[t] = nz >= 0 ? 4 : 5;
  }
  // arêtes partagées (positions quantifiées)
  let minC = Infinity, maxC = -Infinity;
  for (let i = 0; i < positions.length; i++) { minC = Math.min(minC, positions[i]); maxC = Math.max(maxC, positions[i]); }
  const q = Math.max(1e-7, (maxC - minC) * 1e-7);
  const rq = (x: number) => Math.floor(x / q + 0.5);
  const vkey = (i: number) => `${rq(positions[i * 3])},${rq(positions[i * 3 + 1])},${rq(positions[i * 3 + 2])}`;
  const vid = new Map<string, number>();
  const corner = new Int32Array(nTri * 3);
  for (let c = 0; c < nTri * 3; c++) {
    const k = vkey(c);
    let id = vid.get(k);
    if (id === undefined) { id = vid.size; vid.set(k, id); }
    corner[c] = id;
  }
  const edgeTris = new Map<number, number[]>();
  const nV = vid.size;
  for (let t = 0; t < nTri; t++) {
    for (let k = 0; k < 3; k++) {
      const a = corner[t * 3 + k], b = corner[t * 3 + ((k + 1) % 3)];
      const key = Math.min(a, b) * nV + Math.max(a, b);
      let l = edgeTris.get(key);
      if (!l) edgeTris.set(key, (l = []));
      l.push(t);
    }
  }
  // composantes connexes par classe
  const chart = new Int32Array(nTri).fill(-1);
  let nCharts = 0;
  const stack: number[] = [];
  for (let t0 = 0; t0 < nTri; t0++) {
    if (chart[t0] >= 0) continue;
    chart[t0] = nCharts;
    stack.push(t0);
    while (stack.length) {
      const t = stack.pop()!;
      for (let k = 0; k < 3; k++) {
        const a = corner[t * 3 + k], b = corner[t * 3 + ((k + 1) % 3)];
        const l = edgeTris.get(Math.min(a, b) * nV + Math.max(a, b))!;
        for (const o of l) if (chart[o] < 0 && cls[o] === cls[t]) { chart[o] = nCharts; stack.push(o); }
      }
    }
    nCharts++;
  }
  // projection
  const local = new Float64Array(nTri * 6);
  const bmin = new Float64Array(nCharts * 2).fill(Infinity);
  const bmax = new Float64Array(nCharts * 2).fill(-Infinity);
  for (let t = 0; t < nTri; t++) {
    const c = cls[t];
    const axis = c >> 1, neg = c & 1;
    for (let k = 0; k < 3; k++) {
      const p = (t * 3 + k) * 3;
      const X = positions[p], Y = positions[p + 1], Z = positions[p + 2];
      let u: number, v: number;
      if (axis === 0) { u = neg ? -Z : Z; v = Y; }
      else if (axis === 1) { u = X; v = neg ? Z : -Z; }
      else { u = neg ? X : -X; v = Y; }
      // orientation : (u,v) direct vu depuis l'extérieur
      if (axis === 0) u = -u;
      local[t * 6 + k * 2] = u; local[t * 6 + k * 2 + 1] = v;
      const ch = chart[t];
      bmin[ch * 2] = Math.min(bmin[ch * 2], u); bmin[ch * 2 + 1] = Math.min(bmin[ch * 2 + 1], v);
      bmax[ch * 2] = Math.max(bmax[ch * 2], u); bmax[ch * 2 + 1] = Math.max(bmax[ch * 2 + 1], v);
    }
  }
  // empaquetage en étagères
  const order = Array.from({ length: nCharts }, (_, i) => i).sort((a, b) => (bmax[b * 2 + 1] - bmin[b * 2 + 1]) - (bmax[a * 2 + 1] - bmin[a * 2 + 1]) || a - b);
  let area = 0;
  for (let i = 0; i < nCharts; i++) area += (bmax[i * 2] - bmin[i * 2]) * (bmax[i * 2 + 1] - bmin[i * 2 + 1]);
  let side = Math.sqrt(area) * 1.1;
  const offs = new Float64Array(nCharts * 2);
  for (let iter = 0; iter < 200; iter++) {
    const pad = (padTexels / resolutionHint) * side;
    let x = pad, y = pad, shelfH = 0, ok = true;
    for (const ch of order) {
      const w = bmax[ch * 2] - bmin[ch * 2], h = bmax[ch * 2 + 1] - bmin[ch * 2 + 1];
      if (w + 2 * pad > side) { ok = false; break; }
      if (x + w + pad > side) { x = pad; y += shelfH + pad; shelfH = 0; }
      offs[ch * 2] = x; offs[ch * 2 + 1] = y;
      x += w + pad; shelfH = Math.max(shelfH, h);
    }
    if (ok && y + shelfH + pad <= side) break;
    side *= 1.04;
  }
  const uvs = new Float32Array(nTri * 6);
  for (let t = 0; t < nTri; t++) {
    const ch = chart[t];
    for (let k = 0; k < 3; k++) {
      uvs[t * 6 + k * 2] = (local[t * 6 + k * 2] - bmin[ch * 2] + offs[ch * 2]) / side;
      uvs[t * 6 + k * 2 + 1] = (local[t * 6 + k * 2 + 1] - bmin[ch * 2 + 1] + offs[ch * 2 + 1]) / side;
    }
  }
  return { uvs, metersPerUV: side, charts: nCharts };
}

/** Canal d'UV dédié aux traînées (étape 4.3), sur un maillage indexé : sommets dupliqués aux coutures de l'atlas. */
export interface AtlasChannel {
  /** sommet de sortie → sommet source (les autres attributs se recopient par cette table) */
  remap: Uint32Array;
  /** triangles réindexés sur les sommets de sortie (même ordre de triangles et de coins) */
  indices: Uint32Array;
  /** UV de l'atlas par sommet de sortie */
  uvs: Float32Array;
  metersPerUV: number;
  charts: number;
}

/**
 * Atlas `boxAtlas` d'un maillage indexé, ramené à des UV par sommet : un sommet source qui reçoit des UV différentes
 * selon ses triangles (couture de l'atlas) est dupliqué. Déterministe : sommets de sortie dans l'ordre de première
 * apparition des coins. `indices` absent : maillage non indexé.
 */
export function atlasChannel(positions: ArrayLike<number>, indices?: ArrayLike<number>, resolutionHint = 1024, padTexels = 4): AtlasChannel {
  const nc = indices ? indices.length : positions.length / 3;
  const src = (c: number) => (indices ? indices[c] : c);
  const flat = new Float32Array(nc * 3);
  for (let c = 0; c < nc; c++) for (let k = 0; k < 3; k++) flat[c * 3 + k] = positions[src(c) * 3 + k];
  const at = boxAtlas(flat, resolutionHint, padTexels);
  const f32 = new Float32Array(2), u32 = new Uint32Array(f32.buffer);
  const seen = new Map<string, number>();
  const remap: number[] = [], uv: number[] = [];
  const out = new Uint32Array(nc);
  for (let c = 0; c < nc; c++) {
    f32[0] = at.uvs[c * 2]; f32[1] = at.uvs[c * 2 + 1];
    const key = `${src(c)}:${u32[0]}:${u32[1]}`;
    let id = seen.get(key);
    if (id === undefined) { id = remap.length; seen.set(key, id); remap.push(src(c)); uv.push(f32[0], f32[1]); }
    out[c] = id;
  }
  return { remap: Uint32Array.from(remap), indices: out, uvs: Float32Array.from(uv), metersPerUV: at.metersPerUV, charts: at.charts };
}

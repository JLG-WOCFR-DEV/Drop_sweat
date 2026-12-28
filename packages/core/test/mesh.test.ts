import { describe, it, expect } from 'vitest';
import { buildProxy, closestOnTri, dSin, dCos, dTan, dExp, dCbrt, dAtan2, Rng, fingerprint } from '../src/index.ts';
import { cube24, icosphere, uvSphere, grid } from './meshes.ts';

describe('detmath', () => {
  it('écart < 1e-9 face à Math.* sur 10 000 valeurs', () => {
    const r = new Rng(7);
    let worst = 0;
    const rel = (a: number, b: number) => Math.abs(a - b) / Math.max(1, Math.abs(b));
    for (let i = 0; i < 10000; i++) {
      const x = (r.float() - 0.5) * 40;
      worst = Math.max(worst, rel(dSin(x), Math.sin(x)), rel(dCos(x), Math.cos(x)));
      const xs = (r.float() - 0.5) * 3;
      worst = Math.max(worst, Math.abs(dTan(xs) - Math.tan(xs)) / Math.max(1, Math.abs(Math.tan(xs))));
      const xe = (r.float() - 0.5) * 60;
      worst = Math.max(worst, Math.abs(dExp(xe) - Math.exp(xe)) / Math.exp(xe));
      const xc = (r.float() - 0.5) * 1e-6 * 10 ** (r.float() * 12);
      worst = Math.max(worst, Math.abs(dCbrt(xc) - Math.cbrt(xc)) / Math.max(1e-300, Math.abs(Math.cbrt(xc))));
      const ya = (r.float() - 0.5) * 10, xa = (r.float() - 0.5) * 10;
      worst = Math.max(worst, Math.abs(dAtan2(ya, xa) - Math.atan2(ya, xa)));
    }
    expect(worst).toBeLessThan(1e-9);
  });
});

describe('rng', () => {
  it('suite reproductible et répartie', () => {
    const a = new Rng(42, 3), b = new Rng(42, 3), c = new Rng(42, 4);
    const sa = Array.from({ length: 8 }, () => a.nextU32());
    const sb = Array.from({ length: 8 }, () => b.nextU32());
    expect(sa).toEqual(sb);
    expect(new Rng(42, 3).float()).not.toBe(c.float());
    let mean = 0; const r = new Rng(1);
    for (let i = 0; i < 100000; i++) mean += r.float();
    expect(Math.abs(mean / 100000 - 0.5)).toBeLessThan(0.005);
  });
});

describe('proxy', () => {
  it('soudure du cube : 24 → 8 sommets, 12 triangles, 18 arêtes, aucun bord', () => {
    const px = buildProxy(cube24());
    expect(px.nVerts).toBe(8);
    expect(px.nTris).toBe(12);
    expect(px.boundaryEdges).toBe(0);
    expect(px.nonManifoldEdges).toBe(0);
    // 18 arêtes = 36 demi-arêtes appariées
    let halfEdges = 0;
    for (let i = 0; i < px.nTris * 3; i++) if (px.nbTri[i] >= 0) halfEdges++;
    expect(halfEdges / 2).toBe(18);
    expect(px.shells).toBe(1);
  });
  it('icosphère : chaque arête a exactement deux triangles et les voisinages sont réciproques', () => {
    const px = buildProxy(icosphere(1, 3));
    expect(px.boundaryEdges).toBe(0);
    for (let t = 0; t < px.nTris; t++) for (let k = 0; k < 3; k++) {
      const o = px.nbTri[t * 3 + k], ok = px.nbEdge[t * 3 + k];
      expect(o).toBeGreaterThanOrEqual(0);
      expect(px.nbTri[o * 3 + ok]).toBe(t);
      expect(px.nbEdge[o * 3 + ok]).toBe(k);
    }
  });
  it('sphère UV : couture et pôles soudés, surface fermée', () => {
    const px = buildProxy(uvSphere(0.08, 48, 32));
    expect(px.boundaryEdges).toBe(0);
    expect(px.shells).toBe(1);
    expect(Math.abs(px.totalArea - 4 * Math.PI * 0.08 * 0.08) / (4 * Math.PI * 0.0064)).toBeLessThan(0.01);
  });
  it('repères orthonormés et coordonnées 2D cohérentes', () => {
    const px = buildProxy(icosphere(0.1, 2));
    for (let t = 0; t < px.nTris; t++) {
      const d = px.e1[t * 3] * px.e2[t * 3] + px.e1[t * 3 + 1] * px.e2[t * 3 + 1] + px.e1[t * 3 + 2] * px.e2[t * 3 + 2];
      expect(Math.abs(d)).toBeLessThan(1e-12);
      expect(Math.abs(0.5 * px.l1[t] * px.y2[t] - px.area[t])).toBeLessThan(1e-15);
      expect(px.edgeConvex[t * 3]).toBe(1);
    }
  });
  it('empreinte stable par permutation des sommets', () => {
    const m = icosphere(1, 2);
    const a = fingerprint(buildProxy(m));
    const n = m.positions.length / 3;
    const perm = Array.from({ length: n }, (_, i) => (i * 7919) % n);
    const inv = Array.from<number>({ length: n }); perm.forEach((p, i) => (inv[p] = i));
    const P2 = new Float32Array(m.positions.length);
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) P2[i * 3 + k] = m.positions[perm[i] * 3 + k];
    const I2 = m.indices.map((v) => inv[v]);
    expect(fingerprint(buildProxy({ positions: P2, indices: I2 })).hash).toBe(a.hash);
  });
});

describe('bvh', () => {
  it('1 000 rayons : même résultat que la recherche exhaustive', () => {
    const px = buildProxy(icosphere(0.1, 3));
    const r = new Rng(3);
    let hits = 0;
    for (let i = 0; i < 1000; i++) {
      const o = [(r.float() - 0.5) * 0.4, (r.float() - 0.5) * 0.4, (r.float() - 0.5) * 0.4];
      let d = [r.float() - 0.5, r.float() - 0.5, r.float() - 0.5];
      const l = Math.hypot(d[0], d[1], d[2]); d = d.map((x) => x / l);
      const h = px.bvh.raycast(o[0], o[1], o[2], d[0], d[1], d[2], 10);
      // exhaustif
      let best = Infinity, bestT = -1;
      for (let t = 0; t < px.nTris; t++) {
        const a = px.tri[t * 3] * 3, b = px.tri[t * 3 + 1] * 3, c = px.tri[t * 3 + 2] * 3, P = px.pos;
        const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
        const p = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]];
        const det = e1[0] * p[0] + e1[1] * p[1] + e1[2] * p[2];
        if (Math.abs(det) < 1e-18) continue;
        const s = [o[0] - P[a], o[1] - P[a + 1], o[2] - P[a + 2]];
        const u = (s[0] * p[0] + s[1] * p[1] + s[2] * p[2]) / det;
        if (u < 0 || u > 1) continue;
        const q = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]];
        const v = (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]) / det;
        if (v < 0 || u + v > 1) continue;
        const tt = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) / det;
        if (tt > 1e-9 && tt < best) { best = tt; bestT = t; }
      }
      if (bestT < 0) expect(h).toBeNull();
      else { hits++; expect(h).not.toBeNull(); expect(Math.abs(h!.t - best)).toBeLessThan(1e-12); }
    }
    expect(hits).toBeGreaterThan(100);
  });
  it('point le plus proche : identique à la recherche exhaustive', () => {
    const px = buildProxy(grid(1, 20));
    const r = new Rng(5);
    const out = [0, 0, 0];
    for (let i = 0; i < 300; i++) {
      const p = [(r.float() - 0.5) * 1.4, (r.float() - 0.5) * 1.4, (r.float() - 0.5) * 0.3];
      const h = px.bvh.closestPoint(p[0], p[1], p[2], 10)!;
      let best = Infinity;
      for (let t = 0; t < px.nTris; t++) {
        closestOnTri(px.pos, px.tri, t, p[0], p[1], p[2], out);
        const a = px.tri[t * 3] * 3, b = px.tri[t * 3 + 1] * 3, c = px.tri[t * 3 + 2] * 3, w = 1 - out[1] - out[2];
        const q = [0, 1, 2].map((k) => w * px.pos[a + k] + out[1] * px.pos[b + k] + out[2] * px.pos[c + k]);
        best = Math.min(best, Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]));
      }
      expect(Math.abs(h.dist - best)).toBeLessThan(1e-12);
    }
  });
  it('rayons parallèles à un axe sur plans alignés (lot 7.1a) : bord de boîte sans NaN', () => {
    // plan horizontal y = 0 sur [0, 1] × [0, 1] (bord exact en x = 0, x = 1, z = 0, z = 1)
    const horiz = buildProxy({
      positions: [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1],
      indices: [0, 2, 1, 0, 3, 2],
    });
    // rayons verticaux sur les bords de la boîte englobante (0 × Infinity = NaN sans garde sur direction nulle)
    for (const [ox, oz] of [[0, 0.5], [1, 0.5], [0.5, 0], [0.5, 1], [0.5, 0.5]]) {
      const h = horiz.bvh.raycast(ox, 1, oz, 0, -1, 0, 10);
      expect(h, `vertical (${ox}, ${oz})`).not.toBeNull();
      expect(h!.t).toBeCloseTo(1, 12);
    }
    // zéro négatif en direction : même comportement
    expect(horiz.bvh.raycast(0, 1, 0.5, -0, -1, -0, 10)?.t).toBeCloseTo(1, 12);
    // hors boîte sur un axe de direction nulle : aucun impact
    expect(horiz.bvh.raycast(-0.01, 1, 0.5, 0, -1, 0, 10)).toBeNull();
    expect(horiz.bvh.raycast(0.5, 1, 1.01, 0, -1, 0, 10)).toBeNull();
    // direction nulle sur les trois axes : aucun impact
    expect(horiz.bvh.raycast(0.5, 0, 0.5, 0, 0, 0, 10)).toBeNull();

    // vitre verticale en z = 0, rayons parallèles à Z sur ses bords x = 0 et y = 0
    const pane = buildProxy({
      positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
      indices: [0, 1, 2, 0, 2, 3],
    });
    for (const [ox, oy] of [[0, 0.5], [1, 0.5], [0.5, 0], [0.5, 1]]) {
      const h = pane.bvh.raycast(ox, oy, 1, 0, 0, -1, 10);
      expect(h, `vitre (${ox}, ${oy})`).not.toBeNull();
      expect(h!.t).toBeCloseTo(1, 12);
    }

    // cube aligné aux axes : rayons sur les six axes, y compris sur les plans de coupe du BVH
    const box = buildProxy(cube24());
    for (const [ox, oy, oz, dx, dy, dz] of [
      [0, 2, 0, 0, -1, 0],
      [0.5, 2, 0, 0, -1, 0],
      [0, 2, -0.5, 0, -1, 0],
      [2, 0, 0.5, -1, 0, 0],
      [0, -0.5, 2, 0, 0, -1],
    ]) {
      const h = box.bvh.raycast(ox, oy, oz, dx, dy, dz, 10);
      expect(h, `cube (${ox},${oy},${oz}) dir (${dx},${dy},${dz})`).not.toBeNull();
      expect(h!.t).toBeCloseTo(1.5, 12);
    }
  });
});

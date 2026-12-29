import { describe, it, expect } from 'vitest';
import { buildProxy, DropSim, PRESETS } from '@drop-sweat/core';
import { uvSphere, grid } from '../../core/test/meshes.ts';
import { WetMapRasterizer, bakeLoop } from '../src/index.ts';

// Sphère UV (UV natifs, comme SphereGeometry) : couture sur le méridien φ = 0 (u = 0 ≡ 1, côté −X), pôles en v = 0 et 1.
const R = 0.08, W = 2048;
const px = buildProxy(uvSphere(R, 128, 96));
const pt = (phi: number, theta: number): [number, number, number] =>
  [-R * Math.cos(phi) * Math.sin(theta), R * Math.cos(theta), R * Math.sin(phi) * Math.sin(theta)];
/** UV du maillage en un point de la surface : triangle le plus proche (barycentriques dans le triangle), UV par coin interpolés. */
function uvOf(phi: number, theta: number): [number, number] {
  const q = pt(phi, theta), P = px.pos, T = px.tri, C = px.cornerUV!;
  let best = Infinity, out: [number, number] = [0, 0];
  for (let t = 0; t < px.nTris; t++) {
    const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3;
    const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    const w = [q[0] - P[a], q[1] - P[a + 1], q[2] - P[a + 2]];
    const d11 = e1[0] * e1[0] + e1[1] * e1[1] + e1[2] * e1[2], d12 = e1[0] * e2[0] + e1[1] * e2[1] + e1[2] * e2[2], d22 = e2[0] * e2[0] + e2[1] * e2[1] + e2[2] * e2[2];
    const w1 = w[0] * e1[0] + w[1] * e1[1] + w[2] * e1[2], w2 = w[0] * e2[0] + w[1] * e2[1] + w[2] * e2[2];
    const det = d11 * d22 - d12 * d12;
    if (det <= 0) continue;
    // la sphère est hors des plans des facettes : tolérance large, puis triangle le plus proche
    let u = (w1 * d22 - w2 * d12) / det, v = (w2 * d11 - w1 * d12) / det;
    if (u < -0.05 || v < -0.05 || u + v > 1.05) continue;
    u = Math.max(0, u); v = Math.max(0, v); if (u + v > 1) { const k = 1 / (u + v); u *= k; v *= k; }
    const dx = w[0] - u * e1[0] - v * e2[0], dy = w[1] - u * e1[1] - v * e2[1], dz = w[2] - u * e1[2] - v * e2[2];
    const dist = dx * dx + dy * dy + dz * dz;
    if (dist >= best) continue;
    best = dist;
    out = [(1 - u - v) * C[t * 6] + u * C[t * 6 + 2] + v * C[t * 6 + 4], (1 - u - v) * C[t * 6 + 1] + u * C[t * 6 + 3] + v * C[t * 6 + 5]];
  }
  return out;
}

/** Échantillonnage du shader (wetness.ts) : bilinéaire sur les centres de texels, bornes serrées ; dépôts d'âge nul. */
function sample(r: WetMapRasterizer, u: number, v: number): number {
  const d = r.data, w = r.width, h = r.height;
  const x = u * w - 0.5, y = v * h - 0.5;
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const at = (i: number, j: number) => {
    const o = (Math.min(h - 1, Math.max(0, j)) * w + Math.min(w - 1, Math.max(0, i))) * 4;
    return Math.max(d[o + 2], d[o + 3]);
  };
  const a = at(x0, y0), b = at(x0 + 1, y0), c = at(x0, y0 + 1), e = at(x0 + 1, y0 + 1);
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + e * fx) * fy;
}

describe('carte d\'humidité', () => {
  it('traînée à cheval sur la couture : mêmes valeurs des deux côtés', () => {
    const r = new WetMapRasterizer(px, W, W, 0.002);
    const rad = 0.6e-3, step = 0.2e-3 / R;
    for (let phi = -0.05; phi <= 0.05; phi += step) { const p = pt(phi, Math.PI / 2); r.deposit(p[0], p[1], p[2], rad, 1); }
    r.applyDilation();
    let worst = 0, minCenter = 1;
    const texU = 1 / W;
    // de part et d'autre de la couture, à travers tout le profil de la traînée (latitude)
    for (const k of [0.25, 0.5, 1, 2, 4]) {
      const dphi = k * texU * 2 * Math.PI;
      for (let dz = -1.2e-3; dz <= 1.2e-3; dz += 0.1e-3) {
        const th = Math.PI / 2 + dz / R;
        const a = sample(r, ...uvOf(dphi, th)), b = sample(r, ...uvOf(-dphi, th));
        worst = Math.max(worst, Math.abs(a - b));
        if (Math.abs(dz) < 0.2e-3) minCenter = Math.min(minCenter, a, b);
      }
    }
    if (process.env.DS_LOG) console.log(`couture : écart max ${worst.toFixed(4)}, centre min ${minCenter.toFixed(4)}`);
    expect(minCenter).toBeGreaterThan(0.95);
    expect(worst).toBeLessThan(0.02);
  });

  it('dépôt au pôle : valeurs identiques tout autour', () => {
    const r = new WetMapRasterizer(px, W, W, 0.002);
    const p = pt(0, 0);
    r.deposit(p[0], p[1], p[2], 2e-3, 1);
    r.applyDilation();
    for (const dist of [0.5e-3, 1e-3]) {
      const vals: number[] = [];
      for (let k = 0; k < 24; k++) vals.push(sample(r, ...uvOf(-Math.PI + (k + 0.5) * (2 * Math.PI) / 24, dist / R)));
      expect(Math.min(...vals)).toBeGreaterThan(0.95);
      expect(Math.max(...vals) - Math.min(...vals)).toBeLessThan(0.05);
    }
  });

  it('7.1b piste 6b : un frôlement faible ne chasse pas deux vraies traînées de la carte', () => {
    const r = new WetMapRasterizer(px, 256, 256, 0.002);
    const p = pt(0.5, Math.PI / 2);
    // deux vraies traînées pleines (f = 1) espacées de plus de minSeparation
    r.deposit(p[0], p[1], p[2], 3e-3, 1.0, 1.0);
    r.deposit(p[0], p[1], p[2], 3e-3, 3.0, 1.0);
    // deux frôlements faibles (bord extérieur, f = 0.05) qui ne doivent ni évincer ni affaiblir les vraies traînées
    r.deposit(p[0], p[1], p[2], 3e-3, 5.0, 0.05);
    r.deposit(p[0], p[1], p[2], 3e-3, 7.0, 0.05);
    const [u, v] = uvOf(0.5, Math.PI / 2);
    const ti = Math.floor(v * 256) * 256 + Math.floor(u * 256);
    expect(r.data[ti * 4 + 2]).toBeGreaterThan(0.95);
    expect(r.data[ti * 4 + 3]).toBeGreaterThan(0.95);
  });

  it('7.1b piste 6a : boucle approchée sans dépôts des périodes supprimées', () => {
    // une goutte glisse et dépose en période 1, puis reste immobile jusqu'à la fin de l'enregistrement (4T) :
    // sa piste est réduite à sa dernière période (TRACK_LOOPED), donc la carte ne doit garder aucun dépôt de la période 1
    const g = grid(0.2, 10);
    const nV = g.positions.length / 3;
    const uvs = new Float32Array(nV * 2);
    for (let i = 0; i < nV; i++) {
      uvs[i * 2] = (g.positions[i * 3] + 0.1) / 0.2;
      uvs[i * 2 + 1] = (g.positions[i * 3 + 1] + 0.1) / 0.2;
    }
    const pxG = buildProxy({ positions: g.positions, indices: g.indices, uvs });
    const res = bakeLoop(pxG, { ...PRESETS.sweat, loopDuration: 1, maxPeriods: 1, siteDensity: 0, evaporation: 0, filmThickness: 0, seed: 1 }, {
      wetRes: 64,
      createSim(p, params) {
        // utilise un vrai DropSim : fait naître une goutte au début de l'enregistrement, dépose en période 1 seulement
        const real = new DropSim(p, { ...params, siteDensity: 0, evaporation: 0, filmThickness: 0 });
        let spawned = -1;
        const origStep = real.step.bind(real);
        real.step = () => {
          origStep();
          // après la période de chauffe (120 ticks), naît au tick 122, dépose en période 1 (tick 130), reste immobile ensuite
          if (real.tick === 122) spawned = real.spawn(0, 0.3, 0.3, real.volumeOf(1e-3), 0.1, 1);
          if (real.tick === 130 && spawned >= 0) {
            const pt0 = [0, 0, 0];
            real.position(spawned, pt0);
            real.listener?.onDeposit?.(pt0[0], pt0[1], pt0[2], 3e-3, real.tick - 1, spawned);
          }
        };
        return real;
      },
    });
    expect(res.report.kind).toBe('approx');
    expect(res.report.looped).toBe(1);
    const meta = JSON.parse(res.file.metaJson) as { wetMean: number };
    expect(meta.wetMean).toBe(0);
  });
});

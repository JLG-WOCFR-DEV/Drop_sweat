import { describe, it, expect } from 'vitest';
import { buildProxy, DropSim, DEFAULT_PARAMS, PRESETS, HANGING, DT } from '@drop-sweat/core';
import { createPlantGeometry } from '../../../apps/studio/src/plant.ts';

// Plante du jalon 5.2 (PLAN §13.2) : coques fermées, et la pluie sur feuille cireuse finit par goutter des pointes.
describe('plante', () => {
  const g = createPlantGeometry();
  const px = buildProxy({ positions: g.getAttribute('position').array as Float32Array, indices: g.index!.array as Uint32Array });

  it('coques fermées et orientées vers l\'extérieur', () => {
    expect(px.boundaryEdges).toBe(0);
    expect(px.nonManifoldEdges).toBe(0);
    let vol = 0;
    for (let t = 0; t < px.nTris; t++) {
      const P = px.pos, a = px.tri[t * 3] * 3, b = px.tri[t * 3 + 1] * 3, c = px.tri[t * 3 + 2] * 3;
      vol += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
    }
    expect(vol).toBeGreaterThan(15e-6); // tige + pétioles ~10 cm³, limbes ~11 cm³
    expect(px.nTris).toBeLessThan(20000);
  });

  it('leafRain : les gouttes roulent, pendent et tombent', () => {
    const sim = new DropSim(px, { ...DEFAULT_PARAMS, ...PRESETS.leafRain, seed: 2 });
    let hanging = 0;
    for (let i = 0; i < Math.round(30 / DT); i++) sim.step();
    for (let i = 0; i < sim.cap; i++) if (sim.state[i] === HANGING) hanging++;
    expect(sim.stats.detached).toBeGreaterThan(5);
    // lot 6.4d.2 : elles tombent après avoir pendu, rarement jetées par-dessus le bord
    expect(sim.stats.edgeEscapes).toBeLessThan(sim.stats.detached / 2);
    expect(hanging).toBeGreaterThan(0);
  });
});

import { describe, it, expect } from 'vitest';
import { buildProxy, frostSeed } from '@drop-sweat/core';
import { DropField, FrostHold, FREEZE_SECONDS } from '../src/index.ts';
import { grid } from '../../core/test/meshes.ts';

// Givre du jalon 5.4 (PLAN §13.4) : seuils de gel par sommet, maintien des gouttes gelées.
describe('givre', () => {
  const px = buildProxy(grid(0.2, 40)); // plaque de 20 cm, normale +z

  it('le gel part des bords, puis des faces tournées vers le ciel', () => {
    const facingSky = frostSeed(px, { up: [0, 0, 1] }), facingGround = frostSeed(px, { up: [0, 0, -1] });
    let edge = 0, nEdge = 0, inner = 0, nInner = 0, down = 0;
    for (let v = 0; v < px.nVerts; v++) {
      const r = Math.max(Math.abs(px.pos[v * 3]), Math.abs(px.pos[v * 3 + 1]));
      if (r > 0.0999) { edge += facingSky[v]; nEdge++; }
      else if (r < 0.06) { inner += facingSky[v]; nInner++; down += facingGround[v]; }
      expect(facingSky[v]).toBeGreaterThanOrEqual(0.05);
      expect(facingSky[v]).toBeLessThanOrEqual(0.95);
    }
    expect(edge / nEdge).toBeLessThan(inner / nInner - 0.3);
    expect(down / nInner).toBeGreaterThan(inner / nInner + 0.15);
  });

  it('fige, cache les gouttes nées après le front, puis dégèle', () => {
    const field = new DropField({ maxInstances: 16 });
    const hold = new FrostHold((x) => (x < 0 ? 0.3 : 0.7)); // gauche gèle avant droite
    const put = (ids: number[], xs: number[]) => {
      ids.forEach((id, i) => {
        field.posRadius.set([xs[i], 0, 0, 0.001], i * 4);
        field.misc.set([0, 0, 0, 0], i * 4);
        field.ids[i] = id;
      });
      return ids.length;
    };
    const dt = 1 / 60;
    // givre absent : rien ne change
    expect(hold.apply(field, put([1, 2], [-0.05, 0.05]), field.ids, dt)).toBe(2);
    // le front passe à gauche : la goutte 1 gèle (copie à la fin), la 2 reste liquide
    hold.frost = 0.5;
    let n = hold.apply(field, put([1, 2], [-0.04, 0.05]), field.ids, dt);
    expect(n).toBe(2);
    expect(hold.frozenCount).toBe(1);
    expect(field.ids[0]).toBe(2);
    expect(field.ids[1]).toBe(1);
    expect(field.posRadius[4]).toBeCloseTo(-0.04, 6); // première image du givre : figée là où elle était
    expect(field.misc[5]).toBeLessThan(-0.99); // déjà prise (scène chargée gelée, sans animation)
    // la piste du solveur continue sous la glace, la copie ne bouge pas ; une goutte née à gauche est cachée
    n = hold.apply(field, put([1, 2, 3], [-0.03, 0.05, -0.02]), field.ids, dt);
    expect(n).toBe(2);
    expect(Array.from(field.ids.subarray(0, 2))).toEqual([2, 1]);
    expect(field.posRadius[4]).toBeCloseTo(-0.04, 6);
    // une goutte connue gèle ensuite progressivement en FREEZE_SECONDS
    hold.frost = 0.8;
    n = hold.apply(field, put([1, 2, 3], [-0.03, 0.05, -0.02]), field.ids, dt);
    expect(hold.frozenCount).toBe(2);
    const m2 = Array.from(field.ids.subarray(0, n)).indexOf(2);
    expect(-field.misc[m2 * 4 + 1]).toBeLessThan(dt / FREEZE_SECONDS + 1e-6);
    // tout gelé : une goutte en vol est cachée (le live ne fait plus de pas, elle resterait en l'air)
    hold.frost = 1;
    put([1, 2, 3, 4], [-0.03, 0.05, -0.02, 0]);
    field.misc[3 * 4 + 1] = 1; // en vol
    n = hold.apply(field, 4, field.ids, dt);
    expect(Array.from(field.ids.subarray(0, n)).sort()).toEqual([1, 2]);
    // dégel sous le seuil (avec hystérésis) : les gouttes du solveur réapparaissent
    hold.frost = 0.2;
    n = hold.apply(field, put([1, 2, 3], [-0.03, 0.05, -0.02]), field.ids, dt);
    expect(hold.frozenCount).toBe(0);
    expect(n).toBe(3);
  });
});

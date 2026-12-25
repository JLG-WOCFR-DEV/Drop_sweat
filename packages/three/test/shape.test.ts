import { describe, it, expect } from 'vitest';
import { dropShapePoint, dropShapeConsts, WATER_CAPILLARY_LENGTH, type DropShapeInstance, type DropShapeParams } from '../src/dropShape.ts';

const P: DropShapeParams = { contactAngle: (60 * Math.PI) / 180, capillaryLength: WATER_CAPILLARY_LENGTH, sag: 1 };
const inst = (a: number, g: [number, number, number], o: Partial<DropShapeInstance> = {}): DropShapeInstance =>
  ({ a, seed: 0.5, stretch: 1, pend: 0, asym: 0, falling: false, gT: g[0], gB: g[1], gN: g[2], ...o });
const FLOOR: [number, number, number] = [0, 0, -1];
const WALL: [number, number, number] = [1, 0, 0];

/** apex et point le plus haut du profil */
function sample(i: DropShapeInstance, p = P) {
  const pos = [0, 0, 0], n = [0, 0, 0];
  let top = 0, xTop = 0;
  for (let r = 0; r <= 40; r++) for (let c = 0; c < 32; c++) {
    const az = (c / 32) * Math.PI * 2;
    dropShapePoint(Math.cos(az), Math.sin(az), r / 40, i, p, pos, n);
    if (pos[2] > top) { top = pos[2]; xTop = pos[0]; }
  }
  return { top, xTop };
}

describe('forme selon la taille (PLAN §13.1)', () => {
  it('petite goutte : calotte sphérique exacte', () => {
    const a = 0.2e-3, i = inst(a, FLOOR);
    const k = dropShapeConsts(i, P);
    const pos = [0, 0, 0], n = [0, 0, 0];
    for (const s of [0, 0.3, 0.7, 1]) {
      dropShapePoint(1, 0, s, i, P, pos, n);
      const phi = s * k.theta;
      expect(pos[0]).toBeCloseTo(k.R * Math.sin(phi), 7);
      expect(pos[2]).toBeCloseTo(k.R * (Math.cos(phi) - Math.cos(k.theta)), 6);
      // normale de sphère
      expect(n[0]).toBeCloseTo(Math.sin(phi), 3);
      expect(n[2]).toBeCloseTo(Math.cos(phi), 3);
    }
    expect(k.loss).toBeLessThan(1e-4);
  });

  it('grosse goutte : hauteur bornée par la flaque, bord intact', () => {
    const lc = WATER_CAPILLARY_LENGTH, hp = 2 * lc * Math.sin(P.contactAngle / 2);
    let prevRatio = 1;
    for (const a of [1e-3, 2e-3, 4e-3, 8e-3]) {
      const i = inst(a, FLOOR), k = dropShapeConsts(i, P);
      expect(k.h1).toBeLessThan(hp);
      expect(k.h1).toBeLessThanOrEqual(k.h0);
      const ratio = k.h1 / k.h0;
      expect(ratio).toBeLessThan(prevRatio); // plus elle est grosse, plus elle est écrasée
      prevRatio = ratio;
      // contact au rayon a, angle de contact conservé au bord
      const pos = [0, 0, 0], n = [0, 0, 0];
      dropShapePoint(1, 0, 1, i, P, pos, n);
      expect(pos[0]).toBeCloseTo(a, 9);
      expect(pos[2]).toBeCloseTo(0, 9);
      expect(Math.atan2(n[0], n[2])).toBeCloseTo(k.theta, 2);
    }
    expect(dropShapeConsts(inst(8e-3, FLOOR), P).h1 / hp).toBeGreaterThan(0.75);
  });

  it('pas d\'aplatissement sur une paroi ni sous un plafond', () => {
    expect(dropShapeConsts(inst(3e-3, WALL), P).loss).toBe(0);
    expect(dropShapeConsts(inst(3e-3, [0, 0, 1]), P).loss).toBe(0);
  });

  it('affaissement sur paroi : apex vers le bas de la pente, croissant avec la taille, borné', () => {
    let prev = 0;
    for (const a of [0.3e-3, 1e-3, 2e-3, 4e-3]) {
      const { xTop } = sample(inst(a, WALL));
      expect(xTop).toBeGreaterThanOrEqual(0);
      expect(xTop / a).toBeGreaterThanOrEqual(prev - 1e-9);
      expect(xTop).toBeLessThanOrEqual(0.36 * a);
      prev = xTop / a;
    }
    expect(sample(inst(0.3e-3, WALL)).xTop / 0.3e-3).toBeLessThan(0.03);
    expect(prev).toBeGreaterThan(0.25);
  });

  it('goutte pendante : allongée vers la gravité, inchangée sous un plafond (lot 6.4d.1)', () => {
    const a = 1e-3, pos = [0, 0, 0], n = [0, 0, 0];
    const apex = (g: [number, number, number], pend: number) => { dropShapePoint(1, 0, 0, inst(a, g, { pend }), P, pos, n); return [...pos]; };
    const h = apex([0, 0, 1], 0)[2];
    expect(apex([0, 0, 1], 1)).toEqual([0, 0, h * 2.2]); // plafond : le long de la normale, comme avant
    const flat = apex([1, 0, 0], 0), edge = apex([1, 0, 0], 1);
    expect(edge[2]).toBeCloseTo(flat[2], 9); // tranche verticale : pas plus loin du support
    expect(edge[0] - flat[0]).toBeCloseTo(1.2 * h, 9); // mais plus bas
    expect(apex([0.8, 0, -0.6], 1)[2]).toBeGreaterThan(0); // face du dessus : jamais dans le support
  });

  it('traîne de glisse : effacée en travers d\'un surplomb en pente, gardée ailleurs (lot 6.4d.1)', () => {
    const glide = (g: [number, number, number]) => dropShapeConsts(inst(1.5e-3, g, { stretch: 2.5 }), P).glide;
    for (const g of [FLOOR, WALL, [0, 0, 1], [0.7, 0, 0.7], [0, 0.7, -0.7]] as [number, number, number][]) expect(glide(g)).toBeCloseTo(1, 9);
    expect(glide([0, 0.7, 0.7])).toBeCloseTo(0, 9);
    expect(glide([-0.5, 0.5, 0.7])).toBeCloseTo(0, 9);
  });

  it('normales cohérentes avec la surface (différences finies)', () => {
    const cases: DropShapeInstance[] = [
      inst(0.5e-3, FLOOR), inst(4e-3, FLOOR), inst(2e-3, WALL), inst(2e-3, [0.6, 0.3, 0.74]),
      inst(2e-3, [0, 0, -1], { stretch: 1.25 }), inst(1e-3, [0, 0, 1], { pend: 1 }), inst(1e-3, WALL, { pend: 1 }),
      inst(1e-3, [0.6, 0.3, 0.74], { pend: 0.6 }),
      { ...inst(2e-3, [0, 0, -1]), falling: true, stretch: 1.5 },
    ];
    const p0 = [0, 0, 0], pa = [0, 0, 0], pb = [0, 0, 0], n = [0, 0, 0], tmp = [0, 0, 0];
    for (const theta of [60, 120]) for (const i of cases) {
      const pp = { ...P, contactAngle: (theta * Math.PI) / 180 };
      let worst = 1;
      for (let r = 1; r < 20; r++) for (let c = 0; c < 16; c++) {
        const s = r / 20, az = ((c + 0.5) / 16) * Math.PI * 2, e = 1e-4;
        dropShapePoint(Math.cos(az), Math.sin(az), s, i, pp, p0, n);
        dropShapePoint(Math.cos(az + e), Math.sin(az + e), s, i, pp, pa, tmp);
        dropShapePoint(Math.cos(az), Math.sin(az), s + e, i, pp, pb, tmp);
        const u = [pa[0] - p0[0], pa[1] - p0[1], pa[2] - p0[2]], v = [pb[0] - p0[0], pb[1] - p0[1], pb[2] - p0[2]];
        const cx = u[1] * v[2] - u[2] * v[1], cy = u[2] * v[0] - u[0] * v[2], cz = u[0] * v[1] - u[1] * v[0];
        const l = Math.hypot(cx, cy, cz);
        if (l < 1e-18) continue;
        worst = Math.min(worst, Math.abs((cx * n[0] + cy * n[1] + cz * n[2]) / l));
      }
      // pendante : le resserrement du col n'est pas compté dans la normale
      expect(worst).toBeGreaterThan(i.pend > 0 ? 0.93 : 0.97);
    }
  });
});

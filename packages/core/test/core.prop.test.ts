import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { dAtan, dAtan2, dCbrt, dCos, dExp, dSin } from '../src/detmath.ts';
import { Rng, hash32 } from '../src/rng.ts';
import { WetGrid } from '../src/sim/wetgrid.ts';

describe('propriétés @drop-sweat/core (fast-check)', () => {
  it('detmath : précision, symétries et identité sin²+cos² = 1', async () => {
    await fc.assert(
      fc.property(fc.double({ min: -1e4, max: 1e4, noNaN: true }), (x) => {
        const s = dSin(x);
        const c = dCos(x);
        expect(Number.isFinite(s)).toBe(true);
        expect(Number.isFinite(c)).toBe(true);
        expect(Math.abs(s * s + c * c - 1)).toBeLessThan(1e-11);
        expect(Math.abs(s - Math.sin(x))).toBeLessThan(1e-11);
        expect(Math.abs(c - Math.cos(x))).toBeLessThan(1e-11);
        expect(Math.abs(dSin(-x) + s)).toBeLessThan(1e-12);
        expect(Math.abs(dCos(-x) - c)).toBeLessThan(1e-12);
      }),
      { numRuns: 500 },
    );

    await fc.assert(
      fc.property(fc.double({ min: -500, max: 500, noNaN: true }), (x) => {
        const e = dExp(x);
        const ref = Math.exp(x);
        const rel = ref === 0 ? Math.abs(e) : Math.abs(e - ref) / ref;
        expect(rel).toBeLessThan(1e-12);
      }),
      { numRuns: 400 },
    );

    await fc.assert(
      fc.property(fc.double({ min: -1e9, max: 1e9, noNaN: true }), (x) => {
        const c = dCbrt(x);
        expect(Object.is(dCbrt(-x), -c)).toBe(true);
        const ref = Math.cbrt(x);
        const tol = Math.max(1e-12, Math.abs(ref) * 1e-12);
        expect(Math.abs(c - ref)).toBeLessThan(tol);
      }),
      { numRuns: 400 },
    );

    await fc.assert(
      fc.property(
        fc.double({ min: -1e4, max: 1e4, noNaN: true }),
        fc.double({ min: -1e4, max: 1e4, noNaN: true }),
        (y, x) => {
          expect(Math.abs(dAtan(x) - Math.atan(x))).toBeLessThan(1e-12);
          if (x !== 0 || y !== 0) {
            const diff = Math.abs(dAtan2(y, x) - Math.atan2(y, x));
            expect(Math.min(diff, Math.abs(diff - 2 * Math.PI))).toBeLessThan(1e-12);
          }
        },
      ),
      { numRuns: 400 },
    );
  });

  it('Rng : état toujours non nul, bornes de float/range/int, déterminisme', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: -0x80000000, max: 0x7fffffff }),
        fc.integer({ min: -1000, max: 1000 }),
        fc.integer({ min: 1, max: 1000 }),
        (seed, stream, n) => {
          const r1 = new Rng(seed, stream);
          const r2 = new Rng(seed, stream);
          const st = r1.state();
          expect(st[0] | st[1] | st[2] | st[3]).not.toBe(0);
          for (let i = 0; i < 8; i++) {
            const u = r1.nextU32();
            expect(u).toBe(r2.nextU32());
            expect(u).toBeGreaterThanOrEqual(0);
            expect(u).toBeLessThanOrEqual(0xffffffff);
          }
          const f = r1.float();
          expect(f).toBeGreaterThanOrEqual(0);
          expect(f).toBeLessThan(1);
          const k = r1.int(n);
          expect(k).toBeGreaterThanOrEqual(0);
          expect(k).toBeLessThan(n);
          expect(hash32(seed, stream, n, 0)).toBe(hash32(seed, stream, n, 0));
        },
      ),
      { numRuns: 400 },
    );
  });

  it('WetGrid : bornes [0, 1], dépôt immédiat à 1, décroissance monotone dans le temps', async () => {
    await fc.assert(
      fc.property(
        fc.double({ min: -5, max: 5, noNaN: true }),
        fc.double({ min: -5, max: 5, noNaN: true }),
        fc.double({ min: -5, max: 5, noNaN: true }),
        fc.integer({ min: 0, max: 10000 }),
        fc.integer({ min: 0, max: 5000 }),
        (x, y, z, tick, dtTicks) => {
          const g = new WetGrid(0.05, 1 / 120, 4.0, false, 16);
          g.deposit(x, y, z, 0.02, tick);
          const w0 = g.sample(x, y, z, tick);
          const w1 = g.sample(x, y, z, tick + dtTicks);
          expect(w0).toBe(1);
          expect(w1).toBeGreaterThanOrEqual(0);
          expect(w1).toBeLessThanOrEqual(w0);
        },
      ),
      { numRuns: 300 },
    );
  });
});

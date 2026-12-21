import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  ARC_LANDED,
  DSWEAT_MAGIC,
  DSWEAT_VERSION,
  DsweatError,
  NO_TRI,
  createArcTable,
  createKeyTable,
  createTrackTable,
  decodeDsweat,
  dequantBary,
  dequantRadius,
  dequantStretch,
  dequantUnit8,
  encodeDsweat,
  quantBary,
  quantRadius,
  quantStretch,
  quantUnit8,
  type DsweatFile,
} from '../src/dsweat.ts';

describe('propriétés du format .dsweat (fast-check)', () => {
  it('quantification : bornes entières, monotonie et idempotence sur toute la plage', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 65535 }), (u16) => {
        expect(quantRadius(dequantRadius(u16))).toBe(u16);
        expect(quantBary(dequantBary(u16))).toBe(u16);
      }),
      { numRuns: 500 },
    );

    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 255 }), (u8) => {
        expect(quantUnit8(dequantUnit8(u8))).toBe(u8);
        expect(quantStretch(dequantStretch(u8))).toBe(u8);
      }),
      { numRuns: 256 },
    );

    await fc.assert(
      fc.property(
        fc.double({ min: -1e6, max: 1e6, noNaN: true }),
        fc.double({ min: -1e6, max: 1e6, noNaN: true }),
        (a, b) => {
          const [lo, hi] = a <= b ? [a, b] : [b, a];
          for (const [fn, max] of [
            [quantRadius, 65535],
            [quantBary, 65535],
            [quantUnit8, 255],
            [quantStretch, 255],
          ] as const) {
            const qLo = fn(lo);
            const qHi = fn(hi);
            expect(Number.isInteger(qLo)).toBe(true);
            expect(qLo).toBeGreaterThanOrEqual(0);
            expect(qLo).toBeLessThanOrEqual(max);
            expect(qLo).toBeLessThanOrEqual(qHi);
          }
        },
      ),
      { numRuns: 400 },
    );
  });

  it('fuzzing binaire : decodeDsweat ne lève jamais autre chose que DsweatError sur octets arbitraires', async () => {
    await fc.assert(
      fc.property(fc.uint8Array({ minLength: 0, maxLength: 512 }), (bytes) => {
        try {
          decodeDsweat(bytes);
        } catch (err) {
          expect(err).toBeInstanceOf(DsweatError);
        }
      }),
      { numRuns: 1000 },
    );
  });

  it('fuzzing ciblé : en-tête DSWT valide + corps aléatoire ne lève que DsweatError', async () => {
    const header = new Uint8Array([
      DSWEAT_MAGIC.charCodeAt(0),
      DSWEAT_MAGIC.charCodeAt(1),
      DSWEAT_MAGIC.charCodeAt(2),
      DSWEAT_MAGIC.charCodeAt(3),
      DSWEAT_VERSION, 0, 0, 0,
    ]);
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 20 }),
        fc.uint8Array({ minLength: 0, maxLength: 256 }),
        (nBlocks, body) => {
          const buf = new Uint8Array(12 + body.length);
          buf.set(header, 0);
          new DataView(buf.buffer).setUint32(8, nBlocks, true);
          buf.set(body, 12);
          try {
            decodeDsweat(buf);
          } catch (err) {
            expect(err).toBeInstanceOf(DsweatError);
          }
        },
      ),
      { numRuns: 1000 },
    );
  });

  it('aller-retour bit-exact encode(decode(encode(f))) === encode(f)', async () => {
    const validFileArb = fc.record({
      nVerts: fc.integer({ min: 3, max: 12 }),
      nTris: fc.integer({ min: 1, max: 8 }),
      nTracks: fc.integer({ min: 0, max: 6 }),
      nArcs: fc.integer({ min: 0, max: 6 }),
      hasUV: fc.boolean(),
      hasWet: fc.boolean(),
      hasMask: fc.boolean(),
      seed: fc.integer({ min: 1, max: 10000 }),
    }).map(({ nVerts, nTris, nTracks, nArcs, hasUV, hasWet, hasMask, seed }): DsweatFile => {
      const positions = new Float32Array(nVerts * 3);
      for (let i = 0; i < positions.length; i++) positions[i] = ((i * 37 + seed) % 100) * 0.01;
      const indices = new Uint32Array(nTris * 3);
      for (let i = 0; i < indices.length; i++) indices[i] = (i + seed) % nVerts;
      const cornerUV = hasUV ? new Float32Array(nTris * 6).map((_, i) => (i % 10) * 0.1) : null;

      const tracks = createTrackTable(nTracks);
      const totalKeys = nTracks * 2;
      const keys = createKeyTable(totalKeys);
      for (let i = 0; i < nTracks; i++) {
        const t0 = i * 10;
        const dur = 5 + (i % 20);
        tracks.t0[i] = t0;
        tracks.t1[i] = t0 + dur;
        tracks.keyStart[i] = i * 2;
        tracks.keyCount[i] = 2;
        tracks.id[i] = i + 1;
        tracks.flags[i] = i & 15;
        tracks.rank0[i] = (i * 31) & 255;
        tracks.reserved[i] = 0;

        keys.tick[i * 2] = 0;
        keys.tick[i * 2 + 1] = dur - 1;
        for (let k = 0; k < 2; k++) {
          const ki = i * 2 + k;
          keys.radius[ki] = 1000 + ki * 10;
          keys.tri[ki] = ki % nTris;
          keys.u[ki] = 10000;
          keys.v[ki] = 10000;
          keys.stretch[ki] = 16;
          keys.state[ki] = k;
          keys.rank[ki] = 128;
          keys.pend[ki] = 0;
        }
      }

      const arcs = createArcTable(nArcs);
      for (let i = 0; i < nArcs; i++) {
        const landed = (i & 1) === 1;
        arcs.t0[i] = i * 3;
        arcs.duration[i] = 1 + (i % 10);
        arcs.tri[i] = i % nTris;
        arcs.u[i] = 0.25;
        arcs.v[i] = 0.25;
        arcs.radius[i] = 800;
        arcs.rank[i] = 64;
        arcs.flags[i] = landed ? ARC_LANDED : 0;
        arcs.id[i] = i + 100;
        arcs.landTri[i] = landed ? (i + 1) % nTris : NO_TRI;
      }

      const wetMap = hasWet ? { width: 4, height: 4, data: new Uint8Array(4 * 4 * 4).fill(42) } : null;
      const mask = hasMask ? { width: 4, height: 4, data: new Uint8Array(4 * 4).fill(200) } : null;

      return {
        version: DSWEAT_VERSION,
        metaJson: JSON.stringify({ format: 1, seed }),
        positions,
        indices,
        cornerUV,
        tracks,
        keys,
        arcs,
        wetMap,
        mask,
        extra: [],
      };
    });

    await fc.assert(
      fc.property(validFileArb, (file) => {
        const encoded1 = encodeDsweat(file);
        const decoded = decodeDsweat(encoded1);
        const encoded2 = encodeDsweat(decoded);
        expect(encoded2).toEqual(encoded1);
      }),
      { numRuns: 200 },
    );
  });
});

import { describe, it, expect } from 'vitest';
import { createArcTable, createInstanceBuffers, createKeyTable, createTrackTable, ProxySampler, TrackEvaluator, type DsweatFile } from '@drop-sweat/format';
import { PinchRelease } from '../src/pinch.ts';

/** Une goutte de 2 mm sous un plafond incliné, qui lâche un arc au tick 242 de sa piste, donc au tick 2 de la boucle (240). */
function hanging(from = 0.3): DsweatFile {
  const tracks = createTrackTable(1), keys = createKeyTable(4), arcs = createArcTable(1), q = (v: number) => Math.round(v * 65535);
  tracks.t0[0] = 100; tracks.t1[0] = 400; tracks.keyCount[0] = 4; tracks.id[0] = 7;
  keys.tick.set([0, 141, 142, 299]); keys.radius.set([2000, 2000, 1170, 1200]); keys.pend.set([230, 230, 80, 82]);
  keys.u.set([q(from), q(0.3), q(0.3), q(0.3)]); keys.v.fill(q(0.3));
  arcs.t0[0] = 2; arcs.duration[0] = 100; arcs.u[0] = arcs.v[0] = q(0.3) / 65535; arcs.radius[0] = 1900; arcs.id[0] = 8;
  arcs.offset.set([0, -1.2e-3, 0]); arcs.v0.set([0.02, -0.08, 0]); arcs.g.set([0, -9.81, 0]);
  return {
    version: 1, metaJson: JSON.stringify({ format: 1, tickRate: 120, loopDuration: 2, loopTicks: 240, keyRate: 30 }),
    positions: new Float32Array([0, 0, 0, 0.1, 0, 0, 0, 0.03, 0.1]), indices: new Uint32Array([0, 1, 2]), cornerUV: null,
    tracks, keys, arcs, wetMap: null, mask: null, extra: [],
  };
}

function player(file: DsweatFile, seconds: number) {
  const ev = new TrackEvaluator(file), rest = ProxySampler.fromFile(file), out = createInstanceBuffers(8);
  const pinch = new PinchRelease(ev, { contactAngle: (70 * Math.PI) / 180, capillaryLength: 2.7e-3, sag: 1 });
  pinch.seconds = seconds;
  /** `t` : ticks depuis le départ de l'arc */
  return (t: number) => { const n = ev.evaluate((((242 + t) % 240) + 240) % 240 / 120, 1, rest, out); return { n: pinch.apply(out, n, 1, rest), out }; };
}

describe('col d\'une goutte qui se détache (lot 6.4d.3)', () => {
  // mêmes nombres dans DropSweatPinchTests.cpp : ticks, rayon et pendance de la goutte posée, puis boule (x, y, z, rayon, étirement), mm
  const TABLE = [
    [-8, 1.92938, 0.85338, 30.00076, 6.98795, 30.16352, 0.71268, 1],
    [-3, 1.585, 0.77272, 30.00076, 7.20082, 30.16352, 1.63122, 1],
    [0, 1.35738, 0.94344, 30.00076, 7.26311, 30.16352, 1.9, 1],
    [3, 1.20117, 0.79782, 30.1874, 6.14968, 30.14527, 1.80266, 1.1709],
    [8, 1.17153, 2.59264, 31.07072, -10.74185, 30.06863, 1.8206, 1.2535],
    [13, 1.17248, 0.49134, 32.14695, -57.28129, 30.00508, 1.9, 1.4695],
  ];

  it('étirement, col, rupture : poses de référence, partagées avec Unreal', () => {
    const at = player(hanging(), 0.04);
    expect(at(-12).n).toBe(1);
    for (const [t, ...want] of TABLE) {
      const { n, out: { posRadius: P, dirPend: D, normalStretch: N, kind, source } } = at(t);
      expect(n).toBe(2);
      expect([kind[0], kind[1], source![1]]).toEqual([0, 1, 4]); // la boule garde son identité à travers le raccord de boucle
      const got = [P[3] * 1e3, D[3], P[4] * 1e3, P[5] * 1e3, P[6] * 1e3, P[7] * 1e3, N[7]];
      got.forEach((v, i) => expect(v).toBeCloseTo(want[i], 3));
    }
  });

  it('sans saut jusqu\'au départ, sans effet à 0, et rien pour une goutte qui arrive en courant', () => {
    const at = player(hanging(), 0.04);
    let low = NaN;
    for (let t = -10.5; t <= 1.5; t += 2) { // 60 images par seconde
      const { out: { posRadius: P, normalStretch: N } } = at(t), y = P[5] - P[7] * N[7];
      if (low === low) expect(Math.abs(y - low)).toBeLessThan(0.5e-3); // sous un rayon (1,9 mm)
      low = y;
    }
    const off = player(hanging(), 0), run = player(hanging(0.6), 0.04);
    for (const t of [-8, -3]) { expect(off(t).n).toBe(1); expect(run(t).n).toBe(1); }
    expect(off(3).out.posRadius[5]).toBeCloseTo(run(3).out.posRadius[5], 9);
  });
});

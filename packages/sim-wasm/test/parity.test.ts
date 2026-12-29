import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildProxy, DropSim, PRESETS, type DropParams, type SimListener } from '@drop-sweat/core';
import { bakeLoop, SkinPose } from '../../bake/src/index.ts';
import { uvSphere, grid } from '../../core/test/meshes.ts';
import { GOLDEN_CASES, GOLDEN_TICKS } from '../../../tools/golden/cases.ts';
import { goldenBake, goldenMaskedBake, goldenMask, sphereOverFloor, GOLDEN_PARAMS } from '../../../tools/golden/dsweat.ts';
import { createPlantGeometry } from '../../../apps/studio/src/plant.ts';
import { initSimWasm, WasmDropSim } from '../src/index.ts';

// Portage Rust du solveur (étape 4.6) : le module WebAssembly doit reproduire DropSim au bit près.
const wasmSim = (px: ReturnType<typeof buildProxy>, p: Partial<DropParams>) => new WasmDropSim(px, p);

beforeAll(async () => { await initSimWasm(); });

describe('sim-wasm : parité avec DropSim', () => {
  it('hachages de référence (tools/golden/hashes.json)', () => {
    const ref = JSON.parse(readFileSync(new URL('../../../tools/golden/hashes.json', import.meta.url), 'utf8'));
    expect(ref.ticks).toBe(GOLDEN_TICKS);
    // mêmes cas que tools/golden/cases.ts, solveur remplacé
    const cases: [string, () => ReturnType<typeof buildProxy>, Partial<DropParams>][] = [
      ['sphere-sweat', () => buildProxy(uvSphere(0.08, 48, 32)), { ...PRESETS.sweat, seed: 7 }],
      ['sphere-condensation', () => buildProxy(uvSphere(0.08, 48, 32)), { ...PRESETS.condensation, seed: 7, growthRate: 8e-10 }],
      ['sphere-viscous', () => buildProxy(uvSphere(0.08, 48, 32)), { ...PRESETS.viscous, seed: 7 }],
      ['wall-lightRain', () => buildProxy(grid(0.2, 40)), { ...PRESETS.lightRain, seed: 7, gravity: [0, -9.81, 0], rainDir: [0, -1, -0.5] }],
      ['wall-storm', () => buildProxy(grid(0.2, 40)), { ...PRESETS.storm, seed: 7, gravity: [0, -9.81, 0], rainDir: [0.2, -1, -0.5] }],
    ];
    expect(cases.map((c) => c[0])).toEqual(GOLDEN_CASES.map((c) => c.name));
    for (const [name, mesh, params] of cases) {
      const sim = new WasmDropSim(mesh(), params);
      for (let k = 0; k < GOLDEN_TICKS; k++) sim.step();
      expect(sim.stateHash().toString(16).padStart(8, '0'), name).toBe(ref.hashes[name]);
      sim.dispose();
    }
  });

  it('pas à pas : état complet, hachage de boucle, gravité changée en cours de route', () => {
    const px = buildProxy(sphereOverFloor());
    const params = { ...GOLDEN_PARAMS, mode: 'both' as const, rainRate: 30 };
    const a = new DropSim(px, params), b = new WasmDropSim(px, params);
    expect(b.cap).toBe(a.cap); expect(b.arcCap).toBe(a.arcCap); expect(b.siteCount).toBe(a.siteCount);
    for (let k = 0; k < 1500; k++) {
      if (k === 700) { a.setGravity(3, -9, 1); b.setGravity(3, -9, 1); }
      if (k % 600 === 0) { a.resetForcing(); b.resetForcing(); }
      a.step(); b.step();
      if (k % 50 !== 49) continue;
      expect(b.tick).toBe(a.tick);
      expect(b.used).toBe(a.used); expect(b.alive).toBe(a.alive); expect(b.arcUsed).toBe(a.arcUsed); expect(b.arcCount).toBe(a.arcCount);
      expect(b.stateHash()).toBe(a.stateHash());
      expect(b.loopHash()).toBe(a.loopHash());
      const n = a.used;
      expect(b.rad.subarray(0, n)).toEqual(a.rad.subarray(0, n));
      expect(b.pend.subarray(0, n)).toEqual(a.pend.subarray(0, n));
      expect(b.parent.subarray(0, n)).toEqual(a.parent.subarray(0, n));
      expect(b.edgeOut.subarray(0, n * 3)).toEqual(a.edgeOut.subarray(0, n * 3));
    }
    expect(a.stats.detached).toBeGreaterThan(0); // le cas exerce les arcs
    expect(b.stats).toEqual(a.stats);
    expect(b.ledger).toEqual(a.ledger);
    expect(b.wetSize).toBe(a.wet.size);
    const P = [0, 0, 0], Q = [0, 0, 0];
    for (let i = 0; i < a.used; i++) { a.position(i, P); b.position(i, Q); expect(Q).toEqual(P); expect(b.radiusOf(b.vol[i])).toBe(a.radiusOf(a.vol[i])); }
    b.dispose();
  });

  it('écouteur : même suite d\'événements, état lu pendant l\'événement identique', () => {
    const px = buildProxy(sphereOverFloor());
    const params = { ...GOLDEN_PARAMS, mode: 'both' as const, rainRate: 30 };
    const record = (sim: DropSim | WasmDropSim) => {
      const ev: number[][] = [];
      const P = [0, 0, 0];
      const l: SimListener = {
        onBirth: (i, from) => ev.push([1, i, from, sim.tick, sim.id[i], sim.vol[i]]),
        onDeath: (i, cause, into) => { sim.position(i, P); ev.push([2, i, cause, into, sim.vol[i], ...P]); },
        onMerge: (s, k) => ev.push([3, s, k, sim.vol[s], sim.vel[s * 3]]),
        onArcStart: (a, from) => ev.push([4, a, from, sim.arcP0[a * 3 + 1], sim.arcVol[a]]),
        onArcEnd: (a, landed) => ev.push([5, a, landed]),
        onDeposit: (x, y, z, r, tick, drop) => ev.push([6, x, y, z, r, tick, drop]),
      };
      sim.listener = l;
      for (let k = 0; k < 1200; k++) sim.step();
      sim.listener = null;
      return ev;
    };
    const ea = record(new DropSim(px, params));
    const b = new WasmDropSim(px, params);
    const eb = record(b);
    b.dispose();
    for (const kind of [1, 2, 3, 4, 5, 6]) expect(ea.some((e) => e[0] === kind), `événement ${kind}`).toBe(true);
    expect(eb.length).toBe(ea.length);
    expect(eb).toEqual(ea);
  });

  it('bake : fichiers .dsweat identiques à l\'octet (référence, masque, support animé)', () => {
    const ref = goldenBake();
    expect(Buffer.from(ref.bytes).equals(readFileSync(new URL('../../../tools/golden/sphere-sweat.dsweat', import.meta.url)))).toBe(true);
    const m = sphereOverFloor();
    const w = bakeLoop(buildProxy(m), GOLDEN_PARAMS, { wetRes: 64, createSim: wasmSim });
    expect(Buffer.from(w.bytes).equals(Buffer.from(ref.bytes))).toBe(true);
    expect(w.report.hashes).toEqual(ref.report.hashes);

    const masked = goldenMaskedBake();
    const wm = bakeLoop(buildProxy({ ...m, mask: goldenMask(m) }), GOLDEN_PARAMS, { wetRes: 64, createSim: wasmSim });
    expect(Buffer.from(wm.bytes).equals(Buffer.from(masked.bytes))).toBe(true);

    // support animé : balancement de ±35° dans le plan d'un mur (comme packages/bake/test/pose.test.ts)
    const g = grid(0.2, 40, true);
    const nS = g.positions.length / 3, S = 31;
    const mats = new Float32Array(S * 16);
    for (let k = 0; k < S; k++) {
      const a = 0.6 * Math.sin((2 * Math.PI * k) / (S - 1)), c = Math.cos(a), s = Math.sin(a);
      mats.set([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], k * 16);
    }
    const data = { name: 'balancement', duration: 1, sampleRate: S - 1, boneCount: 1, matrices: mats, joints: new Uint8Array(nS * 4), weights: new Float32Array(nS * 4).fill(0.25) };
    const sweat: Partial<DropParams> = { ...PRESETS.sweat, seed: 5, gravity: [0, -9.81, 0], loopDuration: 2, dryTime: 1, growthRate: 4e-9, siteDelayMax: 1 };
    const pxg = buildProxy(g);
    const ts = bakeLoop(pxg, sweat, { wetRes: 64, pose: new SkinPose(data, pxg) });
    const wa = bakeLoop(pxg, sweat, { wetRes: 64, pose: new SkinPose(data, pxg), createSim: wasmSim });
    expect(ts.report.pose?.cycles).toBe(2);
    expect(Buffer.from(wa.bytes).equals(Buffer.from(ts.bytes))).toBe(true);
  });

  it('plante (leafRain) : parité TS/WASM exacte et bilan de volume fermé (6.2d)', () => {
    const g = createPlantGeometry().toNonIndexed();
    const P = g.getAttribute('position').array as Float32Array;
    const nIn = P.length / 3;
    const I = new Uint32Array(nIn);
    for (let i = 0; i < nIn; i++) I[i] = i;
    const px = buildProxy({ positions: P, indices: I });
    const params: Partial<DropParams> = { ...PRESETS.leafRain, seed: 1, gravity: [0, -9.81, 0] };
    const a = new DropSim(px, params);
    const b = new WasmDropSim(px, params);
    for (let k = 0; k < 360; k++) {
      a.step(); b.step();
      if (k % 60 === 59) {
        expect(b.stateHash()).toBe(a.stateHash());
      }
    }
    expect(a.stats.emitted).toBeGreaterThan(0);
    expect(b.stats).toEqual(a.stats);
    expect(b.ledger).toEqual(a.ledger);
    const L = a.ledger;
    const rhs = a.liveVolume() + L.deposited + L.evaporated + L.exited + L.culled + L.impactRemainder;
    expect(Math.abs(L.emitted - rhs) / L.emitted).toBeLessThan(1e-9);
    b.dispose();
  });

  it('plans alignés et pluie verticale (lot 7.1a) : parité TS/WASM exacte', () => {
    // corniche en deux plateaux alignés aux axes (y = 0,10 et y = 0) sous pluie verticale (dx = 0, dz = 0)
    const pos = new Float32Array([
      0, 0.1, 0,   0.2, 0.1, 0,   0.2, 0.1, 0.1,   0, 0.1, 0.1,
      0, 0.0, 0,   0.2, 0.0, 0,   0.2, 0.0, 0.2,   0, 0.0, 0.2,
    ]);
    const idx = new Uint32Array([0, 2, 1, 0, 3, 2, 4, 6, 5, 4, 7, 6]);
    const px = buildProxy({ positions: pos, indices: idx });
    const params: Partial<DropParams> = { ...PRESETS.storm, gravity: [0, -9.81, 0], rainDir: [0, -1, 0], seed: 11 };
    const a = new DropSim(px, params);
    const b = new WasmDropSim(px, params);
    for (let k = 0; k < 240; k++) { a.step(); b.step(); }
    expect(a.stats.emitted).toBeGreaterThan(0);
    expect(b.stateHash(true)).toBe(a.stateHash(true));
    expect(b.stats).toEqual(a.stats);
    expect(b.ledger).toEqual(a.ledger);
    b.dispose();
  });

  it('arête vive, masque étroit, détachement partiel et fusion (lot 7.1b) : parité TS/WASM exacte', () => {
    // feuille mince en pointe V (pli 180°, face dessous vers -y) avec masque partiel et mergeFactor > 1
    const pos = new Float32Array([
      -0.025, 0.03, 0.0,   0.025, 0.03, 0.0,   0.0, -0.02, 0.02,
      -0.025, 0.03, 0.0,   0.025, 0.03, 0.0,   0.0, -0.02, 0.02,
    ]);
    const idx = new Uint32Array([0, 2, 1, 3, 4, 5]);
    const mask = new Float32Array([1, 1, 1, 0.2, 0.2, 0.2]);
    const px = buildProxy({ positions: pos, indices: idx, mask });
    const params: Partial<DropParams> = {
      ...PRESETS.leafRain,
      mode: 'both',
      seed: 13,
      gravity: [0, -9.81, 0],
      mergeFactor: 1.6,
      detachFraction: 0.7,
      growthRate: 6e-9,
      siteDelayMax: 0.2,
    };
    const a = new DropSim(px, params);
    const b = new WasmDropSim(px, params);
    expect(b.siteCount).toBe(a.siteCount);
    for (let k = 0; k < 360; k++) {
      a.step(); b.step();
      if (k % 60 === 59) expect(b.stateHash(true)).toBe(a.stateHash(true));
    }
    expect(a.stats.emitted).toBeGreaterThan(0);
    expect(b.stats).toEqual(a.stats);
    expect(b.ledger).toEqual(a.ledger);
    b.dispose();
  });

  it('vitre à méandres lents (lot 7.1c) : parité TS/WASM exacte', () => {
    const px = buildProxy(grid(0.3, 12));
    const params: Partial<DropParams> = { ...PRESETS.glassRain, seed: 7, gravity: [0, -9.81, 0] };
    const a = new DropSim(px, params);
    const b = new WasmDropSim(px, params);
    for (let k = 0; k < 360; k++) {
      a.step(); b.step();
      if (k % 60 === 59) expect(b.stateHash(true)).toBe(a.stateHash(true));
    }
    expect(a.stats.emitted).toBeGreaterThan(0);
    expect(b.stats).toEqual(a.stats);
    expect(b.ledger).toEqual(a.ledger);
    b.dispose();
  });
});

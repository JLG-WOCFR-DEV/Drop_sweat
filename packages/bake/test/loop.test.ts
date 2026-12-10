import { describe, it, expect } from 'vitest';
import { buildProxy, DropSim, PRESETS, loopTicksOf, type DropParams } from '@drop-sweat/core';
import { decodeDsweat, validateDsweat, parseMeta, TRACK_CUT, TRACK_LOOPED, TRACK_FADE_IN } from '@drop-sweat/format';
import { grid } from '../../core/test/meshes.ts';
import { bakeLoop, MergeBlend } from '../src/index.ts';

// Pluie fine à évaporation rapide : chaque goutte vit moins d'une période, la dynamique entre dans un cycle.
const params: Partial<DropParams> = {
  ...PRESETS.lightRain, seed: 7, gravity: [0, -9.81, 0], rainDir: [0, -1, -0.5],
  evaporation: 1e-2, splashBeads: 0, dryTime: 1, loopDuration: 5,
};
const mesh = () => buildProxy(grid(0.2, 40));

describe('bake de boucle', () => {
  it('boucle exacte : pistes visibles = gouttes vivantes du solveur, sur un tour complet', () => {
    const { bytes, report } = bakeLoop(mesh(), params, { wetRes: 128, metersPerUV: 0.2 });
    expect(report.kind).toBe('exact');
    const f = decodeDsweat(bytes);
    validateDsweat(f);
    const meta = parseMeta(f);
    const L = meta.loopTicks;
    expect(L).toBe(report.cycle * loopTicksOf(5));
    expect(f.wetMap?.width).toBe(128);

    // solveur témoin : même graine, même forçage, rejoué jusqu'au deuxième tour de boucle
    const sim = new DropSim(mesh(), params);
    // gouttes absorbées : visibles encore mergeBlend (fantôme), puis une image de rayon nul
    const blend = new MergeBlend(sim, sim.p.mergeBlend);
    sim.listener = blend.listener();
    const P = loopTicksOf(5);
    const start = report.periods * P;
    const T = f.tracks;
    let mismatches = 0;
    for (let k = 0; k < start + 2 * L; k++) {
      if (k % P === 0) sim.resetForcing();
      sim.step();
      blend.update();
      const now = sim.tick - start - L; // instant de boucle du deuxième tour
      if (now < 0 || now >= L) continue; // τ ∈ [0, L)
      let visible = 0;
      for (let j = 0; j < T.count; j++) for (let c = 0; now + c * L < T.t1[j]; c++) if (now + c * L >= T.t0[j]) visible++;
      if (visible !== sim.alive + blend.ghosts.length) mismatches++;
    }
    expect(mismatches).toBe(0);
  });

  it("boucle approchée : pistes d'au plus T (une copie visible à la fois), raccords bouclés ou fondus, fichier valide", () => {
    const { bytes, report } = bakeLoop(mesh(), { ...params, evaporation: 1e-5, maxPeriods: 2 }, {});
    expect(report.kind).toBe('approx');
    const f = decodeDsweat(bytes);
    validateDsweat(f);
    const L = report.loopTicks;
    let looped = 0, fadeIn = 0;
    for (let j = 0; j < f.tracks.count; j++) {
      const fl = f.tracks.flags[j];
      expect(f.tracks.t0[j]).toBeLessThan(L);
      expect(f.tracks.t1[j]).toBeGreaterThan(f.tracks.t0[j]);
      expect(f.tracks.t1[j] - f.tracks.t0[j]).toBeLessThanOrEqual(L);
      if (fl & TRACK_LOOPED) {
        looped++;
        // couvre la boucle, dernière clé = première (raccord sans saut)
        const k0 = f.tracks.keyStart[j], k1 = k0 + f.tracks.keyCount[j] - 1;
        expect(f.tracks.t1[j] - f.tracks.t0[j]).toBe(L);
        expect(f.keys.tick[k1]).toBe(L - 1);
        for (const c of ['radius', 'tri', 'u', 'v', 'stretch', 'state', 'rank', 'pend'] as const) expect(f.keys[c][k1]).toBe(f.keys[c][k0]);
        expect(fl & (TRACK_CUT | TRACK_FADE_IN)).toBe(0);
      }
      // fenêtre de fin de vie : T, ou un peu moins quand elle commence à la clé suivante (goutte en mouvement)
      if (fl & TRACK_FADE_IN) { fadeIn++; expect(f.tracks.t1[j] - f.tracks.t0[j]).toBeGreaterThan(L - 16); }
    }
    expect(report.looped).toBe(looped);
    expect(looped + fadeIn).toBeGreaterThan(0);
  });
});

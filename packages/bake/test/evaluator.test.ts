import { describe, it, expect } from 'vitest';
import { buildProxy, baryPos, DropSim, DEAD, loopTicksOf } from '@drop-sweat/core';
import { MergeBlend } from '../src/index.ts';
import { decodeDsweat, TrackEvaluator, ProxySampler, createInstanceBuffers, TRACK_CUT, TRACK_LOOPED, TRACK_FADE_IN, type ImpactEvent } from '@drop-sweat/format';
import { GOLDEN_PARAMS, goldenBake, sphereOverFloor } from '../../../tools/golden/dsweat.ts';

/**
 * Critère du jalon 2.4 : écart live / fichier < 0,2 mm sur toutes les gouttes. Le solveur est rejoué à l'identique
 * (même graine, même forçage) et chaque goutte enregistrée est comparée, à chaque instant de deux tours, à l'instance
 * que l'évaluateur produit pour sa piste (même identifiant, même temps de piste). Scène et paramètres du fichier de
 * référence (tools/golden/dsweat.ts) : sphère au-dessus d'un sol, sueur, boucle de 5 s. Le rayon attendu est celui du
 * rendu live, transition d'absorption des fusions comprise (`MergeBlend`) ; les gouttes absorbées en transition
 * (fantômes) sont comparées aussi : présentes, rayon, position.
 */
const params = GOLDEN_PARAMS;
const mesh = () => buildProxy(sphereOverFloor());
let cached: ReturnType<typeof goldenBake> | null = null;
const bake = () => (cached ??= goldenBake());

describe('TrackEvaluator', () => {
  it('écart live / fichier < 0,2 mm sur toutes les gouttes et tous les arcs', () => {
    const { bytes, report, trackOffset, arcOffset } = bake();
    const f = decodeDsweat(bytes);
    const ev = new TrackEvaluator(f);
    const sampler = ProxySampler.fromFile(f);
    const out = createInstanceBuffers(20000);
    const L = report.loopTicks, P = loopTicksOf(5), start = report.periods * P;
    // pistes et arcs du fichier par identifiant ; t0 est stocké modulo L (temps de piste décalé d'un multiple de L)
    const trackOf = new Map<number, number>(), arcOf = new Map<number, number>();
    for (let j = 0; j < f.tracks.count; j++) trackOf.set(f.tracks.id[j], j);
    for (let j = 0; j < f.arcs.count; j++) arcOf.set(f.arcs.id[j], j);

    const sim = new DropSim(mesh(), params);
    const blend = new MergeBlend(sim, sim.p.mergeBlend);
    sim.listener = blend.listener();
    const Q = [0, 0, 0], G0 = [0, 0, 0], G1 = [0, 0, 0];
    let worstPos = 0, worstRad = 0, worstArc = 0, compared = 0, arcsCompared = 0, missing = 0, dups = 0;
    let ghostsCompared = 0, worstGhostRad = 0, worstGhostPos = 0;
    for (let k = 0; k < start + 2 * L - 1; k++) {
      if (k % P === 0) sim.resetForcing();
      sim.step();
      blend.update();
      const rel = sim.tick - start;
      if (rel < 1) continue;
      const n = ev.evaluate((rel % L) / 120, 1, sampler, out);
      const inst = new Map<string, number>();
      const ids = new Set<number>();
      for (let i = 0; i < n; i++) {
        inst.set(`${out.kind[i]}:${out.id[i]}:${Math.round(out.time[i])}`, i);
        // une goutte n'a jamais deux copies visibles ensemble
        const key = out.kind[i] * 2 ** 32 + out.id[i];
        if (ids.has(key)) dups++; else ids.add(key);
      }
      for (let i = 0; i < sim.used; i++) {
        if (sim.state[i] === DEAD) continue;
        const j = trackOf.get(sim.id[i]);
        if (j === undefined) continue; // goutte héritée ou née hors de la fenêtre
        // temps de piste = tick relatif − décalage (t0 ramené modulo L ; fenêtre de fin de vie en boucle approchée)
        const looped = (f.tracks.flags[j] & TRACK_LOOPED) !== 0;
        const time = rel - trackOffset[j];
        if (time < f.tracks.t0[j] || time >= f.tracks.t1[j]) continue; // hors piste (coupée)
        if (Math.floor(sim.rank[i] * 255 + 0.5) >= 255) continue; // invisible à l'intensité 1 dans le fichier
        const m = inst.get(`0:${sim.id[i]}:${time}`);
        if (m === undefined) {
          if (process.env.DS_LOG && missing < 6) {
            const cands = []; for (let q = 0; q < n; q++) if (out.kind[q] === 0 && out.id[q] === sim.id[i]) cands.push(out.time[q]);
            console.log('manque piste', sim.id[i], 'rel', rel, 'time', time, 't0', f.tracks.t0[j], 't1', f.tracks.t1[j], 'rank', sim.rank[i], 'cands', cands.join(','));
          }
          missing++; continue;
        }
        sim.position(i, Q);
        const o = m * 4;
        const d = Math.hypot(out.posRadius[o] - Q[0], out.posRadius[o + 1] - Q[1], out.posRadius[o + 2] - Q[2]);
        const a = blend.displayRadius(i);
        // hors comparaison de rayon : fondu de coupe, raccord d'une piste bouclée (dernière seconde)
        const cut = ((f.tracks.flags[j] & TRACK_CUT) !== 0 && f.tracks.t1[j] - time < 0.3 * 120) || (looped && f.tracks.t1[j] - time <= 121) ||
          ((f.tracks.flags[j] & TRACK_FADE_IN) !== 0 && time - f.tracks.t0[j] < 0.3 * 120);
        worstPos = Math.max(worstPos, d);
        // écart relatif, quantification du rayon (1 µm) déduite
        const er = (Math.abs(out.posRadius[o + 3] - a) - 1e-6) / a;
        if (!cut && er > worstRad) {
          worstRad = er;
          if (process.env.DS_LOG && er > 0.02) console.log('rayon', sim.id[i], 'rel', rel, 'état', sim.state[i], 'a', a, 'fichier', out.posRadius[o + 3], 'clés', Array.from({ length: f.tracks.keyCount[j] }, (_, q) => `${f.keys.tick[f.tracks.keyStart[j] + q]}:${f.keys.radius[f.tracks.keyStart[j] + q]}:${f.keys.state[f.tracks.keyStart[j] + q]}`).filter((s) => { const t = +s.split(':')[0]; return Math.abs(t + f.tracks.t0[j] - time) < 40; }).join(' '));
        }
        compared++;
      }
      for (const g of blend.ghosts) {
        const j = trackOf.get(g.id);
        if (j === undefined) continue;
        const time = rel - trackOffset[j];
        if (time < f.tracks.t0[j] || time >= f.tracks.t1[j]) continue;
        if (Math.floor(g.rank * 255 + 0.5) >= 255) continue;
        const m = inst.get(`0:${g.id}:${time}`);
        if (m === undefined) { missing++; continue; }
        const fr = blend.progress(g), o = m * 4;
        worstGhostRad = Math.max(worstGhostRad, Math.abs(out.posRadius[o + 3] - g.r * (1 - fr)) - 1e-6);
        // du point de fusion vers celui de la survivante à la fusion
        baryPos(sim.px, g.tri, g.u, g.v, G0); baryPos(sim.px, g.tt, g.tu, g.tv, G1);
        const X = G0[0] + (G1[0] - G0[0]) * fr, Y = G0[1] + (G1[1] - G0[1]) * fr, Z = G0[2] + (G1[2] - G0[2]) * fr;
        worstGhostPos = Math.max(worstGhostPos, Math.hypot(out.posRadius[o] - X, out.posRadius[o + 1] - Y, out.posRadius[o + 2] - Z));
        ghostsCompared++;
      }
      for (let a = 0; a < sim.arcUsed; a++) {
        if (!sim.arcAlive[a]) continue;
        const j = arcOf.get(sim.arcId[a]);
        if (j === undefined) continue;
        const time = rel - arcOffset[j];
        if (time < f.arcs.t0[j] || time >= f.arcs.t0[j] + f.arcs.duration[j]) continue;
        const m = inst.get(`1:${sim.arcId[a]}:${time}`);
        if (m === undefined) {
          if (process.env.DS_LOG && missing < 6) console.log('manque arc', sim.arcId[a], 'rel', rel, 'time', time, 't0', f.arcs.t0[j], 'dur', f.arcs.duration[j], 'rank', sim.arcRank[a]);
          missing++; continue;
        }
        sim.arcPosition(a, sim.tick, Q);
        const o = m * 4;
        worstArc = Math.max(worstArc, Math.hypot(out.posRadius[o] - Q[0], out.posRadius[o + 1] - Q[1], out.posRadius[o + 2] - Q[2]));
        arcsCompared++;
      }
    }
    if (process.env.DS_LOG) console.log(`comparées ${compared} gouttes, ${arcsCompared} arcs, ${ghostsCompared} fantômes ; écart max ${(worstPos * 1e3).toFixed(4)} mm, rayon ${(worstRad * 100).toFixed(2)} %, arcs ${(worstArc * 1e3).toFixed(4)} mm ; fantômes : rayon ${(worstGhostRad * 1e6).toFixed(1)} µm, position ${(worstGhostPos * 1e3).toFixed(4)} mm ; manquantes ${missing}, doublons ${dups}`);
    expect(compared).toBeGreaterThan(10000);
    expect(arcsCompared).toBeGreaterThan(0);
    expect(missing).toBe(0);
    expect(dups).toBe(0);
    expect(worstPos).toBeLessThan(0.2e-3);
    expect(worstArc).toBeLessThan(0.2e-3);
    expect(worstRad).toBeLessThan(0.021); // tolérance du bake : 2 %
    expect(ghostsCompared).toBeGreaterThan(100);
    expect(worstGhostRad).toBeLessThan(2e-6);
    expect(worstGhostPos).toBeLessThan(0.2e-3);
  });

  it('impacts : chaque arc atterri remonte une fois par tour, quel que soit le pas', () => {
    const { bytes } = bake();
    const f = decodeDsweat(bytes);
    const landed = Array.from(f.arcs.flags).filter((x) => x & 1).length;
    const ev = new TrackEvaluator(f);
    const sampler = ProxySampler.fromFile(f);
    const out = createInstanceBuffers(20000);
    const T = 5;
    for (const dt of [1 / 120, 1 / 60, 1 / 33, 0.25]) {
      const impacts: ImpactEvent[] = [];
      const t0 = 0.3, steps = Math.round(T / dt);
      for (let s = 1; s <= steps; s++) ev.evaluate(t0 + s * dt, 1, sampler, out, t0 + (s - 1) * dt, impacts);
      expect(impacts.length).toBe(landed);
    }
    expect(landed).toBeGreaterThan(0);
  });
});

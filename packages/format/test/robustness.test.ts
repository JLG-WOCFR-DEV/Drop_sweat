// Bilan du 22 décembre 2026 : un fichier que le format interdit est refusé à la lecture, jamais joué.
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { readFileSync } from 'node:fs';
import { DsweatError, decodeDsweat, encodeDsweat, parseMeta, type DsweatFile } from '../src/dsweat.ts';
import { ProxySampler, TrackEvaluator, createInstanceBuffers, type ImpactEvent } from '../src/evaluator.ts';

const golden = new Uint8Array(readFileSync(new URL('../../../tools/golden/sphere-sweat.dsweat', import.meta.url)));
const fresh = (): DsweatFile => decodeDsweat(golden);
const withMeta = (patch: Record<string, unknown>): DsweatFile => { const g = fresh(); g.metaJson = JSON.stringify({ ...JSON.parse(g.metaJson), ...patch }); return g; };

describe('META et temps du fichier', () => {
  it.each([
    ['loopTicks nul', { loopTicks: 0 }], ['loopTicks négatif', { loopTicks: -4 }], ['loopTicks non entier', { loopTicks: 10.5 }],
    ['loopTicks absent', { loopTicks: undefined }], ['loopTicks texte', { loopTicks: '600' }], ['tickRate nul', { tickRate: 0 }],
    ['loopDuration nul', { loopDuration: 0 }],
  ])('%s : refusé', (_n, patch) => { expect(() => parseMeta(withMeta(patch))).toThrow(DsweatError); });

  it('JSON ou UTF-8 invalide : DsweatError, pas une erreur interne', () => {
    const g = fresh(); g.metaJson = '{ "tickRate": ';
    expect(() => parseMeta(g)).toThrow(DsweatError);
    const h = fresh(); h.metaJson = 'null';
    expect(() => parseMeta(h)).toThrow(DsweatError);
    const b = Uint8Array.from(golden); b[21] = 0xff; // dans le JSON de META
    expect(() => decodeDsweat(b)).toThrow(DsweatError);
  });

  it('t0 ≥ loopTicks (FORMAT.md : 0 ≤ t0 < loopTicks) : refusé pour les pistes et les arcs', () => {
    const g = fresh(), L = parseMeta(g).loopTicks;
    const d = g.tracks.t1[0] - g.tracks.t0[0];
    g.tracks.t0[0] = L; g.tracks.t1[0] = L + d;
    expect(() => parseMeta(g)).toThrow(/piste 0/);
    const h = fresh();
    h.arcs.t0[0] = L;
    expect(() => parseMeta(h)).toThrow(/arc 0/);
  });

  it('copies simultanées démesurées (arc de 2³² ticks) : refusé avant toute allocation', () => {
    const g = fresh();
    g.arcs.duration[0] = 0xffffffff;
    expect(() => parseMeta(g)).toThrow(DsweatError);
  });
});

describe('en-tête et nombres du fichier', () => {
  it.each([0, 2])('version %i : refusée', (v) => {
    const b = Uint8Array.from(golden); b[4] = v;
    expect(() => decodeDsweat(b)).toThrow(`version ${v} non prise en charge`);
  });

  it.each([NaN, Infinity])('%s dans une position, une UV ou un arc : refusé', (x) => {
    const arrays: [string, (f: DsweatFile) => Float32Array][] = [
      ['PXPS', (f) => f.positions], ['PXUV', (f) => (f.cornerUV = new Float32Array(f.indices.length * 2))], ['arc 2', (f) => f.arcs.u], ['arc 2', (f) => f.arcs.v],
      ['arc 0', (f) => f.arcs.offset], ['arc 0', (f) => f.arcs.v0], ['arc 0', (f) => f.arcs.g],
    ];
    for (const [where, of] of arrays) {
      const f = fresh(); of(f)[2] = x;
      expect(() => decodeDsweat(encodeDsweat(f)), where).toThrow(`${where} : nombre non fini`);
    }
  });
});

describe('propriété : tout fichier accepté se joue sans blocage ni accès hors bornes', () => {
  it('octets du fichier de référence altérés au hasard', () => {
    let accepted = 0;
    // zones utiles : en-tête, META, et le début et la fin des tables (le reste est de la géométrie)
    fc.assert(fc.property(
      fc.array(fc.record({ at: fc.nat({ max: golden.length - 1 }), v: fc.integer({ min: 0, max: 255 }) }), { minLength: 1, maxLength: 6 }),
      fc.constantFrom('t0', 't1', 'dur', 'loop', 'octets'), fc.integer({ min: 0, max: 0xffffffff }), fc.nat(),
      (edits, kind, x, j) => {
        let g: DsweatFile;
        try {
          if (kind === 'octets') { const b = Uint8Array.from(golden); for (const e of edits) b[e.at] = e.v; g = decodeDsweat(b); }
          else {
            g = fresh();
            const T = g.tracks, A = g.arcs;
            if (kind === 't0') { const i = j % T.count, d = T.t1[i] - T.t0[i]; T.t0[i] = x % 4000; T.t1[i] = T.t0[i] + d; }
            else if (kind === 't1') { const i = j % T.count; T.t1[i] = T.t0[i] + (x % 70000); }
            else if (kind === 'dur') A.duration[j % A.count] = j % 2 ? x : x % 5000;
            else g.metaJson = JSON.stringify({ ...JSON.parse(g.metaJson), loopTicks: x % 1300 });
            g = decodeDsweat(encodeDsweat(g));
          }
          parseMeta(g);
        } catch (e) { expect(e).toBeInstanceOf(DsweatError); return; }
        accepted++;
        const ev = new TrackEvaluator(g), s = ProxySampler.fromFile(g), out = createInstanceBuffers(256), hits: ImpactEvent[] = [];
        for (const tau of [0, 0.37, ev.loopTicks / ev.tickRate - 1e-7, ev.loopTicks / ev.tickRate]) {
          const n = ev.evaluate(tau, 1, s, out, Math.max(0, tau - 0.1), hits);
          expect(n).toBeLessThanOrEqual(256);
          for (let i = 0; i < n; i++) { expect(out.source![i]).toBeGreaterThanOrEqual(0); expect(out.source![i]).toBeLessThan(ev.sourceCount); }
          // une lecture hors bornes donne NaN (les octets altérés peuvent en contenir eux-mêmes)
          if (kind !== 'octets') expect(out.posRadius.subarray(0, n * 4).every(Number.isFinite)).toBe(true);
        }
      }), { numRuns: 150 });
    expect(accepted).toBeGreaterThan(20);
  });
});

// lot 6.5h : la surface sous les gouttes posées est gardée d'une image à l'autre
it('évaluateur déjà utilisé : après un redémarrage ou un changement de support, même image qu\'un évaluateur neuf', () => {
  const g = fresh(), used = new TrackEvaluator(g), rest = ProxySampler.fromFile(g);
  const moved = new ProxySampler(g.positions.map((x) => x + 0.5), g.indices);
  const image = (ev: TrackEvaluator, s: ProxySampler, tau: number): Float32Array[] => {
    const out = createInstanceBuffers(4096), n = ev.evaluate(tau, 1, s, out);
    expect(n).toBeGreaterThan(100);
    return [out.posRadius, out.normalStretch, out.dirPend];
  };
  for (let i = 0; i < 60; i++) image(used, rest, 2 + i / 60);
  used.resetPlayback();
  expect(image(used, rest, 3)).toEqual(image(new TrackEvaluator(g), rest, 3));
  used.resetPlayback();
  image(used, rest, 3);
  // la direction vient de l'historique : seuls les points et les normales se comparent sans redémarrage
  expect(image(used, moved, 3).slice(0, 2)).toEqual(image(new TrackEvaluator(g), moved, 3).slice(0, 2));
});

// Lot 6.3d : rapport commun du banc de charge (Unreal et Web), sur des CSV fabriqués.
import { describe, expect, it } from 'vitest';
// @ts-expect-error module JavaScript sans déclarations
import { COLUMNS, buildReport, disturbedPasses, judge, parseCsv, percentile, summarize, toMarkdown } from './load-report.mjs';

const HEADER = COLUMNS.join(',');

/** Ligne CSV complète : les colonnes absentes de `v` restent vides. */
function line(v: Record<string, string | number>): string {
  return COLUMNS.map((c: string) => (v[c] === undefined ? '' : String(v[c]))).join(',');
}

/** Passage fabriqué : `frames` images par état et par paire, fil de jeu = base + écart de l'état et de la paire. */
function fabricate(opts: {
  engine?: string;
  scene: string;
  count: number;
  frames: number;
  game: (state: string, pair: number, i: number) => number;
  gpu?: (state: string, pair: number, i: number) => number;
}): string {
  const rows = [HEADER];
  for (let pair = 1; pair <= 3; pair++) {
    for (const state of ['full', 'nodrops', 'bare']) {
      for (let i = 0; i < opts.frames; i++) {
        const comp = state === 'bare' ? {} : { eval_ms: 0.1, update_ms: 0.05, material_ms: 0.01, async_ms: 0, drops: state === 'full' ? 100 : 0 };
        rows.push(
          line({
            engine: opts.engine ?? 'ue',
            scene: opts.scene,
            count: opts.count,
            pair,
            state,
            frame: i + 60,
            dt_ms: 8,
            game_ms: opts.game(state, pair, i),
            gpu_ms: opts.gpu ? opts.gpu(state, pair, i) : 6,
            ...comp,
          }),
        );
      }
    }
  }
  return rows.join('\n') + '\n';
}

describe('percentile', () => {
  it('interpole entre les rangs (type 7, comme numpy)', () => {
    const v = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(v, 0.5)).toBeCloseTo(50.5, 12);
    expect(percentile(v, 0.95)).toBeCloseTo(95.05, 12);
    expect(percentile(v, 0.99)).toBeCloseTo(99.01, 12);
    expect(percentile(v, 1)).toBe(100);
    expect(percentile([3, 1, 2], 0.5)).toBe(2);
    expect(percentile([7], 0.95)).toBe(7);
  });
});

describe('parseCsv et summarize', () => {
  it('une cellule vide est ignorée, jamais lue comme zéro', () => {
    const text = [HEADER, line({ engine: 'web', scene: 'plant', count: 1, pair: 1, state: 'full', frame: 60, game_ms: 2 }),
      line({ engine: 'web', scene: 'plant', count: 1, pair: 1, state: 'full', frame: 61, game_ms: 4, gpu_ms: 3 })].join('\n');
    const rows = parseCsv(text);
    expect(rows).toHaveLength(2);
    expect(rows[0].gpu_ms).toBeNull();
    expect(rows[1].gpu_ms).toBe(3);
    const gpu = summarize(rows, 'gpu_ms');
    expect(gpu).toEqual({ n: 1, mean: 3, median: 3, p95: 3, p99: 3, max: 3 });
    expect(summarize(rows, 'game_ms')?.mean).toBe(3);
    // colonne entièrement vide : pas de statistique
    expect(summarize(rows, 'eval_ms')).toBeNull();
  });

  it('refuse un en-tête inconnu', () => {
    expect(() => parseCsv('engine,scene\nue,plant\n')).toThrow(/en-tête/);
  });
});

describe('judge', () => {
  it('indéterminé si les signes des écarts diffèrent', () => {
    expect(judge([0.2, -0.1, 0.3]).verdict).toBe('indéterminé');
  });
  it('indéterminé si max − min dépasse la moyenne en valeur absolue', () => {
    // moyenne 0,4 ; étendue 0,6
    expect(judge([0.1, 0.4, 0.7]).verdict).toBe('indéterminé');
  });
  it('mesuré sans seuil, réussi ou échoué avec seuil', () => {
    expect(judge([0.5, 0.55, 0.6]).verdict).toBe('mesuré');
    expect(judge([0.5, 0.55, 0.6], 1).verdict).toBe('réussi');
    expect(judge([1.5, 1.55, 1.6], 1).verdict).toBe('échoué');
    // écarts nets du seuil de signes différents : indéterminé
    expect(judge([0.9, 1.1, 1.0], 1).verdict).toBe('indéterminé');
    const j = judge([0.5, 0.55, 0.6], 1);
    expect(j.mean).toBeCloseTo(0.55, 12);
    expect(j.min).toBe(0.5);
    expect(j.max).toBe(0.6);
  });
});

describe('buildReport', () => {
  it('écarts par paire, verdict au seuil des 50 plantes', () => {
    // fil de jeu : 2 ms nu, +0,1 ms d'humidité (nodrops), +0,5 ms de gouttes (full) ; bruit en dents de scie de 0 à 0,19
    const offset = { bare: 0, nodrops: 0.1, full: 0.6 } as Record<string, number>;
    const csv = fabricate({ scene: 'plant', count: 50, frames: 200, game: (s, p, i) => 2 + offset[s] + (i % 20) * 0.01 + p * 0.001 });
    const r = buildReport([parseCsv(csv)]);
    expect(r.groups).toHaveLength(1);
    const g = r.groups[0];
    expect(g.scene).toBe('plant');
    expect(g.count).toBe(50);
    expect(g.states.full.game_ms.n).toBe(600);
    // 600 images nues : rang 0,95 × 599 = 569,05, entre 2,183 (k = 18, paire 3) et 2,191 (k = 19, paire 1)
    expect(g.states.bare.game_ms.p95).toBeCloseTo(2.183 + 0.05 * 0.008, 9);
    expect(g.pairs.total.game_p95.diffs).toHaveLength(3);
    for (const d of g.pairs.total.game_p95.diffs) expect(d).toBeCloseTo(0.6, 9);
    expect(g.pairs.total.game_p95.verdict).toBe('réussi');
    expect(g.pairs.total.game_p95.threshold).toBe(1);
    expect(g.pairs.wetness.gpu_mean.verdict).toBe('indéterminé'); // aucun écart GPU : moyenne nulle
    // composant : somme évaluation + instances + matériaux, absente dans l'état nu
    expect(g.states.full.component_ms.mean).toBeCloseTo(0.16, 12);
    expect(g.states.bare.component_ms).toBeNull();
    const md = toMarkdown(r);
    expect(md).toContain('| plant | 50 |');
    expect(md).toContain('réussi');
  });

  it('échoué au seuil des 10 personnages', () => {
    const offset = { bare: 0, nodrops: 0.2, full: 1.8 } as Record<string, number>;
    const csv = fabricate({ scene: 'character', count: 10, frames: 100, game: (s, p) => 3 + offset[s] + p * 0.01 });
    const g = buildReport([parseCsv(csv)]).groups[0];
    expect(g.pairs.total.game_p95.threshold).toBe(1.5);
    expect(g.pairs.total.game_p95.verdict).toBe('échoué');
  });

  it('écart GPU par paire mesuré', () => {
    const gpu = { bare: 5, nodrops: 5.3, full: 5.8 } as Record<string, number>;
    const csv = fabricate({ scene: 'mixed', count: 3, frames: 50, game: () => 2, gpu: (s, p) => gpu[s] + p * 0.001 });
    const g = buildReport([parseCsv(csv)]).groups[0];
    expect(g.pairs.wetness.gpu_mean.verdict).toBe('mesuré');
    expect(g.pairs.wetness.gpu_mean.mean).toBeCloseTo(0.3, 9);
    expect(g.pairs.drops.gpu_mean.mean).toBeCloseTo(0.5, 9);
  });
});

describe('disturbedPasses', () => {
  it('repère un passage dont le GPU double par blocs', () => {
    // paire 2, full : 20 % des images à 2 × la médiane
    const csv = fabricate({ scene: 'plant', count: 10, frames: 100, game: () => 2,
      gpu: (s, p, i) => (s === 'full' && p === 2 && i % 5 === 0 ? 10 : 5) });
    const rows = parseCsv(csv);
    expect(disturbedPasses(rows)).toEqual([{ pair: 2, state: 'full', median: 5, share: 0.2 }]);
    expect(buildReport([rows]).groups[0].disturbed).toHaveLength(1);
    expect(toMarkdown(buildReport([rows]))).toContain('paire 2 full (20 %)');
  });
});

describe('Web (lot 6.3e)', () => {
  it('colonne upload_bytes facultative, vide pour Unreal', () => {
    const web = [[...COLUMNS, 'upload_bytes'].join(','), [line({ engine: 'webgpu', scene: 'plant', count: 1, pair: 1, state: 'full', frame: 60, game_ms: 1 }), '6400'].join(',')].join('\n');
    const rows = parseCsv(web);
    expect(rows[0].upload_bytes).toBe(6400);
    expect(summarize(rows, 'upload_bytes')?.mean).toBe(6400);
    const ueRows = parseCsv([HEADER, line({ engine: 'ue', scene: 'plant', count: 1, pair: 1, state: 'full', frame: 60 })].join('\n'));
    expect(ueRows[0].upload_bytes).toBeNull();
  });

  it('budgets du §11 : lecteur au p95 de chaque paire, gouttes au GPU', () => {
    const gpu = { bare: 5, nodrops: 5.2, full: 5.6 } as Record<string, number>;
    const mk = (engine: string, scene: string) => buildReport([parseCsv(fabricate({ engine, scene, count: 1, frames: 50, game: () => 2,
      gpu: (s, p) => gpu[s] + p * 0.01 }))]).groups[0];
    // composant fabriqué : 0,16 ms par image
    const ueStatic = mk('ue', 'plant');
    expect(ueStatic.budgets.cpu.threshold).toBe(0.3);
    expect(ueStatic.budgets.cpu.verdict).toBe('réussi');
    expect(mk('ue', 'character').budgets.cpu.threshold).toBe(0.8);
    const webAnim = mk('webgpu', 'character');
    expect(webAnim.budgets.cpu.threshold).toBe(2);
    expect(mk('webgl2', 'plant').budgets.cpu.threshold).toBe(0.5);
    // gouttes : 0,4 ms de GPU sous le budget de 0,5 ms
    expect(webAnim.budgets.gpu.threshold).toBe(0.5);
    expect(webAnim.budgets.gpu.mean).toBeCloseTo(0.4, 9);
    expect(webAnim.budgets.gpu.verdict).toBe('réussi');
    expect(toMarkdown(buildReport([parseCsv(fabricate({ engine: 'webgpu', scene: 'plant', count: 1, frames: 20, game: () => 2 }))]))).toContain('Budgets du §11');
  });
});

// Cas de référence du déterminisme (PLAN §4.9) : chaque preset sur un maillage d'essai, 2 400 ticks.
// Partagés par le générateur (tools/golden/update.ts) et le test (packages/core/test/golden.test.ts).
import { buildProxy, DropSim, PRESETS } from '../../packages/core/src/index.ts';
import type { DropParams } from '../../packages/core/src/index.ts';
import { uvSphere, grid } from '../../packages/core/test/meshes.ts';

export const GOLDEN_TICKS = 2400;

export interface GoldenCase { name: string; run: () => number }

const sphere = () => buildProxy(uvSphere(0.08, 48, 32));
const wall = () => buildProxy(grid(0.2, 40));

function make(name: string, mesh: () => ReturnType<typeof buildProxy>, preset: string, extra: Partial<DropParams> = {}): GoldenCase {
  return {
    name,
    run() {
      const sim = new DropSim(mesh(), { ...PRESETS[preset], seed: 7, ...extra });
      for (let k = 0; k < GOLDEN_TICKS; k++) sim.step();
      return sim.stateHash();
    },
  };
}

export const GOLDEN_CASES: GoldenCase[] = [
  make('sphere-sweat', sphere, 'sweat'),
  // croissance accélérée : à la valeur du preset, rien ne fusionne encore à 20 s
  make('sphere-condensation', sphere, 'condensation', { growthRate: 8e-10 }),
  make('sphere-viscous', sphere, 'viscous'),
  make('wall-lightRain', wall, 'lightRain', { gravity: [0, -9.81, 0], rainDir: [0, -1, -0.5] }),
  make('wall-storm', wall, 'storm', { gravity: [0, -9.81, 0], rainDir: [0.2, -1, -0.5] }),
];

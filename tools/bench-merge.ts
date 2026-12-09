// Coût de la fusion (étape 4.6) sur un maillage réel, et empreinte de l'état final : une optimisation de `merge`
// doit laisser les empreintes inchangées (en plus des hachages de référence de tools/golden).
// Usage : pnpm bench:merge   (test-meshes/LeePerrySmith-m.glb requis)
import { buildProxy, DropSim, PRESETS, type DropParams } from '../packages/core/src/index.ts';
import { createIO, listCandidates, pickSupport, readSupport } from './bake-cli/src/gltf.ts';

const MESH = new URL('../test-meshes/LeePerrySmith-m.glb', import.meta.url);
const doc = await (await createIO()).read(MESH.pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const data = readSupport(pickSupport(listCandidates(doc)));

// temps passé dans merge (méthode privée enveloppée sur le prototype)
const proto = DropSim.prototype as unknown as { merge: () => void };
const orig = proto.merge;
let mergeMs = 0;
proto.merge = function (this: DropSim) { const t = performance.now(); orig.call(this); mergeMs += performance.now() - t; };

function run(name: string, preset: string, extra: Partial<DropParams>, ticks: number) {
  const px = buildProxy({ positions: data.positions, indices: data.indices ?? undefined });
  const sim = new DropSim(px, { ...PRESETS[preset], seed: 5, ...extra });
  mergeMs = 0;
  let alive = 0;
  const t0 = performance.now();
  for (let k = 0; k < ticks; k++) { sim.step(); alive += sim.alive; }
  const total = performance.now() - t0;
  console.log(
    `${name.padEnd(26)} ${ticks} ticks  ${(alive / ticks).toFixed(0).padStart(5)} gouttes  total ${(total / 1000).toFixed(2)} s ` +
    `(${(total / ticks).toFixed(3)} ms/tick)  merge ${(mergeMs / ticks).toFixed(3)} ms/tick (${((100 * mergeMs) / total).toFixed(0)} %)  ` +
    `fusions ${sim.stats.merged}  empreinte ${sim.stateHash().toString(16).padStart(8, '0')}`,
  );
}

run('Lee, sueur', 'sweat', { growthRate: 1.5e-9 }, 3600);
run('Lee, condensation', 'condensation', { growthRate: 8e-10 }, 2400);
run('Lee, pluie légère', 'lightRain', { rainDir: [0, -1, -0.3] }, 2400);
run('Lee, orage', 'storm', { rainDir: [0.2, -1, -0.5] }, 1200);

// Banc de mesure du solveur (PLAN §4.9, §11) : temps par tick, meilleur de 4 séries de 60 ticks
// (la machine est partagée : le minimum est la mesure la moins bruitée).
// Usage : pnpm bench
import { buildProxy, DropSim, RUNNING, DEAD, PRESETS } from '../packages/core/src/index.ts';
import type { DropParams } from '../packages/core/src/index.ts';
import { icosphere, grid } from '../packages/core/test/meshes.ts';

function measure(label: string, sim: DropSim, warm: number): void {
  for (let k = 0; k < warm; k++) sim.step();
  let best = Infinity, alive = 0, running = 0, samples = 0;
  for (let r = 0; r < 4; r++) {
    const t0 = performance.now();
    for (let k = 0; k < 60; k++) sim.step();
    best = Math.min(best, (performance.now() - t0) / 60);
    for (let i = 0; i < sim.used; i++) if (sim.state[i] !== DEAD) { alive++; if (sim.state[i] === RUNNING) running++; }
    samples++;
  }
  console.log(`${label} : ${(alive / samples).toFixed(0)} gouttes dont ${(running / samples).toFixed(0)} en mouvement, ${best.toFixed(3)} ms/tick`);
}

const sphere = buildProxy(icosphere(0.08, 5));
console.log(`sphère : ${sphere.nTris} triangles, ${sphere.totalArea.toFixed(4)} m²`);
for (const density of [8000, 30000, 60000]) {
  measure(`sueur, densité ${density} sites/m²`, new DropSim(sphere, { siteDensity: density, growthRate: 1.2e-9, seed: 1, maxDrops: 16384 }), 1200);
}
// cas du budget §11 (4 000 gouttes dont ~1 000 en mouvement) : orage sur une paroi verticale de 0,6 m
const wallMesh = grid(0.6, 100);
// décalage arbitraire : un plan pile sur une frontière de cases de la grille d'humidité (z = 0) est un cas dégénéré
for (let k = 2; k < wallMesh.positions.length; k += 3) wallMesh.positions[k] += 3e-4;
const wall = buildProxy(wallMesh);
console.log(`paroi : ${wall.nTris} triangles, ${wall.totalArea.toFixed(4)} m²`);
for (const rate of [40, 80, 160]) {
  const p: Partial<DropParams> = { ...PRESETS.storm, rainRate: rate, seed: 1, maxDrops: 16384 };
  measure(`orage, ${rate} gouttes/m²/s`, new DropSim(wall, p), 1200);
}
// beaucoup de gouttes en mouvement (accrochage faible) : coût par goutte mobile
for (const [pin, rate] of [[0.8, 800], [0.7, 1200]] as const) {
  const p: Partial<DropParams> = { ...PRESETS.storm, pinRadius: pin, rainRate: rate, seed: 1, maxDrops: 16384 };
  measure(`orage, pinRadius ${pin} mm, ${rate} gouttes/m²/s`, new DropSim(wall, p), 1200);
}

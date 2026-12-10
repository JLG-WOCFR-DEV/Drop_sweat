// Banc du solveur seul (étape 4.6) : même scénario en TypeScript (DropSim) et en WebAssembly (WasmDropSim), et
// écriture du scénario (proxy + paramètres) pour le banc natif Rust (cargo run --release --example bench).
// Usage : pnpm bench:sim [maillage.glb] [preset] [ticks]   (défaut : test-meshes/LeePerrySmith-m.glb sweat 4800)
import { writeFileSync } from 'node:fs';
import { buildProxy, DropSim, PRESETS, DEFAULT_PARAMS, type DropParams, type Proxy } from '../../packages/core/src/index.ts';
import { initSimWasm, WasmDropSim } from '../../packages/sim-wasm/src/index.ts';
import { createIO, listCandidates, pickSupport, readSupport, objectGravity } from '../bake-cli/src/gltf.ts';

const [file = 'test-meshes/LeePerrySmith-m.glb', preset = 'sweat', ticksArg = '4800'] = process.argv.slice(2);
const ticks = Number(ticksArg);
const io = await createIO();
const doc = await io.read(file);
const sup = pickSupport(listCandidates(doc));
const d = readSupport(sup);
const px = buildProxy({ positions: d.positions, indices: d.indices, uvs: d.uv0 ?? undefined });
const params: DropParams = { ...DEFAULT_PARAMS, ...PRESETS[preset], seed: 1, loopDuration: 20, gravity: objectGravity(sup.node) };
const P = 2400;

type Sim = { step(): void; resetForcing(): void; stateHash(): number; loopHash(): number; alive: number; dispose?(): void };
const best: Record<string, number> = {};
function run(name: string, sim: Sim) {
  const t0 = performance.now();
  for (let k = 0; k < ticks; k++) { if (k % P === 0) sim.resetForcing(); sim.step(); }
  const ms = performance.now() - t0;
  best[name] = Math.min(best[name] ?? Infinity, ms);
  console.log(`${name.padEnd(5)} ${ticks} ticks : ${(ms / 1000).toFixed(2)} s (${(ms / ticks).toFixed(3)} ms/tick), ${sim.alive} gouttes, état ${sim.stateHash().toString(16)}, boucle ${sim.loopHash().toString(16)}`);
  sim.dispose?.();
}

dumpScenario(px, params, ticks, 'crates/drop-sweat-sim/target/bench-scenario.bin');
await initSimWasm();
console.log(`${file} : ${px.nTris} triangles, preset ${preset} ; tours alternés (machine partagée : on garde le minimum)`);
const rounds = Number(process.env.ROUNDS ?? 3);
for (let r = 0; r < rounds; r++) {
  run('wasm', new WasmDropSim(px, params));
  run('ts', new DropSim(px, params));
}
console.log(`minimum : ${Object.entries(best).map(([k, v]) => `${k} ${(v / ticks).toFixed(3)} ms/tick`).join(', ')} ; ts / wasm = ${(best.ts / best.wasm).toFixed(2)}`);

function dumpScenario(px: Proxy, p: DropParams, ticks: number, out: string) {
  const b = px.bvh, nn = b.nodeCount;
  const parts: ArrayBufferView[] = [
    new Uint32Array([px.nVerts, px.nTris, nn, px.shells, ticks]), new Float64Array([px.totalArea]),
    px.pos, Uint32Array.from(px.tri), px.mask, px.nbTri, px.nbEdge, px.e1, px.e2, px.n, px.area, px.l1, px.x2, px.y2,
    px.edgeCos, px.edgeConvex, px.shell, b.bounds.subarray(0, nn * 6), b.left.subarray(0, nn), b.right.subarray(0, nn), b.triOrder,
  ];
  const mode = p.mode === 'sweat' ? 0 : p.mode === 'rain' ? 1 : 2;
  parts.push(new Float64Array([
    p.seed, ...p.gravity, p.maxDrops, p.contactAngle, mode, p.siteDensity, p.growthRate, p.siteDelayMin, p.siteDelayMax, p.rainRate,
    ...p.rainDir, p.rainRadiusMin, p.rainRadiusMax, p.pinRadius, p.wetPinScale, p.stopFactor, p.mobility, p.maxSpeed, p.velTau,
    p.wanderAmp, p.wanderFreq, p.wetAttract, ...p.wind, p.gustAmp, p.gustFreq, p.filmThickness, p.trailWidth, p.wetLossReduce,
    p.dryTime, p.wetCell, p.beadSpacingMin, p.beadSpacingMax, p.beadFraction, p.beadMinSpeed, p.evaporation, p.mergeFactor,
    p.hangRadius, p.detachFraction, p.edgeAngle, p.edgeEscapeSpeed, p.maxFallTime, p.landKeep, p.splashBeads, p.volMin, p.loopDuration,
  ]));
  const bytes = Buffer.concat(parts.map((a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength)));
  writeFileSync(out, bytes);
}

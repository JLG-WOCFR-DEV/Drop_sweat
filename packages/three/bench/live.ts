// Coût CPU du mode live (étape 4.5) : DropSweatLive.update à 60 images/s (2 ticks par image), support qui tourne.
// Usage : pnpm bench:live   (LeePerrySmith-m.glb lu dans test-meshes/ s'il est présent)
// Budget : 4 ms par image, la limite que le PLAN §7 fixe au solveur live du Studio sur le fil principal ;
// solveur ≤ 1,5 ms par tick (§11).
import { existsSync } from 'node:fs';
import {
  BufferGeometry, BufferAttribute, LatheGeometry, Mesh, MeshStandardMaterial, SkinnedMesh, Skeleton, Bone, Vector2, Vector3,
} from 'three/webgpu';
import { RUNNING } from '../../core/src/index.ts';
import { initSimWasm, WasmDropSim } from '../../sim-wasm/src/index.ts';
import { DropSweatLive, type DropSweatLiveOptions, type LiveSim } from '../src/index.ts';

const MESH = new URL('../../../test-meshes/LeePerrySmith-m.glb', import.meta.url);
const useWasm = process.argv.includes('--wasm');
if (useWasm) await initSimWasm();

function bench<S extends LiveSim>(name: string, live: DropSweatLive<S>, move: (t: number) => void, warmup = 20, frames = 1200, dt = 1 / 60) {
  let t = 0;
  for (let i = 0, n = Math.round(warmup / dt); i < n; i++) { t += dt; move(t); live.host.updateMatrixWorld(); live.update(dt); }
  const ms: number[] = [];
  let pose = 0, step = 0, fill = 0, inst = 0, alive = 0, run = 0, over = 0, rainMs = 0;
  const rb0 = live.stats.rainRebuilds;
  for (let i = 0; i < frames; i++) {
    t += dt; move(t); live.host.updateMatrixWorld();
    const t0 = performance.now();
    live.update(dt);
    const d = performance.now() - t0;
    rainMs += live.stats.rainMs;
    ms.push(d);
    if (d > 4) over++;
    const s = live.stats;
    pose += s.poseMs; step += s.stepMs; fill += s.fillMs; inst += s.instances; alive += s.alive;
    for (let k = 0; k < live.sim.used; k++) if (live.sim.state[k] === RUNNING) run++;
  }
  ms.sort((a, b) => a - b);
  const mean = ms.reduce((a, b) => a + b, 0) / frames;
  console.log(
    `${name.padEnd(34)} ${live.proxy.nTris.toString().padStart(6)} tri  ${(alive / frames).toFixed(0).padStart(5)} gouttes (${(run / frames).toFixed(0).padStart(4)} coulent)  ` +
    `${(inst / frames).toFixed(0).padStart(5)} inst  image ${mean.toFixed(3)} ms (p99 ${ms[Math.floor(frames * 0.99)].toFixed(3)})  ` +
    `pose ${(pose / frames).toFixed(3)}  ticks ${(step / frames).toFixed(3)} (${(step / frames / 2).toFixed(3)}/tick)  remplissage ${(fill / frames).toFixed(3)}  > 4 ms : ${over}`,
  );
  const rbn = live.stats.rainRebuilds - rb0;
  if (rbn) console.log(`${''.padEnd(34)} pluie : ${rbn} recalculs d'exposition en ${frames} images (un toutes les ${(frames / rbn).toFixed(0)} images), ${(rainMs / frames).toFixed(3)} ms par image en moyenne`);
  live.dispose();
}

const base: DropSweatLiveOptions<LiveSim> = {
  lod: { force: 0 }, maxStepMs: 1e9, wetRes: 512,
  ...(useWasm ? { createSim: (px, p) => new WasmDropSim(px, p) } : {}),
};

// canette de l'exemple (live.html)
{
  const profile = [[0, 0], [0.024, 0], [0.029, 0.002], [0.0325, 0.008], [0.033, 0.014], [0.033, 0.104], [0.031, 0.112], [0.028, 0.118], [0.027, 0.122], [0, 0.122]]
    .map(([r, y]) => new Vector2(r, y - 0.061));
  const host = new Mesh(new LatheGeometry(profile, 64), new MeshStandardMaterial());
  const live = new DropSweatLive(host, { ...base, preset: 'condensation', params: { growthRate: 2.5e-9, siteDelayMin: 0, siteDelayMax: 3, seed: 3 } });
  bench('canette, condensation, balancement', live, (t) => host.rotation.set(0.25 * Math.sin(0.31 * t + 1), 0, 0.85 * Math.sin(0.5 * t)));
}

if (existsSync(MESH)) {
  const { createIO, listCandidates, pickSupport, readSupport } = await import('../../../tools/bake-cli/src/gltf.ts');
  const doc = await (await createIO()).read(MESH.pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  const data = readSupport(pickSupport(listCandidates(doc)));
  const geo = () => {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(data.positions.slice(), 3));
    if (data.indices) g.setIndex(new BufferAttribute(data.indices.slice(), 1));
    if (data.uv0) g.setAttribute('uv', new BufferAttribute(data.uv0.slice(), 2));
    return g;
  };
  const sweat: DropSweatLiveOptions<LiveSim> = { ...base, preset: 'sweat', params: { growthRate: 1.5e-9, seed: 5 } };
  {
    const host = new Mesh(geo(), new MeshStandardMaterial());
    bench('Lee, sueur, tête qui tourne', new DropSweatLive(host, sweat), (t) => host.rotation.set(0.4 * Math.sin(0.7 * t), 0.6 * Math.sin(0.4 * t), 0));
  }
  {
    const host = new Mesh(geo(), new MeshStandardMaterial());
    const rain: DropSweatLiveOptions<LiveSim> = { ...base, preset: 'lightRain', params: { seed: 5 }, worldRainDirection: new Vector3(0, -1, 0) };
    bench('Lee, pluie légère, tête qui tourne', new DropSweatLive(host, rain), (t) => host.rotation.set(0.4 * Math.sin(0.7 * t), 0.6 * Math.sin(0.4 * t), 0));
  }
  {
    // squelette de deux os (cou, tête) : poids selon la hauteur, la tête se penche
    const g = geo(), pos = g.getAttribute('position'), n = pos.count;
    g.computeBoundingBox();
    const y0 = g.boundingBox!.min.y, y1 = g.boundingBox!.max.y;
    const si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const w = Math.min(1, Math.max(0, ((pos.getY(i) - y0) / (y1 - y0) - 0.2) / 0.4));
      si[i * 4] = 0; si[i * 4 + 1] = 1; sw[i * 4] = 1 - w; sw[i * 4 + 1] = w;
    }
    g.setAttribute('skinIndex', new BufferAttribute(si, 4));
    g.setAttribute('skinWeight', new BufferAttribute(sw, 4));
    const b0 = new Bone(), b1 = new Bone();
    b0.position.y = y0; b1.position.y = (y1 - y0) * 0.4; b0.add(b1);
    const host = new SkinnedMesh(g, new MeshStandardMaterial());
    host.add(b0); host.bind(new Skeleton([b0, b1]));
    bench('Lee skinné (2 os), sueur, se penche', new DropSweatLive(host, sweat), (t) => { b1.rotation.set(0.5 * Math.sin(0.9 * t), 0, 0.3 * Math.sin(0.6 * t)); });
  }
} else console.log(`(${MESH.pathname} absent : cas LeePerrySmith ignorés)`);

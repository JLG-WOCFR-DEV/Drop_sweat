import * as THREE from 'three/webgpu';
import { buildProxy, DropSim, DEAD, RUNNING, hash32, type DropParams, type Proxy } from '@drop-sweat/core';
import { WetMapRasterizer } from '@drop-sweat/bake';
import type { DropField } from '@drop-sweat/three';
import type { TestScene } from './scenes.ts';

export interface LiveSim { proxy: Proxy; sim: DropSim; raster: WetMapRasterizer; }

export function proxyFromGeometry(g: THREE.BufferGeometry): Proxy {
  const pos = g.getAttribute('position').array as Float32Array;
  const uv = g.getAttribute('uv')?.array as Float32Array | undefined;
  return buildProxy({ positions: pos, indices: g.index ? (g.index.array as Uint32Array) : undefined, uvs: uv });
}

export function createLiveSim(ts: TestScene, proxy: Proxy, params: Partial<DropParams>, wetRes: number): LiveSim {
  const sim = new DropSim(proxy, params);
  const raster = new WetMapRasterizer(proxy, wetRes, wetRes, 0.002);
  sim.listener = { onDeposit: (x, y, z, r, tick) => raster.deposit(x, y, z, r, tick / 120) };
  void ts;
  return { proxy, sim, raster };
}

const P = [0, 0, 0], A = [0, 0, 0];
/** Remplit le DropField à partir de l'état live du solveur. */
export function fillFromSim(sim: DropSim, field: DropField, intensity: number): number {
  const px = sim.px, N = sim.vertexNormal;
  let n = 0;
  const max = field.maxInstances;
  for (let i = 0; i < sim.used && n < max; i++) {
    if (sim.state[i] === DEAD) continue;
    const rank = sim.rank[i];
    if (rank >= intensity) continue;
    const fade = Math.min(1, (intensity - rank) / 0.05);
    const t = sim.tri[i], u = sim.u[i], v = sim.v[i], w = 1 - u - v;
    sim.position(i, P);
    const a3 = px.tri[t * 3] * 3, b3 = px.tri[t * 3 + 1] * 3, c3 = px.tri[t * 3 + 2] * 3;
    let nx = w * N[a3] + u * N[b3] + v * N[c3], ny = w * N[a3 + 1] + u * N[b3 + 1] + v * N[c3 + 1], nz = w * N[a3 + 2] + u * N[b3 + 2] + v * N[c3 + 2];
    const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
    const vx = sim.vel[i * 3], vy = sim.vel[i * 3 + 1], vz = sim.vel[i * 3 + 2];
    const sp = Math.hypot(vx, vy, vz);
    let dx = vx, dy = vy, dz = vz;
    if (sp < 1e-6) { dx = 0; dy = -1; dz = 0; }
    const running = sim.state[i] === RUNNING;
    const a = sim.radiusOf(sim.vol[i]);
    const seed = (hash32(sim.id[i]) & 0xffff) / 65535;
    field.set(n++, P[0], P[1], P[2], a, nx, ny, nz, running ? 1 + Math.min(2.2, sp / 0.08) : 1, dx, dy, dz, sim.pend[i], fade, 0, seed, running ? Math.min(0.45, sp * 3) : 0);
  }
  for (let k = 0; k < sim.arcUsed && n < max; k++) {
    if (!sim.arcAlive[k]) continue;
    const rank = sim.arcRank[k];
    if (rank >= intensity) continue;
    sim.arcPosition(k, sim.tick + 1, P);
    sim.arcPosition(k, sim.tick, A);
    const vx = (P[0] - A[0]) * 120, vy = (P[1] - A[1]) * 120, vz = (P[2] - A[2]) * 120;
    const sp = Math.hypot(vx, vy, vz) || 1;
    const r = Math.cbrt((3 * sim.arcVol[k]) / (4 * Math.PI));
    field.set(n++, A[0], A[1], A[2], r, vx / sp, vy / sp, vz / sp, 1 + Math.min(1.5, sp * 0.4), 1, 0, 0, 0, 1, 1, (hash32(sim.arcId[k]) & 0xffff) / 65535, 0);
  }
  field.commit(n);
  return n;
}

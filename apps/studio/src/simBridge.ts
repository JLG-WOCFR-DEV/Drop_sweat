import type * as THREE from 'three/webgpu';
import { buildProxy, DropSim, type DropParams, type Proxy } from '@drop-sweat/core';
import { WetMapRasterizer, MergeBlend } from '@drop-sweat/bake';
import type { TestScene } from './scenes.ts';

export interface LiveSim { proxy: Proxy; sim: DropSim; raster: WetMapRasterizer; blend: MergeBlend; }

export function proxyFromGeometry(g: THREE.BufferGeometry, uvChannel: 0 | 1 = 0): Proxy {
  const pos = g.getAttribute('position').array as Float32Array;
  const uv = g.getAttribute(uvChannel ? 'uv1' : 'uv')?.array as Float32Array | undefined;
  return buildProxy({ positions: pos, indices: g.index ? (g.index.array as Uint32Array) : undefined, uvs: uv });
}

export function createLiveSim(ts: TestScene, proxy: Proxy, params: Partial<DropParams>, wetRes: number): LiveSim {
  const sim = new DropSim(proxy, params);
  const raster = new WetMapRasterizer(proxy, wetRes, wetRes, 0.002);
  // transition d'absorption des fusions, la même que les clés du bake
  const blend = new MergeBlend(sim, sim.p.mergeBlend);
  sim.listener = blend.listener({ onDeposit: (x, y, z, r, tick) => raster.deposit(x, y, z, r, tick / 120) });
  void ts;
  return { proxy, sim, raster, blend };
}

// PosedProxy et fillFromSim : dans @drop-sweat/three depuis l'étape 4.5 (mode live), partagés avec DropSweatLive.
export { PosedProxy, fillFromSim } from '@drop-sweat/three';

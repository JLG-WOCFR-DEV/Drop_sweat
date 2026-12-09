import * as THREE from 'three/webgpu';
import { buildProxy, DropSim, DEAD, RUNNING, hash32, type DropParams, type Proxy } from '@drop-sweat/core';
import { WetMapRasterizer } from '@drop-sweat/bake';
import type { DropField } from '@drop-sweat/three';
import type { TestScene } from './scenes.ts';

export interface LiveSim { proxy: Proxy; sim: DropSim; raster: WetMapRasterizer; }

export function proxyFromGeometry(g: THREE.BufferGeometry, uvChannel: 0 | 1 = 0): Proxy {
  const pos = g.getAttribute('position').array as Float32Array;
  const uv = g.getAttribute(uvChannel ? 'uv1' : 'uv')?.array as Float32Array | undefined;
  return buildProxy({ positions: pos, indices: g.index ? (g.index.array as Uint32Array) : undefined, uvs: uv });
}

export function createLiveSim(ts: TestScene, proxy: Proxy, params: Partial<DropParams>, wetRes: number): LiveSim {
  const sim = new DropSim(proxy, params);
  const raster = new WetMapRasterizer(proxy, wetRes, wetRes, 0.002);
  sim.listener = { onDeposit: (x, y, z, r, tick) => raster.deposit(x, y, z, r, tick / 120) };
  void ts;
  return { proxy, sim, raster };
}

/**
 * Pose courante du proxy (support animé, étape 4.2) pour l'affichage live : le solveur reste dans la géométrie de
 * repos, les gouttes sont dessinées sur la surface déformée (même règle que le lecteur : barycentre des sommets
 * déformés, normales de sommet recalculées, direction de glisse portée par le repère déformé du triangle).
 */
export class PosedProxy {
  readonly pos: Float32Array;
  readonly vn: Float64Array;
  readonly px: Proxy;
  constructor(px: Proxy) {
    this.px = px;
    this.pos = Float32Array.from(px.pos);
    this.vn = new Float64Array(px.nVerts * 3);
  }
  /** à appeler après chaque écriture de `pos` */
  update(): void {
    const px = this.px, P = this.pos, N = this.vn;
    N.fill(0);
    for (let t = 0; t < px.nTris; t++) {
      const a = px.tri[t * 3] * 3, b = px.tri[t * 3 + 1] * 3, c = px.tri[t * 3 + 2] * 3;
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
      const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; // pondérée par l'aire
      for (const o of [a, b, c]) { N[o] += nx; N[o + 1] += ny; N[o + 2] += nz; }
    }
    for (let v = 0; v < px.nVerts; v++) {
      const l = Math.hypot(N[v * 3], N[v * 3 + 1], N[v * 3 + 2]) || 1;
      N[v * 3] /= l; N[v * 3 + 1] /= l; N[v * 3 + 2] /= l;
    }
  }
  /** vecteur tangent du repère de repos du triangle `t` → repère déformé */
  tangent(t: number, x: number, y: number, z: number, out: number[]): void {
    const px = this.px, P = this.pos, o = t * 3;
    const ca = x * px.e1[o] + y * px.e1[o + 1] + z * px.e1[o + 2], cb = x * px.e2[o] + y * px.e2[o + 1] + z * px.e2[o + 2];
    const a = px.tri[o] * 3, b = px.tri[o + 1] * 3, c = px.tri[o + 2] * 3;
    let ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const ul = Math.hypot(ux, uy, uz) || 1, nl = Math.hypot(nx, ny, nz) || 1;
    ux /= ul; uy /= ul; uz /= ul; nx /= nl; ny /= nl; nz /= nl;
    const e2x = ny * uz - nz * uy, e2y = nz * ux - nx * uz, e2z = nx * uy - ny * ux;
    out[0] = ca * ux + cb * e2x; out[1] = ca * uy + cb * e2y; out[2] = ca * uz + cb * e2z;
  }
  /** déplacement (déformé − repos) du point (t, u, v) */
  offset(t: number, u: number, v: number, out: number[]): void {
    const px = this.px, P = this.pos, R = px.pos, w = 1 - u - v;
    const a = px.tri[t * 3] * 3, b = px.tri[t * 3 + 1] * 3, c = px.tri[t * 3 + 2] * 3;
    for (let k = 0; k < 3; k++) out[k] = w * (P[a + k] - R[a + k]) + u * (P[b + k] - R[b + k]) + v * (P[c + k] - R[c + k]);
  }
}

const P = [0, 0, 0], A = [0, 0, 0], D = [0, 0, 0];
/** Remplit le DropField à partir de l'état live du solveur (sur la pose courante si `posed`). */
export function fillFromSim(sim: DropSim, field: DropField, intensity: number, posed: PosedProxy | null = null): number {
  const px = sim.px, N = posed ? posed.vn : sim.vertexNormal;
  let n = 0;
  const max = field.maxInstances;
  for (let i = 0; i < sim.used && n < max; i++) {
    if (sim.state[i] === DEAD) continue;
    const rank = sim.rank[i];
    if (rank >= intensity) continue;
    const fade = Math.min(1, (intensity - rank) / 0.05);
    const t = sim.tri[i], u = sim.u[i], v = sim.v[i], w = 1 - u - v;
    sim.position(i, P);
    if (posed) { posed.offset(t, u, v, D); P[0] += D[0]; P[1] += D[1]; P[2] += D[2]; }
    const a3 = px.tri[t * 3] * 3, b3 = px.tri[t * 3 + 1] * 3, c3 = px.tri[t * 3 + 2] * 3;
    let nx = w * N[a3] + u * N[b3] + v * N[c3], ny = w * N[a3 + 1] + u * N[b3 + 1] + v * N[c3 + 1], nz = w * N[a3 + 2] + u * N[b3 + 2] + v * N[c3 + 2];
    const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
    let vx = sim.vel[i * 3], vy = sim.vel[i * 3 + 1], vz = sim.vel[i * 3 + 2];
    if (posed) { posed.tangent(t, vx, vy, vz, D); vx = D[0]; vy = D[1]; vz = D[2]; }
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
    // arc : suit le déplacement de son triangle de départ (comme l'ancre d'un arc du fichier)
    if (posed) { posed.offset(sim.arcTri[k], 1 / 3, 1 / 3, D); A[0] += D[0]; A[1] += D[1]; A[2] += D[2]; }
    field.set(n++, A[0], A[1], A[2], r, vx / sp, vy / sp, vz / sp, 1 + Math.min(1.5, sp * 0.4), 1, 0, 0, 0, 1, 1, (hash32(sim.arcId[k]) & 0xffff) / 65535, 0);
  }
  field.commit(n);
  return n;
}

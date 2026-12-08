import { hash32 } from './rng.ts';

/** Bruit de valeur 3D sur treillis entier, dans [−1, 1] (PLAN §4.1). */
export function valueNoise3(x: number, y: number, z: number, seed: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy), sz = fz * fz * (3 - 2 * fz);
  const v = (i: number, j: number, k: number) => (hash32(ix + i, iy + j, iz + k, seed) / 4294967296) * 2 - 1;
  const x00 = v(0, 0, 0) + (v(1, 0, 0) - v(0, 0, 0)) * sx;
  const x10 = v(0, 1, 0) + (v(1, 1, 0) - v(0, 1, 0)) * sx;
  const x01 = v(0, 0, 1) + (v(1, 0, 1) - v(0, 0, 1)) * sx;
  const x11 = v(0, 1, 1) + (v(1, 1, 1) - v(0, 1, 1)) * sx;
  const y0 = x00 + (x10 - x00) * sy;
  const y1 = x01 + (x11 - x01) * sy;
  return y0 + (y1 - y0) * sz;
}

/** Bruit 1D périodique : période `period` (entier de cases de treillis). */
export function periodicNoise1(t: number, period: number, seed: number): number {
  const it = Math.floor(t), f = t - it;
  const p = Math.max(1, Math.floor(period + 0.5));
  const i0 = ((it % p) + p) % p, i1 = (i0 + 1) % p;
  const s = f * f * (3 - 2 * f);
  const a = (hash32(i0, seed, 77) / 4294967296) * 2 - 1;
  const b = (hash32(i1, seed, 77) / 4294967296) * 2 - 1;
  return a + (b - a) * s;
}

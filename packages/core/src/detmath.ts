/**
 * Fonctions mathématiques déterministes (PLAN §4.1) : uniquement + − × ÷ et sqrt,
 * dans un ordre fixe, donc même résultat au bit près sur tous les moteurs JavaScript
 * et dans le portage C++ (sans contraction FMA).
 */
const PIO2_HI = 1.5707963267341256;
const PIO2_LO = 6.077100506506192e-11;
export const D_PI = 3.141592653589793;
const LN2_HI = 0.6931471803691238;
const LN2_LO = 1.9082149292705877e-10;
const INV_LN2 = 1.4426950408889634;

function sinPoly(r: number): number {
  const r2 = r * r;
  // Taylor jusqu'à r^19 (|r| ≤ π/4)
  let p = -1 / 121645100408832000;
  p = p * r2 + 1 / 355687428096000;
  p = p * r2 - 1 / 1307674368000;
  p = p * r2 + 1 / 6227020800;
  p = p * r2 - 1 / 39916800;
  p = p * r2 + 1 / 362880;
  p = p * r2 - 1 / 5040;
  p = p * r2 + 1 / 120;
  p = p * r2 - 1 / 6;
  return r + r * r2 * p;
}
function cosPoly(r: number): number {
  const r2 = r * r;
  let p = 1 / 6402373705728000;
  p = p * r2 - 1 / 20922789888000;
  p = p * r2 + 1 / 87178291200;
  p = p * r2 - 1 / 479001600;
  p = p * r2 + 1 / 3628800;
  p = p * r2 - 1 / 40320;
  p = p * r2 + 1 / 720;
  p = p * r2 - 1 / 24;
  p = p * r2 + 1 / 2;
  return 1 - r2 * p;
}
function reduce(x: number): [number, number] {
  const k = Math.floor(x / (PIO2_HI + PIO2_LO) + 0.5);
  const r = (x - k * PIO2_HI) - k * PIO2_LO;
  return [r, ((k % 4) + 4) % 4];
}
export function dSin(x: number): number {
  const [r, q] = reduce(x);
  switch (q) { case 0: return sinPoly(r); case 1: return cosPoly(r); case 2: return -sinPoly(r); default: return -cosPoly(r); }
}
export function dCos(x: number): number {
  const [r, q] = reduce(x);
  switch (q) { case 0: return cosPoly(r); case 1: return -sinPoly(r); case 2: return -cosPoly(r); default: return sinPoly(r); }
}
export function dTan(x: number): number { return dSin(x) / dCos(x); }

export function dExp(x: number): number {
  if (x > 709) return Infinity;
  if (x < -745) return 0;
  const k = Math.floor(x * INV_LN2 + 0.5);
  const r = (x - k * LN2_HI) - k * LN2_LO;
  // Taylor jusqu'à r^14 (|r| ≤ ln2/2)
  let p = 1 / 87178291200;
  p = p * r + 1 / 6227020800;
  p = p * r + 1 / 479001600;
  p = p * r + 1 / 39916800;
  p = p * r + 1 / 3628800;
  p = p * r + 1 / 362880;
  p = p * r + 1 / 40320;
  p = p * r + 1 / 5040;
  p = p * r + 1 / 720;
  p = p * r + 1 / 120;
  p = p * r + 1 / 24;
  p = p * r + 1 / 6;
  p = p * r + 1 / 2;
  p = p * r + 1;
  let y = 1 + r * p;
  // y × 2^k par multiplications exactes
  let e = k;
  while (e > 0) { y *= 2; e--; }
  while (e < 0) { y *= 0.5; e++; }
  return y;
}

export function dCbrt(x: number): number {
  if (x === 0 || !Number.isFinite(x)) return x;
  const neg = x < 0;
  let m = neg ? -x : x;
  let f = 1;
  // ramener m dans [1, 8)
  while (m >= 8) { m /= 8; f *= 2; }
  while (m < 1) { m *= 8; f /= 2; }
  let y = 1 + (m - 1) / 7; // estimation grossière dans [1, 2)
  for (let i = 0; i < 7; i++) y = y - (y * y * y - m) / (3 * y * y);
  const r = y * f;
  return neg ? -r : r;
}

function atanSmall(x: number): number {
  // |x| ≤ ~0.21 : série de Taylor jusqu'à x^31
  const x2 = x * x;
  let p = -1 / 31;
  for (let n = 29; n >= 3; n -= 2) p = p * x2 + ((n >> 1) % 2 === 0 ? 1 / n : -1 / n);
  return x + x * x2 * p;
}
export function dAtan(x: number): number {
  if (x !== x) return x;
  const neg = x < 0;
  let a = neg ? -x : x;
  let off = 0;
  if (a > 1) { a = 1 / a; off = 1; }
  // deux réductions : atan(a) = 2 atan(a / (1 + sqrt(1 + a²)))
  a = a / (1 + Math.sqrt(1 + a * a));
  a = a / (1 + Math.sqrt(1 + a * a));
  let r = 4 * atanSmall(a);
  if (off) r = (PIO2_HI + PIO2_LO) - r;
  return neg ? -r : r;
}
export function dAtan2(y: number, x: number): number {
  if (x > 0) return dAtan(y / x);
  if (x < 0) return y >= 0 ? dAtan(y / x) + D_PI : dAtan(y / x) - D_PI;
  if (y > 0) return D_PI / 2;
  if (y < 0) return -D_PI / 2;
  return 0;
}

/** Générateur déterministe xoshiro128** initialisé par splitmix32 (PLAN §4.1). */
export function splitmix32(a: number): number {
  a = (a + 0x9e3779b9) | 0;
  let t = a ^ (a >>> 16);
  t = Math.imul(t, 0x21f0aaad);
  t = t ^ (t >>> 15);
  t = Math.imul(t, 0x735a2d97);
  return (t ^ (t >>> 15)) >>> 0;
}

export class Rng {
  private s0 = 0; private s1 = 0; private s2 = 0; private s3 = 0;
  constructor(seed: number, stream = 0) { this.reset(seed, stream); }
  reset(seed: number, stream = 0): void {
    let x = (seed ^ Math.imul(stream + 1, 0x9e3779b1)) >>> 0;
    x = splitmix32(x); this.s0 = x;
    x = splitmix32(x); this.s1 = x;
    x = splitmix32(x); this.s2 = x;
    x = splitmix32(x); this.s3 = x;
    if ((this.s0 | this.s1 | this.s2 | this.s3) === 0) this.s0 = 1;
  }
  nextU32(): number {
    const s1 = this.s1;
    const r = Math.imul(rotl(Math.imul(s1, 5), 7), 9) >>> 0;
    const t = s1 << 9;
    this.s2 ^= this.s0; this.s3 ^= this.s1; this.s1 ^= this.s2; this.s0 ^= this.s3;
    this.s2 ^= t; this.s3 = rotl(this.s3, 11);
    return r;
  }
  /** flottant uniforme dans [0, 1) sur 24 bits */
  float(): number { return (this.nextU32() >>> 8) / 16777216; }
  range(a: number, b: number): number { return a + (b - a) * this.float(); }
  int(n: number): number { return Math.floor(this.float() * n); }
  /** état sérialisable (pour les hachages) */
  state(): [number, number, number, number] { return [this.s0 >>> 0, this.s1 >>> 0, this.s2 >>> 0, this.s3 >>> 0]; }
}
function rotl(x: number, k: number): number { return (x << k) | (x >>> (32 - k)); }

/** Hachage entier 32 bits de plusieurs entiers (bruit, tirages par site). */
export function hash32(a: number, b = 0, c = 0, d = 0): number {
  let h = splitmix32(a | 0);
  h = splitmix32((h ^ b) | 0);
  h = splitmix32((h ^ c) | 0);
  h = splitmix32((h ^ d) | 0);
  return h;
}

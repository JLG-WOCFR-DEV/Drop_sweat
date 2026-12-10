//! Portage de packages/core/src/rng.ts (xoshiro128** initialisé par splitmix32, hachage entier).

#[inline(always)]
pub fn splitmix32(a: u32) -> u32 {
    let a = a.wrapping_add(0x9e3779b9);
    let mut t = a ^ (a >> 16);
    t = t.wrapping_mul(0x21f0aaad);
    t ^= t >> 15;
    t = t.wrapping_mul(0x735a2d97);
    t ^ (t >> 15)
}

/// hash32(a, b, c, d) : arguments déjà ramenés en entiers 32 bits (ToInt32).
#[inline(always)]
pub fn hash32(a: i32, b: i32, c: i32, d: i32) -> u32 {
    let mut h = splitmix32(a as u32);
    h = splitmix32(h ^ b as u32);
    h = splitmix32(h ^ c as u32);
    h = splitmix32(h ^ d as u32);
    h
}

#[derive(Clone)]
pub struct Rng { s0: u32, s1: u32, s2: u32, s3: u32 }

impl Rng {
    pub fn new(seed: i32, stream: i32) -> Rng { let mut r = Rng { s0: 0, s1: 0, s2: 0, s3: 0 }; r.reset(seed, stream); r }
    pub fn reset(&mut self, seed: i32, stream: i32) {
        let mut x = (seed as u32) ^ ((stream.wrapping_add(1)) as u32).wrapping_mul(0x9e3779b1);
        x = splitmix32(x); self.s0 = x;
        x = splitmix32(x); self.s1 = x;
        x = splitmix32(x); self.s2 = x;
        x = splitmix32(x); self.s3 = x;
        if (self.s0 | self.s1 | self.s2 | self.s3) == 0 { self.s0 = 1; }
    }
    #[inline(always)]
    pub fn next_u32(&mut self) -> u32 {
        let s1 = self.s1;
        let r = s1.wrapping_mul(5).rotate_left(7).wrapping_mul(9);
        let t = s1 << 9;
        self.s2 ^= self.s0; self.s3 ^= self.s1; self.s1 ^= self.s2; self.s0 ^= self.s3;
        self.s2 ^= t; self.s3 = self.s3.rotate_left(11);
        r
    }
    #[inline(always)]
    pub fn float(&mut self) -> f64 { (self.next_u32() >> 8) as f64 / 16777216.0 }
    #[inline(always)]
    pub fn range(&mut self, a: f64, b: f64) -> f64 { a + (b - a) * self.float() }
    pub fn state(&self) -> [u32; 4] { [self.s0, self.s1, self.s2, self.s3] }
}

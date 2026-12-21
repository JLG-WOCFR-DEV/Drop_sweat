//! Portage de packages/core/src/sim/wetgrid.ts : grille d'humidité clairsemée en briques de 4×4×4 cases.
#![allow(clippy::manual_clamp, clippy::too_many_arguments, clippy::neg_cmp_op_on_partial_ord)]
use crate::at;
use crate::js::{jmax, jmin, ti32};

const BRICK: usize = 64;
pub const NEVER: i32 = i32::MIN;

pub struct WetGrid {
    pub cell: f64,
    pub dry_time: f64,
    pub size: i32,
    pub bricks: i32,
    cap: usize,
    min_cap: usize,
    mask: u32,
    keys: Vec<i32>,
    tk: Vec<i32>,
    rec: bool,
    p1: Vec<i32>,
    p2: Vec<i32>,
    dt: f64,
    lbx: i32, lby: i32, lbz: i32, lslot: i32,
}

#[inline(always)]
fn bh(x: i32, y: i32, z: i32) -> u32 {
    let mut h = (x as u32).wrapping_mul(0x8da6b343) ^ (y as u32).wrapping_mul(0xd8163841) ^ (z as u32).wrapping_mul(0xcb1ab31f);
    h ^= h >> 16; h = h.wrapping_mul(0x85ebca6b); h ^= h >> 13; h = h.wrapping_mul(0xc2b2ae35); h ^= h >> 16;
    h
}

#[inline(always)]
fn local(ix: i32, iy: i32, iz: i32) -> usize { (((ix & 3) << 4) | ((iy & 3) << 2) | (iz & 3)) as usize }

impl WetGrid {
    pub fn new(cell: f64, dt: f64, dry_time: f64, record: bool) -> WetGrid {
        let cap = 1usize << 10;
        WetGrid {
            cell, dry_time, size: 0, bricks: 0, cap, min_cap: cap, mask: (cap - 1) as u32,
            keys: vec![0; cap * 4], tk: vec![NEVER; cap * BRICK], rec: record,
            p1: if record { vec![-1; cap * BRICK] } else { Vec::new() },
            p2: if record { vec![-1; cap * BRICK] } else { Vec::new() },
            dt, lbx: 0x7fffffff, lby: 0, lbz: 0, lslot: -1,
        }
    }

    #[inline(always)]
    fn find(&mut self, x: i32, y: i32, z: i32) -> i32 {
        if x == self.lbx && y == self.lby && z == self.lbz { return self.lslot; }
        let mut i = (bh(x, y, z) & self.mask) as usize;
        let k = &self.keys;
        while at!(*k, i * 4 + 3) != 0 {
            if at!(*k, i * 4) == x && at!(*k, i * 4 + 1) == y && at!(*k, i * 4 + 2) == z {
                self.lbx = x; self.lby = y; self.lbz = z; self.lslot = i as i32;
                return i as i32;
            }
            i = (i + 1) & self.mask as usize;
        }
        -1 - i as i32
    }

    fn grow(&mut self, tick: i32) {
        let o_keys = std::mem::take(&mut self.keys);
        let o_tk = std::mem::take(&mut self.tk);
        let o_p1 = std::mem::take(&mut self.p1);
        let o_p2 = std::mem::take(&mut self.p2);
        let o_cap = self.cap;
        let k = self.dt / self.dry_time;
        let mut cap = o_cap * 2;
        if !self.rec {
            let mut live = 0usize;
            for b in 0..o_cap {
                if o_keys[b * 4 + 3] == 0 { continue; }
                let o = b * BRICK;
                for c in 0..BRICK {
                    if o_tk[o + c] != NEVER && 1.0 - (tick as f64 - o_tk[o + c] as f64) * k > 0.0 { live += 1; break; }
                }
            }
            cap = self.min_cap;
            while live * 10 > cap * 2 { cap *= 2; }
        }
        self.cap = cap; self.mask = (cap - 1) as u32; self.size = 0; self.bricks = 0; self.lbx = 0x7fffffff; self.lslot = -1;
        self.keys = vec![0; cap * 4]; self.tk = vec![NEVER; cap * BRICK];
        if self.rec { self.p1 = vec![-1; cap * BRICK]; self.p2 = vec![-1; cap * BRICK]; }
        for b in 0..o_cap {
            if o_keys[b * 4 + 3] == 0 { continue; }
            let o = b * BRICK;
            let mut n = 0;
            for c in 0..BRICK {
                if o_tk[o + c] == NEVER { continue; }
                if !self.rec && 1.0 - (tick as f64 - o_tk[o + c] as f64) * k <= 0.0 { continue; }
                n += 1;
            }
            if n == 0 && !self.rec { continue; }
            let f = (-1 - self.find(o_keys[b * 4], o_keys[b * 4 + 1], o_keys[b * 4 + 2])) as usize;
            self.set_key(f, o_keys[b * 4], o_keys[b * 4 + 1], o_keys[b * 4 + 2]);
            let d = f * BRICK;
            for c in 0..BRICK {
                let t = o_tk[o + c];
                if t == NEVER || (!self.rec && 1.0 - (tick as f64 - t as f64) * k <= 0.0) { continue; }
                self.tk[d + c] = t; self.size += 1;
                if self.rec { self.p1[d + c] = o_p1[o + c]; self.p2[d + c] = o_p2[o + c]; }
            }
        }
    }

    #[inline(always)]
    fn set_key(&mut self, i: usize, x: i32, y: i32, z: i32) {
        let k = &mut self.keys; k[i * 4] = x; k[i * 4 + 1] = y; k[i * 4 + 2] = z; k[i * 4 + 3] = 1;
        self.bricks += 1;
    }

    /// Humidité au point (x, y, z) à l'instant `tick`.
    #[inline]
    pub fn sample(&mut self, x: f64, y: f64, z: f64, tick: i32) -> f64 {
        let c = self.cell;
        let ix = ti32((x / c).floor()); let iy = ti32((y / c).floor()); let iz = ti32((z / c).floor());
        let s = self.find(ix >> 2, iy >> 2, iz >> 2);
        if s < 0 { return 0.0; }
        let i = s as usize * BRICK + local(ix, iy, iz);
        let t = at!(self.tk, i);
        if t == NEVER { return 0.0; }
        let w = 1.0 - ((tick as f64 - t as f64) * self.dt) / self.dry_time;
        if w <= 0.0 { 0.0 } else if w >= 1.0 { 1.0 } else { w }
    }

    pub fn deposit(&mut self, x: f64, y: f64, z: f64, r: f64, tick: i32, nx: f64, ny: f64, nz: f64) {
        self.deposit_segment(x, y, z, x, y, z, r, tick, nx, ny, nz);
    }

    /// Mouille la capsule de rayon r autour du segment [a, b] (voir wetgrid.ts).
    pub fn deposit_segment(&mut self, ax: f64, ay: f64, az: f64, bx: f64, by: f64, bz: f64, r: f64, tick: i32, nx: f64, ny: f64, nz: f64) {
        let c = self.cell;
        let a = [ax, ay, az];
        let e = [bx - ax, by - ay, bz - az];
        let nn = [nx, ny, nz];
        let mut lo_i = [0i32; 3]; let mut hi_i = [0i32; 3];
        for k in 0..3 {
            let lo = jmin(a[k], a[k] + e[k]); let hi = jmax(a[k], a[k] + e[k]);
            lo_i[k] = ti32(((lo - r) / c).floor()); hi_i[k] = ti32(((hi + r) / c).floor());
        }
        let anx = nx.abs(); let any = ny.abs(); let anz = nz.abs();
        let slab = 0.5 * c * (anx + any + anz);
        let wa = if anz >= anx && anz >= any { 2 } else if any >= anx { 1 } else { 0 };
        let ua = if wa == 0 { 1 } else { 0 }; let va = if wa == 2 { 1 } else { 2 };
        let use_n = slab > 0.0 && nn[wa].abs() > 1e-6;
        let hax = ti32((ax / c).floor()); let hay = ti32((ay / c).floor()); let haz = ti32((az / c).floor());
        let hbx = ti32((bx / c).floor()); let hby = ti32((by / c).floor()); let hbz = ti32((bz / c).floor());
        let (ex, ey, ez) = (e[0], e[1], e[2]);
        let ee = ex * ex + ey * ey + ez * ez;
        let r2 = r * r;
        let nw = nn[wa];
        let mut ii = [0i32; 3];
        let mut iu = lo_i[ua];
        while iu <= hi_i[ua] {
            let qu = (iu as f64 + 0.5) * c - a[ua];
            let mut iv = lo_i[va];
            while iv <= hi_i[va] {
                let qv = (iv as f64 + 0.5) * c - a[va];
                let mut w0 = lo_i[wa] as f64; let mut w1 = hi_i[wa] as f64;
                if use_n {
                    let rest = nn[ua] * qu + nn[va] * qv;
                    let qa = (-slab - rest) / nw; let qb = (slab - rest) / nw;
                    let lo = ((jmin(qa, qb) + a[wa]) / c - 0.5).ceil(); let hi = ((jmax(qa, qb) + a[wa]) / c - 0.5).floor();
                    if lo > w0 { w0 = lo; }
                    if hi < w1 { w1 = hi; }
                }
                if w0 <= w1 {
                    // w0 ≥ LO et w1 ≤ HI : entiers 32 bits
                    let (iw0, iw1) = (w0 as i32, w1 as i32);
                    let mut iw = iw0;
                    while iw <= iw1 {
                        ii[ua] = iu; ii[va] = iv; ii[wa] = iw;
                        let (ix, iy, iz) = (ii[0], ii[1], ii[2]);
                        let qx = (ix as f64 + 0.5) * c - ax; let qy = (iy as f64 + 0.5) * c - ay; let qz = (iz as f64 + 0.5) * c - az;
                        let mut t = if ee > 0.0 { (qx * ex + qy * ey + qz * ez) / ee } else { 0.0 };
                        t = if t < 0.0 { 0.0 } else if t > 1.0 { 1.0 } else { t };
                        let dx = qx - t * ex; let dy = qy - t * ey; let dz = qz - t * ez;
                        if !(dx * dx + dy * dy + dz * dz > r2) { self.touch(ix, iy, iz, tick); }
                        iw += 1;
                    }
                }
                iv += 1;
            }
            iu += 1;
        }
        self.touch(hax, hay, haz, tick);
        if hbx != hax || hby != hay || hbz != haz { self.touch(hbx, hby, hbz, tick); }
    }

    #[inline]
    fn touch(&mut self, ix: i32, iy: i32, iz: i32, tick: i32) {
        let bx = ix >> 2; let by = iy >> 2; let bz = iz >> 2;
        let mut s = self.find(bx, by, bz);
        if s < 0 {
            if (self.bricks as usize + 1) * 10 > self.cap * 4 { self.grow(tick); s = self.find(bx, by, bz); }
            s = -1 - s;
            self.set_key(s as usize, bx, by, bz);
        }
        let i = s as usize * BRICK + local(ix, iy, iz);
        if self.tk[i] == NEVER { self.size += 1; }
        self.tk[i] = tick;
        if self.rec {
            let min_sep = (0.5 / self.dt).ceil();
            if self.p1[i] < 0 || (tick as f64 - self.p1[i] as f64) > min_sep { self.p2[i] = self.p1[i]; self.p1[i] = tick; } else { self.p1[i] = tick; }
        }
    }

    /// Hachage indépendant de l'ordre de la table des cases encore humides (âge relatif).
    pub fn age_hash(&self, tick: i32) -> u32 {
        let k = &self.keys; let dry = self.dry_time / self.dt;
        let mut sum: u32 = 0;
        for b in 0..self.cap {
            if k[b * 4 + 3] == 0 { continue; }
            for c in 0..BRICK {
                let t = self.tk[b * BRICK + c];
                if t == NEVER { continue; }
                let age = tick.wrapping_sub(t);
                if (age as f64) >= dry { continue; }
                let mut h = (k[b * 4] as u32).wrapping_mul(0x8da6b343) ^ (k[b * 4 + 1] as u32).wrapping_mul(0xd8163841) ^ (k[b * 4 + 2] as u32).wrapping_mul(0xcb1ab31f);
                h ^= ((c as u32) + 1).wrapping_mul(0x9e3779b1) ^ (age as u32).wrapping_mul(0x85ebca6b);
                h ^= h >> 16; h = h.wrapping_mul(0x85ebca6b); h ^= h >> 13; h = h.wrapping_mul(0xc2b2ae35); h ^= h >> 16;
                sum = sum.wrapping_add(h);
            }
        }
        sum
    }
}

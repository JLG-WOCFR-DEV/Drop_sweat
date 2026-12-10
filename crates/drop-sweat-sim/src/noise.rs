//! Portage de packages/core/src/noise.ts.
use crate::js::{jmax, ti32};
use crate::rng::hash32;

pub fn value_noise3(x: f64, y: f64, z: f64, seed: i32) -> f64 {
    let ixf = x.floor(); let iyf = y.floor(); let izf = z.floor();
    let fx = x - ixf; let fy = y - iyf; let fz = z - izf;
    let sx = fx * fx * (3.0 - 2.0 * fx); let sy = fy * fy * (3.0 - 2.0 * fy); let sz = fz * fz * (3.0 - 2.0 * fz);
    let (ix, iy, iz) = (ti32(ixf), ti32(iyf), ti32(izf));
    let v = |i: i32, j: i32, k: i32| (hash32(ix.wrapping_add(i), iy.wrapping_add(j), iz.wrapping_add(k), seed) as f64 / 4294967296.0) * 2.0 - 1.0;
    let x00 = v(0, 0, 0) + (v(1, 0, 0) - v(0, 0, 0)) * sx;
    let x10 = v(0, 1, 0) + (v(1, 1, 0) - v(0, 1, 0)) * sx;
    let x01 = v(0, 0, 1) + (v(1, 0, 1) - v(0, 0, 1)) * sx;
    let x11 = v(0, 1, 1) + (v(1, 1, 1) - v(0, 1, 1)) * sx;
    let y0 = x00 + (x10 - x00) * sy;
    let y1 = x01 + (x11 - x01) * sy;
    y0 + (y1 - y0) * sz
}

pub fn periodic_noise1(t: f64, period: f64, seed: i32) -> f64 {
    let it = t.floor(); let f = t - it;
    let p = jmax(1.0, (period + 0.5).floor());
    let i0 = ((it % p) + p) % p; let i1 = (i0 + 1.0) % p;
    let s = f * f * (3.0 - 2.0 * f);
    let a = (hash32(ti32(i0), seed, 77, 0) as f64 / 4294967296.0) * 2.0 - 1.0;
    let b = (hash32(ti32(i1), seed, 77, 0) as f64 / 4294967296.0) * 2.0 - 1.0;
    a + (b - a) * s
}

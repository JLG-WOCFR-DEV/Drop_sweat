//! Portage de packages/core/src/detmath.ts : mêmes opérations dans le même ordre (+ − × ÷ et sqrt seulement).

const PIO2_HI: f64 = 1.5707963267341256;
const PIO2_LO: f64 = 6.077100506506192e-11;
const LN2_HI: f64 = 0.6931471803691238;
const LN2_LO: f64 = 1.9082149292705877e-10;
#[allow(clippy::approx_constant)]
const INV_LN2: f64 = 1.4426950408889634;

fn sin_poly(r: f64) -> f64 {
    let r2 = r * r;
    let mut p = -1.0 / 121645100408832000.0;
    p = p * r2 + 1.0 / 355687428096000.0;
    p = p * r2 - 1.0 / 1307674368000.0;
    p = p * r2 + 1.0 / 6227020800.0;
    p = p * r2 - 1.0 / 39916800.0;
    p = p * r2 + 1.0 / 362880.0;
    p = p * r2 - 1.0 / 5040.0;
    p = p * r2 + 1.0 / 120.0;
    p = p * r2 - 1.0 / 6.0;
    r + r * r2 * p
}

fn cos_poly(r: f64) -> f64 {
    let r2 = r * r;
    let mut p = 1.0 / 6402373705728000.0;
    p = p * r2 - 1.0 / 20922789888000.0;
    p = p * r2 + 1.0 / 87178291200.0;
    p = p * r2 - 1.0 / 479001600.0;
    p = p * r2 + 1.0 / 3628800.0;
    p = p * r2 - 1.0 / 40320.0;
    p = p * r2 + 1.0 / 720.0;
    p = p * r2 - 1.0 / 24.0;
    p = p * r2 + 1.0 / 2.0;
    1.0 - r2 * p
}

fn reduce(x: f64) -> (f64, i32) {
    let k = (x / (PIO2_HI + PIO2_LO) + 0.5).floor();
    let r = (x - k * PIO2_HI) - k * PIO2_LO;
    (r, (((k % 4.0) + 4.0) % 4.0) as i32)
}

pub fn d_sin(x: f64) -> f64 {
    let (r, q) = reduce(x);
    match q { 0 => sin_poly(r), 1 => cos_poly(r), 2 => -sin_poly(r), _ => -cos_poly(r) }
}

pub fn d_cos(x: f64) -> f64 {
    let (r, q) = reduce(x);
    match q { 0 => cos_poly(r), 1 => -sin_poly(r), 2 => -cos_poly(r), _ => sin_poly(r) }
}

pub fn d_tan(x: f64) -> f64 { d_sin(x) / d_cos(x) }

pub fn d_exp(x: f64) -> f64 {
    if x > 709.0 { return f64::INFINITY; }
    if x < -745.0 { return 0.0; }
    let k = (x * INV_LN2 + 0.5).floor();
    let r = (x - k * LN2_HI) - k * LN2_LO;
    let mut p = 1.0 / 87178291200.0;
    p = p * r + 1.0 / 6227020800.0;
    p = p * r + 1.0 / 479001600.0;
    p = p * r + 1.0 / 39916800.0;
    p = p * r + 1.0 / 3628800.0;
    p = p * r + 1.0 / 362880.0;
    p = p * r + 1.0 / 40320.0;
    p = p * r + 1.0 / 5040.0;
    p = p * r + 1.0 / 720.0;
    p = p * r + 1.0 / 120.0;
    p = p * r + 1.0 / 24.0;
    p = p * r + 1.0 / 6.0;
    p = p * r + 1.0 / 2.0;
    p = p * r + 1.0;
    let mut y = 1.0 + r * p;
    let mut e = k;
    while e > 0.0 { y *= 2.0; e -= 1.0; }
    while e < 0.0 { y *= 0.5; e += 1.0; }
    y
}

pub fn d_cbrt(x: f64) -> f64 {
    if x == 0.0 || !x.is_finite() { return x; }
    let neg = x < 0.0;
    let mut m = if neg { -x } else { x };
    let mut f = 1.0;
    // Ramener m dans [1, 8) : les boucles de detmath.ts multiplient ou divisent par 8 (et f par 2) ; chaque pas est
    // exact hors sous-normaux, le résultat est donc m·8^−k et 2^k, calculés ici directement sur l'exposant.
    let e = ((m.to_bits() >> 52) & 0x7ff) as i64 - 1023;
    if e > -1000 && e < 1000 {
        let k = e.div_euclid(3);
        m = f64::from_bits((m.to_bits() & !(0x7ffu64 << 52)) | (((e - 3 * k + 1023) as u64) << 52));
        f = f64::from_bits(((k + 1023) as u64) << 52);
    } else {
        while m >= 8.0 { m /= 8.0; f *= 2.0; }
        while m < 1.0 { m *= 8.0; f /= 2.0; }
    }
    let mut y = 1.0 + (m - 1.0) / 7.0;
    for _ in 0..7 { y = y - (y * y * y - m) / (3.0 * y * y); }
    let r = y * f;
    if neg { -r } else { r }
}

#[cfg(test)]
mod tests {
    use super::d_cbrt;
    /// d_cbrt avec les boucles d'origine (detmath.ts) : référence de la version par exposant.
    fn cbrt_loops(x: f64) -> f64 {
        if x == 0.0 || !x.is_finite() { return x; }
        let neg = x < 0.0;
        let mut m = if neg { -x } else { x };
        let mut f = 1.0;
        while m >= 8.0 { m /= 8.0; f *= 2.0; }
        while m < 1.0 { m *= 8.0; f /= 2.0; }
        let mut y = 1.0 + (m - 1.0) / 7.0;
        for _ in 0..7 { y = y - (y * y * y - m) / (3.0 * y * y); }
        let r = y * f;
        if neg { -r } else { r }
    }
    #[test]
    fn cbrt_exponent_scaling_matches_loops() {
        let mut x: u64 = 0x9e3779b97f4a7c15;
        for i in 0..2_000_000u32 {
            x ^= x << 13; x ^= x >> 7; x ^= x << 17;
            let v = f64::from_bits(x);
            let v = if i % 3 == 0 { (x >> 11) as f64 / (1u64 << 53) as f64 * 1e-6 } else { v };
            if !v.is_finite() { continue; }
            assert_eq!(d_cbrt(v).to_bits(), cbrt_loops(v).to_bits(), "x = {v:e}");
        }
        for v in [1.0, 8.0, 7.999999999999999, 0.125, 1e-12, 3.3e-10, 5e-324, 1e300, -27.0, 64.0, 1.0 / 8.0f64.powi(20)] {
            assert_eq!(d_cbrt(v).to_bits(), cbrt_loops(v).to_bits(), "x = {v:e}");
        }
    }
}

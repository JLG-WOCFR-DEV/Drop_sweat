//! Sémantique des nombres JavaScript dont dépend le solveur TypeScript : Math.min / Math.max (NaN propagé, −0 < +0),
//! ToInt32 des stockages dans un Int32Array et des opérations entières.

#[inline(always)]
#[allow(clippy::if_same_then_else)]
pub fn jmax(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { return f64::NAN; }
    if a > b { a } else if b > a { b } else if a == 0.0 && a.is_sign_negative() { b } else { a }
}

#[inline(always)]
#[allow(clippy::if_same_then_else)]
pub fn jmin(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { return f64::NAN; }
    if a < b { a } else if b < a { b } else if a == 0.0 && b.is_sign_negative() { b } else { a }
}

/// ToInt32 d'un nombre entier fini de valeur absolue < 2^63 (toujours le cas ici : coordonnées de cellules, ticks).
#[inline(always)]
pub fn ti32(x: f64) -> i32 { (x as i64) as i32 }

/// `a || b` de JavaScript pour un nombre : b si a vaut 0, −0 ou NaN.
#[inline(always)]
pub fn or(a: f64, b: f64) -> f64 { if a == 0.0 || a.is_nan() { b } else { a } }

#[inline(always)]
pub fn sq(x: f64) -> f64 { x * x }

/// Lecture sans contrôle de bornes dans les boucles chaudes (contrôlée en debug). Les indices viennent des structures
/// du solveur lui-même (grilles, cases), toujours dans les bornes.
#[macro_export]
macro_rules! at {
    ($v:expr, $i:expr) => {{ let i = $i; let v = &$v; debug_assert!(i < v.len()); unsafe { *v.get_unchecked(i) } }};
}
/// Écriture sans contrôle de bornes (contrôlée en debug).
#[macro_export]
macro_rules! put {
    ($v:expr, $i:expr, $x:expr) => {{ let i = $i; let x = $x; let v = &mut $v; debug_assert!(i < v.len()); unsafe { *v.get_unchecked_mut(i) = x; } }};
}

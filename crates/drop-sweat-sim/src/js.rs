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

/// Lecture dans les boucles chaudes, bornes contrôlées : un mauvais indice arrête le module au lieu de lire ailleurs en
/// silence. Coût mesuré le 22 décembre 2026 : 0 à 1,5 % (docs/JOURNAL.md).
#[macro_export]
macro_rules! at {
    ($v:expr, $i:expr) => { $v[$i] };
}
/// Écriture, bornes contrôlées.
#[macro_export]
macro_rules! put {
    ($v:expr, $i:expr, $x:expr) => { $v[$i] = $x };
}

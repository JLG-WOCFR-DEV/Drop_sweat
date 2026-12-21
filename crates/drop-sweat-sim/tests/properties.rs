use drop_sweat_sim::detmath::{d_cbrt, d_cos, d_exp, d_sin, d_tan};
use drop_sweat_sim::js::{jmax, jmin};
use drop_sweat_sim::rng::{hash32, Rng};
use drop_sweat_sim::wetgrid::WetGrid;
use proptest::prelude::*;

proptest! {
    #[test]
    fn detmath_trig_identities(x in -1e4f64..1e4f64) {
        let s = d_sin(x);
        let c = d_cos(x);
        prop_assert!(s.is_finite() && c.is_finite());
        prop_assert!((s * s + c * c - 1.0).abs() < 1e-11);
        prop_assert!((s - x.sin()).abs() < 1e-11);
        prop_assert!((c - x.cos()).abs() < 1e-11);
        prop_assert!((d_sin(-x) + s).abs() < 1e-12);
        prop_assert!((d_cos(-x) - c).abs() < 1e-12);
    }

    #[test]
    fn detmath_exp_and_cbrt(x in -500.0f64..500.0f64) {
        let e = d_exp(x);
        let ref_e = x.exp();
        let rel = if ref_e == 0.0 { e.abs() } else { (e - ref_e).abs() / ref_e };
        prop_assert!(rel < 1e-12);

        let c = d_cbrt(x);
        let ref_c = x.cbrt();
        let tol = (ref_c.abs() * 1e-12).max(1e-12);
        prop_assert!((c - ref_c).abs() < tol);
    }

    #[test]
    fn detmath_tan_matches_ratio(x in -1.4f64..1.4f64) {
        prop_assert!((d_tan(x) - x.tan()).abs() < 1e-11);
    }

    #[test]
    fn rng_never_zero_and_in_bounds(seed in any::<i32>(), stream in any::<i32>()) {
        let mut r1 = Rng::new(seed, stream);
        let mut r2 = Rng::new(seed, stream);
        let st = r1.state();
        prop_assert!((st[0] | st[1] | st[2] | st[3]) != 0);
        for _ in 0..8 {
            prop_assert_eq!(r1.next_u32(), r2.next_u32());
        }
        let f = r1.float();
        prop_assert!((0.0..1.0).contains(&f));
        prop_assert_eq!(hash32(seed, stream, 1, 2), hash32(seed, stream, 1, 2));
    }

    #[test]
    fn wetgrid_deposit_and_monotonic_decay(
        x in -5.0f64..5.0f64,
        y in -5.0f64..5.0f64,
        z in -5.0f64..5.0f64,
        tick in 0i32..100_000i32,
        dt_ticks in 0i32..50_000i32,
    ) {
        let mut g = WetGrid::new(0.05, 1.0 / 120.0, 4.0, false);
        g.deposit(x, y, z, 0.02, tick, 0.0, 1.0, 0.0);
        let w0 = g.sample(x, y, z, tick);
        let w1 = g.sample(x, y, z, tick + dt_ticks);
        prop_assert_eq!(w0, 1.0);
        prop_assert!((0.0..=w0).contains(&w1));
    }

    #[test]
    fn js_min_max_nan_and_order(a in -1e6f64..1e6f64, b in -1e6f64..1e6f64) {
        prop_assert!(jmin(a, f64::NAN).is_nan());
        prop_assert!(jmax(f64::NAN, b).is_nan());
        prop_assert!(jmin(a, b) <= jmax(a, b));
    }
}

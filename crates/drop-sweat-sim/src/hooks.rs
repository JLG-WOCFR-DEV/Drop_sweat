//! Écouteur du solveur (SimListener de sim.ts) : fonctions importées de JavaScript en WebAssembly, sans effet ailleurs.
//! L'hôte lit l'état du solveur dans la mémoire linéaire pendant l'appel : la barrière empêche le compilateur de
//! différer une écriture au-delà de l'appel.

pub const L_BIRTH: u32 = 1;
pub const L_DEATH: u32 = 2;
pub const L_MERGE: u32 = 4;
pub const L_ARC_START: u32 = 8;
pub const L_ARC_END: u32 = 16;
pub const L_DEPOSIT: u32 = 32;

#[cfg(target_arch = "wasm32")]
mod imp {
    use std::sync::atomic::{compiler_fence, Ordering};
    #[link(wasm_import_module = "env")]
    extern "C" {
        fn ds_on_birth(h: u32, i: i32, from: i32);
        fn ds_on_death(h: u32, i: i32, cause: i32, into: i32);
        fn ds_on_merge(h: u32, s: i32, k: i32);
        fn ds_on_arc_start(h: u32, a: i32, from: i32);
        fn ds_on_arc_end(h: u32, a: i32, landed: i32);
        fn ds_on_deposit(h: u32, x: f64, y: f64, z: f64, r: f64, tick: i32, drop: i32);
    }
    #[inline(always)] pub fn birth(h: u32, i: i32, from: i32) { compiler_fence(Ordering::SeqCst); unsafe { ds_on_birth(h, i, from) }; compiler_fence(Ordering::SeqCst); }
    #[inline(always)] pub fn death(h: u32, i: i32, cause: i32, into: i32) { compiler_fence(Ordering::SeqCst); unsafe { ds_on_death(h, i, cause, into) }; compiler_fence(Ordering::SeqCst); }
    #[inline(always)] pub fn merge(h: u32, s: i32, k: i32) { compiler_fence(Ordering::SeqCst); unsafe { ds_on_merge(h, s, k) }; compiler_fence(Ordering::SeqCst); }
    #[inline(always)] pub fn arc_start(h: u32, a: i32, from: i32) { compiler_fence(Ordering::SeqCst); unsafe { ds_on_arc_start(h, a, from) }; compiler_fence(Ordering::SeqCst); }
    #[inline(always)] pub fn arc_end(h: u32, a: i32, landed: i32) { compiler_fence(Ordering::SeqCst); unsafe { ds_on_arc_end(h, a, landed) }; compiler_fence(Ordering::SeqCst); }
    #[inline(always)] pub fn deposit(h: u32, x: f64, y: f64, z: f64, r: f64, tick: i32, drop: i32) { compiler_fence(Ordering::SeqCst); unsafe { ds_on_deposit(h, x, y, z, r, tick, drop) }; compiler_fence(Ordering::SeqCst); }
}

#[cfg(not(target_arch = "wasm32"))]
mod imp {
    #[inline(always)] pub fn birth(_h: u32, _i: i32, _from: i32) {}
    #[inline(always)] pub fn death(_h: u32, _i: i32, _cause: i32, _into: i32) {}
    #[inline(always)] pub fn merge(_h: u32, _s: i32, _k: i32) {}
    #[inline(always)] pub fn arc_start(_h: u32, _a: i32, _from: i32) {}
    #[inline(always)] pub fn arc_end(_h: u32, _a: i32, _landed: i32) {}
    #[inline(always)] pub fn deposit(_h: u32, _x: f64, _y: f64, _z: f64, _r: f64, _tick: i32, _drop: i32) {}
}

pub use imp::*;

//! Portage Rust du solveur de gouttes de `@drop-sweat/core` (PLAN §9, étape 4.6), pour accélérer le bake.
//! Contrat : mêmes opérations flottantes (f64, sans contraction FMA), même ordre d'itération et mêmes générateurs que
//! la version TypeScript, donc `stateHash` / `loopHash` identiques au bit près. Le maillage proxy (soudure, repères,
//! BVH) est construit par TypeScript et recopié tel quel.
pub mod detmath;
pub mod hooks;
pub mod js;
pub mod noise;
pub mod proxy;
pub mod rng;
pub mod sim;
pub mod wetgrid;
mod ffi;

pub use proxy::Proxy;
pub use sim::{Params, Sim};

//! Interface C (exports WebAssembly) lue par packages/sim-wasm. Les tableaux du solveur sont lus et écrits par l'hôte
//! directement dans la mémoire linéaire : `ds_*_ptr` en donne l'adresse (stable : ils ne sont jamais réalloués).
use crate::proxy::Proxy;
use crate::sim::{Params, Sim, PARAM_COUNT};

static mut PARAMS: [f64; 64] = [0.0; 64];

#[no_mangle]
pub extern "C" fn ds_params_ptr() -> *mut f64 { core::ptr::addr_of_mut!(PARAMS) as *mut f64 }

#[no_mangle]
pub extern "C" fn ds_param_count() -> u32 { PARAM_COUNT as u32 }

#[no_mangle]
pub extern "C" fn ds_proxy_new(n_verts: u32, n_tris: u32, node_count: u32) -> *mut Proxy {
    Box::into_raw(Box::new(Proxy::new(n_verts as usize, n_tris as usize, node_count as usize)))
}

/// Adresse d'un tableau du proxy (à remplir par l'hôte avant `ds_sim_new`).
#[no_mangle]
pub unsafe extern "C" fn ds_proxy_ptr(px: *mut Proxy, field: u32) -> *mut u8 {
    let p = &mut *px;
    match field {
        0 => p.pos.as_mut_ptr() as *mut u8,
        1 => p.tri.as_mut_ptr() as *mut u8,
        2 => p.mask.as_mut_ptr() as *mut u8,
        3 => p.nb_tri.as_mut_ptr() as *mut u8,
        4 => p.nb_edge.as_mut_ptr() as *mut u8,
        5 => p.e1.as_mut_ptr() as *mut u8,
        6 => p.e2.as_mut_ptr() as *mut u8,
        7 => p.n.as_mut_ptr() as *mut u8,
        8 => p.area.as_mut_ptr() as *mut u8,
        9 => p.l1.as_mut_ptr() as *mut u8,
        10 => p.x2.as_mut_ptr() as *mut u8,
        11 => p.y2.as_mut_ptr() as *mut u8,
        12 => p.edge_cos.as_mut_ptr() as *mut u8,
        13 => p.edge_convex.as_mut_ptr(),
        14 => p.shell.as_mut_ptr() as *mut u8,
        15 => p.bounds.as_mut_ptr() as *mut u8,
        16 => p.left.as_mut_ptr() as *mut u8,
        17 => p.right.as_mut_ptr() as *mut u8,
        18 => p.tri_order.as_mut_ptr() as *mut u8,
        _ => core::ptr::null_mut(),
    }
}

#[no_mangle]
pub unsafe extern "C" fn ds_proxy_set(px: *mut Proxy, shells: i32, total_area: f64) {
    let p = &mut *px; p.shells = shells; p.total_area = total_area;
}

/// Crée un solveur (prend possession du proxy) avec les paramètres écrits dans `ds_params_ptr`.
#[no_mangle]
pub unsafe extern "C" fn ds_sim_new(px: *mut Proxy, record_wet: u32) -> *mut Sim {
    let proxy = *Box::from_raw(px);
    let params = Params::from_slice(&*core::ptr::addr_of!(PARAMS));
    Box::into_raw(Box::new(Sim::new(proxy, params, record_wet != 0)))
}

#[no_mangle]
pub unsafe extern "C" fn ds_sim_free(s: *mut Sim) { drop(Box::from_raw(s)); }

#[no_mangle]
pub unsafe extern "C" fn ds_set_listener(s: *mut Sim, handle: u32, mask: u32) { let s = &mut *s; s.handle = handle; s.listen = mask; }

#[no_mangle]
pub unsafe extern "C" fn ds_step(s: *mut Sim, n: u32) { let s = &mut *s; for _ in 0..n { s.step(); } }

#[no_mangle]
pub unsafe extern "C" fn ds_set_pose(s: *mut Sim, on: u32) { (*s).set_pose(on != 0); }

#[no_mangle]
pub unsafe extern "C" fn ds_set_pose_gravity(s: *mut Sim, on: u32) { (*s).has_pose = on != 0; }

#[no_mangle]
pub unsafe extern "C" fn ds_set_rain(s: *mut Sim, dx: f64, dy: f64, dz: f64) {
    let s = &mut *s;
    s.p.rain_dir = [dx, dy, dz];
    s.build_rain();
}

#[no_mangle]
pub unsafe extern "C" fn ds_set_gravity(s: *mut Sim, x: f64, y: f64, z: f64) { (*s).set_gravity(x, y, z); }

#[no_mangle]
pub unsafe extern "C" fn ds_reset_forcing(s: *mut Sim) { (*s).reset_forcing(); }

#[no_mangle]
pub unsafe extern "C" fn ds_loop_hash(s: *mut Sim) -> u32 { (*s).loop_hash() }

#[no_mangle]
pub unsafe extern "C" fn ds_state_hash(s: *mut Sim, with_clock: u32) -> u32 { (*s).state_hash(with_clock != 0) }

/// Scalaires : 0 tick, 1 used, 2 alive, 3 arcUsed, 4 arcCount, 5 cap, 6 arcCap, 7 siteCount, 8 cTheta,
/// 9 wet.size, 10 freeTop, 11 wet.bricks.
#[no_mangle]
pub unsafe extern "C" fn ds_get(s: *mut Sim, which: u32) -> f64 {
    let s = &*s;
    match which {
        0 => s.tick as f64, 1 => s.used as f64, 2 => s.alive as f64, 3 => s.arc_used as f64, 4 => s.arc_count as f64,
        5 => s.cap as f64, 6 => s.arc_cap as f64, 7 => s.site_count as f64, 8 => s.c_theta, 9 => s.wet.size as f64,
        10 => s.free_top as f64, 11 => s.wet.bricks as f64,
        _ => f64::NAN,
    }
}

/// Compteurs : stats (8 + rejectedRain) et bilan de volume (6), écrits dans `ds_params_ptr` (tampon partagé).
#[no_mangle]
pub unsafe extern "C" fn ds_counters(s: *mut Sim) -> *const f64 {
    let s = &*s; let st = s.stats; let l = s.ledger;
    let out = &mut *core::ptr::addr_of_mut!(PARAMS);
    out[0] = st.emitted; out[1] = st.merged; out[2] = st.detached; out[3] = st.landed; out[4] = st.beads;
    out[5] = st.edge_escapes; out[6] = st.shell_jumps; out[7] = st.max_crossings;
    out[8] = l.emitted; out[9] = l.deposited; out[10] = l.evaporated; out[11] = l.exited;
    out[12] = l.culled; out[13] = l.impact_remainder; out[14] = st.rejected_rain;
    out.as_ptr()
}

/// Adresse d'un tableau du solveur.
#[no_mangle]
pub unsafe extern "C" fn ds_sim_ptr(s: *mut Sim, field: u32) -> *mut u8 {
    let s = &mut *s;
    match field {
        0 => s.tri.as_mut_ptr() as *mut u8,
        1 => s.u.as_mut_ptr() as *mut u8,
        2 => s.v.as_mut_ptr() as *mut u8,
        3 => s.vel.as_mut_ptr() as *mut u8,
        4 => s.vol.as_mut_ptr() as *mut u8,
        5 => s.state.as_mut_ptr(),
        6 => s.id.as_mut_ptr() as *mut u8,
        7 => s.rank.as_mut_ptr() as *mut u8,
        8 => s.site.as_mut_ptr() as *mut u8,
        9 => s.pend.as_mut_ptr() as *mut u8,
        10 => s.rad.as_mut_ptr() as *mut u8,
        11 => s.parent.as_mut_ptr() as *mut u8,
        12 => s.birth.as_mut_ptr() as *mut u8,
        13 => s.edge_out.as_mut_ptr() as *mut u8,
        20 => s.arc_alive.as_mut_ptr(),
        21 => s.arc_p0.as_mut_ptr() as *mut u8,
        22 => s.arc_v0.as_mut_ptr() as *mut u8,
        23 => s.arc_prev.as_mut_ptr() as *mut u8,
        24 => s.arc_vol.as_mut_ptr() as *mut u8,
        25 => s.arc_rank.as_mut_ptr() as *mut u8,
        26 => s.arc_tick0.as_mut_ptr() as *mut u8,
        27 => s.arc_tri.as_mut_ptr() as *mut u8,
        28 => s.arc_id.as_mut_ptr() as *mut u8,
        30 => s.pose_buf.as_mut_ptr() as *mut u8,
        31 => {
            let nt = s.px.n_tris;
            s.exposure.get_or_insert_with(|| vec![0.0; nt]).as_mut_ptr() as *mut u8
        }
        32 => s.pose_n.as_mut_ptr() as *mut u8,
        _ => core::ptr::null_mut(),
    }
}

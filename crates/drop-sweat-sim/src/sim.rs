//! Portage de packages/core/src/sim/sim.ts (étape 4.6). Mêmes opérations flottantes dans le même ordre, même ordre
//! d'itération, mêmes générateurs : `stateHash` et `loopHash` identiques au bit près à la version TypeScript.
//! Toute modification du solveur TypeScript doit être reportée ici (test : packages/sim-wasm/test).
use std::collections::HashMap;

use crate::detmath::{d_cbrt, d_cos, d_exp, d_sin, d_tan};
use crate::{at, put};
use crate::hooks::{self, L_ARC_END, L_ARC_START, L_BIRTH, L_DEATH, L_DEPOSIT, L_MERGE};
use crate::js::{jmax, jmin, or, sq, ti32};
use crate::noise::{periodic_noise1, value_noise3};
use crate::proxy::Proxy;
use crate::rng::{hash32, Rng};
use crate::wetgrid::WetGrid;

pub const DEAD: u8 = 0;
pub const PINNED: u8 = 1;
pub const RUNNING: u8 = 2;
pub const HANGING: u8 = 3;
const CAT_MOVER: u8 = 1;
const CAT_BIG: u8 = 2;
pub const STATIC_PHASE: i32 = 4;
pub const TICK_RATE: i32 = 120;
pub const DT: f64 = 1.0 / 120.0;
pub const DIE_MERGED: i32 = 1;
pub const DIE_EVAPORATED: i32 = 2;
pub const DIE_DETACHED: i32 = 3;

pub const MODE_SWEAT: i32 = 0;
pub const MODE_RAIN: i32 = 1;
pub const MODE_BOTH: i32 = 2;

/// Paramètres du solveur (params.ts), dans l'ordre du tableau transmis par l'hôte (voir `Params::from_slice`).
#[derive(Clone)]
pub struct Params {
    pub seed: f64,
    pub gravity: [f64; 3],
    pub max_drops: f64,
    pub contact_angle: f64,
    pub mode: i32,
    pub site_density: f64,
    pub growth_rate: f64,
    pub site_delay_min: f64,
    pub site_delay_max: f64,
    pub rain_rate: f64,
    pub rain_dir: [f64; 3],
    pub rain_radius_min: f64,
    pub rain_radius_max: f64,
    pub pin_radius: f64,
    pub wet_pin_scale: f64,
    pub stop_factor: f64,
    pub mobility: f64,
    pub max_speed: f64,
    pub vel_tau: f64,
    pub wander_amp: f64,
    pub wander_freq: f64,
    pub wet_attract: f64,
    pub wind: [f64; 3],
    pub gust_amp: f64,
    pub gust_freq: f64,
    pub film_thickness: f64,
    pub trail_width: f64,
    pub wet_loss_reduce: f64,
    pub dry_time: f64,
    pub wet_cell: f64,
    pub bead_spacing_min: f64,
    pub bead_spacing_max: f64,
    pub bead_fraction: f64,
    pub bead_min_speed: f64,
    pub evaporation: f64,
    pub merge_factor: f64,
    pub hang_radius: f64,
    pub detach_fraction: f64,
    pub edge_angle: f64,
    pub edge_escape_speed: f64,
    pub max_fall_time: f64,
    pub land_keep: f64,
    pub splash_beads: f64,
    pub vol_min: f64,
    pub loop_duration: f64,
    pub wander_slow_amp: f64,
    pub wander_slow_freq: f64,
}

pub const PARAM_COUNT: usize = 53;

impl Params {
    pub fn from_slice(a: &[f64]) -> Params {
        Params {
            seed: a[0], gravity: [a[1], a[2], a[3]], max_drops: a[4], contact_angle: a[5], mode: a[6] as i32,
            site_density: a[7], growth_rate: a[8], site_delay_min: a[9], site_delay_max: a[10], rain_rate: a[11],
            rain_dir: [a[12], a[13], a[14]], rain_radius_min: a[15], rain_radius_max: a[16], pin_radius: a[17],
            wet_pin_scale: a[18], stop_factor: a[19], mobility: a[20], max_speed: a[21], vel_tau: a[22], wander_amp: a[23],
            wander_freq: a[24], wet_attract: a[25], wind: [a[26], a[27], a[28]], gust_amp: a[29], gust_freq: a[30],
            film_thickness: a[31], trail_width: a[32], wet_loss_reduce: a[33], dry_time: a[34], wet_cell: a[35],
            bead_spacing_min: a[36], bead_spacing_max: a[37], bead_fraction: a[38], bead_min_speed: a[39], evaporation: a[40],
            merge_factor: a[41], hang_radius: a[42], detach_fraction: a[43], edge_angle: a[44], edge_escape_speed: a[45],
            max_fall_time: a[46], land_keep: a[47], splash_beads: a[48], vol_min: a[49], loop_duration: a[50],
            wander_slow_amp: a[51], wander_slow_freq: a[52],
        }
    }
}

#[derive(Default, Clone, Copy)]
pub struct Ledger {
    pub emitted: f64, pub deposited: f64, pub evaporated: f64, pub exited: f64,
    pub culled: f64, pub impact_remainder: f64,
}

#[derive(Default, Clone, Copy)]
pub struct Stats {
    pub emitted: f64, pub merged: f64, pub detached: f64, pub landed: f64, pub beads: f64,
    pub edge_escapes: f64, pub shell_jumps: f64, pub max_crossings: f64, pub rejected_rain: f64,
}

struct RainAlias { prob: Vec<f64>, alias: Vec<i32>, tris: Vec<i32>, total: f64 }

/// Grille de fusion rangée par tri par comptage (MergeGrid de sim.ts).
#[derive(Default)]
struct MergeGrid { start: Vec<i32>, idx: Vec<i32>, keys: Vec<i32>, pos: Vec<f64>, hsize: usize }

impl MergeGrid {
    fn begin(&mut self, hsize: usize, cap: usize) {
        if self.start.len() < hsize + 1 { self.start = vec![0; hsize + 1]; }
        if self.idx.len() < cap { self.idx = vec![0; cap]; self.keys = vec![0; cap * 3]; self.pos = vec![0.0; cap * 3]; }
        for x in &mut self.start[0..hsize + 1] { *x = 0; }
        self.hsize = hsize;
    }
    fn fill(&mut self, n: usize, h: &[i32], k: &[i32], p: &[f64]) {
        let hs = self.hsize;
        let st = &mut self.start;
        for x in 1..=hs { st[x] += st[x - 1]; }
        let (h, k, p) = (&h[..n], &k[..n * 3], &p[..n * 3]);
        for i in (0..n).rev() {
            let hh = h[i];
            if hh < 0 { continue; }
            let q = (at!(*st, hh as usize) - 1) as usize;
            put!(*st, hh as usize, q as i32);
            put!(self.idx, q, i as i32);
            put!(self.keys, q * 3, k[i * 3]); put!(self.keys, q * 3 + 1, k[i * 3 + 1]); put!(self.keys, q * 3 + 2, k[i * 3 + 2]);
            put!(self.pos, q * 3, p[i * 3]); put!(self.pos, q * 3 + 1, p[i * 3 + 1]); put!(self.pos, q * 3 + 2, p[i * 3 + 2]);
        }
    }
}

#[inline(always)]
fn cell_hash(x: i32, y: i32, z: i32) -> u32 {
    let mut h = (x as u32).wrapping_mul(73856093) ^ (y as u32).wrapping_mul(19349663) ^ (z as u32).wrapping_mul(83492791);
    h ^= h >> 16; h = h.wrapping_mul(0x85ebca6b); h ^= h >> 13; h = h.wrapping_mul(0xc2b2ae35); h ^= h >> 16;
    h
}

pub fn loop_ticks_of(loop_duration: f64) -> i32 {
    let t = (loop_duration * TICK_RATE as f64 + 0.5).floor();
    jmax(STATIC_PHASE as f64, (t / STATIC_PHASE as f64 + 0.5).floor() * STATIC_PHASE as f64) as i32
}

#[inline(always)]
fn project_tangent(vec: &mut [f64], o: usize, n: &[f64], no: usize, keep_norm: bool) {
    let l0 = if keep_norm { (vec[o] * vec[o] + vec[o + 1] * vec[o + 1] + vec[o + 2] * vec[o + 2]).sqrt() } else { 0.0 };
    let d = vec[o] * n[no] + vec[o + 1] * n[no + 1] + vec[o + 2] * n[no + 2];
    vec[o] -= d * n[no]; vec[o + 1] -= d * n[no + 1]; vec[o + 2] -= d * n[no + 2];
    if keep_norm {
        let l1 = (vec[o] * vec[o] + vec[o + 1] * vec[o + 1] + vec[o + 2] * vec[o + 2]).sqrt();
        if l1 > 1e-15 { let s = l0 / l1; vec[o] *= s; vec[o + 1] *= s; vec[o + 2] *= s; }
    }
}

/// Table d'alias de Vose (buildAlias).
fn build_alias(w: &[f64]) -> (Vec<f64>, Vec<i32>) {
    let n = w.len();
    let mut sum = 0.0; for &x in w { sum += x; }
    let mut prob = vec![0.0; n]; let mut alias = vec![0i32; n];
    let mut scaled: Vec<f64> = w.iter().map(|&x| (x * n as f64) / sum).collect();
    let mut small: Vec<usize> = Vec::new(); let mut large: Vec<usize> = Vec::new();
    for i in (0..n).rev() { if scaled[i] < 1.0 { small.push(i) } else { large.push(i) } }
    while !small.is_empty() && !large.is_empty() {
        let s = small.pop().unwrap(); let l = large.pop().unwrap();
        prob[s] = scaled[s]; alias[s] = l as i32;
        scaled[l] = scaled[l] + scaled[s] - 1.0;
        if scaled[l] < 1.0 { small.push(l) } else { large.push(l) }
    }
    while let Some(l) = large.pop() { prob[l] = 1.0; alias[l] = l as i32; }
    while let Some(s) = small.pop() { prob[s] = 1.0; alias[s] = s as i32; }
    (prob, alias)
}

/// Exposition à la pluie des triangles [t0, t1) (computeExposureRange).
#[allow(clippy::needless_range_loop)]
pub fn compute_exposure_range(px: &Proxy, dx: f64, dy: f64, dz: f64, ex: &mut [f64], t0: usize, t1: usize) {
    let offs = [[1.0 / 3.0, 1.0 / 3.0], [0.6, 0.2], [0.2, 0.6], [0.2, 0.2]];
    for t in t0..t1 {
        let mut free = 0.0;
        for uv in offs.iter() {
            let p = px.bary_pos(t, uv[0], uv[1]);
            let o = t * 3;
            let ox = p[0] + px.n[o] * 1e-4; let oy = p[1] + px.n[o + 1] * 1e-4; let oz = p[2] + px.n[o + 2] * 1e-4;
            if px.raycast(ox, oy, oz, -dx, -dy, -dz, 1e3, t as i32, 1e-9).is_none() { free += 1.0; }
        }
        ex[t] = free / offs.len() as f64;
    }
}

pub struct Sim {
    pub px: Proxy,
    pub p: Params,
    pub tick: i32,
    seed: i32,

    pub cap: usize,
    pub tri: Vec<i32>,
    pub u: Vec<f64>,
    pub v: Vec<f64>,
    pub vel: Vec<f64>,
    pub vol: Vec<f64>,
    pub state: Vec<u8>,
    pub id: Vec<u32>,
    pub rank: Vec<f64>,
    pub site: Vec<i32>,
    pub travel: Vec<f64>,
    pub next_bead: Vec<f64>,
    pub lost: Vec<f64>,
    pub dep_acc: Vec<f64>,
    pub parent: Vec<i32>,
    pub birth: Vec<i32>,
    pub edge_out: Vec<f64>,
    pub pend: Vec<f64>,
    pub rad: Vec<f64>,
    free: Vec<i32>,
    pub free_top: usize,
    pub used: usize,
    pub alive: i32,
    next_id: u32,

    pub arc_cap: usize,
    pub arc_alive: Vec<u8>,
    pub arc_p0: Vec<f64>,
    pub arc_v0: Vec<f64>,
    pub arc_prev: Vec<f64>,
    pub arc_vol: Vec<f64>,
    pub arc_rank: Vec<f64>,
    pub arc_tick0: Vec<i32>,
    pub arc_tri: Vec<i32>,
    pub arc_id: Vec<u32>,
    pub arc_used: usize,
    pub arc_count: i32,
    arc_free: Vec<i32>,

    pub site_count: usize,
    site_tri: Vec<i32>,
    site_u: Vec<f64>,
    site_v: Vec<f64>,
    site_factor: Vec<f64>,
    site_drop: Vec<i32>,
    site_wait: Vec<i32>,
    site_mask: Vec<f64>,

    rain_alias: Option<RainAlias>,
    pub exposure: Option<Vec<f64>>,
    rain_accum: f64,

    pub wet: WetGrid,
    pub ledger: Ledger,
    pub stats: Stats,

    pub c_theta: f64,
    kv: f64,
    cos_edge: f64,
    pub g: [f64; 3],
    g_len: f64,
    pub pose_n: Vec<f64>,
    pub has_pose: bool,
    /// tampon de pose écrit par l'hôte (3 par sommet), lu par set_pose
    pub pose_buf: Vec<f64>,

    rng_emit: Rng,
    rng_dyn: Rng,
    birth_from: i32,

    // écouteur : masque des événements voulus et identifiant transmis à l'hôte
    pub listen: u32,
    pub handle: u32,

    // fusion
    merge_keys: Vec<i32>,
    merge_keys_b: Vec<i32>,
    merge_hash: Vec<i32>,
    merge_pos: Vec<f64>,
    merge_rad: Vec<f64>,
    merge_id: Vec<i64>,
    merge_tri: Vec<i32>,
    merge_u: Vec<f64>,
    merge_v: Vec<f64>,
    merge_cat: Vec<u8>,
    merge_rel: Vec<u8>,
    merge_hist: [i32; 64],
    grid_a: MergeGrid,
    grid_b: MergeGrid,
    grid_bm: MergeGrid,
}

impl Sim {
    pub fn new(px: Proxy, p: Params, record_wet: bool) -> Sim {
        let cap = p.max_drops as usize;
        let ac = jmax(256.0, (cap >> 2) as f64) as usize;
        let seed = ti32(p.seed);
        let wet = WetGrid::new(p.wet_cell * 1e-3, DT, p.dry_time, record_wet);
        let nv = px.n_verts;
        let nt = px.n_tris;
        let mut s = Sim {
            px, tick: 0, seed, cap,
            tri: vec![0; cap], u: vec![0.0; cap], v: vec![0.0; cap], vel: vec![0.0; cap * 3], vol: vec![0.0; cap],
            state: vec![0; cap], id: vec![0; cap], rank: vec![0.0; cap], site: vec![-1; cap], travel: vec![0.0; cap],
            next_bead: vec![0.0; cap], lost: vec![0.0; cap], dep_acc: vec![0.0; cap], parent: vec![-1; cap],
            birth: vec![0; cap], edge_out: vec![0.0; cap * 3], pend: vec![0.0; cap], rad: vec![0.0; cap],
            free: vec![0; cap], free_top: 0, used: 0, alive: 0, next_id: 1,
            arc_cap: ac, arc_alive: vec![0; ac], arc_p0: vec![0.0; ac * 3], arc_v0: vec![0.0; ac * 3], arc_prev: vec![0.0; ac * 3],
            arc_vol: vec![0.0; ac], arc_rank: vec![0.0; ac], arc_tick0: vec![0; ac], arc_tri: vec![0; ac], arc_id: vec![0; ac],
            arc_used: 0, arc_count: 0, arc_free: Vec::with_capacity(ac),
            site_count: 0, site_tri: Vec::new(), site_u: Vec::new(), site_v: Vec::new(), site_factor: Vec::new(),
            site_drop: Vec::new(), site_wait: Vec::new(), site_mask: Vec::new(),
            rain_alias: None, exposure: None, rain_accum: 0.0,
            wet, ledger: Ledger::default(), stats: Stats::default(),
            c_theta: 1.0, kv: 1.0, cos_edge: 0.0, g: [0.0, -9.81, 0.0], g_len: 9.81,
            pose_n: vec![0.0; nt * 3], has_pose: false,
            pose_buf: vec![0.0; nv * 3],
            rng_emit: Rng::new(seed, 1), rng_dyn: Rng::new(seed, 2), birth_from: -1,
            listen: 0, handle: 0,
            merge_keys: Vec::new(), merge_keys_b: Vec::new(), merge_hash: Vec::new(), merge_pos: Vec::new(), merge_rad: Vec::new(),
            merge_id: Vec::new(), merge_tri: Vec::new(), merge_u: Vec::new(), merge_v: Vec::new(), merge_cat: Vec::new(),
            merge_rel: Vec::new(), merge_hist: [0; 64],
            grid_a: MergeGrid::default(), grid_b: MergeGrid::default(), grid_bm: MergeGrid::default(),
            p,
        };
        s.apply_params();
        s.build_sites();
        s.build_rain();
        s
    }

    pub fn apply_params(&mut self) {
        let pi = std::f64::consts::PI;
        let th = (self.p.contact_angle * pi) / 180.0;
        let tau = d_tan(th / 2.0);
        self.c_theta = (pi * tau * (3.0 + tau * tau)) / 6.0;
        self.kv = 1.0 - d_exp(-DT / jmax(1e-6, self.p.vel_tau));
        self.cos_edge = d_cos((self.p.edge_angle * pi) / 180.0);
        let g = self.p.gravity;
        self.set_gravity(g[0], g[1], g[2]);
        self.wet.dry_time = self.p.dry_time;
    }

    pub fn set_gravity(&mut self, x: f64, y: f64, z: f64) {
        self.g = [x, y, z];
        self.g_len = (x * x + y * y + z * z).sqrt();
    }

    /// Pose animée : positions déformées dans `pose_buf` (on = true) ou retour au repos.
    pub fn set_pose(&mut self, on: bool) {
        if !on { self.has_pose = false; return; }
        let nt = self.px.n_tris;
        let px = &self.px; let d = &self.pose_buf;
        let nn = &mut self.pose_n;
        for t in 0..nt {
            let a = px.tri[t * 3] as usize * 3; let b = px.tri[t * 3 + 1] as usize * 3; let c = px.tri[t * 3 + 2] as usize * 3;
            let ux = d[b] - d[a]; let uy = d[b + 1] - d[a + 1]; let uz = d[b + 2] - d[a + 2];
            let vx = d[c] - d[a]; let vy = d[c + 1] - d[a + 1]; let vz = d[c + 2] - d[a + 2];
            let mut nx = uy * vz - uz * vy; let mut ny = uz * vx - ux * vz; let mut nz = ux * vy - uy * vx;
            let l = or((nx * nx + ny * ny + nz * nz).sqrt(), 1.0);
            nx /= l; ny /= l; nz /= l;
            let ul = or((ux * ux + uy * uy + uz * uz).sqrt(), 1.0);
            let e1x = ux / ul; let e1y = uy / ul; let e1z = uz / ul;
            let e2x = ny * e1z - nz * e1y; let e2y = nz * e1x - nx * e1z; let e2z = nx * e1y - ny * e1x;
            let (gx, gy, gz) = (self.g[0], self.g[1], self.g[2]);
            let ga = gx * e1x + gy * e1y + gz * e1z; let gb = gx * e2x + gy * e2y + gz * e2z; let gc = gx * nx + gy * ny + gz * nz;
            let o = t * 3;
            nn[o] = ga * px.e1[o] + gb * px.e2[o] + gc * px.n[o];
            nn[o + 1] = ga * px.e1[o + 1] + gb * px.e2[o + 1] + gc * px.n[o + 1];
            nn[o + 2] = ga * px.e1[o + 2] + gb * px.e2[o + 2] + gc * px.n[o + 2];
        }
        self.has_pose = true;
    }

    #[inline(always)]
    fn gravity_at(&self, t: usize) -> [f64; 3] {
        if self.has_pose { return [self.pose_n[t * 3], self.pose_n[t * 3 + 1], self.pose_n[t * 3 + 2]]; }
        self.g
    }

    // ------------------------------------------------------------------ sites et pluie
    fn build_sites(&mut self) {
        let px = &self.px; let p = &self.p;
        if p.mode == MODE_RAIN || px.n_tris == 0 { self.site_count = 0; return; }
        let nt = px.n_tris;
        let mut cdf = vec![0.0; nt];
        let mut acc = 0.0;
        for t in 0..nt {
            let m = (px.mask[px.tri[t * 3] as usize] as f64 + px.mask[px.tri[t * 3 + 1] as usize] as f64 + px.mask[px.tri[t * 3 + 2] as usize] as f64) / 3.0;
            acc += px.area[t] * m; cdf[t] = acc;
        }
        let want = (acc * p.site_density + 0.5).floor();
        if want <= 0.0 || acc <= 0.0 { self.site_count = 0; return; }
        let mut rng = Rng::new(self.seed, 10);
        let r = 0.7 / p.site_density.sqrt();
        let mut tris: Vec<i32> = Vec::new(); let mut us: Vec<f64> = Vec::new(); let mut vs: Vec<f64> = Vec::new(); let mut xs: Vec<f64> = Vec::new();
        let mut grid: HashMap<u32, Vec<usize>> = HashMap::new();
        let darts = want * 4.0;
        let mut d = 0.0;
        while d < darts && (tris.len() as f64) < want {
            d += 1.0;
            let target = rng.float() * acc;
            let (mut lo, mut hi) = (0usize, nt - 1);
            while lo < hi { let m = (lo + hi) >> 1; if cdf[m] < target { lo = m + 1; } else { hi = m; } }
            let mut a = rng.float(); let mut b = rng.float();
            if a + b > 1.0 { a = 1.0 - a; b = 1.0 - b; }
            let t = lo;
            let pt = px.bary_pos(t, a, b);
            let cx = ti32((pt[0] / r).floor()); let cy = ti32((pt[1] / r).floor()); let cz = ti32((pt[2] / r).floor());
            let mut ok = true;
            'cells: for dx in -1..=1 {
                for dy in -1..=1 {
                    for dz in -1..=1 {
                        if let Some(l) = grid.get(&hash32(cx.wrapping_add(dx), cy.wrapping_add(dy), cz.wrapping_add(dz), 0)) {
                            for &s in l {
                                let ex = xs[s * 3] - pt[0]; let ey = xs[s * 3 + 1] - pt[1]; let ez = xs[s * 3 + 2] - pt[2];
                                if ex * ex + ey * ey + ez * ez < r * r { ok = false; break 'cells; }
                            }
                        }
                    }
                }
            }
            if !ok { continue; }
            let s = tris.len();
            tris.push(t as i32); us.push(a); vs.push(b); xs.extend_from_slice(&pt);
            grid.entry(hash32(cx, cy, cz, 0)).or_default().push(s);
        }
        let n = tris.len();
        self.site_count = n;
        self.site_factor = vec![0.0; n]; self.site_drop = vec![-1; n]; self.site_wait = vec![0; n]; self.site_mask = vec![0.0; n];
        for s in 0..n {
            self.site_factor[s] = rng.range(0.3, 1.7);
            self.site_wait[s] = ti32((rng.float() * self.p.site_delay_max * TICK_RATE as f64).floor());
            let t = tris[s] as usize; let w = 1.0 - us[s] - vs[s];
            let px = &self.px;
            self.site_mask[s] = w * px.mask[px.tri[t * 3] as usize] as f64 + us[s] * px.mask[px.tri[t * 3 + 1] as usize] as f64 + vs[s] * px.mask[px.tri[t * 3 + 2] as usize] as f64;
        }
        self.site_tri = tris; self.site_u = us; self.site_v = vs;
    }

    pub fn build_rain(&mut self) {
        if self.p.mode == MODE_SWEAT { self.rain_alias = None; return; }
        let rd = self.p.rain_dir;
        let rl = or((rd[0] * rd[0] + rd[1] * rd[1] + rd[2] * rd[2]).sqrt(), 1.0);
        let dx = rd[0] / rl; let dy = rd[1] / rl; let dz = rd[2] / rl;
        if self.exposure.is_none() {
            let mut ex = vec![0.0; self.px.n_tris];
            compute_exposure_range(&self.px, dx, dy, dz, &mut ex, 0, self.px.n_tris);
            self.exposure = Some(ex);
        }
        let px = &self.px; let expo = self.exposure.as_ref().unwrap();
        let mut w: Vec<f64> = Vec::new(); let mut tris: Vec<i32> = Vec::new();
        let mut total = 0.0;
        for t in 0..px.n_tris {
            let facing = -(px.n[t * 3] * dx + px.n[t * 3 + 1] * dy + px.n[t * 3 + 2] * dz);
            if facing <= 0.0 { continue; }
            let m = (px.mask[px.tri[t * 3] as usize] as f64 + px.mask[px.tri[t * 3 + 1] as usize] as f64 + px.mask[px.tri[t * 3 + 2] as usize] as f64) / 3.0;
            let ww = px.area[t] * facing * expo[t] * m;
            if ww <= 0.0 { continue; }
            w.push(ww); tris.push(t as i32); total += ww;
        }
        if total <= 0.0 { self.rain_alias = None; return; }
        let (prob, alias) = build_alias(&w);
        self.rain_alias = Some(RainAlias { prob, alias, tris, total });
    }

    // ------------------------------------------------------------------ cases
    fn alloc(&mut self) -> i32 {
        if self.free_top > 0 {
            let h = &mut self.free;
            let top = h[0];
            self.free_top -= 1;
            let n = self.free_top;
            if n > 0 {
                let x = h[n];
                let mut k = 0usize;
                loop {
                    let mut c = 2 * k + 1;
                    if c >= n { break; }
                    if c + 1 < n && h[c + 1] < h[c] { c += 1; }
                    if h[c] >= x { break; }
                    h[k] = h[c]; k = c;
                }
                h[k] = x;
            }
            return top;
        }
        if self.used < self.cap { self.used += 1; return (self.used - 1) as i32; }
        -1
    }

    pub fn spawn(&mut self, tri: i32, u: f64, v: f64, vol: f64, rank: f64, state: u8) -> i32 {
        let ii = self.alloc();
        if ii < 0 { return -1; }
        let i = ii as usize;
        self.tri[i] = tri; self.u[i] = u; self.v[i] = v;
        self.vel[i * 3] = 0.0; self.vel[i * 3 + 1] = 0.0; self.vel[i * 3 + 2] = 0.0;
        self.vol[i] = vol; self.rad[i] = self.radius_of(vol); self.state[i] = state;
        self.id[i] = self.next_id; self.next_id = self.next_id.wrapping_add(1); self.rank[i] = rank;
        self.site[i] = -1; self.travel[i] = 0.0; self.lost[i] = 0.0; self.dep_acc[i] = 0.0; self.parent[i] = -1;
        self.next_bead[i] = self.draw_bead_spacing(ii);
        self.birth[i] = self.tick; self.pend[i] = 0.0;
        self.edge_out[i * 3] = 0.0; self.edge_out[i * 3 + 1] = 0.0; self.edge_out[i * 3 + 2] = 0.0;
        self.alive += 1;
        if self.listen & L_BIRTH != 0 { hooks::birth(self.handle, ii, self.birth_from); }
        ii
    }

    fn kill(&mut self, i: usize, cause: i32, into: i32) {
        if self.state[i] == DEAD { return; }
        if self.listen & L_DEATH != 0 { hooks::death(self.handle, i as i32, cause, into); }
        self.state[i] = DEAD;
        let ii = i as i32;
        for p in &mut self.parent[..self.used] { if *p == ii { *p = -1; } }
        let s = self.site[i];
        if s >= 0 && self.site_drop[s as usize] == ii { self.release_site(s as usize); }
        self.site[i] = -1;
        let mut k = self.free_top;
        self.free_top += 1;
        let h = &mut self.free;
        while k > 0 {
            let pk = (k - 1) >> 1;
            if h[pk] <= ii { break; }
            h[k] = h[pk]; k = pk;
        }
        h[k] = ii;
        self.alive -= 1;
    }

    fn release_site(&mut self, s: usize) {
        self.site_drop[s] = -1;
        self.site_wait[s] = ti32((self.lerp_rand(self.p.site_delay_min, self.p.site_delay_max, 0x51e, s as i32, 0) * TICK_RATE as f64).floor());
    }

    fn draw_bead_spacing(&self, i: i32) -> f64 {
        self.lerp_rand(self.p.bead_spacing_min, self.p.bead_spacing_max, 0xbead, i, 0) * 1e-3
    }

    #[inline]
    fn lerp_rand(&self, lo: f64, hi: f64, salt: i32, a: i32, b: i32) -> f64 {
        let h = hash32(self.seed ^ salt, a, b, self.tick % self.loop_ticks());
        lo + (hi - lo) * ((h >> 8) as f64 / 16777216.0)
    }

    #[inline(always)]
    pub fn radius_of(&self, vol: f64) -> f64 { d_cbrt(vol / self.c_theta) }
    #[inline(always)]
    pub fn volume_of(&self, radius: f64) -> f64 { self.c_theta * radius * radius * radius }
    #[inline(always)]
    pub fn position(&self, i: usize) -> [f64; 3] { self.px.bary_pos(self.tri[i] as usize, self.u[i], self.v[i]) }
    #[inline(always)]
    pub fn loop_ticks(&self) -> i32 { loop_ticks_of(self.p.loop_duration) }

    // ------------------------------------------------------------------ un tick
    pub fn step(&mut self) {
        self.emit();
        self.grow();
        self.do_move();
        self.update_arcs();
        self.merge();
        self.cleanup();
        self.tick += 1;
    }

    /// Un tick chronométré phase par phase (banc natif seulement) : émission, croissance, déplacement, arcs, fusion, nettoyage.
    #[cfg(not(target_arch = "wasm32"))]
    #[doc(hidden)]
    pub fn step_profiled(&mut self, acc: &mut [f64; 6]) {
        let t = std::time::Instant::now(); self.emit(); let t1 = std::time::Instant::now(); acc[0] += (t1 - t).as_secs_f64();
        self.grow(); let t2 = std::time::Instant::now(); acc[1] += (t2 - t1).as_secs_f64();
        self.do_move(); let t3 = std::time::Instant::now(); acc[2] += (t3 - t2).as_secs_f64();
        self.update_arcs(); let t4 = std::time::Instant::now(); acc[3] += (t4 - t3).as_secs_f64();
        self.merge(); let t5 = std::time::Instant::now(); acc[4] += (t5 - t4).as_secs_f64();
        self.cleanup(); acc[5] += t5.elapsed().as_secs_f64();
        self.tick += 1;
    }

    fn emit(&mut self) {
        for s in 0..self.site_count {
            if self.site_drop[s] >= 0 { continue; }
            if self.site_wait[s] > 0 { self.site_wait[s] -= 1; continue; }
            let v0 = self.volume_of(0.05e-3);
            let i = self.spawn(self.site_tri[s], self.site_u[s], self.site_v[s], v0, s as f64 / self.site_count as f64, PINNED);
            if i < 0 { break; }
            self.site[i as usize] = s as i32; self.site_drop[s] = i;
            self.ledger.emitted += v0; self.stats.emitted += 1.0;
        }
        if self.rain_alias.is_some() && self.p.rain_rate > 0.0 {
            let pi = std::f64::consts::PI;
            let r_min = self.p.rain_radius_min * 1e-3; let r_max = self.p.rain_radius_max * 1e-3;
            let mean_vol = (pi / 3.0) * (r_min * r_min * r_min + r_min * r_min * r_max + r_min * r_max * r_max + r_max * r_max * r_max);
            let total = self.rain_alias.as_ref().unwrap().total;
            self.rain_accum += ((self.p.rain_rate / 3.6e6) * total * DT) / mean_vol;
            while self.rain_accum >= 1.0 {
                self.rain_accum -= 1.0;
                let (t, a, b, rr, rank) = {
                    let ra = self.rain_alias.as_ref().unwrap();
                    let rng = &mut self.rng_emit;
                    let n = ra.prob.len();
                    let k = (rng.float() * n as f64).floor() as usize;
                    let k = if rng.float() < ra.prob[k] { k } else { ra.alias[k] as usize };
                    let t = ra.tris[k];
                    let mut a = rng.float(); let mut b = rng.float();
                    if a + b > 1.0 { a = 1.0 - a; b = 1.0 - b; }
                    let rr = rng.range(r_min, r_max);
                    (t, a, b, rr, 0.0)
                };
                let vol = (4.0 / 3.0) * pi * rr * rr * rr;
                let _ = rank;
                let rank = self.rng_emit.float();
                let i = self.spawn(t, a, b, vol, rank, PINNED);
                if i < 0 { self.stats.rejected_rain += 1.0; break; }
                self.ledger.emitted += vol; self.stats.emitted += 1.0;
            }
        }
    }

    fn grow(&mut self) {
        for i in 0..self.used {
            if self.state[i] == DEAD { continue; }
            let s = self.site[i];
            if s >= 0 {
                let s = s as usize;
                let add = self.p.growth_rate * self.site_factor[s] * self.site_mask[s] * DT;
                self.vol[i] += add; self.ledger.emitted += add;
            }
            let a = self.rad[i];
            let mut ev = self.p.evaporation * a * a * DT;
            if ev > self.vol[i] { ev = self.vol[i]; }
            self.vol[i] -= ev; self.ledger.evaporated += ev;
            self.rad[i] = self.radius_of(self.vol[i]);
        }
    }

    fn do_move(&mut self) {
        let pin_r2 = sq(self.p.pin_radius * 1e-3);
        let hang_r2 = sq(self.p.hang_radius * 1e-3);
        let lt = self.loop_ticks();
        let cycles = jmax(1.0, (self.p.gust_freq * self.p.loop_duration + 0.5).floor());
        let gust = 1.0 + self.p.gust_amp * periodic_noise1((((self.tick % lt) as f64) / lt as f64) * cycles, cycles, self.seed);
        let wx = self.p.wind[0] * gust; let wy = self.p.wind[1] * gust; let wz = self.p.wind[2] * gust;
        let phase_mask = STATIC_PHASE - 1;
        let mut i = 0usize;
        while i < self.used {
            let ii = i;
            i += 1;
            let i = ii;
            let st0 = self.state[i];
            if st0 == DEAD { continue; }
            if st0 != RUNNING && ((i as i32 + self.tick) & phase_mask) != 0 { continue; }
            let t = self.tri[i] as usize; let o = t * 3;
            let (nx, ny, nz) = (self.px.n[o], self.px.n[o + 1], self.px.n[o + 2]);
            let g = self.gravity_at(t);
            let gl = or(or((g[0] * g[0] + g[1] * g[1] + g[2] * g[2]).sqrt(), self.g_len), 9.81);
            let fx = g[0] + wx; let fy = g[1] + wy; let fz = g[2] + wz;
            let fnn = fx * nx + fy * ny + fz * nz;
            let mut tx = fx - fnn * nx; let mut ty = fy - fnn * ny; let mut tz = fz - fnn * nz;
            let eo = i * 3;
            let has_eo = self.edge_out[eo] != 0.0 || self.edge_out[eo + 1] != 0.0 || self.edge_out[eo + 2] != 0.0;
            if has_eo {
                let fe = tx * self.edge_out[eo] + ty * self.edge_out[eo + 1] + tz * self.edge_out[eo + 2];
                if fe > 0.0 {
                    tx -= fe * self.edge_out[eo];
                    ty -= fe * self.edge_out[eo + 1];
                    tz -= fe * self.edge_out[eo + 2];
                }
            }
            let tl = (tx * tx + ty * ty + tz * tz).sqrt();
            let slope = tl / gl;
            let mut cos_b = (g[0] * nx + g[1] * ny + g[2] * nz) / gl;
            if has_eo {
                let ge = (g[0] * self.edge_out[eo] + g[1] * self.edge_out[eo + 1] + g[2] * self.edge_out[eo + 2]) / gl;
                if ge > cos_b { cos_b = ge; }
            }
            if cos_b < 0.0 { cos_b = 0.0; }
            let pp = self.position(i);
            let mut a = self.rad[i];
            let tick = self.tick;
            let w = self.wet.sample(pp[0], pp[1], pp[2], tick);
            let dc = pin_r2 * (1.0 + (self.p.wet_pin_scale - 1.0) * w);
            let mut d = a * a * slope;
            self.pend[i] = cos_b * jmin(1.0, (a * a * cos_b) / hang_r2);

            if a * a * cos_b > hang_r2 {
                let frac = self.p.detach_fraction;
                self.detach(i, pp, a, frac);
                if self.state[i] == DEAD { continue; }
                a = self.rad[i];
                d = a * a * slope;
                self.pend[i] = cos_b * jmin(1.0, (a * a * cos_b) / hang_r2);
            }

            let mut st = self.state[i];
            if st != RUNNING && d > dc {
                st = RUNNING;
                let s = self.site[i];
                if s >= 0 { self.release_site(s as usize); self.site[i] = -1; }
                let rr = a * self.p.trail_width;
                self.wet.deposit(pp[0], pp[1], pp[2], rr, tick, nx, ny, nz);
                if self.listen & L_DEPOSIT != 0 { hooks::deposit(self.handle, pp[0], pp[1], pp[2], a * self.p.trail_width, tick, i as i32); }
            } else if st == RUNNING && d < self.p.stop_factor * dc {
                st = if cos_b > 0.5 { HANGING } else { PINNED };
            }
            self.state[i] = st;
            if st == RUNNING && self.site[i] >= 0 { let s = self.site[i] as usize; self.release_site(s); self.site[i] = -1; }
            if st != RUNNING {
                self.vel[i * 3] = 0.0; self.vel[i * 3 + 1] = 0.0; self.vel[i * 3 + 2] = 0.0;
                continue;
            }

            let (bx, by, bz);
            if tl > 1e-12 { bx = tx / tl; by = ty / tl; bz = tz / tl; } else {
                let vl = (sq(self.vel[i * 3]) + sq(self.vel[i * 3 + 1]) + sq(self.vel[i * 3 + 2])).sqrt();
                if vl < 1e-12 { self.state[i] = PINNED; continue; }
                bx = self.vel[i * 3] / vl; by = self.vel[i * 3 + 1] / vl; bz = self.vel[i * 3 + 2] / vl;
            }
            let lx = ny * bz - nz * by; let ly = nz * bx - nx * bz; let lz = nx * by - ny * bx;
            let wf = self.p.wander_freq;
            let mut wander = self.p.wander_amp * value_noise3(pp[0] * wf, pp[1] * wf, pp[2] * wf, self.seed);
            if self.p.wander_slow_amp != 0.0 {
                let wsf = self.p.wander_slow_freq;
                wander += self.p.wander_slow_amp * value_noise3(pp[0] * wsf, pp[1] * wsf, pp[2] * wsf, self.seed ^ 0x51a7);
            }
            let mut attract = 0.0;
            if self.p.wet_attract != 0.0 {
                let fxp = pp[0] + 1.5 * a * bx; let fyp = pp[1] + 1.5 * a * by; let fzp = pp[2] + 1.5 * a * bz;
                let wet = &mut self.wet;
                let wl = wet.sample(fxp + 3.0 * a * lx, fyp + 3.0 * a * ly, fzp + 3.0 * a * lz, tick) + wet.sample(fxp + a * lx, fyp + a * ly, fzp + a * lz, tick);
                let wr = wet.sample(fxp - 3.0 * a * lx, fyp - 3.0 * a * ly, fzp - 3.0 * a * lz, tick) + wet.sample(fxp - a * lx, fyp - a * ly, fzp - a * lz, tick);
                #[allow(clippy::manual_clamp)]
                let dd = { let d = wl - wr; if d > 1.0 { 1.0 } else if d < -1.0 { -1.0 } else { d } };
                attract = self.p.wet_attract * dd;
            }
            let k = wander + attract;
            let mut dx = bx + lx * k; let mut dy = by + ly * k; let mut dz = bz + lz * k;
            let dl = (dx * dx + dy * dy + dz * dz).sqrt();
            dx /= dl; dy /= dl; dz /= dl;
            let mut uu = (self.p.mobility * (d - dc)) / pin_r2;
            if uu < 0.0 { uu = 0.0; }
            if uu > self.p.max_speed { uu = self.p.max_speed; }
            let vo = i * 3;
            let kv = self.kv;
            self.vel[vo] += (uu * dx - self.vel[vo]) * kv;
            self.vel[vo + 1] += (uu * dy - self.vel[vo + 1]) * kv;
            self.vel[vo + 2] += (uu * dz - self.vel[vo + 2]) * kv;
            let vn = self.vel[vo] * nx + self.vel[vo + 1] * ny + self.vel[vo + 2] * nz;
            self.vel[vo] -= vn * nx; self.vel[vo + 1] -= vn * ny; self.vel[vo + 2] -= vn * nz;
            let speed = (sq(self.vel[vo]) + sq(self.vel[vo + 1]) + sq(self.vel[vo + 2])).sqrt();

            let (sx, sy, sz) = (pp[0], pp[1], pp[2]);
            let moved = self.walk(i, self.vel[vo] * DT, self.vel[vo + 1] * DT, self.vel[vo + 2] * DT, a);
            if self.state[i] == DEAD { continue; }
            if (self.edge_out[eo] != 0.0 || self.edge_out[eo + 1] != 0.0 || self.edge_out[eo + 2] != 0.0)
                && sq(self.vel[vo]) + sq(self.vel[vo + 1]) + sq(self.vel[vo + 2]) <= sq(0.05 * speed)
            {
                let no2 = self.tri[i] as usize * 3;
                let mut cos_b2 = (g[0] * self.px.n[no2] + g[1] * self.px.n[no2 + 1] + g[2] * self.px.n[no2 + 2]) / gl;
                let ge2 = (g[0] * self.edge_out[eo] + g[1] * self.edge_out[eo + 1] + g[2] * self.edge_out[eo + 2]) / gl;
                if ge2 > cos_b2 { cos_b2 = ge2; }
                self.state[i] = if cos_b2 > 0.5 { HANGING } else { PINNED };
                self.vel[vo] = 0.0; self.vel[vo + 1] = 0.0; self.vel[vo + 2] = 0.0;
                continue;
            }

            let p = &self.p;
            let mut loss = p.film_thickness * (2.0 * a * p.trail_width) * moved * (1.0 - p.wet_loss_reduce * w);
            if loss > self.vol[i] { loss = self.vol[i]; }
            self.vol[i] -= loss; self.lost[i] += loss; self.ledger.deposited += loss;
            self.rad[i] = self.radius_of(self.vol[i]);
            self.travel[i] += moved;
            if moved > 0.0 {
                let rr = a * self.p.trail_width;
                let spacing = jmax(2.5e-4, rr * 0.5);
                let q = self.position(i);
                let ex = q[0] - sx; let ey = q[1] - sy; let ez = q[2] - sz;
                let seg = (ex * ex + ey * ey + ez * ez).sqrt();
                let mut dd = spacing - self.dep_acc[i];
                let no = self.tri[i] as usize * 3;
                let (n0, n1, n2) = (self.px.n[no], self.px.n[no + 1], self.px.n[no + 2]);
                self.wet.deposit_segment(sx, sy, sz, q[0], q[1], q[2], rr, tick, n0, n1, n2);
                let listen = self.listen & L_DEPOSIT != 0;
                while dd <= seg {
                    if listen {
                        let f = if seg > 0.0 { dd / seg } else { 1.0 };
                        hooks::deposit(self.handle, sx + ex * f, sy + ey * f, sz + ez * f, rr, tick, i as i32);
                    }
                    dd += spacing;
                }
                self.dep_acc[i] = seg - (dd - spacing);
            }
            if self.travel[i] >= self.next_bead[i] && speed > self.p.bead_min_speed {
                let bv = self.p.bead_fraction * self.lost[i];
                self.travel[i] = 0.0; self.lost[i] = 0.0; self.next_bead[i] = self.draw_bead_spacing(i as i32);
                if bv > self.p.vol_min * 2.0 {
                    self.birth_from = i as i32;
                    let b = self.spawn(self.tri[i], self.u[i], self.v[i], bv, self.rank[i], PINNED);
                    self.birth_from = -1;
                    if b >= 0 { self.parent[b as usize] = i as i32; self.ledger.deposited -= bv; self.stats.beads += 1.0; }
                }
            }
        }
    }

    /// Marche sur la surface : déplacement 3D tangent depuis la goutte i ; renvoie la distance parcourue.
    fn walk(&mut self, i: usize, dx: f64, dy: f64, dz: f64, a: f64) -> f64 {
        let mut t = self.tri[i] as usize;
        let mut u = self.u[i]; let mut v = self.v[i];
        let (mut rx, mut ry, mut rz) = (dx, dy, dz);
        let mut travelled = 0.0;
        let vo = i * 3; let eo = i * 3;
        self.edge_out[eo] = 0.0; self.edge_out[eo + 1] = 0.0; self.edge_out[eo + 2] = 0.0;
        let mut crossings = 0;
        let mut bound_j: i32 = -1;
        let mut blocked = 0;
        while crossings < 32 {
            let px = &self.px;
            let o = t * 3;
            let ddx = rx * px.e1[o] + ry * px.e1[o + 1] + rz * px.e1[o + 2];
            let ddy = rx * px.e2[o] + ry * px.e2[o + 1] + rz * px.e2[o + 2];
            let len = (ddx * ddx + ddy * ddy).sqrt();
            if len < 1e-15 { break; }
            let dv = ddy / px.y2[t];
            let du = (ddx - dv * px.x2[t]) / px.l1[t];
            let ww = [1.0 - u - v, u, v];
            let dw = [-du - dv, du, dv];
            let mut tc = 1.0; let mut j: i32 = -1;
            for k in 0..3 {
                if dw[k] < 0.0 && k as i32 != bound_j {
                    let tk = -ww[k] / dw[k];
                    if tk < tc { tc = tk; j = k as i32; }
                }
            }
            if tc < 0.0 { tc = 0.0; }
            if j < 0 {
                u += du; v += dv;
                travelled += len;
                break;
            }
            u += du * tc; v += dv * tc;
            travelled += len * tc;
            let remain = 1.0 - tc;
            rx *= remain; ry *= remain; rz *= remain;
            let ju = j as usize;
            let k = (ju + 1) % 3;
            let wk = if k == 0 { 1.0 - u - v } else if k == 1 { u } else { v };
            let k1 = (k + 1) % 3;
            let wk1 = if k1 == 0 { 1.0 - u - v } else if k1 == 1 { u } else { v };
            let sum = wk + wk1;
            let s = if sum > 0.0 { wk1 / sum } else { 0.5 };
            let va = px.tri[o + k] as usize; let vb = px.tri[o + k1] as usize;
            let nb = px.nb_tri[o + k];
            let pos = &px.pos;
            let mut ex = pos[vb * 3] - pos[va * 3]; let mut ey = pos[vb * 3 + 1] - pos[va * 3 + 1]; let mut ez = pos[vb * 3 + 2] - pos[va * 3 + 2];
            let el = (ex * ex + ey * ey + ez * ez).sqrt(); ex /= el; ey /= el; ez /= el;
            let mut mx = px.n[o + 1] * ez - px.n[o + 2] * ey; let mut my = px.n[o + 2] * ex - px.n[o] * ez; let mut mz = px.n[o] * ey - px.n[o + 1] * ex;
            let vj = px.tri[o + ju] as usize * 3;
            if (pos[vj] - pos[va * 3]) * mx + (pos[vj + 1] - pos[va * 3 + 1]) * my + (pos[vj + 2] - pos[va * 3 + 2]) * mz > 0.0 { mx = -mx; my = -my; mz = -mz; }

            if nb < 0 {
                // bord libre : saut de coque, sinon glisse le long du bord
                let pp = px.bary_pos(t, u, v);
                let vl = (sq(self.vel[vo]) + sq(self.vel[vo + 1]) + sq(self.vel[vo + 2])).sqrt();
                if px.shells > 1 && vl > 1e-9 {
                    let qx = pp[0] + (self.vel[vo] / vl) * a; let qy = pp[1] + (self.vel[vo + 1] / vl) * a; let qz = pp[2] + (self.vel[vo + 2] / vl) * a;
                    if let Some(h) = px.closest_point(qx, qy, qz, a, t as i32, px.shell[t]) {
                        t = h.tri as usize; u = h.u; v = h.v;
                        project_tangent(&mut self.vel, vo, &self.px.n, t * 3, true);
                        self.stats.shell_jumps += 1.0;
                        break;
                    }
                }
                self.edge_out[eo] = mx; self.edge_out[eo + 1] = my; self.edge_out[eo + 2] = mz;
                let eps = 1e-9;
                if ju == 0 { u -= eps / 2.0; v -= eps / 2.0; } else if ju == 1 { u += eps; } else { v += eps; }
                blocked += 1;
                if blocked >= 2 { self.vel[vo] = 0.0; self.vel[vo + 1] = 0.0; self.vel[vo + 2] = 0.0; break; }
                let rv = rx * ex + ry * ey + rz * ez;
                rx = rv * ex; ry = rv * ey; rz = rv * ez;
                let vv = self.vel[vo] * ex + self.vel[vo + 1] * ey + self.vel[vo + 2] * ez;
                self.vel[vo] = vv * ex; self.vel[vo + 1] = vv * ey; self.vel[vo + 2] = vv * ez;
                bound_j = j;
                crossings += 1;
                continue;
            }

            // arête vive convexe : la goutte s'échappe
            let speed = (sq(self.vel[vo]) + sq(self.vel[vo + 1]) + sq(self.vel[vo + 2])).sqrt();
            if px.edge_convex[o + k] != 0 && px.edge_cos[o + k] < self.cos_edge && speed > self.p.edge_escape_speed {
                self.tri[i] = t as i32; self.u[i] = u; self.v[i] = v;
                let pp = self.px.bary_pos(t, u, v);
                self.stats.edge_escapes += 1.0;
                self.detach(i, pp, a, 1.0);
                return travelled;
            }

            // passage au voisin
            let nbu = nb as usize;
            let no = nbu * 3; let ke = px.nb_edge[o + k] as usize;
            let ke1 = (ke + 1) % 3; let kopp = (ke + 2) % 3;
            let (wke, wke1) = if px.tri[no + ke] as usize == vb { (s, 1.0 - s) } else { (1.0 - s, s) };
            let eps = 1e-9;
            let mut wn = [0.0f64; 3];
            wn[ke] = wke * (1.0 - eps); wn[ke1] = wke1 * (1.0 - eps); wn[kopp] = eps;
            let mut qx = px.n[no + 1] * ez - px.n[no + 2] * ey; let mut qy = px.n[no + 2] * ex - px.n[no] * ez; let mut qz = px.n[no] * ey - px.n[no + 1] * ex;
            let vopp = px.tri[no + kopp] as usize * 3;
            if (pos[vopp] - pos[va * 3]) * qx + (pos[vopp + 1] - pos[va * 3 + 1]) * qy + (pos[vopp + 2] - pos[va * 3 + 2]) * qz < 0.0 { qx = -qx; qy = -qy; qz = -qz; }
            if px.edge_convex[o + k] != 0 && px.edge_cos[o + k] < self.cos_edge {
                let g_nb = self.gravity_at(nbu);
                if g_nb[0] * qx + g_nb[1] * qy + g_nb[2] * qz <= 0.0 {
                    let g_t = self.gravity_at(t);
                    let gn_nb = g_nb[0] * self.px.n[no] + g_nb[1] * self.px.n[no + 1] + g_nb[2] * self.px.n[no + 2];
                    let gn_t = g_t[0] * self.px.n[o] + g_t[1] * self.px.n[o + 1] + g_t[2] * self.px.n[o + 2];
                    if gn_nb > gn_t {
                        t = nbu; u = wn[1]; v = wn[2];
                        self.edge_out[eo] = -qx; self.edge_out[eo + 1] = -qy; self.edge_out[eo + 2] = -qz;
                        bound_j = kopp as i32;
                    } else {
                        self.edge_out[eo] = mx; self.edge_out[eo + 1] = my; self.edge_out[eo + 2] = mz;
                        if ju == 0 { u -= eps / 2.0; v -= eps / 2.0; } else if ju == 1 { u += eps; } else { v += eps; }
                        bound_j = j;
                    }
                    blocked += 1;
                    if blocked >= 2 { self.vel[vo] = 0.0; self.vel[vo + 1] = 0.0; self.vel[vo + 2] = 0.0; break; }
                    let rv = rx * ex + ry * ey + rz * ez;
                    rx = rv * ex; ry = rv * ey; rz = rv * ez;
                    let vv = self.vel[vo] * ex + self.vel[vo + 1] * ey + self.vel[vo + 2] * ez;
                    self.vel[vo] = vv * ex; self.vel[vo + 1] = vv * ey; self.vel[vo + 2] = vv * ez;
                    crossings += 1;
                    continue;
                }
            }
            let r_e = rx * ex + ry * ey + rz * ez; let r_m = rx * mx + ry * my + rz * mz;
            rx = r_e * ex + r_m * qx; ry = r_e * ey + r_m * qy; rz = r_e * ez + r_m * qz;
            let v_e = self.vel[vo] * ex + self.vel[vo + 1] * ey + self.vel[vo + 2] * ez;
            let v_m = self.vel[vo] * mx + self.vel[vo + 1] * my + self.vel[vo + 2] * mz;
            self.vel[vo] = v_e * ex + v_m * qx; self.vel[vo + 1] = v_e * ey + v_m * qy; self.vel[vo + 2] = v_e * ez + v_m * qz;
            t = nbu; u = wn[1]; v = wn[2];
            bound_j = -1;
            crossings += 1;
        }
        if crossings as f64 > self.stats.max_crossings { self.stats.max_crossings = crossings as f64; }
        if u < 0.0 { u = 0.0; }
        if v < 0.0 { v = 0.0; }
        if u + v > 1.0 { let sc = 1.0 / (u + v); u *= sc; v *= sc; }
        self.tri[i] = t as i32; self.u[i] = u; self.v[i] = v;
        travelled
    }

    /// Une fraction du volume quitte la surface et devient un arc balistique.
    fn detach(&mut self, i: usize, pp: [f64; 3], a: f64, fraction: f64) {
        let t = self.tri[i] as usize;
        let ai = self.alloc_arc();
        let vo = i * 3;
        let fv = self.vol[i] * fraction;
        if ai < 0 { return; }
        let full_detach = fraction >= 1.0 || self.vol[i] - fv < self.p.vol_min * 2.0;
        let arc_v = if full_detach { self.vol[i] } else { fv };
        let aiu = ai as usize;
        let o = aiu * 3;
        let h = a * 0.6;
        let eo = i * 3;
        let (ex, ey, ez) = (self.edge_out[eo], self.edge_out[eo + 1], self.edge_out[eo + 2]);
        let (mut ox, mut oy, mut oz) = (self.px.n[t * 3], self.px.n[t * 3 + 1], self.px.n[t * 3 + 2]);
        if ex != 0.0 || ey != 0.0 || ez != 0.0 {
            let gt = self.gravity_at(t);
            if gt[0] * ex + gt[1] * ey + gt[2] * ez > gt[0] * ox + gt[1] * oy + gt[2] * oz {
                ox = ex; oy = ey; oz = ez;
            }
        }
        self.arc_p0[o] = pp[0] + ox * h; self.arc_p0[o + 1] = pp[1] + oy * h; self.arc_p0[o + 2] = pp[2] + oz * h;
        self.arc_v0[o] = self.vel[vo]; self.arc_v0[o + 1] = self.vel[vo + 1]; self.arc_v0[o + 2] = self.vel[vo + 2];
        self.arc_prev[o] = self.arc_p0[o]; self.arc_prev[o + 1] = self.arc_p0[o + 1]; self.arc_prev[o + 2] = self.arc_p0[o + 2];
        self.arc_vol[aiu] = arc_v; self.arc_rank[aiu] = self.rank[i]; self.arc_tick0[aiu] = self.tick; self.arc_tri[aiu] = t as i32;
        self.arc_id[aiu] = self.next_id; self.next_id = self.next_id.wrapping_add(1);
        self.stats.detached += 1.0;
        if self.listen & L_ARC_START != 0 { hooks::arc_start(self.handle, ai, i as i32); }
        if full_detach {
            self.vol[i] = 0.0;
            self.kill(i, DIE_DETACHED, -1);
        } else {
            self.vol[i] -= arc_v;
            self.rad[i] = self.radius_of(self.vol[i]);
            self.state[i] = HANGING;
            self.vel[vo] = 0.0; self.vel[vo + 1] = 0.0; self.vel[vo + 2] = 0.0;
        }
    }

    fn alloc_arc(&mut self) -> i32 {
        let a;
        if let Some(x) = self.arc_free.pop() { a = x as usize; }
        else if self.arc_used < self.arc_cap { a = self.arc_used; self.arc_used += 1; }
        else { return -1; }
        self.arc_alive[a] = 1; self.arc_count += 1;
        a as i32
    }

    fn free_arc(&mut self, a: usize) { self.arc_alive[a] = 0; self.arc_count -= 1; self.arc_free.push(a as i32); }

    /// Position d'un arc à l'instant `tick` (repère objet).
    pub fn arc_position(&self, a: usize, tick: i32) -> [f64; 3] {
        let s = (tick - self.arc_tick0[a]) as f64 * DT; let o = a * 3; let g = &self.g;
        [
            self.arc_p0[o] + self.arc_v0[o] * s + 0.5 * g[0] * s * s,
            self.arc_p0[o + 1] + self.arc_v0[o + 1] * s + 0.5 * g[1] * s * s,
            self.arc_p0[o + 2] + self.arc_v0[o + 2] * s + 0.5 * g[2] * s * s,
        ]
    }

    fn update_arcs(&mut self) {
        let mut a = 0usize;
        while a < self.arc_used {
            let aa = a; a += 1;
            let a = aa;
            if self.arc_alive[a] == 0 { continue; }
            let o = a * 3;
            let q = self.arc_position(a, self.tick + 1);
            let first = self.tick == self.arc_tick0[a];
            let hit = self.px.segment_hit(self.arc_prev[o], self.arc_prev[o + 1], self.arc_prev[o + 2], q[0], q[1], q[2], if first { self.arc_tri[a] } else { -1 });
            if let Some(h) = hit {
                self.land(a, h.tri, h.u, h.v);
                continue;
            }
            self.arc_prev[o] = q[0]; self.arc_prev[o + 1] = q[1]; self.arc_prev[o + 2] = q[2];
            if (self.tick + 1 - self.arc_tick0[a]) as f64 * DT > self.p.max_fall_time {
                self.ledger.exited += self.arc_vol[a];
                if self.listen & L_ARC_END != 0 { hooks::arc_end(self.handle, a as i32, -1); }
                self.free_arc(a);
            }
        }
    }

    /// Marche géométrique pure d'une perle d'éclaboussure en mètres sur la surface contiguë (6.2b).
    fn walk_splash(&self, t0: usize, u0: f64, v0: f64, dx: f64, dy: f64, dz: f64) -> (i32, f64, f64) {
        let px = &self.px;
        let mut t = t0; let mut u = u0; let mut v = v0;
        let (mut rx, mut ry, mut rz) = (dx, dy, dz);
        for _ in 0..64 {
            let o = t * 3;
            let ddx = rx * px.e1[o] + ry * px.e1[o + 1] + rz * px.e1[o + 2];
            let ddy = rx * px.e2[o] + ry * px.e2[o + 1] + rz * px.e2[o + 2];
            let len = (ddx * ddx + ddy * ddy).sqrt();
            if len < 1e-15 { break; }
            let dv = ddy / px.y2[t];
            let du = (ddx - dv * px.x2[t]) / px.l1[t];
            let ww = [1.0 - u - v, u, v];
            let dw = [-du - dv, du, dv];
            let mut tc = 1.0; let mut j: i32 = -1;
            for k in 0..3 {
                if dw[k] < 0.0 {
                    let tk = -ww[k] / dw[k];
                    if tk < tc { tc = tk; j = k as i32; }
                }
            }
            if tc < 0.0 { tc = 0.0; }
            if j < 0 {
                u += du; v += dv;
                break;
            }
            u += du * tc; v += dv * tc;
            let remain = 1.0 - tc;
            rx *= remain; ry *= remain; rz *= remain;
            let ju = j as usize;
            let k = (ju + 1) % 3;
            let nb = px.nb_tri[o + k];
            if nb < 0 { return (-1, 0.0, 0.0); }
            if px.edge_cos[o + k] <= 0.3 {
                let eps = 1e-6;
                if ju == 0 { u -= eps / 2.0; v -= eps / 2.0; } else if ju == 1 { u += eps; } else { v += eps; }
                break;
            }
            let wk = if k == 0 { 1.0 - u - v } else if k == 1 { u } else { v };
            let k1 = (k + 1) % 3;
            let wk1 = if k1 == 0 { 1.0 - u - v } else if k1 == 1 { u } else { v };
            let sum = wk + wk1;
            let s = if sum > 0.0 { wk1 / sum } else { 0.5 };
            let va = px.tri[o + k] as usize; let vb = px.tri[o + k1] as usize;
            let pos = &px.pos;
            let mut ex = pos[vb * 3] - pos[va * 3]; let mut ey = pos[vb * 3 + 1] - pos[va * 3 + 1]; let mut ez = pos[vb * 3 + 2] - pos[va * 3 + 2];
            let el = (ex * ex + ey * ey + ez * ez).sqrt(); ex /= el; ey /= el; ez /= el;
            let mut mx = px.n[o + 1] * ez - px.n[o + 2] * ey; let mut my = px.n[o + 2] * ex - px.n[o] * ez; let mut mz = px.n[o] * ey - px.n[o + 1] * ex;
            let vj = px.tri[o + ju] as usize * 3;
            if (pos[vj] - pos[va * 3]) * mx + (pos[vj + 1] - pos[va * 3 + 1]) * my + (pos[vj + 2] - pos[va * 3 + 2]) * mz > 0.0 { mx = -mx; my = -my; mz = -mz; }
            let nbu = nb as usize;
            let no = nbu * 3; let ke = px.nb_edge[o + k] as usize;
            let ke1 = (ke + 1) % 3; let kopp = (ke + 2) % 3;
            let (wke, wke1) = if px.tri[no + ke] as usize == vb { (s, 1.0 - s) } else { (1.0 - s, s) };
            let eps = 1e-9;
            let mut wn = [0.0f64; 3];
            wn[ke] = wke * (1.0 - eps); wn[ke1] = wke1 * (1.0 - eps); wn[kopp] = eps;
            let mut qx = px.n[no + 1] * ez - px.n[no + 2] * ey; let mut qy = px.n[no + 2] * ex - px.n[no] * ez; let mut qz = px.n[no] * ey - px.n[no + 1] * ex;
            let vopp = px.tri[no + kopp] as usize * 3;
            if (pos[vopp] - pos[va * 3]) * qx + (pos[vopp + 1] - pos[va * 3 + 1]) * qy + (pos[vopp + 2] - pos[va * 3 + 2]) * qz < 0.0 { qx = -qx; qy = -qy; qz = -qz; }
            let r_e = rx * ex + ry * ey + rz * ez; let r_m = rx * mx + ry * my + rz * mz;
            rx = r_e * ex + r_m * qx; ry = r_e * ey + r_m * qy; rz = r_e * ez + r_m * qz;
            t = nbu; u = wn[1]; v = wn[2];
        }
        if u < 0.0 { u = 0.0; }
        if v < 0.0 { v = 0.0; }
        if u + v > 1.0 { let sc = 1.0 / (u + v); u *= sc; v *= sc; }
        (t as i32, u, v)
    }

    fn land(&mut self, a: usize, t: i32, u: f64, v: f64) {
        let vol = self.arc_vol[a];
        let keep = vol * self.p.land_keep;
        self.birth_from = -2 - a as i32;
        let i = self.spawn(t, u, v, keep, self.arc_rank[a], PINNED);
        self.birth_from = if i >= 0 { i } else { -1 };
        let mut rest = vol - if i >= 0 { keep } else { 0.0 };
        if i >= 0 {
            let iu = i as usize;
            let s = (self.tick + 1 - self.arc_tick0[a]) as f64 * DT; let o = a * 3; let g = self.g;
            self.vel[iu * 3] = (self.arc_v0[o] + g[0] * s) * 0.3;
            self.vel[iu * 3 + 1] = (self.arc_v0[o + 1] + g[1] * s) * 0.3;
            self.vel[iu * 3 + 2] = (self.arc_v0[o + 2] + g[2] * s) * 0.3;
            project_tangent(&mut self.vel, iu * 3, &self.px.n, t as usize * 3, false);
        }
        self.stats.landed += 1.0;
        if self.listen & L_ARC_END != 0 { hooks::arc_end(self.handle, a as i32, i); }
        let n = self.p.splash_beads;
        if n > 0.0 && rest > self.p.vol_min * 2.0 {
            let no = t as usize * 3;
            let nx = self.px.n[no]; let ny = self.px.n[no + 1]; let nz = self.px.n[no + 2];
            let (rx, ry, rz) = if ny.abs() > 0.9 { (1.0, 0.0, 0.0) } else { (0.0, 1.0, 0.0) };
            let mut t1x = ry * nz - rz * ny; let mut t1y = rz * nx - rx * nz; let mut t1z = rx * ny - ry * nx;
            let t1l = or((t1x * t1x + t1y * t1y + t1z * t1z).sqrt(), 1.0);
            t1x /= t1l; t1y /= t1l; t1z /= t1l;
            let t2x = ny * t1z - nz * t1y; let t2y = nz * t1x - nx * t1z; let t2z = nx * t1y - ny * t1x;
            let r_imp = self.radius_of(vol);
            let two_pi = 2.0 * std::f64::consts::PI;
            let mut k = 0.0;
            while k < n && rest > self.p.vol_min * 2.0 {
                let ki = k as i32;
                let share = if k == n - 1.0 { rest } else { rest * self.lerp_rand(0.2, 0.6, 0x5a1, a as i32, ki * 3) };
                let ang = self.lerp_rand(0.0, two_pi, 0x5a1, a as i32, ki * 3 + 1);
                let dist = r_imp * self.lerp_rand(1.8, 4.5, 0x5a1, a as i32, ki * 3 + 2);
                let ca = d_cos(ang); let sa = d_sin(ang);
                let dx = dist * (ca * t1x + sa * t2x);
                let dy = dist * (ca * t1y + sa * t2y);
                let dz = dist * (ca * t1z + sa * t2z);
                let (dt, du, dv) = self.walk_splash(t as usize, u, v, dx, dy, dz);
                if dt < 0 {
                    self.ledger.exited += share;
                    rest -= share;
                    k += 1.0;
                    continue;
                }
                let b = self.spawn(dt, du, dv, share, self.arc_rank[a], PINNED);
                if b < 0 { break; }
                if i >= 0 { self.parent[b as usize] = i; }
                rest -= share;
                k += 1.0;
            }
        }
        self.birth_from = -1;
        if rest > 0.0 { self.ledger.impact_remainder += rest; }
        self.free_arc(a);
    }

    // ------------------------------------------------------------------ fusion (voir sim.ts pour l'ordre de visite)
    fn merge(&mut self) {
        let n = self.used;
        if self.merge_pos.len() < n * 3 {
            let c = self.cap;
            self.merge_pos = vec![0.0; c * 3]; self.merge_rad = vec![0.0; c];
            self.merge_keys = vec![0; c * 3]; self.merge_keys_b = vec![0; c * 3]; self.merge_hash = vec![0; c];
            self.merge_tri = vec![0; c]; self.merge_u = vec![0.0; c]; self.merge_v = vec![0.0; c];
            self.merge_id = vec![-1; c]; self.merge_cat = vec![0; c]; self.merge_rel = vec![0; c];
        }
        let mut pp = std::mem::take(&mut self.merge_pos);
        let mut rr = std::mem::take(&mut self.merge_rad);
        let mut cc = std::mem::take(&mut self.merge_cat);
        let mut rel_v = std::mem::take(&mut self.merge_rel);
        let mut kk = std::mem::take(&mut self.merge_keys);
        let mut kb = std::mem::take(&mut self.merge_keys_b);
        let mut hs = std::mem::take(&mut self.merge_hash);
        let mut ga = std::mem::take(&mut self.grid_a);
        let mut gb = std::mem::take(&mut self.grid_b);
        let mut gbm = std::mem::take(&mut self.grid_bm);
        self.merge_inner(n, &mut pp, &mut rr, &mut cc, &mut rel_v, &mut kk, &mut kb, &mut hs, &mut ga, &mut gb, &mut gbm);
        self.merge_pos = pp; self.merge_rad = rr; self.merge_cat = cc; self.merge_rel = rel_v;
        self.merge_keys = kk; self.merge_keys_b = kb; self.merge_hash = hs;
        self.grid_a = ga; self.grid_b = gb; self.grid_bm = gbm;
    }

    #[allow(clippy::too_many_arguments)]
    fn merge_inner(&mut self, n: usize, pp: &mut [f64], rr: &mut [f64], cc: &mut [u8], rel_v: &mut [u8], kk: &mut [i32], kb: &mut [i32], hs: &mut [i32],
                   ga: &mut MergeGrid, gb: &mut MergeGrid, gbm: &mut MergeGrid) {
        let mf = self.p.merge_factor;
        let mut r_max = 0.0f64; let mut alive = 0.0f64;
        for i in 0..n {
            rel_v[i] = 0;
            if self.state[i] == DEAD { continue; }
            let idv = self.id[i] as i64; let t = self.tri[i]; let uu = self.u[i]; let vv = self.v[i];
            let mut moved = false;
            if self.merge_id[i] != idv || self.merge_tri[i] != t || self.merge_u[i] != uu || self.merge_v[i] != vv {
                let q = self.px.bary_pos(t as usize, uu, vv);
                let o = i * 3;
                moved = self.merge_id[i] != idv || pp[o] != q[0] || pp[o + 1] != q[1] || pp[o + 2] != q[2];
                pp[o] = q[0]; pp[o + 1] = q[1]; pp[o + 2] = q[2];
                self.merge_id[i] = idv; self.merge_tri[i] = t; self.merge_u[i] = uu; self.merge_v[i] = vv;
            }
            let r = self.rad[i];
            rr[i] = r;
            if r > r_max { r_max = r; }
            cc[i] = if moved { CAT_MOVER } else { 0 };
            alive += 1.0;
        }
        for i in 0..n {
            let q = self.parent[i];
            if q >= 0 && self.state[i] != DEAD { rel_v[i] = 1; if (q as usize) < n { rel_v[q as usize] = 1; } }
        }
        let hist = &mut self.merge_hist;
        for x in hist.iter_mut() { *x = 0; }
        let hb_n = hist.len();
        if r_max > 0.0 {
            for i in 0..n {
                if self.state[i] == DEAD { continue; }
                let b = ((rr[i] / r_max) * hb_n as f64).floor();
                let b = if b >= hb_n as f64 { hb_n - 1 } else { b as usize };
                hist[b] += 1;
            }
        }
        let mut acc = 0.0; let mut hb = 0usize;
        let want = (alive * 0.9).ceil();
        while hb < hb_n - 1 && acc + (hist[hb] as f64) < want { acc += hist[hb] as f64; hb += 1; }
        let r_ref = jmax(jmax(2e-4, self.p.pin_radius * 1e-3), ((hb as f64 + 1.0) / hb_n as f64) * r_max);
        let mut n_big = 0;
        for i in 0..n {
            if self.state[i] == DEAD { continue; }
            if rr[i] > r_ref { cc[i] |= CAT_BIG; n_big += 1; }
        }
        if r_max <= 0.0 { return; }

        let mut hsize = 1usize; while hsize < n * 2 { hsize <<= 1; }
        let mask = (hsize - 1) as u32;
        let cell = 2.0 * r_ref * jmax(1.0, mf);
        ga.begin(hsize, self.cap);
        for i in 0..n {
            if self.state[i] == DEAD || (cc[i] & CAT_BIG) != 0 { hs[i] = -1; continue; }
            let cx = ti32((pp[i * 3] / cell).floor()); let cy = ti32((pp[i * 3 + 1] / cell).floor()); let cz = ti32((pp[i * 3 + 2] / cell).floor());
            kk[i * 3] = cx; kk[i * 3 + 1] = cy; kk[i * 3 + 2] = cz;
            let h = (cell_hash(cx, cy, cz) & mask) as i32;
            hs[i] = h; ga.start[h as usize] += 1;
        }
        ga.fill(n, hs, kk, pp);
        let cell_b = jmax(cell, 2.0 * r_max * mf);
        if n_big > 0 {
            gb.begin(hsize, self.cap);
            for i in 0..n {
                if self.state[i] == DEAD { hs[i] = -1; continue; }
                let cx = ti32((pp[i * 3] / cell_b).floor()); let cy = ti32((pp[i * 3 + 1] / cell_b).floor()); let cz = ti32((pp[i * 3 + 2] / cell_b).floor());
                kb[i * 3] = cx; kb[i * 3 + 1] = cy; kb[i * 3 + 2] = cz;
                let h = (cell_hash(cx, cy, cz) & mask) as i32;
                hs[i] = h; gb.start[h as usize] += 1;
            }
            gb.fill(n, hs, kb, pp);
            gbm.begin(hsize, self.cap);
            for i in 0..n {
                if hs[i] < 0 { continue; }
                if (cc[i] & CAT_MOVER) == 0 { hs[i] = -1; } else { gbm.start[hs[i] as usize] += 1; }
            }
            gbm.fill(n, hs, kb, pp);
        }

        let mut r_all = r_max; let mut r_small = r_ref;
        let safe = mf * (1.0 + 1e-6);
        let tick = self.tick;
        let phase_mask = STATIC_PHASE - 1;
        for i in 0..n {
            if self.state[i] == DEAD { continue; }
            let ci = cc[i];
            let mv = (ci & CAT_MOVER) != 0; let big = (ci & CAT_BIG) != 0;
            let in_phase = ((i as i32 + tick) & phase_mask) == 0;
            if !big && !mv && !in_phase { continue; }
            let rel = rel_v[i] != 0;
            let xi = pp[i * 3]; let yi = pp[i * 3 + 1]; let zi = pp[i * 3 + 2];
            let g: &MergeGrid = if big { if !mv && !in_phase { &*gbm } else { &*gb } } else { &*ga };
            let keys: &[i32] = if big { kb } else { kk };
            let cs = if big { cell_b } else { cell };
            let cx = keys[i * 3]; let cy = keys[i * 3 + 1]; let cz = keys[i * 3 + 2];
            let tol = cs * 1e-9;
            let mut gg = xi - cx as f64 * cs - tol; let gx0 = if gg > 0.0 { gg * gg } else { 0.0 };
            gg = (cx as f64 + 1.0) * cs - xi - tol; let gx1 = if gg > 0.0 { gg * gg } else { 0.0 };
            gg = yi - cy as f64 * cs - tol; let gy0 = if gg > 0.0 { gg * gg } else { 0.0 };
            gg = (cy as f64 + 1.0) * cs - yi - tol; let gy1 = if gg > 0.0 { gg * gg } else { 0.0 };
            gg = zi - cz as f64 * cs - tol; let gz0 = if gg > 0.0 { gg * gg } else { 0.0 };
            gg = (cz as f64 + 1.0) * cs - zi - tol; let gz1 = if gg > 0.0 { gg * gg } else { 0.0 };
            let mut reach2 = f64::INFINITY;
            if !rel { let r = (rr[i] + if big { r_all } else { r_small }) * safe; reach2 = r * r; }
            let half = !big && !mv;
            let (si, sk, sp, st) = (&g.idx, &g.keys, &g.pos, &g.start);
            'outer: for dx in (if half { 0 } else { -1 })..=1i32 {
                let sx = if dx < 0 { gx0 } else if dx > 0 { gx1 } else { 0.0 };
                if sx > reach2 { continue; }
                for dy in (if half && dx == 0 { 0 } else { -1 })..=1i32 {
                    let sxy = sx + if dy < 0 { gy0 } else if dy > 0 { gy1 } else { 0.0 };
                    if sxy > reach2 { continue; }
                    for dz in (if half && dx == 0 && dy == 0 { 0 } else { -1 })..=1i32 {
                        if sxy + (if dz < 0 { gz0 } else if dz > 0 { gz1 } else { 0.0 }) > reach2 { continue; }
                        let same_cell = dx == 0 && dy == 0 && dz == 0;
                        let kx = cx.wrapping_add(dx); let ky = cy.wrapping_add(dy); let kz = cz.wrapping_add(dz);
                        let h = (cell_hash(kx, ky, kz) & mask) as usize;
                        let (q0, qe) = (at!(*st, h) as usize, at!(*st, h + 1) as usize);
                        for q in q0..qe {
                            if at!(*sk, q * 3) != kx || at!(*sk, q * 3 + 1) != ky || at!(*sk, q * 3 + 2) != kz { continue; }
                            let j = at!(*si, q) as usize;
                            if j == i { continue; }
                            let cj = at!(*cc, j);
                            if big {
                                if (cj & CAT_BIG) != 0 && j < i { continue; }
                                if !mv && (cj & CAT_MOVER) == 0 && !in_phase { continue; }
                            } else {
                                let jm = (cj & CAT_MOVER) != 0;
                                if mv { if jm && j < i { continue; } } else if jm || (same_cell && j < i) { continue; }
                            }
                            if at!(self.state, j) == DEAD { continue; }
                            let ex = at!(*sp, q * 3) - xi; let ey = at!(*sp, q * 3 + 1) - yi; let ez = at!(*sp, q * 3 + 2) - zi;
                            let lim = (rr[i] + at!(*rr, j)) * mf;
                            if ex * ex + ey * ey + ez * ez >= lim * lim && (!rel || (self.parent[i] != j as i32 && self.parent[j] != i as i32)) { continue; }
                            let res = self.try_merge(i, j, pp, rr, mf);
                            if res == 0 { continue; }
                            let sv = if res == 1 { i } else { j };
                            if rr[sv] > r_all { r_all = rr[sv]; }
                            if (cc[sv] & CAT_BIG) == 0 && rr[sv] > r_small { r_small = rr[sv]; }
                            if res == 2 { break 'outer; }
                            if !rel { let r = (rr[i] + if big { r_all } else { r_small }) * safe; reach2 = r * r; }
                        }
                    }
                }
            }
        }
    }

    /// Examine la paire (i, j) ; 0 : rien, 1 : i absorbe j, 2 : i est absorbée.
    fn try_merge(&mut self, i: usize, j: usize, pp: &[f64], rr: &mut [f64], mf: f64) -> i32 {
        let ex = pp[j * 3] - pp[i * 3]; let ey = pp[j * 3 + 1] - pp[i * 3 + 1]; let ez = pp[j * 3 + 2] - pp[i * 3 + 2];
        let d2 = ex * ex + ey * ey + ez * ez;
        let sr = rr[i] + rr[j];
        if self.parent[i] == j as i32 || self.parent[j] == i as i32 {
            if d2 > sr * sr { if self.parent[i] == j as i32 { self.parent[i] = -1; } else { self.parent[j] = -1; } }
            return 0;
        }
        let lim = sr * mf;
        if d2 >= lim * lim { return 0; }
        let ti = self.tri[i] as usize * 3; let tj = self.tri[j] as usize * 3;
        let n = &self.px.n;
        if n[ti] * n[tj] + n[ti + 1] * n[tj + 1] + n[ti + 2] * n[tj + 2] <= 0.3 { return 0; }
        let i_wins = self.vol[i] > self.vol[j] || (self.vol[i] == self.vol[j] && self.id[i] < self.id[j]);
        let (s, k) = if i_wins { (i, j) } else { (j, i) };
        let vs = self.vol[s]; let vk = self.vol[k]; let vt = vs + vk;
        for c in 0..3 { self.vel[s * 3 + c] = (self.vel[s * 3 + c] * vs + self.vel[k * 3 + c] * vk) / vt; }
        let ts = self.tri[s] as usize * 3;
        project_tangent(&mut self.vel, s * 3, &self.px.n, ts, false);
        self.vol[s] = vt;
        if self.rank[k] < self.rank[s] { self.rank[s] = self.rank[k]; }
        if self.state[k] == RUNNING && self.state[s] != RUNNING { self.state[s] = RUNNING; }
        self.lost[s] += self.lost[k];
        if self.listen & L_MERGE != 0 { hooks::merge(self.handle, s as i32, k as i32); }
        self.vol[k] = 0.0;
        self.kill(k, DIE_MERGED, s as i32);
        self.stats.merged += 1.0;
        let r = self.radius_of(vt);
        self.rad[s] = r; rr[s] = r;
        if k == i { 2 } else { 1 }
    }

    fn cleanup(&mut self) {
        let vmin = self.p.vol_min;
        for i in 0..self.used {
            if self.state[i] == DEAD { continue; }
            if self.vol[i] < vmin { self.ledger.culled += self.vol[i]; self.vol[i] = 0.0; self.kill(i, DIE_EVAPORATED, -1); }
        }
    }

    pub fn reset_forcing(&mut self) {
        self.rng_emit.reset(self.seed, 1);
        self.rng_dyn.reset(self.seed, 2);
        self.rain_accum = 0.0;
    }

    pub fn loop_hash(&self) -> u32 {
        let mut f = Fnv::new();
        f.i32(self.used as i32); f.i32(self.free_top as i32);
        for i in 0..self.used {
            if self.state[i] == DEAD { continue; }
            f.i32(i as i32); f.i32(self.tri[i]); f.f64(self.u[i]); f.f64(self.v[i]);
            f.f64(self.vel[i * 3]); f.f64(self.vel[i * 3 + 1]); f.f64(self.vel[i * 3 + 2]);
            f.f64(self.vol[i]); f.byte(self.state[i] as u32); f.f64(self.rank[i]); f.i32(self.site[i]);
            f.f64(self.travel[i]); f.f64(self.next_bead[i]); f.f64(self.lost[i]); f.f64(self.dep_acc[i]); f.i32(self.parent[i]);
            f.f64(self.edge_out[i * 3]); f.f64(self.edge_out[i * 3 + 1]); f.f64(self.edge_out[i * 3 + 2]); f.f64(self.pend[i]);
        }
        f.i32(self.arc_used as i32);
        for &a in &self.arc_free { f.i32(a); }
        for a in 0..self.arc_used {
            if self.arc_alive[a] == 0 { continue; }
            f.i32(a as i32); f.i32(self.tick - self.arc_tick0[a]); f.i32(self.arc_tri[a]); f.f64(self.arc_vol[a]); f.f64(self.arc_rank[a]);
            for c in 0..3 { f.f64(self.arc_p0[a * 3 + c]); f.f64(self.arc_v0[a * 3 + c]); f.f64(self.arc_prev[a * 3 + c]); }
        }
        for s in 0..self.site_count { f.i32(self.site_drop[s]); f.i32(self.site_wait[s]); }
        f.i32(self.wet.age_hash(self.tick) as i32);
        f.h
    }

    pub fn state_hash(&self, with_clock: bool) -> u32 {
        let mut f = Fnv::new();
        if with_clock { f.i32(self.tick); }
        for i in 0..self.used {
            if self.state[i] == DEAD { continue; }
            f.i32(i as i32); f.i32(self.tri[i]); f.f64(self.u[i]); f.f64(self.v[i]);
            f.f64(self.vel[i * 3]); f.f64(self.vel[i * 3 + 1]); f.f64(self.vel[i * 3 + 2]);
            f.f64(self.vol[i]); f.byte(self.state[i] as u32); f.f64(self.rank[i]); f.i32(self.site[i]);
            if with_clock { f.i32(self.id[i] as i32); }
        }
        for a in 0..self.arc_used {
            if self.arc_alive[a] == 0 { continue; }
            f.i32(a as i32); f.f64(self.arc_p0[a * 3]); f.f64(self.arc_p0[a * 3 + 1]); f.f64(self.arc_p0[a * 3 + 2]); f.f64(self.arc_vol[a]);
        }
        for s in 0..self.site_count { f.i32(self.site_drop[s]); f.i32(self.site_wait[s]); }
        for x in self.rng_emit.state() { f.i32(x as i32); }
        for x in self.rng_dyn.state() { f.i32(x as i32); }
        f.h
    }
}

struct Fnv { h: u32 }
impl Fnv {
    fn new() -> Fnv { Fnv { h: 0x811c9dc5 } }
    #[inline(always)] fn byte(&mut self, b: u32) { self.h ^= b; self.h = self.h.wrapping_mul(0x01000193); }
    #[inline(always)] fn i32(&mut self, x: i32) { let x = x as u32; self.byte(x & 255); self.byte((x >> 8) & 255); self.byte((x >> 16) & 255); self.byte((x >> 24) & 255); }
    #[inline(always)] fn f64(&mut self, x: f64) { for b in x.to_le_bytes() { self.byte(b as u32); } }
}

//! Banc natif du solveur (étape 4.6) : relit le scénario écrit par tools/wasm/bench.ts et le simule.
//! Usage : cargo run --release --example bench [-- chemin]
use drop_sweat_sim::{Params, Proxy, Sim};
use std::time::Instant;

struct R<'a> { b: &'a [u8], o: usize }
impl<'a> R<'a> {
    fn take(&mut self, n: usize) -> &'a [u8] { let s = &self.b[self.o..self.o + n]; self.o += n; s }
    fn u32s(&mut self, n: usize) -> Vec<u32> { self.take(n * 4).chunks(4).map(|c| u32::from_le_bytes(c.try_into().unwrap())).collect() }
    fn i32s(&mut self, n: usize) -> Vec<i32> { self.take(n * 4).chunks(4).map(|c| i32::from_le_bytes(c.try_into().unwrap())).collect() }
    fn f32s(&mut self, n: usize) -> Vec<f32> { self.take(n * 4).chunks(4).map(|c| f32::from_le_bytes(c.try_into().unwrap())).collect() }
    fn f64s(&mut self, n: usize) -> Vec<f64> { self.take(n * 8).chunks(8).map(|c| f64::from_le_bytes(c.try_into().unwrap())).collect() }
}

fn main() {
    let path = std::env::args().nth(1).unwrap_or_else(|| "target/bench-scenario.bin".into());
    let bytes = std::fs::read(&path).expect("scénario introuvable : lancer d'abord pnpm bench:sim");
    let mut r = R { b: &bytes, o: 0 };
    let h = r.u32s(5);
    let (nv, nt, nn, shells, ticks) = (h[0] as usize, h[1] as usize, h[2] as usize, h[3] as i32, h[4]);
    let total_area = r.f64s(1)[0];
    let mut px = Proxy::new(nv, nt, nn);
    px.pos = r.f64s(nv * 3); px.tri = r.u32s(nt * 3); px.mask = r.f32s(nv); px.nb_tri = r.i32s(nt * 3);
    px.nb_edge = r.take(nt * 3).iter().map(|&b| b as i8).collect();
    px.e1 = r.f64s(nt * 3); px.e2 = r.f64s(nt * 3); px.n = r.f64s(nt * 3); px.area = r.f64s(nt); px.l1 = r.f64s(nt);
    px.x2 = r.f64s(nt); px.y2 = r.f64s(nt); px.edge_cos = r.f64s(nt * 3); px.edge_convex = r.take(nt * 3).to_vec();
    px.shell = r.i32s(nt); px.bounds = r.f64s(nn * 6); px.left = r.i32s(nn); px.right = r.i32s(nn); px.tri_order = r.i32s(nt);
    px.shells = shells; px.total_area = total_area;
    let p = Params::from_slice(&r.f64s(drop_sweat_sim::sim::PARAM_COUNT));
    let rounds: usize = std::env::var("ROUNDS").ok().and_then(|v| v.parse().ok()).unwrap_or(3);
    let mut best = f64::INFINITY;
    for _ in 0..rounds {
        let mut sim = Sim::new(clone_proxy(&px), p.clone(), false);
        let t0 = Instant::now();
        for k in 0..ticks { if k % 2400 == 0 { sim.reset_forcing(); } sim.step(); }
        let s = t0.elapsed().as_secs_f64();
        best = best.min(s);
        println!("natif {} ticks : {:.2} s ({:.3} ms/tick), {} gouttes, état {:x}, boucle {:x}",
                 ticks, s, s * 1000.0 / ticks as f64, sim.alive, sim.state_hash(true), sim.loop_hash());
    }
    println!("minimum : natif {:.3} ms/tick", best * 1000.0 / ticks as f64);
    let mut sim = Sim::new(clone_proxy(&px), p.clone(), false);
    let mut acc = [0.0f64; 6];
    for k in 0..ticks { if k % 2400 == 0 { sim.reset_forcing(); } sim.step_profiled(&mut acc); }
    let names = ["émission", "croissance", "déplacement", "arcs", "fusion", "nettoyage"];
    println!("phases (ms/tick) : {}", names.iter().zip(acc.iter()).map(|(n, a)| format!("{n} {:.3}", a * 1000.0 / ticks as f64)).collect::<Vec<_>>().join(", "));
}

fn clone_proxy(p: &Proxy) -> Proxy {
    Proxy {
        n_verts: p.n_verts, n_tris: p.n_tris, pos: p.pos.clone(), tri: p.tri.clone(), mask: p.mask.clone(), nb_tri: p.nb_tri.clone(),
        nb_edge: p.nb_edge.clone(), e1: p.e1.clone(), e2: p.e2.clone(), n: p.n.clone(), area: p.area.clone(), l1: p.l1.clone(),
        x2: p.x2.clone(), y2: p.y2.clone(), edge_cos: p.edge_cos.clone(), edge_convex: p.edge_convex.clone(), shell: p.shell.clone(),
        shells: p.shells, total_area: p.total_area, node_count: p.node_count, bounds: p.bounds.clone(), left: p.left.clone(),
        right: p.right.clone(), tri_order: p.tri_order.clone(),
    }
}

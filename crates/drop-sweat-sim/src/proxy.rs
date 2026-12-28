//! Maillage proxy reçu tout construit de TypeScript (buildProxy, BVH compris) et requêtes du BVH
//! (portage de packages/core/src/mesh/bvh.ts : raycast, segmentHit, closestPoint, closestOnTri).
use crate::js::{jmax, jmin};

#[derive(Default)]
pub struct Proxy {
    pub n_verts: usize,
    pub n_tris: usize,
    pub pos: Vec<f64>,
    pub tri: Vec<u32>,
    pub mask: Vec<f32>,
    pub nb_tri: Vec<i32>,
    pub nb_edge: Vec<i8>,
    pub e1: Vec<f64>,
    pub e2: Vec<f64>,
    pub n: Vec<f64>,
    pub area: Vec<f64>,
    pub l1: Vec<f64>,
    pub x2: Vec<f64>,
    pub y2: Vec<f64>,
    pub edge_cos: Vec<f64>,
    pub edge_convex: Vec<u8>,
    pub shell: Vec<i32>,
    pub shells: i32,
    pub total_area: f64,
    // BVH plat
    pub node_count: usize,
    pub bounds: Vec<f64>,
    pub left: Vec<i32>,
    pub right: Vec<i32>,
    pub tri_order: Vec<i32>,
}

#[derive(Clone, Copy)]
pub struct RayHit { pub tri: i32, pub t: f64, pub u: f64, pub v: f64 }

#[derive(Clone, Copy)]
pub struct Closest { pub tri: i32, pub u: f64, pub v: f64 }

const STACK: usize = 256;

impl Proxy {
    pub fn new(n_verts: usize, n_tris: usize, node_count: usize) -> Proxy {
        Proxy {
            n_verts, n_tris,
            pos: vec![0.0; n_verts * 3], tri: vec![0; n_tris * 3], mask: vec![1.0; n_verts],
            nb_tri: vec![-1; n_tris * 3], nb_edge: vec![0; n_tris * 3],
            e1: vec![0.0; n_tris * 3], e2: vec![0.0; n_tris * 3], n: vec![0.0; n_tris * 3],
            area: vec![0.0; n_tris], l1: vec![0.0; n_tris], x2: vec![0.0; n_tris], y2: vec![0.0; n_tris],
            edge_cos: vec![0.0; n_tris * 3], edge_convex: vec![0; n_tris * 3], shell: vec![0; n_tris],
            shells: 0, total_area: 0.0,
            node_count, bounds: vec![0.0; node_count * 6], left: vec![0; node_count], right: vec![0; node_count],
            tri_order: vec![0; n_tris],
        }
    }

    #[inline(always)]
    pub fn bary_pos(&self, t: usize, u: f64, v: f64) -> [f64; 3] {
        let p = &self.pos;
        let a = self.tri[t * 3] as usize * 3; let b = self.tri[t * 3 + 1] as usize * 3; let c = self.tri[t * 3 + 2] as usize * 3;
        let w = 1.0 - u - v;
        [
            w * p[a] + u * p[b] + v * p[c],
            w * p[a + 1] + u * p[b + 1] + v * p[c + 1],
            w * p[a + 2] + u * p[b + 2] + v * p[c + 2],
        ]
    }

    /// Premier impact d'un rayon dans ]t_min, t_max]. `skip_tri` est ignoré.
    #[allow(clippy::too_many_arguments, clippy::neg_cmp_op_on_partial_ord)]
    pub fn raycast(&self, ox: f64, oy: f64, oz: f64, dx: f64, dy: f64, dz: f64, t_max: f64, skip_tri: i32, t_min: f64) -> Option<RayHit> {
        if self.node_count == 0 || (dx == 0.0 && dy == 0.0 && dz == 0.0) { return None; }
        let idx = if dx != 0.0 { 1.0 / dx } else { 0.0 };
        let idy = if dy != 0.0 { 1.0 / dy } else { 0.0 };
        let idz = if dz != 0.0 { 1.0 / dz } else { 0.0 };
        let mut best: Option<RayHit> = None;
        let mut best_t = t_max;
        let mut stack = [0i32; STACK];
        let mut sp = 1usize;
        let p = &self.pos; let tr = &self.tri; let b = &self.bounds;
        while sp > 0 {
            sp -= 1;
            let node = stack[sp] as usize;
            let o = node * 6;
            let mut tn = f64::NEG_INFINITY;
            let mut tf = f64::INFINITY;
            if dx != 0.0 {
                let t0 = (b[o] - ox) * idx; let t1 = (b[o + 3] - ox) * idx;
                tn = jmin(t0, t1); tf = jmax(t0, t1);
            } else if ox < b[o] || ox > b[o + 3] { continue; }
            if dy != 0.0 {
                let t0 = (b[o + 1] - oy) * idy; let t1 = (b[o + 4] - oy) * idy;
                tn = jmax(tn, jmin(t0, t1)); tf = jmin(tf, jmax(t0, t1));
            } else if oy < b[o + 1] || oy > b[o + 4] { continue; }
            if dz != 0.0 {
                let t0 = (b[o + 2] - oz) * idz; let t1 = (b[o + 5] - oz) * idz;
                tn = jmax(tn, jmin(t0, t1)); tf = jmin(tf, jmax(t0, t1));
            } else if oz < b[o + 2] || oz > b[o + 5] { continue; }
            if !(tf >= tn) || tf < 0.0 || tn > best_t { continue; }
            let l = self.left[node];
            if l >= 0 { stack[sp] = self.right[node]; stack[sp + 1] = l; sp += 2; continue; }
            let s = (-1 - l) as usize; let cnt = self.right[node] as usize;
            for &t in &self.tri_order[s..s + cnt] {
                if t == skip_tri { continue; }
                let tu = t as usize;
                let a = tr[tu * 3] as usize * 3; let bb = tr[tu * 3 + 1] as usize * 3; let c = tr[tu * 3 + 2] as usize * 3;
                let e1x = p[bb] - p[a]; let e1y = p[bb + 1] - p[a + 1]; let e1z = p[bb + 2] - p[a + 2];
                let e2x = p[c] - p[a]; let e2y = p[c + 1] - p[a + 1]; let e2z = p[c + 2] - p[a + 2];
                let px = dy * e2z - dz * e2y; let py = dz * e2x - dx * e2z; let pz = dx * e2y - dy * e2x;
                let det = e1x * px + e1y * py + e1z * pz;
                if det > -1e-18 && det < 1e-18 { continue; }
                let inv = 1.0 / det;
                let sx = ox - p[a]; let sy = oy - p[a + 1]; let sz = oz - p[a + 2];
                let u = (sx * px + sy * py + sz * pz) * inv;
                if u < 0.0 || u > 1.0 { continue; }
                let qx = sy * e1z - sz * e1y; let qy = sz * e1x - sx * e1z; let qz = sx * e1y - sy * e1x;
                let v = (dx * qx + dy * qy + dz * qz) * inv;
                if v < 0.0 || u + v > 1.0 { continue; }
                let tt = (e2x * qx + e2y * qy + e2z * qz) * inv;
                if tt > t_min && (tt < best_t || (tt == best_t && best.is_some_and(|h| t < h.tri))) {
                    best_t = tt; best = Some(RayHit { tri: t, t: tt, u, v });
                }
            }
        }
        best
    }

    /// Impact sur le segment a → b, t ∈ [0, 1].
    #[allow(clippy::too_many_arguments)]
    pub fn segment_hit(&self, ax: f64, ay: f64, az: f64, bx: f64, by: f64, bz: f64, skip_tri: i32) -> Option<RayHit> {
        let dx = bx - ax; let dy = by - ay; let dz = bz - az;
        let len = (dx * dx + dy * dy + dz * dz).sqrt();
        if len < 1e-15 { return None; }
        let mut h = self.raycast(ax, ay, az, dx / len, dy / len, dz / len, len, skip_tri, 1e-9)?;
        h.t /= len;
        Some(h)
    }

    /// Triangle le plus proche de p à moins de max_dist, hors `exclude_tri` et hors coque `exclude_shell`.
    pub fn closest_point(&self, px: f64, py: f64, pz: f64, max_dist: f64, exclude_tri: i32, exclude_shell: i32) -> Option<Closest> {
        if self.node_count == 0 { return None; }
        let mut best: Option<Closest> = None;
        let mut best_d2 = max_dist * max_dist;
        let mut stack = [0i32; STACK];
        let mut sp = 1usize;
        let b = &self.bounds;
        while sp > 0 {
            sp -= 1;
            let node = stack[sp] as usize;
            let o = node * 6;
            let mut d2 = 0.0;
            for a in 0..3 {
                let p = if a == 0 { px } else if a == 1 { py } else { pz };
                if p < b[o + a] { let e = b[o + a] - p; d2 += e * e; } else if p > b[o + 3 + a] { let e = p - b[o + 3 + a]; d2 += e * e; }
            }
            if d2 > best_d2 { continue; }
            let l = self.left[node];
            if l >= 0 { stack[sp] = self.right[node]; stack[sp + 1] = l; sp += 2; continue; }
            let s = (-1 - l) as usize; let cnt = self.right[node] as usize;
            for &t in &self.tri_order[s..s + cnt] {
                if t == exclude_tri || (exclude_shell >= 0 && self.shell[t as usize] == exclude_shell) { continue; }
                let (u, v) = self.closest_on_tri(t as usize, px, py, pz);
                let q = self.bary_pos(t as usize, u, v);
                let ex = q[0] - px; let ey = q[1] - py; let ez = q[2] - pz;
                let dd = ex * ex + ey * ey + ez * ez;
                if dd < best_d2 || (dd == best_d2 && best.is_some_and(|h| t < h.tri)) { best_d2 = dd; best = Some(Closest { tri: t, u, v }); }
            }
        }
        best
    }

    /// Point le plus proche sur un triangle (Ericson 5.1.5) : (u, v).
    fn closest_on_tri(&self, t: usize, px: f64, py: f64, pz: f64) -> (f64, f64) {
        let p = &self.pos;
        let a = self.tri[t * 3] as usize * 3; let b = self.tri[t * 3 + 1] as usize * 3; let c = self.tri[t * 3 + 2] as usize * 3;
        let abx = p[b] - p[a]; let aby = p[b + 1] - p[a + 1]; let abz = p[b + 2] - p[a + 2];
        let acx = p[c] - p[a]; let acy = p[c + 1] - p[a + 1]; let acz = p[c + 2] - p[a + 2];
        let apx = px - p[a]; let apy = py - p[a + 1]; let apz = pz - p[a + 2];
        let d1 = abx * apx + aby * apy + abz * apz; let d2 = acx * apx + acy * apy + acz * apz;
        if d1 <= 0.0 && d2 <= 0.0 { return (0.0, 0.0); }
        let bpx = px - p[b]; let bpy = py - p[b + 1]; let bpz = pz - p[b + 2];
        let d3 = abx * bpx + aby * bpy + abz * bpz; let d4 = acx * bpx + acy * bpy + acz * bpz;
        if d3 >= 0.0 && d4 <= d3 { return (1.0, 0.0); }
        let vc = d1 * d4 - d3 * d2;
        if vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0 { return (d1 / (d1 - d3), 0.0); }
        let cpx = px - p[c]; let cpy = py - p[c + 1]; let cpz = pz - p[c + 2];
        let d5 = abx * cpx + aby * cpy + abz * cpz; let d6 = acx * cpx + acy * cpy + acz * cpz;
        if d6 >= 0.0 && d5 <= d6 { return (0.0, 1.0); }
        let vb = d5 * d2 - d1 * d6;
        if vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0 { return (0.0, d2 / (d2 - d6)); }
        let va = d3 * d6 - d5 * d4;
        if va <= 0.0 && d4 - d3 >= 0.0 && d5 - d6 >= 0.0 { let w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); return (1.0 - w, w); }
        let denom = 1.0 / (va + vb + vc);
        (vb * denom, vc * denom)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn flat_quad_y0() -> Proxy {
        let mut p = Proxy::new(4, 2, 1);
        p.pos = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0, 1.0];
        p.tri = vec![0, 2, 1, 0, 3, 2];
        p.bounds = vec![0.0, 0.0, 0.0, 1.0, 0.0, 1.0];
        p.left = vec![-1];
        p.right = vec![2];
        p.tri_order = vec![0, 1];
        p
    }

    #[test]
    fn raycast_axis_aligned_on_bounds() {
        let p = flat_quad_y0();
        for (ox, oz) in [(0.0, 0.5), (1.0, 0.5), (0.5, 0.0), (0.5, 1.0), (0.5, 0.5)] {
            let h = p.raycast(ox, 1.0, oz, 0.0, -1.0, 0.0, 10.0, -1, 1e-9);
            assert!(h.is_some(), "vertical hit expected at ({ox}, {oz})");
            assert!((h.unwrap().t - 1.0).abs() < 1e-12);
        }
        let h_neg0 = p.raycast(0.0, 1.0, 0.5, -0.0, -1.0, -0.0, 10.0, -1, 1e-9);
        assert!(h_neg0.is_some() && (h_neg0.unwrap().t - 1.0).abs() < 1e-12);
        assert!(p.raycast(-0.01, 1.0, 0.5, 0.0, -1.0, 0.0, 10.0, -1, 1e-9).is_none());
        assert!(p.raycast(0.5, 1.0, 1.01, 0.0, -1.0, 0.0, 10.0, -1, 1e-9).is_none());
        assert!(p.raycast(0.5, 0.0, 0.5, 0.0, 0.0, 0.0, 10.0, -1, 1e-9).is_none());
    }
}

import { describe, it, expect } from 'vitest';
import { buildProxy, DropSim, PRESETS, RUNNING, DEAD, loopTicksOf, TICK_RATE, type DropParams, type Proxy } from '@drop-sweat/core';
import { decodeDsweat, validateDsweat, parseMeta, poseClockOf, clipTimeAt, loopTimeFromClip } from '@drop-sweat/format';
import { grid } from '../../core/test/meshes.ts';
import { bakeLoop, SkinPose, poseTiming, poseTimeAt, type PoseSource } from '../src/index.ts';

// Supports animés pendant le bake (étape 4.2).
const SIZE = 0.2, N = 40;
// croissance accélérée : les premières gouttes glissent après ~1 s (au lieu de ~8 s), tests courts
const sweat: Partial<DropParams> = { ...PRESETS.sweat, seed: 5, gravity: [0, -9.81, 0], loopDuration: 2, dryTime: 1, growthRate: 4e-9, siteDelayMax: 1 };

/** matrice (colonnes) d'une rotation d'angle `a` autour de z, autour du point (cx, cy, 0) */
function rotZ(a: number, cx = 0, cy = 0): number[] {
  const c = Math.cos(a), s = Math.sin(a);
  return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, cx - c * cx + s * cy, cy - s * cx - c * cy, 0, 1];
}
/** pose rigide constante : tout le support tourné de `a` autour de z (rotation dans le plan du support) */
function rigid(px: Proxy, mat: number[]): PoseSource {
  return {
    name: 'rigide', duration: 1,
    sample(_t, out) {
      for (let v = 0; v < px.nVerts; v++) {
        const x = px.pos[v * 3], y = px.pos[v * 3 + 1], z = px.pos[v * 3 + 2];
        out[v * 3] = mat[0] * x + mat[4] * y + mat[8] * z + mat[12];
        out[v * 3 + 1] = mat[1] * x + mat[5] * y + mat[9] * z + mat[13];
        out[v * 3 + 2] = mat[2] * x + mat[6] * y + mat[10] * z + mat[14];
      }
    },
  };
}
/** direction moyenne (repère de repos) des gouttes qui glissent, sur `secs` secondes */
function meanRunDir(sim: DropSim, secs: number, pose?: Float32Array): [number, number, number] {
  let x = 0, y = 0, n = 0;
  for (let k = 0; k < secs * TICK_RATE; k++) {
    if (pose) sim.setPose(pose);
    sim.step();
    if (k < TICK_RATE) continue; // premier dépôt de gouttes
    for (let i = 0; i < sim.used; i++) {
      if (sim.state[i] !== RUNNING) continue;
      const vx = sim.vel[i * 3], vy = sim.vel[i * 3 + 1], l = Math.hypot(vx, vy);
      if (l > 1e-6) { x += vx / l; y += vy / l; n++; }
    }
  }
  return [Math.atan2(x, -y) * 180 / Math.PI, n, Math.hypot(x, y) / Math.max(1, n)];
}

describe('supports animés', () => {
  it('SkinPose : repos sous matrices identité, rotation d\'un os, interpolation entre échantillons', () => {
    const m = grid(SIZE, 8);
    const px = buildProxy(m);
    const nS = m.positions.length / 3;
    const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    // deux os : 0 fixe ; 1 tourne de 90° autour de z (pivot à l'origine) entre t = 0 et t = 1 ; poids 1 sur l'os 1 pour x > 0
    const joints = new Uint16Array(nS * 4), weights = new Float32Array(nS * 4);
    for (let v = 0; v < nS; v++) { joints[v * 4] = m.positions[v * 3] > 0 ? 1 : 0; weights[v * 4] = 2; } // poids normalisés par SkinPose
    const mats = new Float32Array([...I, ...I, ...I, ...rotZ(Math.PI / 2)]);
    const sp = new SkinPose({ name: 'test', duration: 1, sampleRate: 1, boneCount: 2, matrices: mats, joints, weights }, px);
    const out = new Float32Array(px.nVerts * 3);
    sp.sample(0, out);
    for (let i = 0; i < out.length; i++) expect(Math.abs(out[i] - px.pos[i])).toBeLessThan(1e-7);
    sp.sample(1, out);
    let maxErr = 0;
    for (let v = 0; v < px.nVerts; v++) {
      const x = px.pos[v * 3], y = px.pos[v * 3 + 1];
      const [ex, ey] = x > 0 ? [-y, x] : [x, y];
      maxErr = Math.max(maxErr, Math.abs(out[v * 3] - ex), Math.abs(out[v * 3 + 1] - ey));
    }
    expect(maxErr).toBeLessThan(1e-7);
    // à mi-chemin : moyenne des deux matrices (interpolation linéaire des matrices)
    sp.sample(0.5, out);
    for (let v = 0; v < px.nVerts; v++) {
      const x = px.pos[v * 3], y = px.pos[v * 3 + 1];
      if (x <= 0) continue;
      expect(Math.abs(out[v * 3] - (x - y) / 2)).toBeLessThan(1e-7);
      expect(Math.abs(out[v * 3 + 1] - (x + y) / 2)).toBeLessThan(1e-7);
    }
  });

  it('setPose : la gravité est projetée dans le repère déformé (support tourné dans son plan)', () => {
    const m = grid(SIZE, N, true);
    const px = buildProxy(m);
    const base = meanRunDir(new DropSim(px, sweat), 6);
    for (const deg of [30, -50]) {
      const pose = new Float32Array(px.nVerts * 3);
      rigid(px, rotZ((deg * Math.PI) / 180)).sample(0, pose);
      const [ang, n, coh] = meanRunDir(new DropSim(px, sweat), 6, pose);
      // le support tourne de θ dans le monde : vu du repère de repos, la gravité tourne de −θ
      expect(n).toBeGreaterThan(200);
      expect(coh).toBeGreaterThan(0.8);
      expect(Math.abs(ang + deg)).toBeLessThan(6);
    }
    expect(Math.abs(base[0])).toBeLessThan(6);
    // support couché face au ciel : gravité normale à la surface, aucune glisse
    const flat = new Float32Array(px.nVerts * 3);
    rigid(px, [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1]).sample(0, flat); // rotation de −90° autour de x : +z → +y
    const sim = new DropSim(px, sweat);
    const [, nFlat] = meanRunDir(sim, 4, flat);
    expect(sim.alive).toBeGreaterThan(50);
    expect(nFlat).toBe(0);
  });

  it('calage du clip sur la période : pose périodique, étirement rapporté', () => {
    const P = loopTicksOf(2);
    expect(poseTiming(0.5, 2)).toEqual({ cycles: 4, stretch: 1 });
    const t = poseTiming(0.7, 2);
    expect(t.cycles).toBe(3);
    expect(t.stretch).toBeCloseTo(2 / 2.1, 12);
    for (const k of [0, 1, 17, 83, 239]) {
      expect(poseTimeAt(k + P, P, 3, 0.7)).toBe(poseTimeAt(k, P, 3, 0.7));
      expect(poseTimeAt(k, P, 3, 0.7)).toBeGreaterThanOrEqual(0);
      expect(poseTimeAt(k, P, 3, 0.7)).toBeLessThan(0.7);
    }
    expect(poseTimeAt(P / 4, P, 4, 0.5)).toBe(0);
  });

  it('horloge de lecture : aller-retour τ → clip → τ (mêmes valeurs que DropSweat.Pose.Clock en C++)', () => {
    // clip de 0,7 s calé sur une période de 2 s (3 lectures, temps étiré), boucle de 2 périodes
    const c = { duration: 0.7, cycles: 3, forcing: 2, loop: 4 };
    for (let tau = 0; tau < 4; tau += 0.137) {
      const k = clipTimeAt(tau, c);
      expect(k).toBeGreaterThanOrEqual(0);
      expect(k).toBeLessThan(0.7);
      expect(Math.abs(loopTimeFromClip(k, tau, c) - tau)).toBeLessThan(1e-9);
    }
    // même instant du clip que le bake : poseTimeAt (tick entier) = clipTimeAt (τ = tick / tickRate)
    const P = loopTicksOf(2);
    for (const k of [0, 7, 93, 239]) expect(Math.abs(clipTimeAt(k / TICK_RATE, c) - poseTimeAt(k, P, 3, 0.7))).toBeLessThan(1e-12);
  });

  it('bake animé : déterministe, META.pose, gouttes différentes du bake au repos', () => {
    const m = grid(SIZE, N, true);
    const px = buildProxy(m);
    // balancement : le support tourne de ±35° dans son plan, période 1 s (2 clips par boucle de 2 s)
    const nS = m.positions.length / 3, S = 31;
    const mats = new Float32Array(S * 16);
    for (let k = 0; k < S; k++) mats.set(rotZ(0.6 * Math.sin((2 * Math.PI * k) / (S - 1))), k * 16);
    const data = { name: 'balancement', duration: 1, sampleRate: S - 1, boneCount: 1, matrices: mats, joints: new Uint8Array(nS * 4), weights: new Float32Array(nS * 4).fill(0.25) };
    const pose = new SkinPose(data, px);
    const a = bakeLoop(px, sweat, { wetRes: 64, pose });
    const b = bakeLoop(px, sweat, { wetRes: 64, pose: new SkinPose(data, buildProxy(m)) });
    expect(Buffer.from(a.bytes).equals(Buffer.from(b.bytes))).toBe(true);
    const f = decodeDsweat(a.bytes);
    validateDsweat(f);
    expect(parseMeta(f).pose).toEqual({ clip: 'balancement', duration: 1, cycles: 2 });
    expect(poseClockOf(parseMeta(f))).toEqual({ duration: 1, cycles: 2, forcing: 2, loop: a.report.loopTicks / TICK_RATE });
    expect(a.report.pose).toEqual({ clip: 'balancement', duration: 1, cycles: 2, stretch: 1 });
    const still = bakeLoop(px, sweat, { wetRes: 64 });
    expect(parseMeta(decodeDsweat(still.bytes)).pose).toBeUndefined();
    expect(Buffer.from(still.bytes).equals(Buffer.from(a.bytes))).toBe(false);
    // les pistes du bake animé balaient latéralement : étendue en x des clés en glisse plus grande qu'au repos
    const spread = (r: typeof a) => {
      const K = r.file.keys; let s = 0, n = 0;
      const T = r.file.tracks;
      for (let i = 0; i < T.count; i++) {
        const k0 = T.keyStart[i], k1 = k0 + T.keyCount[i];
        let lo = Infinity, hi = -Infinity, nr = 0;
        for (let k = k0; k < k1; k++) {
          if (K.state[k] !== RUNNING) continue; // clés en glisse seulement (pas le fantôme d'une goutte immobile absorbée)
          nr++;
          const t = K.tri[k], u = K.u[k] / 65535, v = K.v[k] / 65535, w = 1 - u - v;
          const ia = px.tri[t * 3] * 3, ib = px.tri[t * 3 + 1] * 3, ic = px.tri[t * 3 + 2] * 3;
          const x = w * px.pos[ia] + u * px.pos[ib] + v * px.pos[ic];
          lo = Math.min(lo, x); hi = Math.max(hi, x);
        }
        if (nr < 2) continue;
        s += hi - lo; n++;
      }
      return s / Math.max(1, n);
    };
    expect(spread(a)).toBeGreaterThan(1.5 * spread(still));
    void DEAD;
  });
});

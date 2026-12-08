import { describe, it, expect } from 'vitest';
import { buildProxy, DropSim, PINNED, RUNNING, DEAD, DT, STATIC_PHASE, baryPos } from '../src/index.ts';
import { icosphere, grid, uvSphere } from './meshes.ts';

const noise = { wanderAmp: 0, wetAttract: 0, evaporation: 0, filmThickness: 0, siteDensity: 0, mode: 'sweat' as const };

function pos(sim: DropSim, i: number) { const p = [0, 0, 0]; baryPos(sim.px, sim.tri[i], sim.u[i], sim.v[i], p); return p; }

describe('marche sur la surface', () => {
  it('icosphère : 10 000 pas à vitesse imposée, la goutte reste sur la surface et la vitesse garde sa norme', () => {
    const px = buildProxy(icosphere(1, 3));
    const sim = new DropSim(px, { ...noise, gravity: [0, 0, 0] });
    const i = sim.spawn(0, 0.3, 0.3, 1e-9, 0, RUNNING);
    const t = sim.tri[i] * 3;
    // vitesse tangente quelconque
    let vx = 0.3, vy = -0.2, vz = 0.1;
    const d = vx * px.n[t] + vy * px.n[t + 1] + vz * px.n[t + 2];
    vx -= d * px.n[t]; vy -= d * px.n[t + 1]; vz -= d * px.n[t + 2];
    sim.vel[0] = vx; sim.vel[1] = vy; sim.vel[2] = vz;
    const s0 = Math.hypot(vx, vy, vz);
    let maxPlane = 0, maxSpeedErr = 0;
    for (let k = 0; k < 10000; k++) {
      sim.walk(i, sim.vel[0] * 0.01, sim.vel[1] * 0.01, sim.vel[2] * 0.01, 1e-3);
      const tt = sim.tri[i], o = tt * 3;
      const p = pos(sim, i);
      const v0 = px.tri[o] * 3;
      const plane = (p[0] - px.pos[v0]) * px.n[o] + (p[1] - px.pos[v0 + 1]) * px.n[o + 1] + (p[2] - px.pos[v0 + 2]) * px.n[o + 2];
      maxPlane = Math.max(maxPlane, Math.abs(plane));
      maxSpeedErr = Math.max(maxSpeedErr, Math.abs(Math.hypot(sim.vel[0], sim.vel[1], sim.vel[2]) - s0));
      expect(sim.u[i]).toBeGreaterThanOrEqual(-1e-9);
      expect(sim.v[i]).toBeGreaterThanOrEqual(-1e-9);
      expect(sim.u[i] + sim.v[i]).toBeLessThanOrEqual(1 + 1e-9);
    }
    expect(maxPlane).toBeLessThan(1e-9);
    expect(maxSpeedErr).toBeLessThan(1e-9);
  });

  it('plan : la trajectoire est une droite quel que soit le découpage', () => {
    const ends: number[][] = [];
    for (const [n, alt] of [[10, false], [37, true], [64, false]] as [number, boolean][]) {
      const px = buildProxy(grid(1, n, alt));
      const sim = new DropSim(px, { ...noise, gravity: [0, 0, 0] });
      const start = px.bvh.closestPoint(-0.3, -0.2, 0, 1)!;
      const i = sim.spawn(start.tri, start.u, start.v, 1e-9, 0, RUNNING);
      sim.vel[0] = 0.6; sim.vel[1] = 0.37; sim.vel[2] = 0;
      for (let k = 0; k < 100; k++) sim.walk(i, 0.006, 0.0037, 0, 1e-3);
      const p = pos(sim, i);
      ends.push(p);
      expect(Math.abs(p[0] - 0.3)).toBeLessThan(1e-9);
      expect(Math.abs(p[1] - 0.17)).toBeLessThan(1e-9);
    }
  });
});

describe('solveur', () => {
  it('accrochage : une goutte sous le seuil reste, au-dessus elle glisse (plan incliné sec)', () => {
    const px = buildProxy(grid(0.4, 40));
    const tilt = (40 * Math.PI) / 180; // pente
    const g: [number, number, number] = [0, -9.81 * Math.sin(tilt), -9.81 * Math.cos(tilt)];
    const sim = new DropSim(px, { ...noise, gravity: g });
    const s = Math.sin(tilt);
    const pinR = sim.p.pinRadius * 1e-3;
    const st = px.bvh.closestPoint(-0.1, 0.1, 0, 1)!, st2 = px.bvh.closestPoint(0.1, 0.1, 0, 1)!;
    const a = sim.spawn(st.tri, st.u, st.v, sim.volumeOf((0.9 * pinR) / Math.sqrt(s)), 0);
    const b = sim.spawn(st2.tri, st2.u, st2.v, sim.volumeOf((1.1 * pinR) / Math.sqrt(s)), 0);
    const pa = pos(sim, a), pb = pos(sim, b);
    for (let k = 0; k < 120; k++) sim.step();
    expect(sim.state[a]).toBe(PINNED);
    expect(Math.hypot(...pos(sim, a).map((x, c) => x - pa[c]))).toBe(0);
    expect(sim.state[b]).toBe(RUNNING);
    expect(pb[1] - pos(sim, b)[1]).toBeGreaterThan(0.002);
  });

  it('rigole : une seconde goutte rejoint la traînée de la première', () => {
    const px = buildProxy(grid(0.4, 80));
    const sim = new DropSim(px, { ...noise, wetAttract: 0.8, gravity: [0, -9.81, 0] });
    const r = 2.2e-3;
    const s1 = px.bvh.closestPoint(0, 0.15, 0, 1)!;
    sim.spawn(s1.tri, s1.u, s1.v, sim.volumeOf(r), 0);
    for (let k = 0; k < 60; k++) sim.step();
    const s2 = px.bvh.closestPoint(0.006, 0.15, 0, 1)!;
    const j = sim.spawn(s2.tri, s2.u, s2.v, sim.volumeOf(r * 0.9), 0.5);
    let joined = false;
    for (let k = 0; k < 600 && !joined; k++) {
      sim.step();
      if (sim.state[j] === DEAD) { joined = true; break; } // a fusionné
      const p = pos(sim, j);
      if (p[1] < 0.15 - 0.1) break;
      if (Math.abs(p[0]) < 1.2e-3) joined = true;
    }
    expect(joined).toBe(true);
  });

  it('surplomb : sous un plan horizontal, une grosse goutte se détache et crée un arc', () => {
    const px = buildProxy(grid(0.2, 20));
    // la face du plan (normale +z) regarde vers le bas si la gravité est +z
    const sim = new DropSim(px, { ...noise, gravity: [0, 0, 9.81] });
    const st = px.bvh.closestPoint(0, 0, 0, 1)!;
    const small = sim.spawn(st.tri, st.u, st.v, sim.volumeOf(1e-3), 0);
    const st2 = px.bvh.closestPoint(0.05, 0.05, 0, 1)!;
    sim.spawn(st2.tri, st2.u, st2.v, sim.volumeOf(3.5e-3), 0);
    // une goutte immobile est réévaluée un tick sur STATIC_PHASE
    for (let k = 0; k < STATIC_PHASE; k++) sim.step();
    expect(sim.state[small]).not.toBe(DEAD);
    expect(sim.stats.detached).toBe(1);
    expect(sim.arcCount).toBe(1);
  });

  it('conservation du volume et santé numérique sur 2 400 ticks (sueur sur sphère)', () => {
    const px = buildProxy(uvSphere(0.08, 64, 48));
    const sim = new DropSim(px, { seed: 3, growthRate: 2e-9 });
    for (let k = 0; k < 2400; k++) sim.step();
    const L = sim.ledger;
    const lhs = L.emitted, rhs = sim.liveVolume() + L.deposited + L.evaporated + L.exited;
    expect(Math.abs(lhs - rhs) / lhs).toBeLessThan(1e-9);
    for (let i = 0; i < sim.used; i++) {
      if (sim.state[i] === DEAD) continue;
      expect(Number.isFinite(sim.vol[i]) && Number.isFinite(sim.vel[i * 3])).toBe(true);
      expect(sim.u[i]).toBeGreaterThanOrEqual(-1e-9);
      expect(sim.v[i]).toBeGreaterThanOrEqual(-1e-9);
      expect(sim.u[i] + sim.v[i]).toBeLessThanOrEqual(1 + 1e-9);
    }
    expect(sim.stats.merged).toBeGreaterThan(10);
    expect(sim.stats.detached + sim.stats.edgeEscapes).toBeGreaterThan(0);
  });

  it('déterminisme : même hachage sur deux exécutions', () => {
    const run = () => {
      const sim = new DropSim(buildProxy(uvSphere(0.08, 48, 32)), { seed: 9, growthRate: 2e-9, mode: 'both', rainRate: 30 });
      for (let k = 0; k < 1200; k++) sim.step();
      return sim.stateHash();
    };
    expect(run()).toBe(run());
  });
});
void DT;

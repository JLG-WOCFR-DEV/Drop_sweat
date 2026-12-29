import { describe, it, expect } from 'vitest';
import { buildProxy, DropSim, DEFAULT_PARAMS, PRESETS, PINNED, RUNNING, HANGING, DEAD, DT, STATIC_PHASE, baryPos } from '../src/index.ts';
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
    const lhs = L.emitted, rhs = sim.liveVolume() + L.deposited + L.evaporated + L.exited + L.culled + L.impactRemainder;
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

  it('6.2a : débit de pluie exact en mm/h pour r uniforme [a, b] (lightRain, storm, leafRain)', () => {
    // plan horizontal 1 m² dans XZ (normale +Y)
    const g = grid(1.0, 4);
    const P = new Float32Array(g.positions.length);
    for (let i = 0; i < g.positions.length / 3; i++) {
      P[i * 3] = g.positions[i * 3]; P[i * 3 + 1] = 0; P[i * 3 + 2] = -g.positions[i * 3 + 1];
    }
    const px = buildProxy({ positions: P, indices: g.indices });
    const rainCases: [number, number, number, [number, number, number]][] = [
      [10, 0.6, 1.6, [0.1, -1, -0.3]],
      [60, 0.8, 2.4, [0.2, -1, -0.45]],
      [14, 0.5, 1.4, [0.05, -1, -0.12]],
    ];
    for (const [rate, rMin, rMax, rainDir] of rainCases) {
      const rl = Math.hypot(...rainDir);
      const projArea = -rainDir[1] / rl;
      const expected = (rate / 3.6e6) * projArea * (120 * DT) * 32;
      let obs = 0;
      for (let s = 1; s <= 32; s++) {
        const sim = new DropSim(px, { mode: 'rain', rainRate: rate, rainDir, rainRadiusMin: rMin, rainRadiusMax: rMax, evaporation: 0, filmThickness: 0, maxDrops: 100000, seed: s });
        for (let k = 0; k < 120; k++) sim.step();
        obs += sim.ledger.emitted;
      }
      expect(Math.abs(obs - expected) / expected).toBeLessThan(0.03);
    }
  });

  it('6.2b : éclaboussures en mètres indépendantes du découpage du plan (1×1 vs 16×16 diag. inversées)', () => {
    const runPlane = (segs: number, alt: boolean) => {
      const g = grid(0.4, segs, alt);
      const nF = g.positions.length / 3, nT = g.indices.length / 3;
      const P = new Float32Array((nF + 4) * 3);
      for (let i = 0; i < nF; i++) { P[i * 3] = g.positions[i * 3]; P[i * 3 + 1] = 0; P[i * 3 + 2] = -g.positions[i * 3 + 1]; }
      // petit plafond émetteur au centre à y = 0.03 m
      const h = 0.008;
      P.set([-h, 0.03, -h, h, 0.03, -h, h, 0.03, h, -h, 0.03, h], nF * 3);
      const I = new Uint32Array((nT + 2) * 3);
      I.set(g.indices);
      I.set([nF, nF + 1, nF + 2, nF, nF + 2, nF + 3], nT * 3);
      const M = new Float32Array(nF + 4);
      M.fill(1, nF);
      const px = buildProxy({ positions: P, indices: I, mask: M });
      const sim = new DropSim(px, { mode: 'sweat', seed: 11, siteDensity: 8000, growthRate: 2e-8, siteDelayMin: 0, siteDelayMax: 0.05, gravity: [0, -9.81, 0], evaporation: 0, filmThickness: 0, splashBeads: 4, landKeep: 0.55, hangRadius: 2.2 });
      const landP = new Map<number, number[]>();
      const dists: number[] = [];
      sim.listener = {
        onArcEnd: (_a, landed) => { if (landed >= 0) landP.set(landed, pos(sim, landed)); },
        onBirth: (i, from) => {
          if (from >= 0 && landP.has(from)) {
            const p = pos(sim, i), lp = landP.get(from)!;
            dists.push(Math.hypot(p[0] - lp[0], p[1] - lp[1], p[2] - lp[2]));
          }
        },
      };
      for (let k = 0; k < 360; k++) sim.step();
      return dists;
    };
    const d1 = runPlane(1, false), d16 = runPlane(16, true);
    expect(d1.length).toBeGreaterThan(0);
    expect(d16.length).toBe(d1.length);
    for (let k = 0; k < d1.length; k++) expect(Math.abs(d16[k] - d1[k])).toBeLessThan(1e-7);
  });

  it('6.2c : bilan de volume exact sur détachement quasi-total (0,999999), saturation et impacts sans satellite', () => {
    const px = buildProxy(grid(0.2, 20));
    for (const frac of [0.999999, 0.8, 1.0]) {
      const sim = new DropSim(px, { ...noise, gravity: [0, 0, 9.81], detachFraction: frac });
      const st = px.bvh.closestPoint(0, 0, 0, 1)!;
      const v0 = sim.volumeOf(3.5e-3);
      sim.spawn(st.tri, st.u, st.v, v0, 0);
      for (let k = 0; k < 16; k++) {
        sim.step();
        const L = sim.ledger;
        const rhs = sim.liveVolume() + L.deposited + L.evaporated + L.exited + L.culled + L.impactRemainder;
        expect(Math.abs(v0 + L.emitted - rhs) / v0).toBeLessThan(1e-12);
      }
      expect(sim.stats.detached).toBe(1);
    }
  });

  it('7.1b piste 1 : détachement par bord libre décale l\'arc vers l\'extérieur du bord, pas vers le haut', () => {
    // feuillet ouvert incliné à 30° : normale vers le haut (+Y/+Z), bord inférieur libre (edgeOut vers -Y/+Z)
    const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
    const px = buildProxy({
      positions: [0, s * 0.1, 0, 0.1, s * 0.1, 0, 0.1, 0, c * 0.1, 0, 0, c * 0.1],
      indices: [0, 2, 1, 0, 3, 2],
    });
    const sim = new DropSim(px, { ...noise, gravity: [0, -9.81, 0], hangRadius: 2.0, pinRadius: 1.0, detachFraction: 1 });
    const v0 = sim.volumeOf(3.2e-3);
    const i = sim.spawn(0, 0.4, 0.4, v0, 0, RUNNING);
    let arcDy = 0, detached = 0;
    sim.listener = {
      onArcStart(a, from) {
        const p = pos(sim, from);
        arcDy = sim.arcP0[a * 3 + 1] - p[1];
        detached++;
      },
    };
    for (let k = 0; k < 240 && !detached; k++) sim.step();
    expect(detached).toBe(1);
    expect(arcDy).toBeLessThan(0); // part vers le bas (edgeOut), jamais vers le haut (+n)
    void i;
  });

  it('7.1b piste 2 : reliquat après détachement partiel garde HANGING si le nouveau rayon ne suffit plus à glisser', () => {
    // plafond incliné à 40° (normale vers le bas : cosB = cos 40° ≈ 0.766, slope = sin 40° ≈ 0.643)
    const a40 = (40 * Math.PI) / 180, c = Math.cos(a40), s = Math.sin(a40);
    const px = buildProxy({
      positions: [0, 0, 0, 0.1, 0, 0, 0.1, -s * 0.1, c * 0.1, 0, -s * 0.1, c * 0.1],
      indices: [0, 1, 2, 0, 2, 3], // normale (0, -c, -s)
    });
    // a0 = 3.2 mm : a0²·cosB = 7.84 > hangR² (2.2² = 4.84) ; après detach 0.8, a1 = 3.2·0.2^(1/3) = 1.87 mm :
    // oldD = 10.24 * 0.643 = 6.58 > pinR² (2.0² = 4.0), mais newD = 3.50 * 0.643 = 2.25 < 4.0 !
    const sim = new DropSim(px, { ...noise, gravity: [0, -9.81, 0], pinRadius: 2.0, hangRadius: 2.2, detachFraction: 0.8 });
    const i = sim.spawn(0, 0.4, 0.4, sim.volumeOf(3.2e-3), 0, HANGING);
    // force l'évaluation dès le tick 0 (i = 0, tick = 0 → phase 0)
    sim.step();
    expect(sim.stats.detached).toBe(1);
    expect(sim.state[i]).toBe(HANGING);
    expect(sim.pend[i]).toBeLessThan(0.5);
  });

  it('7.1b piste 3 : arête vive de feuille mince sans ping-pong dessus/dessous', () => {
    // feuille mince fermée à deux faces opposées inclinées à 35°, arête vive horizontale en bas (y = 0)
    const a35 = (35 * Math.PI) / 180, c = Math.cos(a35), s = Math.sin(a35);
    const L = 0.04, W = 0.04, H = 0.0005;
    // dessus : y = H + s*(L - z) ; dessous : y = -H + s*(L - z) ; reliés sur le bord inférieur z = L (y = 0)
    const px = buildProxy({
      positions: [
        0, H + s * L, 0,   W, H + s * L, 0,   W, 0, c * L,   0, 0, c * L,
        0, -H + s * L, 0,  W, -H + s * L, 0,
      ],
      indices: [
        0, 2, 1,  0, 3, 2, // dessus (normale vers +Y)
        4, 5, 2,  4, 2, 3, // dessous (normale vers -Y), partageant l'arête vive 2-3
      ],
    });
    const sim = new DropSim(px, { ...noise, wanderAmp: 0.35, gravity: [0, -9.81, 0], pinRadius: 1.2, hangRadius: 2.8, edgeAngle: 50, edgeEscapeSpeed: 0.25 });
    // goutte assez grosse pour glisser sur la pente de 35° (sin 35° = 0.57, a = 1.7 mm → D = 1.66 > 1.44), mais sous hangR
    const i = sim.spawn(0, 0.4, 0.2, sim.volumeOf(1.7e-3), 0, PINNED);
    let flips = 0, prevSign = 0, runTicksLate = 0;
    for (let k = 0; k < 240; k++) {
      sim.step();
      if (sim.state[i] === DEAD) break;
      const ny = px.n[sim.tri[i] * 3 + 1];
      const sg = ny > 0 ? 1 : -1;
      if (prevSign !== 0 && sg !== prevSign) flips++;
      prevSign = sg;
      if (k >= 120 && sim.state[i] === RUNNING) runTicksLate++;
    }
    expect(flips).toBeLessThanOrEqual(2);
    expect(runTicksLate).toBe(0);
    expect(sim.state[i]).toBe(HANGING);
  });

  it('7.1b piste 5a : parent[b] vidé quand la goutte mère meurt ou que sa case est réutilisée', () => {
    const px = buildProxy(grid(0.2, 4));
    const sim = new DropSim(px, { ...noise, gravity: [0, 0, 0], evaporation: 0 });
    const mom = sim.spawn(0, 0.2, 0.2, sim.volumeOf(1e-3), 0, PINNED);
    const bead = sim.spawn(0, 0.2001, 0.2, sim.volumeOf(0.5e-3), 0, PINNED);
    sim.parent[bead] = mom;
    // la mère disparaît par évaporation (cleanup) ; sa case `mom` est réutilisée par une goutte neuve au même endroit
    sim.vol[mom] = sim.p.volMin * 0.1;
    sim.step();
    const newcomer = sim.spawn(0, 0.2, 0.2, sim.volumeOf(1e-3), 0, PINNED);
    expect(newcomer).toBe(mom);
    // la perle ne doit pas bloquer sa fusion avec la nouvelle venue qui a repris la case de sa mère
    for (let k = 0; k < STATIC_PHASE * 2; k++) sim.step();
    expect(sim.alive).toBe(1);
    expect(sim.stats.merged).toBe(1);
  });

  it('7.1b piste 5b : buildSites respecte siteDensity sur un masque étroit', () => {
    const m = uvSphere(0.1, 48, 32);
    const nV = m.positions.length / 3;
    const mask = new Float32Array(nV);
    for (let v = 0; v < nV; v++) mask[v] = m.positions[v * 3 + 1] > 0.08 ? 1 : 0;
    const px = buildProxy({ ...m, mask });
    let maskedArea = 0;
    for (let t = 0; t < px.nTris; t++) {
      maskedArea += px.area[t] * ((px.mask[px.tri[t * 3]] + px.mask[px.tri[t * 3 + 1]] + px.mask[px.tri[t * 3 + 2]]) / 3);
    }
    const sim = new DropSim(px, { mode: 'sweat', siteDensity: 15000, seed: 1 });
    expect(sim.siteCount / maskedArea).toBeLessThan(15500);
    expect(sim.siteCount / maskedArea).toBeGreaterThan(10000);
  });

  it('7.1b piste 5c : merge() avec mergeFactor > 1 ne manque pas les paires de la grille A', () => {
    const px = buildProxy({
      positions: [0, 0, 0, 0.1, 0, 0, 0.1, 0.1, 0, 0, 0.1, 0],
      indices: [0, 1, 2, 0, 2, 3],
    });
    const sim = new DropSim(px, { ...noise, gravity: [0, 0, 0], mergeFactor: 1.8, pinRadius: 1.6 });
    const vol = sim.volumeOf(1.5e-3);
    // dist = 3,40 mm < lim = 5,40 mm, séparées de 2 cellules si gridA ignore mergeFactor
    sim.spawn(0, 0.021, 0.01, vol, 0.5, PINNED);
    sim.spawn(0, 0.055, 0.01, vol, 0.5, PINNED);
    for (let k = 0; k < STATIC_PHASE * 2; k++) sim.step();
    expect(sim.alive).toBe(1);
    expect(sim.stats.merged).toBe(1);
  });

  it('7.1c vitre : déviation lente à grande longueur d\'onde, nulle par défaut et active sur glassRain', () => {
    expect(DEFAULT_PARAMS.wanderSlowAmp).toBe(0);
    expect(PRESETS.glassRain?.wanderSlowAmp ?? 0).toBeGreaterThan(0);
    const px = buildProxy(grid(0.3, 12));
    // trouver un triangle près du haut (y ≈ +0,13 m, x ≈ 0)
    let topTri = 0;
    for (let t = 0; t < px.nTris; t++) {
      const a = px.tri[t * 3] * 3, b = px.tri[t * 3 + 1] * 3, c = px.tri[t * 3 + 2] * 3;
      const cx = (px.pos[a] + px.pos[b] + px.pos[c]) / 3;
      const cy = (px.pos[a + 1] + px.pos[b + 1] + px.pos[c + 1]) / 3;
      if (Math.abs(cx) < 0.02 && cy > 0.12) { topTri = t; break; }
    }
    const measure = (slowAmp: number) => {
      const sim = new DropSim(px, {
        ...noise,
        gravity: [0, -9.81, 0],
        pinRadius: 1.5,
        mobility: 0.12,
        velTau: 0.04,
        wanderAmp: 0.35,
        wanderFreq: 120,
        wanderSlowAmp: slowAmp,
        wanderSlowFreq: 20,
        seed: 7,
      });
      const i = sim.spawn(topTri, 0.33, 0.33, sim.volumeOf(2.2e-3), 0, RUNNING);
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (let k = 0; k < 260; k++) {
        sim.step();
        if (sim.state[i] === DEAD) break;
        const p = pos(sim, i);
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[1] > maxY) maxY = p[1];
      }
      return { swingX: maxX - minX, dropY: maxY - minY };
    };
    const base = measure(0);
    const slow = measure(0.85);
    expect(base.dropY).toBeGreaterThan(0.15);
    expect(slow.dropY).toBeGreaterThan(0.15);
    expect(slow.swingX).toBeGreaterThan(0.012);
    expect(slow.swingX).toBeGreaterThan(base.swingX * 2.5);
  });
});
void DT;

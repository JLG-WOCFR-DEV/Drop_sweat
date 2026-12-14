/**
 * Banc de validation physique du solveur (PLAN §14.4, jalon 6.2) :
 * - 6.2a : débit de pluie en mm/h (aire projetée analytique, 64 graines × 120 ticks sur lightRain/storm/leafRain,
 *          rayon fixe, masque nul, plan incliné, faible débit long, saturation) ;
 * - 6.2b : éclaboussures en unités physiques (plans 1×1, 4×4, 32×32 et diagonales inversées, bord libre, pli 90°,
 *          feuille mince double coque) ;
 * - 6.2c : bilan de volume tick par tick (< 1e-9), stock nul, sueur, pluie, mixte, impacts sans satellite,
 *          saturation, détachement quasi-total (detachFraction = 0,999999 / 0,8 / 1,0), séparation évaporation /
 *          suppressions numériques / restes d'impact.
 *
 * Exécute les mêmes cas sur DropSim (TypeScript) et WasmDropSim (Rust/WASM) et compare les deux moteurs.
 * Usage : pnpm validate:physics [--json] [--no-fail]
 */
import { buildProxy, DropSim, PRESETS, DT, DEAD, baryPos, type DropParams, type Proxy, type SimListener } from '../packages/core/src/index.ts';
import { initSimWasm, WasmDropSim } from '../packages/sim-wasm/src/index.ts';
import { grid, uvSphere, type RawMesh } from '../packages/core/test/meshes.ts';
import { sphereOverFloor } from './golden/dsweat.ts';

type EngineKind = 'ts' | 'wasm';
type AnySim = DropSim | WasmDropSim;

interface CheckResult {
  section: '6.2a' | '6.2b' | '6.2c';
  name: string;
  engine: EngineKind;
  inputs: Record<string, unknown>;
  seed: number | string;
  unit: string;
  expected: number | string;
  observed: number | string;
  error: number | string;
  pass: boolean;
  note?: string;
}

const args = new Set(process.argv.slice(2));
const jsonOut = args.has('--json');
const noFail = args.has('--no-fail');

function makeSim(engine: EngineKind, px: Proxy, params: Partial<DropParams>): AnySim {
  return engine === 'ts' ? new DropSim(px, params) : new WasmDropSim(px, params);
}

function disposeSim(sim: AnySim): void {
  if ('dispose' in sim && typeof sim.dispose === 'function') sim.dispose();
}

function liveVolumeOf(sim: AnySim): number {
  if (sim instanceof DropSim) return sim.liveVolume();
  let s = 0;
  const st = sim.state, vol = sim.vol, used = sim.used;
  for (let i = 0; i < used; i++) if (st[i] !== DEAD) s += vol[i];
  const aa = sim.arcAlive, av = sim.arcVol, au = sim.arcUsed;
  for (let a = 0; a < au; a++) if (aa[a]) s += av[a];
  return s;
}

function ledgerTotalOut(sim: AnySim): {
  emitted: number; live: number; deposited: number; evaporated: number; exited: number;
  culled: number; impactRemainder: number; rhs: number;
} {
  const L = sim.ledger as unknown as Record<string, number>;
  const emitted = L.emitted ?? 0;
  const deposited = L.deposited ?? 0;
  const evaporated = L.evaporated ?? 0;
  const exited = L.exited ?? 0;
  const culled = L.culled ?? 0;
  const impactRemainder = L.impactRemainder ?? 0;
  const live = liveVolumeOf(sim);
  return { emitted, live, deposited, evaporated, exited, culled, impactRemainder, rhs: live + deposited + evaporated + exited + culled + impactRemainder };
}

/** Plan horizontal 1 m² dans XZ (normale +Y), centré à l'origine, incliné de `tiltDeg` autour de X. */
function horizontalPlane(size: number, segs: number, tiltDeg = 0, alt = false): RawMesh {
  const g = grid(size, segs, alt);
  const rad = (tiltDeg * Math.PI) / 180;
  const c = Math.cos(rad), s = Math.sin(rad);
  const n = g.positions.length / 3;
  const P = new Float32Array(g.positions.length);
  for (let i = 0; i < n; i++) {
    const x = g.positions[i * 3];
    const z0 = -g.positions[i * 3 + 1]; // normale +Y avant inclinaison
    P[i * 3] = x;
    P[i * 3 + 1] = -z0 * s;
    P[i * 3 + 2] = z0 * c;
  }
  return { positions: P, indices: g.indices, uvs: g.uvs };
}

/** Combine un plafond émetteur de gouttes au-dessus d'un sol d'essai (pour des impacts identiques en espace objet). */
function ceilingOverFloor(floor: RawMesh, ceilingPoints: [number, number, number][]): { mesh: RawMesh; mask: Float32Array; floorTris: number } {
  const fVerts = floor.positions.length / 3;
  const fTris = floor.indices.length / 3;
  const cVerts = ceilingPoints.length * 4;
  const cTris = ceilingPoints.length * 2;
  const P = new Float32Array((fVerts + cVerts) * 3);
  const I = new Uint32Array((fTris + cTris) * 3);
  const M = new Float32Array(fVerts + cVerts); // 0 sur le sol, 1 sur le plafond
  P.set(floor.positions);
  I.set(floor.indices);
  const half = 0.008; // patch carré de 16 mm × 16 mm, normale -Y (vers le bas)
  for (let k = 0; k < ceilingPoints.length; k++) {
    const [cx, cy, cz] = ceilingPoints[k];
    const vb = fVerts + k * 4;
    const tb = fTris + k * 2;
    const pts = [
      [cx - half, cy, cz - half],
      [cx + half, cy, cz - half],
      [cx + half, cy, cz + half],
      [cx - half, cy, cz + half],
    ];
    for (let j = 0; j < 4; j++) {
      P[(vb + j) * 3] = pts[j][0];
      P[(vb + j) * 3 + 1] = pts[j][1];
      P[(vb + j) * 3 + 2] = pts[j][2];
      M[vb + j] = 1;
    }
    // winding pour normale -Y : (p1-p0)x(p2-p0) = (+x)x(+z) = -Y
    I[tb * 3] = vb; I[tb * 3 + 1] = vb + 1; I[tb * 3 + 2] = vb + 2;
    I[(tb + 1) * 3] = vb; I[(tb + 1) * 3 + 1] = vb + 2; I[(tb + 1) * 3 + 2] = vb + 3;
  }
  return { mesh: { positions: P, indices: I }, mask: M, floorTris: fTris };
}

/** Pli à 90° : plan horizontal XZ (z >= 0) raccordé sur l'arête z = 0 à un mur descendant (y <= 0, z = 0). */
function fold90Mesh(): RawMesh {
  const P = new Float32Array([
    // face supérieure horizontale (normale +Y) : y = 0, x in [-0.2, 0.2], z in [0, 0.2]
    -0.2, 0, 0.2,   0.2, 0, 0.2,   0.2, 0, 0,   -0.2, 0, 0,
    // face verticale descendante (normale -Z) : z = 0, x in [-0.2, 0.2], y in [-0.2, 0]
    -0.2, -0.2, 0,  0.2, -0.2, 0,
  ]);
  const I = new Uint32Array([
    0, 1, 2,  0, 2, 3,       // top (+Y)
    3, 2, 5,  3, 5, 4,       // front (-Z)
  ]);
  return { positions: P, indices: I };
}

/** Feuille mince : deux coques séparées de 1 mm (dessus +Y à y = 0, dessous -Y à y = -0.001). */
function thinLeafMesh(): RawMesh {
  const P = new Float32Array([
    // coque supérieure (+Y)
    -0.05, 0, 0.05,   0.05, 0, 0.05,   0.05, 0, -0.05,   -0.05, 0, -0.05,
    // coque inférieure (-Y), 1 mm dessous
    -0.05, -0.001, 0.05,   0.05, -0.001, 0.05,   0.05, -0.001, -0.05,   -0.05, -0.001, -0.05,
  ]);
  const I = new Uint32Array([
    0, 1, 2,  0, 2, 3,
    4, 6, 5,  4, 7, 6,
  ]);
  return { positions: P, indices: I };
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * q;
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

// =========================================================================
// 6.2a — Débit de pluie en mm/h
// =========================================================================
function run62a(engine: EngineKind, results: CheckResult[]): void {
  const flat1m = buildProxy(horizontalPlane(1.0, 4));
  const noLoss: Partial<DropParams> = { evaporation: 0, filmThickness: 0, maxDrops: 100000, siteDensity: 0, mode: 'rain' };

  // 1. 64 graines × 120 ticks sur lightRain, storm, leafRain (plan 1 m² horizontal, sans saturation)
  for (const presetName of ['lightRain', 'storm', 'leafRain'] as const) {
    const preset = PRESETS[presetName];
    const rd = preset.rainDir ?? [0, -1, 0];
    const rl = Math.hypot(rd[0], rd[1], rd[2]);
    const cosInc = -rd[1] / rl; // normale +Y · (-rainDir_norm)
    const analyticProjArea = 1.0 * cosInc;
    const rate = preset.rainRate!;
    const seeds = 64, ticks = 120;
    const expectedVol = (rate / 3.6e6) * analyticProjArea * (ticks * DT) * seeds;
    let obsVol = 0, obsCount = 0;
    let rainAliasTotal = 0;
    for (let s = 1; s <= seeds; s++) {
      const sim = makeSim(engine, flat1m, { ...preset, ...noLoss, seed: s });
      if (sim instanceof DropSim && sim.rainAlias) rainAliasTotal = sim.rainAlias.total;
      for (let k = 0; k < ticks; k++) sim.step();
      obsVol += sim.ledger.emitted;
      obsCount += sim.stats.emitted;
      disposeSim(sim);
    }
    const relErr = (obsVol - expectedVol) / expectedVol;
    const obsMmH = (obsVol / (analyticProjArea * ticks * DT * seeds)) * 3.6e6;
    results.push({
      section: '6.2a',
      name: `preset ${presetName} (64 graines × 120 ticks)`,
      engine,
      inputs: { preset: presetName, rainRateMmH: rate, rMinMm: preset.rainRadiusMin, rMaxMm: preset.rainRadiusMax, areaM2: 1.0, analyticProjAreaM2: +analyticProjArea.toFixed(6), solverProjAreaM2: engine === 'ts' ? +rainAliasTotal.toFixed(6) : undefined, seeds, ticks, dropsEmitted: obsCount },
      seed: '1..64',
      unit: 'mm/h',
      expected: rate,
      observed: +obsMmH.toFixed(3),
      error: `${(relErr * 100).toFixed(2)}%`,
      pass: Math.abs(relErr) <= 0.03,
    });
  }

  // 2. Rayon fixe (a = b = 1.0 mm), 20 mm/h, 16 graines × 120 ticks
  {
    const rate = 20, seeds = 16, ticks = 120;
    const expectedVol = (rate / 3.6e6) * 1.0 * (ticks * DT) * seeds;
    let obsVol = 0, obsDrops = 0;
    for (let s = 1; s <= seeds; s++) {
      const sim = makeSim(engine, flat1m, { ...noLoss, rainRate: rate, rainDir: [0, -1, 0], rainRadiusMin: 1.0, rainRadiusMax: 1.0, seed: s });
      for (let k = 0; k < ticks; k++) sim.step();
      obsVol += sim.ledger.emitted; obsDrops += sim.stats.emitted;
      disposeSim(sim);
    }
    const relErr = (obsVol - expectedVol) / expectedVol;
    results.push({
      section: '6.2a', name: 'rayon fixe (1,0 mm, 20 mm/h)', engine,
      inputs: { rainRateMmH: rate, rMm: 1.0, seeds, ticks, dropsEmitted: obsDrops },
      seed: '1..16', unit: 'mm/h', expected: rate, observed: +((obsVol / (ticks * DT * seeds)) * 3.6e6).toFixed(3),
      error: `${(relErr * 100).toFixed(2)}%`, pass: Math.abs(relErr) <= 0.03,
    });
  }

  // 3. Masque nul -> 0 émission
  {
    const m = horizontalPlane(1.0, 4);
    const pxZero = buildProxy({ ...m, mask: new Float32Array(m.positions.length / 3) });
    const sim = makeSim(engine, pxZero, { ...PRESETS.storm, ...noLoss, seed: 7 });
    for (let k = 0; k < 240; k++) sim.step();
    const obs = sim.ledger.emitted;
    disposeSim(sim);
    results.push({
      section: '6.2a', name: 'masque nul (storm)', engine,
      inputs: { mask: 0, ticks: 240 }, seed: 7, unit: 'm³', expected: 0, observed: obs, error: obs, pass: obs === 0,
    });
  }

  // 4. Support incliné à 45° (pluie verticale [0, -1, 0])
  {
    const tilted = buildProxy(horizontalPlane(1.0, 4, 45));
    const rate = 30, seeds = 32, ticks = 120;
    const cos45 = Math.cos(Math.PI / 4);
    const expectedVol = (rate / 3.6e6) * cos45 * (ticks * DT) * seeds;
    let obsVol = 0;
    for (let s = 1; s <= seeds; s++) {
      const sim = makeSim(engine, tilted, { ...noLoss, rainRate: rate, rainDir: [0, -1, 0], rainRadiusMin: 0.6, rainRadiusMax: 1.8, seed: s });
      for (let k = 0; k < ticks; k++) sim.step();
      obsVol += sim.ledger.emitted;
      disposeSim(sim);
    }
    const relErr = (obsVol - expectedVol) / expectedVol;
    results.push({
      section: '6.2a', name: 'support incliné 45° (pluie verticale 30 mm/h)', engine,
      inputs: { tiltDeg: 45, analyticProjAreaM2: +cos45.toFixed(6), rateMmH: rate, seeds, ticks },
      seed: '1..32', unit: 'mm/h', expected: rate, observed: +((obsVol / (cos45 * ticks * DT * seeds)) * 3.6e6).toFixed(3),
      error: `${(relErr * 100).toFixed(2)}%`, pass: Math.abs(relErr) <= 0.03,
    });
  }

  // 5. Faible débit sur longue durée (0,5 mm/h sur 60 s = 7 200 ticks, 4 graines)
  {
    const rate = 0.5, seeds = 4, ticks = 7200;
    const expectedVol = (rate / 3.6e6) * 1.0 * (ticks * DT) * seeds;
    let obsVol = 0, obsDrops = 0;
    for (let s = 1; s <= seeds; s++) {
      const sim = makeSim(engine, flat1m, { ...noLoss, rainRate: rate, rainDir: [0, -1, 0], rainRadiusMin: 0.5, rainRadiusMax: 1.5, seed: s });
      for (let k = 0; k < ticks; k++) sim.step();
      obsVol += sim.ledger.emitted; obsDrops += sim.stats.emitted;
      disposeSim(sim);
    }
    const relErr = (obsVol - expectedVol) / expectedVol;
    results.push({
      section: '6.2a', name: 'faible débit long (0,5 mm/h, 60 s, 4 graines)', engine,
      inputs: { rateMmH: rate, durationS: 60, seeds, dropsEmitted: obsDrops },
      seed: '1..4', unit: 'mm/h', expected: rate, observed: +((obsVol / (ticks * DT * seeds)) * 3.6e6).toFixed(4),
      error: `${(relErr * 100).toFixed(2)}%`, pass: Math.abs(relErr) <= 0.05,
    });
  }
}

// =========================================================================
// 6.2b — Éclaboussures en unités physiques
// =========================================================================
function run62b(engine: EngineKind, results: CheckResult[]): void {
  // 1. Expérience contrôlée : mêmes impacts en espace objet sur plans 0,4×0,4 m divisés en 1×1, 4×4, 32×32 (+ diagonales inversées)
  const impactPts: [number, number, number][] = [
    [-0.08, 0.035, -0.06], [0.07, 0.035, -0.05], [-0.05, 0.035, 0.07], [0.06, 0.035, 0.06],
  ];
  const variants: { label: string; segs: number; alt: boolean }[] = [
    { label: '1x1', segs: 1, alt: false },
    { label: '4x4', segs: 4, alt: false },
    { label: '4x4-alt', segs: 4, alt: true },
    { label: '32x32', segs: 32, alt: false },
    { label: '32x32-alt', segs: 32, alt: true },
  ];
  const statsByVar: { label: string; births: number; medianMm: number; p95Mm: number; alive120: number; merged120: number }[] = [];
  for (const v of variants) {
    const floor = horizontalPlane(0.4, v.segs, 0, v.alt);
    const { mesh, mask } = ceilingOverFloor(floor, impactPts);
    const px = buildProxy({ ...mesh, mask });
    const sim = makeSim(engine, px, {
      mode: 'sweat', seed: 11, siteDensity: 8000, growthRate: 8e-9, siteDelayMin: 0, siteDelayMax: 0.1,
      gravity: [0, -9.81, 0], evaporation: 0, filmThickness: 0, splashBeads: 4, landKeep: 0.55,
      contactAngle: 70, hangRadius: 2.2, detachFraction: 0.85,
    });
    const landPos = new Map<number, [number, number, number]>();
    const birthDists: number[] = [];
    const splashIds = new Set<number>();
    const pTmp = [0, 0, 0];
    let lastLandTick = -1;
    const listener: SimListener = {
      onArcEnd(_a, landed) {
        if (landed >= 0) {
          baryPos(px, sim.tri[landed], sim.u[landed], sim.v[landed], pTmp);
          landPos.set(landed, [pTmp[0], pTmp[1], pTmp[2]]);
          lastLandTick = sim.tick;
        }
      },
      onBirth(i, from) {
        if (from >= 0 && landPos.has(from)) {
          const lp = landPos.get(from)!;
          baryPos(px, sim.tri[i], sim.u[i], sim.v[i], pTmp);
          const d = Math.hypot(pTmp[0] - lp[0], pTmp[1] - lp[1], pTmp[2] - lp[2]);
          birthDists.push(d * 1e3); // mm
          splashIds.add(sim.id[i]);
        }
      },
    };
    sim.listener = listener;
    // Simuler jusqu'aux impacts (360 ticks) + 120 ticks de devenir
    for (let k = 0; k < 360; k++) sim.step();
    const afterTarget = lastLandTick >= 0 ? Math.max(0, lastLandTick + 120 - sim.tick) : 120;
    for (let k = 0; k < afterTarget; k++) sim.step();
    let alive120 = 0;
    for (let i = 0; i < sim.used; i++) if (sim.state[i] !== DEAD && splashIds.has(sim.id[i])) alive120++;
    const sorted = [...birthDists].sort((a, b) => a - b);
    statsByVar.push({
      label: v.label,
      births: birthDists.length,
      medianMm: +quantile(sorted, 0.5).toFixed(4),
      p95Mm: +quantile(sorted, 0.95).toFixed(4),
      alive120,
      merged120: birthDists.length - alive120,
    });
    disposeSim(sim);
  }
  const ref = statsByVar[0];
  let maxMedErr = 0, maxP95Err = 0, sameBirths = ref.births > 0, sameFate = true;
  for (const s of statsByVar.slice(1)) {
    if (s.births !== ref.births) sameBirths = false;
    if (s.alive120 !== ref.alive120 || s.merged120 !== ref.merged120) sameFate = false;
    if (ref.medianMm > 0) maxMedErr = Math.max(maxMedErr, Math.abs(s.medianMm - ref.medianMm) / ref.medianMm);
    if (ref.p95Mm > 0) maxP95Err = Math.max(maxP95Err, Math.abs(s.p95Mm - ref.p95Mm) / ref.p95Mm);
  }
  results.push({
    section: '6.2b', name: 'éclaboussures intérieur : invariance 1×1 / 4×4 / 32×32 (+ diag. inv.)', engine,
    inputs: { variants: statsByVar }, seed: 11, unit: 'mm (médiane / p95)',
    expected: `births=${ref.births}, alive120=${ref.alive120}, écart ≤ 5%`,
    observed: `1x1=${ref.medianMm}/${ref.p95Mm}mm, 32x32=${statsByVar[3].medianMm}/${statsByVar[3].p95Mm}mm, alive120=${ref.alive120}/${statsByVar[3].alive120}`,
    error: `med=${(maxMedErr * 100).toFixed(2)}%, p95=${(maxP95Err * 100).toFixed(2)}%, sameBirths=${sameBirths}, sameFate=${sameFate}`,
    pass: sameBirths && sameFate && maxMedErr <= 0.05 && maxP95Err <= 0.05,
  });

  // 2. Bord libre, pli 90° et feuille mince (aucun détachement secondaire ni saut de coque, bilan fermé)
  for (const kind of ['freeEdge', 'fold90', 'thinLeaf'] as const) {
    let base: RawMesh;
    let dropPt: [number, number, number];
    if (kind === 'freeEdge') { base = horizontalPlane(0.2, 8); dropPt = [0.097, 0.03, 0.0]; }
    else if (kind === 'fold90') { base = fold90Mesh(); dropPt = [0.0, 0.03, 0.003]; }
    else { base = thinLeafMesh(); dropPt = [0.0, 0.03, 0.0]; }
    const { mesh, mask, floorTris } = ceilingOverFloor(base, [dropPt]);
    const px = buildProxy({ ...mesh, mask });
    const sim = makeSim(engine, px, {
      mode: 'sweat', seed: 13, siteDensity: 12000, growthRate: 8e-9, siteDelayMin: 0, siteDelayMax: 0.05,
      gravity: [0, -9.81, 0], evaporation: 0, filmThickness: 0, splashBeads: 5, landKeep: 0.5,
      contactAngle: 70, hangRadius: 2.2, detachFraction: 0.85,
    });
    let wrongSide = 0, landedCount = 0;
    const landDrops = new Set<number>();
    sim.listener = {
      onArcEnd(_a, landed) { if (landed >= 0) { landedCount++; landDrops.add(landed); } },
      onBirth(i, from) {
        if (from >= 0 && landDrops.has(from)) {
          const t = sim.tri[i];
          if (t < floorTris) {
            const ny = px.n[t * 3 + 1];
            if (ny < 0.5) wrongSide++; // passé sur la face verticale (pli) ou la coque inférieure (feuille)
          }
        }
      },
    };
    for (let k = 0; k < 300; k++) sim.step();
    const bal = ledgerTotalOut(sim);
    const relErr = bal.emitted > 0 ? Math.abs(bal.emitted - bal.rhs) / bal.emitted : 0;
    const jumps = sim.stats.shellJumps;
    disposeSim(sim);
    results.push({
      section: '6.2b', name: `cas géométrique : ${kind}`, engine,
      inputs: { kind, landedCount, wrongSide, shellJumps: jumps, exitedM3: bal.exited, relVolErr: relErr },
      seed: 13, unit: 'count / relErr', expected: 'landed > 0, wrongSide = 0, shellJumps = 0, relErr < 1e-9',
      observed: `landed=${landedCount}, wrongSide=${wrongSide}, jumps=${jumps}, relErr=${relErr.toExponential(2)}`,
      error: wrongSide + jumps,
      pass: landedCount > 0 && wrongSide === 0 && jumps === 0 && relErr < 1e-9,
    });
  }
}

// =========================================================================
// 6.2c — Bilan de volume tick par tick et cas limites
// =========================================================================
function run62c(engine: EngineKind, results: CheckResult[]): void {
  const checkTickByTick = (
    name: string,
    px: Proxy,
    params: Partial<DropParams>,
    ticks: number,
    extraCheck?: (sim: AnySim, bal: ReturnType<typeof ledgerTotalOut>) => { ok: boolean; note: string },
    initFn?: (sim: AnySim) => number,
  ) => {
    const sim = makeSim(engine, px, params);
    const initVol = initFn ? initFn(sim) : 0;
    let maxRelErr = 0, maxAbsErr = 0, worstTick = -1;
    for (let k = 0; k < ticks; k++) {
      sim.step();
      const bal = ledgerTotalOut(sim);
      const lhs = initVol + bal.emitted;
      const absErr = Math.abs(lhs - bal.rhs);
      const relErr = lhs > 0 ? absErr / lhs : absErr;
      if (relErr > maxRelErr) { maxRelErr = relErr; worstTick = k + 1; }
      if (absErr > maxAbsErr) maxAbsErr = absErr;
    }
    const bal = ledgerTotalOut(sim);
    const extra = extraCheck ? extraCheck(sim, bal) : { ok: true, note: '' };
    disposeSim(sim);
    const isZero = initVol + bal.emitted === 0;
    const pass = (isZero ? maxAbsErr === 0 : maxRelErr < 1e-9) && extra.ok;
    results.push({
      section: '6.2c', name, engine,
      inputs: { ticks, initVol, emitted: bal.emitted, live: bal.live, deposited: bal.deposited, evaporated: bal.evaporated, exited: bal.exited, culled: bal.culled, impactRemainder: bal.impactRemainder },
      seed: params.seed ?? 1,
      unit: isZero ? 'm³' : 'relErr',
      expected: isZero ? 0 : '< 1e-9',
      observed: isZero ? maxAbsErr : +maxRelErr.toExponential(3),
      error: isZero ? maxAbsErr : `${maxRelErr.toExponential(2)} (tick ${worstTick})`,
      pass,
      note: extra.note || undefined,
    });
  };

  // 1. Stock nul
  checkTickByTick('stock nul (sans émission)', buildProxy(grid(0.2, 4)), { mode: 'sweat', siteDensity: 0, seed: 1 }, 60);

  // 2. Sueur 2 400 ticks sur sphère
  checkTickByTick('sueur sphère (2 400 ticks)', buildProxy(uvSphere(0.08, 48, 32)), { ...PRESETS.sweat, seed: 3, growthRate: 2e-9 }, 2400);

  // 3. Pluie (storm) sur sphère + sol
  checkTickByTick('pluie storm (600 ticks)', buildProxy(sphereOverFloor()), { ...PRESETS.storm, seed: 5 }, 600);

  // 4. Mode mixte (both) sur sphère + sol
  checkTickByTick('mode mixte both (600 ticks)', buildProxy(sphereOverFloor()), { ...PRESETS.sweat, mode: 'both', rainRate: 30, seed: 9, growthRate: 2e-9 }, 600);

  // 5. Impacts sans satellite (splashBeads = 0, landKeep = 0.65, evaporation = 0) -> vérifie attribution impactRemainder vs evaporated
  checkTickByTick(
    'impacts sans satellite (splashBeads=0, evap=0)',
    buildProxy(sphereOverFloor()),
    { ...PRESETS.sweat, seed: 7, growthRate: 3e-9, evaporation: 0, splashBeads: 0, landKeep: 0.65 },
    900,
    (sim, bal) => ({
      ok: sim.stats.landed > 0 && bal.evaporated === 0 && bal.impactRemainder > 0,
      note: `landed=${sim.stats.landed}, evap=${bal.evaporated.toExponential(2)}, impactRem=${bal.impactRemainder.toExponential(2)}, culled=${bal.culled.toExponential(2)}`,
    }),
  );

  // 6. Saturation de capacité (maxDrops = 32)
  checkTickByTick(
    'saturation capacité (maxDrops=32)',
    buildProxy(sphereOverFloor()),
    { ...PRESETS.storm, mode: 'both', siteDensity: 20000, maxDrops: 32, seed: 4 },
    360,
  );

  // 7. Détachement quasi-total sous plafond (detachFraction = 0.999999, 0.8, 1.0)
  // Cas identique TS + WASM (croissance sous plafond grille, gravité +Z, évaporation = 0)
  const ceiling = buildProxy(grid(0.2, 20));
  const maskC = new Float32Array(ceiling.nVerts);
  for (let v = 0; v < ceiling.nVerts; v++) {
    const d = Math.hypot(ceiling.pos[v * 3], ceiling.pos[v * 3 + 1]);
    if (d < 0.02) maskC[v] = 1;
  }
  const pxC = buildProxy({ positions: Float32Array.from(ceiling.pos), indices: ceiling.tri, mask: maskC });
  for (const frac of [0.999999, 0.8, 1.0]) {
    checkTickByTick(
      `détachement plafond (detachFraction=${frac})`,
      pxC,
      { mode: 'sweat', siteDensity: 4000, growthRate: 5e-8, siteDelayMin: 0, siteDelayMax: 0, evaporation: 0, filmThickness: 0, gravity: [0, 0, 9.81], detachFraction: frac, seed: 1 },
      200,
      (sim) => ({ ok: sim.stats.detached >= 1, note: `detached=${sim.stats.detached}` }),
    );
  }
  // Cas direct b70811f (spawn r = 3.5 mm) en plus sur TS
  if (engine === 'ts') {
    checkTickByTick(
      'détachement spawn direct (detachFraction=0.999999)',
      ceiling,
      { mode: 'sweat', siteDensity: 0, evaporation: 0, filmThickness: 0, gravity: [0, 0, 9.81], detachFraction: 0.999999, seed: 1 },
      16,
      (sim) => ({ ok: sim.stats.detached === 1, note: `detached=${sim.stats.detached}` }),
      (sim) => {
        const ds = sim as DropSim;
        const hit = ceiling.bvh.closestPoint(0, 0, 0, 1)!;
        const v = ds.volumeOf(3.5e-3);
        ds.spawn(hit.tri, hit.u, hit.v, v, 0);
        return v;
      },
    );
  }
}

async function main() {
  await initSimWasm();
  const results: CheckResult[] = [];
  for (const engine of ['ts', 'wasm'] as EngineKind[]) {
    run62a(engine, results);
    run62b(engine, results);
    run62c(engine, results);
  }
  // Vérifier la parité TS vs WASM sur tous les cas identiques
  const byKey = new Map<string, { ts?: CheckResult; wasm?: CheckResult }>();
  for (const r of results) {
    const k = `${r.section}:${r.name}`;
    let e = byKey.get(k);
    if (!e) byKey.set(k, (e = {}));
    e[r.engine] = r;
  }
  const parityDiffs: string[] = [];
  for (const [k, pair] of byKey) {
    if (!pair.ts || !pair.wasm) continue;
    if (String(pair.ts.observed) !== String(pair.wasm.observed)) {
      parityDiffs.push(`${k}: ts=${pair.ts.observed} vs wasm=${pair.wasm.observed}`);
    }
  }

  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  if (jsonOut) {
    console.log(JSON.stringify({ passed, failed, total: results.length, parityDiffs, results }, null, 2));
  } else {
    console.log(`\n=== Validation physique DropSweat (PLAN §14.4) ===`);
    for (const r of results) {
      const mark = r.pass ? 'PASS' : 'FAIL';
      console.log(`[${mark}] [${r.section}] [${r.engine.toUpperCase().padEnd(4)}] ${r.name}`);
      console.log(`       expected=${r.expected} ${r.unit} | observed=${r.observed} | err=${r.error}${r.note ? ` | ${r.note}` : ''}`);
    }
    console.log(`\nParité TS/WASM : ${parityDiffs.length === 0 ? 'EXACTE (0 écart)' : `${parityDiffs.length} écart(s): ${parityDiffs.join('; ')}`}`);
    console.log(`Résumé : ${passed}/${results.length} réussis, ${failed} échoué(s).`);
  }
  if (!noFail && (failed > 0 || parityDiffs.length > 0)) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });

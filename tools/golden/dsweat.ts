// Fichier de référence de l'évaluateur (PLAN §6.5) : tools/golden/sphere-sweat.dsweat + sphere-sweat.eval.json.
// Partagé par le générateur (tools/golden/update.ts) et le test (packages/bake/test/golden.test.ts) ; le portage C++ lit
// les deux fichiers et doit reproduire les instances.
//
// Protocole d'évaluation (à reproduire tel quel dans le portage) : un évaluateur neuf, intensité 1, échantillonneur
// ProxySampler du fichier, instants GOLDEN_INSTANTS dans l'ordre, chacun avec prevTau = instant précédent (aucun pour
// le premier) pour les impacts. L'ordre compte : la direction d'une goutte immobile reprend la précédente.
import { buildProxy, PRESETS, type DropParams } from '../../packages/core/src/index.ts';
import { uvSphere, grid, type RawMesh } from '../../packages/core/test/meshes.ts';
import { bakeLoop } from '../../packages/bake/src/index.ts';
import { decodeDsweat, TrackEvaluator, ProxySampler, createInstanceBuffers, type ImpactEvent } from '../../packages/format/src/index.ts';

export const GOLDEN_PARAMS: Partial<DropParams> = { ...PRESETS.sweat, seed: 7, loopDuration: 5, maxPeriods: 2, growthRate: 2e-9 };
export const GOLDEN_WET_RES = 64;

/** Sphère de 8 cm au-dessus d'un sol en y = −0,1 (arcs atterris, événements d'impact), avec UV. */
export function sphereOverFloor(): RawMesh {
  const s = uvSphere(0.08, 48, 32), g = grid(0.4, 20);
  const nS = s.positions.length / 3;
  const P = new Float32Array(s.positions.length + g.positions.length);
  P.set(s.positions);
  for (let i = 0; i < g.positions.length / 3; i++) { // plan XY → sol horizontal, normale vers le haut
    P[(nS + i) * 3] = g.positions[i * 3]; P[(nS + i) * 3 + 1] = -0.1; P[(nS + i) * 3 + 2] = -g.positions[i * 3 + 1];
  }
  const I = new Uint32Array(s.indices.length + g.indices.length);
  I.set(s.indices);
  for (let i = 0; i < g.indices.length; i++) I[s.indices.length + i] = g.indices[i] + nS;
  // atlas sans chevauchement : sphère à gauche (u ∈ [0, ½]), sol à droite
  const UV = new Float32Array(P.length / 3 * 2);
  for (let i = 0; i < nS; i++) { UV[i * 2] = s.uvs![i * 2] * 0.5; UV[i * 2 + 1] = s.uvs![i * 2 + 1]; }
  for (let i = 0; i < g.positions.length / 3; i++) { UV[(nS + i) * 2] = 0.5 + g.uvs![i * 2] * 0.5; UV[(nS + i) * 2 + 1] = g.uvs![i * 2 + 1]; }
  return { positions: P, indices: I, uvs: UV };
}

export function goldenBake() {
  return bakeLoop(buildProxy(sphereOverFloor()), GOLDEN_PARAMS, { wetRes: GOLDEN_WET_RES });
}

/**
 * Masque d'émission de référence (étape 4.1) : hémisphère haut de la sphère (rampe sur y ∈ [−8, +8] mm), sol exclu.
 * Bloc MASK relu par le test C++ DropSweat.Import.Mask.
 */
export function goldenMask(m: RawMesh): Float32Array {
  const n = m.positions.length / 3, out = new Float32Array(n);
  for (let v = 0; v < n; v++) {
    const y = m.positions[v * 3 + 1];
    out[v] = y < -0.09 ? 0 : Math.min(1, Math.max(0, 0.5 + y / 0.016));
  }
  return out;
}

export function goldenMaskedBake() {
  const m = sphereOverFloor();
  return bakeLoop(buildProxy({ ...m, mask: goldenMask(m) }), GOLDEN_PARAMS, { wetRes: GOLDEN_WET_RES });
}

/** 20 instants sur 1,1 tour (le dernier franchit la boucle), hors grille des ticks. */
export function goldenInstants(loopSeconds: number): number[] {
  return Array.from({ length: 20 }, (_, i) => 0.0371 + (i * 1.1 * loopSeconds) / 20);
}

/** Champs d'une instance, dans l'ordre des tableaux de `instances`. */
export const GOLDEN_FIELDS = [
  'kind', 'id', 'time', 'x', 'y', 'z', 'radius', 'nx', 'ny', 'nz', 'stretch', 'dx', 'dy', 'dz', 'pend', 'fade', 'falling', 'seed', 'asym',
] as const;
/** Sous-ensemble consigné : tous les arcs, les gouttes dont l'identifiant est multiple de GOLDEN_ID_STRIDE. */
export const GOLDEN_ID_STRIDE = 20;
export const goldenKeeps = (kind: number, id: number) => kind !== 0 || id % GOLDEN_ID_STRIDE === 0;
/** 7 chiffres significatifs : précision d'un f32, fichier lisible et compact. */
const r7 = (x: number) => (x === 0 ? 0 : Number(x.toPrecision(7)));

export interface GoldenEval {
  protocol: string;
  loopSeconds: number;
  fields: readonly string[];
  instants: { tau: number; prevTau: number | null; count: number; instances: number[][]; impacts: number[][] }[];
}
/** Champs d'un impact, dans l'ordre des tableaux de `impacts`. */
export const GOLDEN_IMPACT_FIELDS = ['id', 'x', 'y', 'z', 'nx', 'ny', 'nz', 'vx', 'vy', 'vz', 'radius', 'rank'] as const;

export function goldenEval(bytes: Uint8Array): GoldenEval {
  const f = decodeDsweat(bytes);
  const ev = new TrackEvaluator(f);
  const sampler = ProxySampler.fromFile(f);
  const out = createInstanceBuffers(20000);
  const loopSeconds = ev.loopTicks / ev.tickRate;
  const instants: GoldenEval['instants'] = [];
  let prev: number | null = null;
  for (const tau of goldenInstants(loopSeconds)) {
    const impacts: ImpactEvent[] = [];
    const n = prev === null ? ev.evaluate(tau, 1, sampler, out) : ev.evaluate(tau, 1, sampler, out, prev, impacts);
    const instances: number[][] = [];
    for (let i = 0; i < n; i++) {
      if (!goldenKeeps(out.kind[i], out.id[i])) continue;
      const P = out.posRadius, N = out.normalStretch, D = out.dirPend, M = out.misc, o = i * 4;
      instances.push([out.kind[i], out.id[i], r7(out.time[i]), P[o], P[o + 1], P[o + 2], P[o + 3], N[o], N[o + 1], N[o + 2], N[o + 3],
        D[o], D[o + 1], D[o + 2], D[o + 3], M[o], M[o + 1], M[o + 2], M[o + 3]].map((x, k) => (k < 2 ? x : r7(x))));
    }
    instants.push({ tau, prevTau: prev, count: n, instances, impacts: impacts.map((e) => GOLDEN_IMPACT_FIELDS.map((k) => (k === 'id' ? e.id : r7(e[k])))) });
    prev = tau;
  }
  return {
    protocol: "TrackEvaluator neuf, intensité 1, ProxySampler du fichier, instants dans l'ordre, prevTau = instant précédent ; " +
      `count = toutes les instances, instances = arcs et gouttes d'identifiant multiple de ${GOLDEN_ID_STRIDE}`,
    loopSeconds, fields: GOLDEN_FIELDS, instants,
  };
}

/** Sérialisation stable : une instance par ligne. */
export function goldenEvalJson(e: GoldenEval): string {
  const rows = (a: number[][]) => (a.length ? '[\n' + a.map((r) => '        ' + JSON.stringify(r)).join(',\n') + '\n      ]' : '[]');
  const inst = e.instants.map((x) =>
    `    {\n      "tau": ${x.tau}, "prevTau": ${x.prevTau}, "count": ${x.count},\n` +
    `      "instances": ${rows(x.instances)},\n      "impacts": ${rows(x.impacts)}\n    }`);
  return `{\n  "protocol": ${JSON.stringify(e.protocol)},\n  "loopSeconds": ${e.loopSeconds},\n  "fields": ${JSON.stringify(e.fields)},\n` +
    `  "impactFields": ${JSON.stringify(GOLDEN_IMPACT_FIELDS)},\n  "instants": [\n${inst.join(',\n')}\n  ]\n}\n`;
}

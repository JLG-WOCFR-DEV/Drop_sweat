// Détachements d'une boucle (lot 6.4d) : chaque arc est rattaché à la piste présente au même tick à moins de 6 mm, puis classé.
//   jeté     : la goutte entière quitte le support en mouvement (bord franchi) ;
//   lâché    : la goutte entière tombe alors qu'elle pendait ;
//   reliquat : une partie tombe, le reste continue de pendre ;
//   seul     : aucune piste à cet endroit.
// « attente » : temps passé immobile (moins de 0,5 mm) à l'endroit du départ, juste avant.
// Usage : node --experimental-strip-types --no-warnings tools/plant/detach-stats.ts <a.dsweat> […]
//         … --essai '{"hangRadius":1.9}' […]   bake en mémoire de la plante avec le preset leafRain ainsi modifié
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildProxy, PRESETS, type DropParams } from '../../packages/core/src/index.ts';
import { decodeDsweat, parseMeta, type DsweatFile } from '../../packages/format/src/index.ts';
import { bakeLoop } from '../../packages/bake/src/index.ts';

const NEAR = 6e-3, STILL = 0.5e-3, RUNNING = 2;

export interface DetachStats {
  arcs: number; jetes: number; laches: number; reliquats: number; seuls: number;
  /** médianes : rayon de la partie qui tombe (mm), attente avant la chute (s) des gouttes lâchées et avec reliquat */
  rayon: number; attente: number; attenteMax: number;
}

const median = (a: number[]): number => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : NaN);

export function detachStats(f: DsweatFile): DetachStats {
  const { loopTicks: L, tickRate } = parseMeta(f);
  const { hangRadius, detachFraction, contactAngle } = (JSON.parse(f.metaJson) as { params: DropParams }).params;
  // rayon (µm) de la plus petite part qui peut tomber d'une goutte qui pend : sphère de même volume que la calotte
  const c = Math.cos(contactAngle * Math.PI / 180), sphere = Math.cbrt((2 - 3 * c + c ** 3) / (4 * (1 - c * c) ** 1.5));
  const partMin = hangRadius * 1000 * sphere * Math.cbrt(detachFraction) * 0.99;
  const P = f.positions, I = f.indices, T = f.tracks, K = f.keys, A = f.arcs;
  const point = (t: number, u: number, v: number): number[] => [0, 1, 2].map((c) => {
    const a = P[I[t * 3] * 3 + c], b = P[I[t * 3 + 1] * 3 + c], d = P[I[t * 3 + 2] * 3 + c];
    return a + (b - a) * u + (d - a) * v;
  });
  const keyPoint = (k: number): number[] => point(K.tri[k], K.u[k] / 65535, K.v[k] / 65535);
  const dist = (a: number[], b: number[]): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const s: DetachStats = { arcs: A.count, jetes: 0, laches: 0, reliquats: 0, seuls: 0, rayon: NaN, attente: NaN, attenteMax: NaN };
  const radii: number[] = [], waits: number[] = [];
  for (let a = 0; a < A.count; a++) {
    const at = point(A.tri[a], A.u[a], A.v[a]), t = A.t0[a];
    // une piste qui finit là passe avant une voisine posée ; une goutte qui pend ne perd une part qu'au-delà
    // de hangRadius, donc une piste qui continue ne compte pas pour un arc plus petit que cette part
    let best = 2 * NEAR, track = -1, key = -1, ends = false;
    for (let j = 0; j < T.count; j++) {
      // copies : la piste peut avoir commencé une ou plusieurs périodes plus tôt
      for (let tk = t; tk <= T.t1[j]; tk += L) {
        if (tk < T.t0[j]) continue;
        const rel = tk - T.t0[j];
        let k = T.keyStart[j];
        const end = k + T.keyCount[j] - 1;
        while (k < end && K.tick[k + 1] <= rel) k++;
        const d = Math.min(dist(keyPoint(k), at), k < end ? dist(keyPoint(k + 1), at) : Infinity);
        const last = T.t1[j] - tk <= 1, score = last ? d : d + NEAR;
        if (d >= NEAR || score >= best || (!last && A.radius[a] < partMin)) continue;
        best = score; track = j; key = k; ends = last;
      }
    }
    if (track < 0) { s.seuls++; continue; }
    const v0 = Math.hypot(A.v0[a * 3], A.v0[a * 3 + 1], A.v0[a * 3 + 2]);
    if (ends && (v0 > 0.02 || K.state[key] === RUNNING)) { s.jetes++; continue; }
    if (ends) s.laches++; else s.reliquats++;
    radii.push(A.radius[a] / 1000);
    const k0 = T.keyStart[track], here = keyPoint(key);
    let k = key;
    while (k > k0 && dist(keyPoint(k - 1), here) < STILL) k--;
    let rel = t - T.t0[track]; while (rel < K.tick[key]) rel += L;
    waits.push((rel - K.tick[k]) / tickRate);
  }
  s.rayon = median(radii); s.attente = median(waits); s.attenteMax = waits.length ? Math.max(...waits) : NaN;
  return s;
}

const line = (name: string, f: DsweatFile): void => {
  const s = detachStats(f);
  console.log(`${name} | arcs ${s.arcs} | jetés ${s.jetes} | lâchés ${s.laches} | reliquat ${s.reliquats} | seuls ${s.seuls}`
    + ` | rayon ${s.rayon.toFixed(2)} mm | attente ${s.attente.toFixed(2)} s (max ${s.attenteMax.toFixed(1)}) | pistes ${f.tracks.count}, clés ${f.keys.count}`);
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const plant = join(dirname(fileURLToPath(import.meta.url)), 'out/plant-leafrain.dsweat');
  let proxy: ReturnType<typeof buildProxy> | null = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== '--essai') { line(args[i], decodeDsweat(readFileSync(args[i]))); continue; }
    const change = JSON.parse(args[++i]) as Partial<DropParams>;
    if (!proxy) { const f = decodeDsweat(readFileSync(plant)); proxy = buildProxy({ positions: f.positions, indices: f.indices }); }
    line(JSON.stringify(change), bakeLoop(proxy, { ...PRESETS.leafRain, seed: 1, gravity: [0, -9.81, 0], ...change }, { wetRes: 0 }).file);
  }
}

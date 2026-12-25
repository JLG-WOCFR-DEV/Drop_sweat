// Lien entre les contrats Rattle et le code du projet. Un contrat prouvé sur une copie ne dit rien du vrai code : ici, le
// lecteur de fichiers, l'évaluateur et la grille d'humidité sont comparés à leur contrat, sur le fichier de référence
// et sur des fichiers abîmés. Le contrat et le code doivent accepter et refuser les mêmes entrées.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodeDsweat, validateDsweat, MAX_COPY_SLOTS, ProxySampler, TrackEvaluator, type DsweatFile } from '../packages/format/src/index.ts';
import { WetGrid } from '../packages/core/src/sim/wetgrid.ts';
import * as contracts from './contracts.rt';

// valeurs dynamiques : le contrôle se fait à l'exécution, précondition violée = exception
type Fn = (...a: number[]) => number;
const duration = contracts.track_duration as unknown as Fn, slice = contracts.key_slice_count as unknown as Fn;
const cell = contracts.wetgrid_cell_index as unknown as Fn, slot = contracts.copy_slot as unknown as Fn;
const readable = contracts.readable_version as unknown as Fn;
const accepts = (f: () => unknown) => { try { f(); return true; } catch { return false; } };

const bytes = new Uint8Array(readFileSync(new URL('../tools/golden/sphere-sweat.dsweat', import.meta.url)));
const fresh = (): DsweatFile => decodeDsweat(bytes);
const file = fresh(), T = file.tracks;
let compared = 0;

// 1 et 3. Toutes les pistes du fichier de référence respectent les deux contrats
for (let i = 0; i < T.count; i++) {
  assert.equal(duration(T.t0[i], T.t1[i]), T.t1[i] - T.t0[i]);
  assert.equal(slice(T.keyStart[i], T.keyStart[i] + T.keyCount[i], file.keys.count), T.keyCount[i]);
  compared += 2;
}
// Bornes déplacées une à une autour de la limite : le lecteur refuse exactement ce que le contrat refuse
for (const i of [0, T.count >> 1, T.count - 1]) {
  for (const d of [-1, 0]) {
    const f = fresh(); f.tracks.t1[i] = Math.max(0, f.tracks.t0[i] + d);
    assert.equal(accepts(() => validateDsweat(f)), false);
    assert.equal(accepts(() => duration(f.tracks.t0[i], f.tracks.t1[i])), false);
  }
  const room = file.keys.count - T.keyStart[i];
  for (const count of [0, room + 1, room + 1000]) {
    const f = fresh(); f.tracks.keyCount[i] = count;
    assert.equal(accepts(() => validateDsweat(f)), false, `piste ${i}, ${count} clés acceptées`);
    assert.equal(accepts(() => slice(T.keyStart[i], T.keyStart[i] + f.tracks.keyCount[i], file.keys.count)), false);
  }
  compared += 5;
}

// 4. Emplacements écrits par l'évaluateur sur trois tours de boucle : ceux du contrat, sous la borne commune
const ev = new TrackEvaluator(file), max = 4096;
const out = {
  capacity: max, posRadius: new Float32Array(max * 4), normalStretch: new Float32Array(max * 4), dirPend: new Float32Array(max * 4), misc: new Float32Array(max * 4),
  id: new Uint32Array(max), kind: new Uint8Array(max), time: new Float64Array(max), source: new Int32Array(max),
};
const sampler = ProxySampler.fromFile(file), count = T.count + file.arcs.count, L = ev.loopTicks / ev.tickRate;
assert.ok(ev.sourceCount <= MAX_COPY_SLOTS);
for (let step = 0; step < 600; step++) {
  const n = ev.evaluate((step * L) / 200, 1, sampler, out);
  for (let k = 0; k < n; k++) {
    const track = Math.floor(out.source[k] / ev.copies);
    assert.equal(slot(track, out.source[k] % ev.copies, count, ev.copies), out.source[k]);
    assert.equal(out.id[k], track < T.count ? T.id[track] : file.arcs.id[track - T.count]);
    compared++;
  }
}

// 2. Case réellement mouillée par la grille : celle du contrat, y compris après agrandissement de la table
const grid = new WetGrid(1e-3, 1 / 120, 8, false, 16);
const inside = grid as unknown as { cap: number; tk: Int32Array; find(x: number, y: number, z: number): number };
let seed = 7;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 2 ** 32 - 0.5; };
for (let i = 0; i < 2000; i++) {
  const p = [rnd() * 0.2, rnd() * 0.2, rnd() * 0.2];
  grid.deposit(p[0], p[1], p[2], 1e-3, i);
  const c = p.map((v) => Math.floor(v / 1e-3));
  const brick = inside.find(c[0] >> 2, c[1] >> 2, c[2] >> 2);
  assert.ok(brick >= 0);
  const index = cell(brick, ((c[0] & 3) << 4) | ((c[1] & 3) << 2) | (c[2] & 3), inside.cap);
  assert.ok(index < inside.tk.length);
  assert.equal(inside.tk[index], i);
  compared++;
}
assert.ok(inside.cap > 16, 'la table n\'a pas grandi');

// 5. En-tête : le lecteur accepte exactement les versions du contrat
for (const version of [0, 1, 2, 255, 0xffffffff]) {
  const b = Uint8Array.from(bytes); new DataView(b.buffer).setUint32(4, version, true);
  assert.equal(accepts(() => decodeDsweat(b)), accepts(() => readable(version)), `version ${version}`);
  compared++;
}

console.log(`Contrats liés au code : ${compared} comparaisons (lecteur, évaluateur, grille d'humidité)`);

import assert from 'node:assert/strict';
import { key_slice_count, track_duration, wetgrid_cell_index } from './contracts.rt';

// Appels littéraux vérifiés à la compilation par TypeScript 7.1 + contentMapper Rattle :
assert.equal(track_duration(10, 120), 110);
assert.equal(track_duration(0, 65535), 65535);
assert.equal(wetgrid_cell_index(0, 0, 1024), 0);
assert.equal(wetgrid_cell_index(1023, 63, 1024), 65535);
assert.equal(key_slice_count(4, 6, 10), 2);

// Preuve que le compilateur TS 7.1 rejette statiquement les appels invalides :
export function _compileTimeRejections(): void {
  // @ts-expect-error précondition violée : t0 < t1
  track_duration(10, 10);
  // @ts-expect-error précondition violée : slot < cap
  wetgrid_cell_index(1024, 0, 1024);
  // @ts-expect-error précondition violée : local < 64
  wetgrid_cell_index(0, 64, 1024);
  // @ts-expect-error précondition violée : key_start < key_end
  key_slice_count(6, 4, 10);
}

// Vérification à l'exécution que les violations dynamiques de préconditions sont rejetées :
const badDuration = (a: number, b: number) => (track_duration as (x: number, y: number) => number)(a, b);
const badCell = (s: number, l: number, c: number) => (wetgrid_cell_index as (x: number, y: number, z: number) => number)(s, l, c);
const badSlice = (s: number, e: number, t: number) => (key_slice_count as (x: number, y: number, z: number) => number)(s, e, t);

assert.throws(() => badDuration(10, 10));
assert.throws(() => badDuration(20, 10));
assert.throws(() => badCell(1024, 0, 1024));
assert.throws(() => badCell(0, 64, 1024));
assert.throws(() => badSlice(6, 6, 10));
assert.throws(() => badSlice(4, 12, 10));

console.log('Rattle contracts OK (compile-time + runtime): track_duration, wetgrid_cell_index, key_slice_count');

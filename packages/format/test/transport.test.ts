import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DsweatError, packDsweat, unpackDsweat } from '../src/index.ts';

const golden = new Uint8Array(readFileSync(new URL('../../../tools/golden/sphere-sweat.dsweat', import.meta.url)));
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex').slice(0, 16);

/** fichier de blocs aux octets quelconques ; KEYS garde des ticks valides (0, puis croissants dans la piste) */
function randomFile(seed: number): Uint8Array {
  let s = seed;
  const byte = () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) >>> 24;
  const blocks = ['PXPS', 'PXIX', 'TRKS', 'KEYS', 'ARCS', 'WETM', 'ABCD'].map((code) => {
    const n = code === 'KEYS' ? 16 * (byte() + 1) : 4 * byte() + (byte() & 3), data = Uint8Array.from({ length: n }, byte);
    if (code === 'KEYS') for (let i = 0, t = 0; i < n; i += 16) { t = i === 0 || byte() < 60 ? 0 : t + 1 + byte(); data[i] = t; data[i + 1] = t >> 8; }
    return { code, data };
  });
  const out: number[] = [...Buffer.from('DSWT'), 1, 0, 0, 0, blocks.length, 0, 0, 0];
  for (const { code, data } of blocks) {
    out.push(...Buffer.from(code), data.length & 255, data.length >> 8, 0, 0, ...data);
    while (out.length & 3) out.push(0);
  }
  return Uint8Array.from(out);
}

describe('transport Web (lot 7.4b)', () => {
  it('rend exactement les octets, même pour des valeurs extrêmes', () => {
    for (const file of [golden, ...Array.from({ length: 50 }, (_, i) => randomFile(i + 1))]) {
      const packed = packDsweat(file);
      expect(packed.length).toBe(file.length);
      expect(Buffer.compare(unpackDsweat(packed), file)).toBe(0);
    }
    expect(unpackDsweat(golden)).toBe(golden);
  });

  it('rangement figé : les fichiers déjà publiés restent lisibles', () => {
    expect(sha(packDsweat(golden))).toBe('1ac5a9f4071b0274');
  });

  it('un fichier coupé est refusé, sans lecture hors bornes', () => {
    const packed = packDsweat(golden);
    for (const n of [5, 11, 15, 1000, packed.length >> 1, packed.length - 5]) expect(() => unpackDsweat(packed.slice(0, n))).toThrow(DsweatError);
  });
});

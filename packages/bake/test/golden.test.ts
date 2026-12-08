import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { goldenBake, goldenEval, goldenEvalJson } from '../../../tools/golden/dsweat.ts';

// Fichier de référence de l'évaluateur (PLAN §6.5), partagé avec le portage C++. Un écart signale un changement du
// bake ou de l'évaluateur ; s'il est voulu : `pnpm golden`, puis une entrée dans docs/JOURNAL.md.
const dir = new URL('../../../tools/golden/', import.meta.url);
const refBytes = new Uint8Array(readFileSync(new URL('sphere-sweat.dsweat', dir)));
const refEval = readFileSync(new URL('sphere-sweat.eval.json', dir), 'utf8').replace(/\r\n/g, '\n');

describe('fichier de référence sphere-sweat', () => {
  it('le bake redonne le fichier octet pour octet', () => {
    const { bytes } = goldenBake();
    expect(bytes.length).toBe(refBytes.length);
    expect(Buffer.from(bytes).equals(Buffer.from(refBytes))).toBe(true);
  }, 60000);
  it('l\'évaluateur redonne les instances et les impacts consignés', () => {
    const e = goldenEval(refBytes);
    expect(e.instants.every((x) => x.count > 0)).toBe(true);
    expect(e.instants.some((x) => x.impacts.length > 0)).toBe(true);
    expect(goldenEvalJson(e)).toBe(refEval);
  });
});

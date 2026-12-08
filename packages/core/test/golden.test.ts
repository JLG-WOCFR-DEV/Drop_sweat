import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { GOLDEN_CASES, GOLDEN_TICKS } from '../../../tools/golden/cases.ts';

// Hachages de référence (PLAN §4.9) : un écart signale un changement de comportement du solveur.
// S'il est voulu : `pnpm golden`, puis une entrée dans docs/JOURNAL.md.
const ref = JSON.parse(readFileSync(new URL('../../../tools/golden/hashes.json', import.meta.url), 'utf8'));

describe('hachages de référence', () => {
  it('même nombre de ticks que le fichier', () => expect(ref.ticks).toBe(GOLDEN_TICKS));
  for (const c of GOLDEN_CASES) {
    it(c.name, () => {
      expect(c.run().toString(16).padStart(8, '0')).toBe(ref.hashes[c.name]);
    }, 60000);
  }
});

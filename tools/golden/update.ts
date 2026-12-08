// Régénère tools/golden/hashes.json. À lancer seulement quand un changement de comportement du solveur
// est voulu, et le consigner dans docs/JOURNAL.md. Usage : pnpm golden
import { writeFileSync } from 'node:fs';
import { GOLDEN_CASES, GOLDEN_TICKS } from './cases.ts';

const out: Record<string, string> = {};
for (const c of GOLDEN_CASES) {
  const t = performance.now();
  out[c.name] = c.run().toString(16).padStart(8, '0');
  console.log(`${c.name} ${out[c.name]} (${((performance.now() - t) / 1000).toFixed(1)} s)`);
}
writeFileSync(new URL('./hashes.json', import.meta.url), JSON.stringify({ ticks: GOLDEN_TICKS, hashes: out }, null, 2) + '\n');

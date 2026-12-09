// Régénère tools/golden/hashes.json, le fichier de référence de l'évaluateur (sphere-sweat.dsweat, .eval.json) et sa
// variante masquée (sphere-sweat-mask.dsweat). À lancer seulement quand un changement de comportement du solveur
// est voulu, et le consigner dans docs/JOURNAL.md. Usage : pnpm golden
import { writeFileSync } from 'node:fs';
import { GOLDEN_CASES, GOLDEN_TICKS } from './cases.ts';
import { goldenBake, goldenMaskedBake, goldenEval, goldenEvalJson } from './dsweat.ts';

const out: Record<string, string> = {};
for (const c of GOLDEN_CASES) {
  const t = performance.now();
  out[c.name] = c.run().toString(16).padStart(8, '0');
  console.log(`${c.name} ${out[c.name]} (${((performance.now() - t) / 1000).toFixed(1)} s)`);
}
writeFileSync(new URL('./hashes.json', import.meta.url), JSON.stringify({ ticks: GOLDEN_TICKS, hashes: out }, null, 2) + '\n');

const t = performance.now();
const { bytes, report } = goldenBake();
writeFileSync(new URL('./sphere-sweat.dsweat', import.meta.url), bytes);
writeFileSync(new URL('./sphere-sweat.eval.json', import.meta.url), goldenEvalJson(goldenEval(bytes)));
console.log(`sphere-sweat.dsweat ${bytes.length} octets, ${report.tracks} pistes, ${report.keys} clés, ${report.arcs} arcs (${((performance.now() - t) / 1000).toFixed(1)} s)`);

const masked = goldenMaskedBake();
writeFileSync(new URL('./sphere-sweat-mask.dsweat', import.meta.url), masked.bytes);
console.log(`sphere-sweat-mask.dsweat ${masked.bytes.length} octets, masque ${masked.file.mask!.width}²`);

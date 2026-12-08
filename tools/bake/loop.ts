// Bake de boucle en ligne de commande (PLAN §6.1) : pnpm bake <preset> [sphere|wall] [sortie.dsweat] [json de paramètres]
import { writeFileSync } from 'node:fs';
import { buildProxy, PRESETS, type DropParams } from '../../packages/core/src/index.ts';
import { uvSphere, grid } from '../../packages/core/test/meshes.ts';
import { bakeLoop } from '../../packages/bake/src/index.ts';

const preset = process.argv[2] ?? 'sweat';
const meshName = process.argv[3] ?? 'sphere';
const out = process.argv[4];
const px = buildProxy(meshName === 'wall' ? grid(0.2, 40) : uvSphere(0.08, 48, 32));
const extra: Partial<DropParams> = process.argv[5] ? JSON.parse(process.argv[5]) : meshName === 'wall' ? { gravity: [0, -9.81, 0], rainDir: [0.2, -1, -0.5] } : {};
const { bytes, report } = bakeLoop(px, { ...PRESETS[preset], seed: 7, ...extra }, { wetRes: 512, metersPerUV: 0.5, onProgress: (m) => console.log(m) });
console.log(JSON.stringify({ ...report, hashes: report.hashes.map((h) => h.toString(16)) }));
if (out) writeFileSync(out, bytes);

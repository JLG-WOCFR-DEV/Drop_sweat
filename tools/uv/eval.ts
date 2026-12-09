// Évaluation des dépliages pour la carte de traînées (étape 4.3) : UV d'origine, atlas par boîte (core/boxAtlas),
// unwrapUVs de three (modes lightmap et normal). Usage : pnpm uv:eval [fichiers.glb…]
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildProxy, boxAtlas } from '../../packages/core/src/index.ts';
import { auditUVs, type UVAudit } from '../../packages/bake/src/uvAudit.ts';
import { surfaceArea } from '../../packages/bake/src/uvChoice.ts';
import { readGlb } from './glb.ts';
// @ts-ignore : modules JS de three (même instance que unwrapUVs.js)
import { BufferGeometry, BufferAttribute, Mesh } from '../../packages/three/node_modules/three/build/three.module.js';
// @ts-ignore
import { unwrapUVs } from '../../packages/three/node_modules/three/examples/jsm/utils/unwrapUVs.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const files = process.argv.slice(2).length ? process.argv.slice(2) : [
  'tools/character/out/character.glb', 'test-meshes/LeePerrySmith.glb', 'test-meshes/houdon_washington.glb', 'test-meshes/vitruvian_head.glb',
].map((f) => join(root, f)).filter(existsSync);

const pct = (x: number) => (x * 100).toFixed(2).padStart(6) + ' %';
function row(name: string, a: UVAudit | null, ms: number, extra = '') {
  if (!a) { console.log(`  ${name.padEnd(18)} échec ${extra}`); return; }
  console.log(`  ${name.padEnd(18)} chev ${pct(a.overlap)}  hors ${pct(a.outOfRange)}  dég ${pct(a.degenerate)}  couv ${pct(a.coverage)}  ` +
    `densité p95/p5 ${a.densitySpread.toFixed(2).padStart(6)}  coutures ${pct(a.seams)}  ${ms.toFixed(0).padStart(6)} ms  ${a.ok ? 'OK' : 'refus'} ${extra}`);
}

for (const f of files) {
  let meshes;
  try { ({ meshes } = readGlb(f)); } catch (e) { console.log(String((e as Error).message)); continue; }
  // support : la plus grande aire (règle du Studio et du bake en ligne de commande, étape 4.4)
  const m = meshes.reduce((a, b) => (surfaceArea(b.positions, b.indices) > surfaceArea(a.positions, a.indices) ? b : a));
  console.log(`${basename(f)} : « ${m.name} », ${m.positions.length / 3} sommets, ${m.indices.length / 3} triangles, uv0 ${m.uvs ? 'oui' : 'non'}, uv1 ${m.uv1 ? 'oui' : 'non'}`);
  if (m.uvs) { const t = performance.now(); const px = buildProxy({ positions: m.positions, indices: m.indices, uvs: m.uvs }); row('uv0 d\'origine', auditUVs(px), performance.now() - t, `(${px.nTris} tris proxy)`); }
  if (m.uvs) {
    // variantes dégradées, typiques des modèles de jeu : symétrie repliée (moitié droite sur la gauche), motif répété ×3
    const fold = m.uvs.map((x, i) => (i % 2 === 0 ? 0.5 - Math.abs(x - 0.5) : x));
    row('uv0 repliées', auditUVs(buildProxy({ positions: m.positions, indices: m.indices, uvs: fold })), 0);
    row('uv0 répétées ×3', auditUVs(buildProxy({ positions: m.positions, indices: m.indices, uvs: m.uvs.map((x) => x * 3) })), 0);
  }
  if (m.uv1) { const px = buildProxy({ positions: m.positions, indices: m.indices, uvs: m.uv1 }); row('uv1 d\'origine', auditUVs(px), 0); }
  {
    const t = performance.now();
    const flat = new Float32Array(m.indices.length * 3);
    for (let i = 0; i < m.indices.length; i++) for (let k = 0; k < 3; k++) flat[i * 3 + k] = m.positions[m.indices[i] * 3 + k];
    const at = boxAtlas(flat, 1024);
    const ms = performance.now() - t;
    row('boxAtlas', auditUVs(buildProxy({ positions: flat, uvs: at.uvs })), ms, `(${at.charts} cartes)`);
  }
  for (const mode of ['lightmap', 'normal'] as const) {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(m.positions.slice(), 3));
    g.setIndex(new BufferAttribute(m.indices.slice(), 1));
    if (m.uvs) g.setAttribute('uv', new BufferAttribute(m.uvs.slice(), 2));
    const mesh = new Mesh(g);
    const t = performance.now();
    const warn = console.warn, err = console.error; const msgs: string[] = [];
    console.warn = console.error = (...a: unknown[]) => msgs.push(String(a[0]));
    let r: any = null;
    try { r = unwrapUVs(mesh, { attribute: 'uv1', mode, resolution: 1024, padding: 4 }); } finally { console.warn = warn; console.error = err; }
    const ms = performance.now() - t;
    if (!r) { row(`unwrap ${mode}`, null, ms, msgs.join(' | ')); continue; }
    const ng = mesh.geometry;
    const pos = ng.getAttribute('position').array as Float32Array, uv1 = ng.getAttribute('uv1').array as Float32Array;
    const idx = ng.index ? (ng.index.array as Uint32Array) : undefined;
    const px = buildProxy({ positions: pos, indices: idx, uvs: uv1 });
    const w = r.warnings ?? {};
    row(`unwrap ${mode}`, auditUVs(px), ms, `(${r.charts.length} cartes, ${pos.length / 3} sommets, exclus ${w.excludedFaces ?? 0}, minuscules ${w.tinyFaces ?? 0}, cartes 1 tri ${w.singleTriangleCharts ?? 0})`);
  }
}

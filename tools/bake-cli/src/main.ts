// Bake en ligne de commande (étape 4.4) : glTF / GLB → .dsweat, sans navigateur ni three. Mêmes règles que la scène
// glb du Studio (choix du support, canal d'UV, gravité, clip joué pendant le bake), même solveur, même fichier au
// bit près pour les mêmes entrées. Si les UV ne conviennent pas, un atlas dédié est généré et le glb réécrit avec
// lui (à importer dans le moteur à la place de l'original).
// Usage : pnpm bake-cli <entrée.glb> [options]   (pnpm bake-cli --help)
import { parseArgs } from 'node:util';
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { resolve, basename, dirname, extname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { buildProxy, PRESETS, PRESET_NAMES, DEFAULT_PARAMS, type DropParams } from '@drop-sweat/core';
import { bakeLoop, SkinPose, chooseUVChannel, type UVAudit } from '@drop-sweat/bake';
import { packDsweat } from '@drop-sweat/format';
import { initSimWasm, WasmDropSim } from '@drop-sweat/sim-wasm';
import {
  createIO, listCandidates, pickSupport, readSupport, readMask, nodeFrame, objectGravity, sampleSkinPose, clipDuration, applyAtlas,
} from './gltf.ts';

const HELP = `dsweat-bake <entrée.glb|.gltf> [options]
  -o, --out <f.dsweat>   sortie (défaut : <nom>-<preset>.dsweat dans le dossier courant) ; .dsweatz : version Web, 4 à 19 fois plus légère
  --preset <nom>         ${PRESET_NAMES.join(' | ')} (défaut : sweat)
  --seed <n>             graine (défaut : 1)
  --params <f.json>      paramètres du solveur (objet JSON), par-dessus le preset
  --set clé=valeur       paramètre du solveur (répétable ; valeur JSON : 3000, [0,-9.81,0]…), après --params
  --gravity x,y,z        gravité dans le repère du maillage (défaut : −y monde ramené par la rotation du nœud)
  --res <n>              carte d'humidité n² (défaut : 1024 ; 0 = sans carte)
  --mesh <nom>           support (défaut : maillage skinné d'abord, puis la plus grande aire)
  --clip <nom>           clip joué pendant le bake (défaut : le premier)
  --static               pose de repos même si le support est animé
  --uv auto|0|1          canal de la carte de traînées (défaut : auto, atlas généré si aucun canal ne convient)
  --mask <ATTR[.c]>      masque d'émission par sommet (ex. COLOR_0.r, _MASK)
  --glb-out <f.glb>      glb réécrit avec l'atlas (défaut : <nom>-uv.glb à côté de la sortie)
  --engine wasm|ts       solveur : portage Rust compilé en WebAssembly (défaut) ou TypeScript ; même fichier au bit près
  --report <f.json>      rapport complet en JSON
  --info                 décrit le fichier (maillages, clips, UV) sans baker
  -q, --quiet            sans la progression du bake`;

const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string', short: 'o' }, preset: { type: 'string', default: 'sweat' }, seed: { type: 'string', default: '1' },
    params: { type: 'string' }, set: { type: 'string', multiple: true, default: [] }, gravity: { type: 'string' },
    res: { type: 'string', default: '1024' }, mesh: { type: 'string' }, clip: { type: 'string' }, static: { type: 'boolean', default: false },
    uv: { type: 'string', default: 'auto' }, engine: { type: 'string', default: 'wasm' }, mask: { type: 'string' }, 'glb-out': { type: 'string' }, report: { type: 'string' },
    info: { type: 'boolean', default: false }, quiet: { type: 'boolean', short: 'q', default: false }, help: { type: 'boolean', short: 'h', default: false },
  },
});
if (o.help || positionals.length !== 1) { console.log(HELP); process.exit(o.help ? 0 : 2); }
const fail = (msg: string): never => { console.error(`erreur : ${msg}`); process.exit(1); };

// chemins relatifs au dossier d'appel (pnpm lance les scripts depuis la racine du dépôt)
const cwd = process.env.INIT_CWD ?? process.cwd();
const input = resolve(cwd, positionals[0]);
const stem = basename(input, extname(input));
const T: Record<string, number> = {};
let tPhase = performance.now();
const lap = (k: string) => { const now = performance.now(); T[k] = Math.round(now - tPhase); tPhase = now; };

// -------------------------------------------------------------------------------------------------- paramètres
if (!(o.preset! in PRESETS)) fail(`preset « ${o.preset} » inconnu (${PRESET_NAMES.join(', ')})`);
const overrides: Record<string, unknown> = {};
if (o.params) Object.assign(overrides, JSON.parse(readFileSync(resolve(cwd, o.params), 'utf8')));
for (const kv of o.set!) {
  const i = kv.indexOf('=');
  if (i < 1) fail(`--set ${kv} : attendu clé=valeur`);
  const v = kv.slice(i + 1);
  try { overrides[kv.slice(0, i)] = JSON.parse(v); } catch { overrides[kv.slice(0, i)] = v; }
}
for (const k of Object.keys(overrides)) if (!(k in DEFAULT_PARAMS)) fail(`paramètre « ${k} » inconnu`);
const seed = Number(o.seed);
// même composition que le Studio : défauts, preset, paramètres imposés, graine
const params: DropParams = { ...DEFAULT_PARAMS, ...PRESETS[o.preset!], ...(overrides as Partial<DropParams>), seed };
const wetRes = Number(o.res);
const forceUV = o.uv === 'auto' ? null : o.uv === '0' ? 0 : o.uv === '1' ? 1 : fail(`--uv ${o.uv} : auto, 0 ou 1`);
if (o.engine !== 'wasm' && o.engine !== 'ts') fail(`--engine ${o.engine} : wasm ou ts`);

// -------------------------------------------------------------------------------------------------- lecture
const io = await createIO();
let doc;
try { doc = await io.read(input); } catch (e) { fail(`${input} : ${(e as Error).message}`); }
const cands = listCandidates(doc!);
let support;
try { support = pickSupport(cands, o.mesh); } catch (e) { fail((e as Error).message); }
const data = readSupport(support!);
const frame = nodeFrame(support!.node);
const anims = doc!.getRoot().listAnimations();
lap('lecture');

const notes: string[] = [];
const bbox = (() => {
  const P = data.positions, mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i++) { mn[i % 3] = Math.min(mn[i % 3], P[i]); mx[i % 3] = Math.max(mx[i % 3], P[i]); }
  return mx.map((v, i) => v - mn[i]);
})();
const diag = Math.hypot(...bbox);
if (frame.scale.some((s) => Math.abs(s - 1) > 0.01)) notes.push(`échelle du nœud ${frame.scale.map((s) => s.toFixed(3)).join(' × ')} : le maillage doit être en mètres`);
if (diag > 5 || diag < 0.02) notes.push(`boîte englobante ${bbox.map((v) => v.toFixed(3)).join(' × ')} m : le solveur travaille en mètres, vérifier l'unité`);

const fmtAudit = (a: UVAudit) => a.missing ? 'absentes' : `${a.ok ? 'utilisables' : `refusées (${a.reasons.join(', ')})`} ; chevauchement ${(a.overlap * 100).toFixed(2)} %, hors [0, 1] ${(a.outOfRange * 100).toFixed(2)} %, couverture ${(a.coverage * 100).toFixed(1)} %, coutures ${(a.seams * 100).toFixed(1)} %`;

if (o.info) {
  const { auditUVs } = await import('@drop-sweat/bake');
  console.log(`${input}`);
  console.log(`maillages (${cands.length}) :`);
  for (const c of cands) console.log(`  ${c === support ? '→' : ' '} ${c.label} : ${c.vertices} sommets, ${c.triangles} triangles, ${(c.area * 1e4).toFixed(1)} cm²${c.skinned ? ', skinné' : ''}`);
  console.log(`support : boîte ${bbox.map((v) => v.toFixed(3)).join(' × ')} m, échelle du nœud ${frame.scale.map((s) => s.toFixed(3)).join(' × ')}`);
  for (const [name, uv] of [['UV0', data.uv0], ['UV1', data.uv1]] as const) {
    if (uv) console.log(`  ${name} : ${fmtAudit(auditUVs(buildProxy({ positions: data.positions, indices: data.indices, uvs: uv })))}`);
    else console.log(`  ${name} : absentes`);
  }
  console.log(`clips (${anims.length}) : ${anims.map((a) => `${a.getName() || '(sans nom)'} ${clipDuration(a).toFixed(2)} s`).join(' ; ') || 'aucun'}`);
  for (const n of notes) console.log(`remarque : ${n}`);
  process.exit(0);
}

// --------------------------------------------------------------------------------------------- canal d'UV
const ch = chooseUVChannel({ positions: data.positions, indices: data.indices, uv0: data.uv0, uv1: data.uv1 }, forceUV);
if (ch.note) notes.push(ch.note);
const at = ch.atlas;
const pick = <A extends Float32Array | Uint16Array>(a: A | null, n: number): A | null => {
  if (!a || !at) return a;
  const out = new (a.constructor as new (k: number) => A)(at.remap.length * n);
  for (let v = 0; v < at.remap.length; v++) for (let k = 0; k < n; k++) out[v * n + k] = a[at.remap[v] * n + k];
  return out;
};
const positions = pick(data.positions, 3)!;
const indices = at ? at.indices : data.indices;
const uvs = at ? at.uvs : (ch.channel ? data.uv1 : data.uv0);
let mask: Float32Array | null = null;
if (o.mask) { try { mask = pick(readMask(support!, o.mask), 1); } catch (e) { fail((e as Error).message); } }
lap('uv');

// ---------------------------------------------------------------------------------------------------- pose
let poseData = null;
if (support!.skinned && anims.length && !o.static) {
  const anim = o.clip ? anims.find((a) => a.getName() === o.clip) : anims[0];
  if (!anim) fail(`clip « ${o.clip} » introuvable (${anims.map((a) => a.getName()).join(', ')})`);
  poseData = sampleSkinPose(support!, { ...data, joints: pick(data.joints, 4), weights: pick(data.weights, 4) }, anim!);
  if (poseData) notes.push(`clip « ${poseData.name} » ${poseData.duration.toFixed(2)} s joué pendant le bake`);
} else if (anims.length && !support!.skinned) notes.push('animations ignorées : le support n\'est pas skinné');
else if (anims.length && o.static) notes.push('pose de repos (--static)');
lap('pose');

// ---------------------------------------------------------------------------------------------------- bake
const gravity = o.gravity ? (o.gravity.split(',').map(Number) as [number, number, number]) : objectGravity(support!.node);
if (gravity.length !== 3 || gravity.some((g) => !Number.isFinite(g))) fail(`--gravity ${o.gravity} : attendu x,y,z`);
const px = buildProxy({ positions, indices, uvs: uvs ?? undefined, mask: mask ?? undefined });
lap('proxy');
console.log(`${basename(input)} : ${support!.label}, ${positions.length / 3} sommets, ${px.nTris} triangles du proxy (${px.shells} coque${px.shells > 1 ? 's' : ''}, ${px.boundaryEdges} arêtes de bord)`);
for (const n of notes) console.log(`  ${n}`);
if (o.engine === 'wasm') await initSimWasm();
console.log(`  solveur ${o.engine === 'wasm' ? 'Rust (WebAssembly)' : 'TypeScript'}, preset ${o.preset}, graine ${seed}, boucle ${params.loopDuration} s, carte ${wetRes ? `${wetRes}²` : 'aucune'}, UV${ch.channel}, gravité (${gravity.map((g) => +g.toFixed(4)).join(', ')})`);
const t0 = performance.now();
const { bytes, report } = bakeLoop(px, { ...params, gravity }, {
  wetRes, metersPerUV: ch.metersPerUV, uvChannel: ch.channel,
  ...(poseData ? { pose: new SkinPose(poseData, px) } : {}),
  ...(o.engine === 'wasm' ? { createSim: (p, q) => new WasmDropSim(p, q) } : {}),
  onProgress: o.quiet ? undefined : (m) => console.log(`  [${((performance.now() - t0) / 1000).toFixed(1)} s] ${m}`),
});
lap('bake');

// ---------------------------------------------------------------------------------------------------- sorties
const out = o.out ? resolve(cwd, o.out) : join(cwd, `${stem}-${o.preset}.dsweat`);
mkdirSync(dirname(out), { recursive: true });
const written = out.endsWith('.dsweatz') ? gzipSync(packDsweat(bytes), { level: 9 }) : out.endsWith('.gz') ? gzipSync(bytes, { level: 9 }) : bytes;
writeFileSync(out, written);
let glbOut: string | null = null;
if (at) {
  glbOut = o['glb-out'] ? resolve(cwd, o['glb-out']) : join(dirname(out), `${stem}-uv.glb`);
  applyAtlas(doc!, support!, at.remap, at.indices, at.uvs, ch.channel);
  await io.write(glbOut, doc!);
}
lap('écriture');
const total = Object.values(T).reduce((a, b) => a + b, 0);
const sha256 = createHash('sha256').update(bytes).digest('hex');
const kind = report.kind === 'exact' ? `exacte${report.cycle > 1 ? ` (${report.cycle} périodes)` : ''}` : `approchée (${report.stitched} raccords)`;
console.log(`boucle ${kind}, ${(report.loopTicks / 120).toFixed(1)} s, ${report.periods} périodes simulées ; ${report.tracks} pistes, ${report.arcs} arcs, ${report.keys} clés, ${report.maxConcurrent} gouttes simultanées au plus`);
console.log(`${out} : ${(written.length / 1e6).toFixed(2)} Mo${written === bytes ? '' : ` (${(bytes.length / 1e6).toFixed(2)} Mo décompressé)`}, sha256 ${sha256.slice(0, 16)}…`);
if (glbOut) console.log(`${glbOut} : glb avec l'atlas des traînées dans TEXCOORD_${ch.channel}, à importer dans le moteur à la place de l'original`);
console.log(`durées : ${Object.entries(T).map(([k, v]) => `${k} ${(v / 1000).toFixed(2)} s`).join(', ')} ; total ${(total / 1000).toFixed(1)} s`);
if (o.report) {
  const rep = {
    input, output: out, glb: glbOut, sha256, support: { label: support!.label, vertices: positions.length / 3, sourceVertices: data.positions.length / 3, triangles: px.nTris, shells: px.shells, boundaryEdges: px.boundaryEdges, bbox },
    uv: { channel: ch.channel, generated: !!at, metersPerUV: ch.metersPerUV, uv0: ch.audit },
    pose: poseData ? { clip: poseData.name, duration: poseData.duration, bones: poseData.boneCount, sampleRate: poseData.sampleRate } : null,
    preset: o.preset, engine: o.engine, params: { ...params, gravity }, wetRes, notes, timingsMs: { ...T, total },
    bake: { ...report, hashes: report.hashes.map((h) => h.toString(16)) },
  };
  writeFileSync(resolve(cwd, o.report), JSON.stringify(rep, null, 2));
}

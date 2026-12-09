// Contrôle de l'étape 4.3 dans le Studio : support aux UV de texture repliées (character-uv.glb avec TEXCOORD_1
// retiré, puis tel quel), choix du canal de la carte de traînées, atlas généré et export du glb : l'export garde
// TEXCOORD_0, porte l'atlas dans TEXCOORD_1, la peau, le clip, et reste lisible par le Studio sans nouvel atlas.
// Usage : node tools/shots/uv-check.mjs   (après pnpm character --uv)
import { createServer } from 'vite';
import { chromium } from '@playwright/test';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, '../../apps/studio');
const outDir = resolve(here, 'out/s43');
mkdirSync(outDir, { recursive: true });
const server = await createServer({ root: appRoot, configFile: resolve(appRoot, 'vite.config.ts'), logLevel: 'error', server: { port: 5178, strictPort: false } });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('pageerror', (e) => console.log(`[page error] ${e.message}`));
let fail = 0;
const check = (ok, msg) => { console.log(`${ok ? 'ok   ' : 'ÉCHEC'} ${msg}`); if (!ok) fail++; };

/** glb → { json, bin } */
function parseGlb(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jl = dv.getUint32(12, true);
  return { json: JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jl))), bin: bytes.subarray(20 + jl + 8) };
}
/** glb sans TEXCOORD_1 (simule un modèle de jeu dont seules les UV de texture existent) */
function stripUV1(bytes) {
  const { json, bin } = parseGlb(bytes);
  for (const m of json.meshes) for (const p of m.primitives) delete p.attributes.TEXCOORD_1;
  let js = new TextEncoder().encode(JSON.stringify(json));
  const pad = (4 - (js.length % 4)) % 4;
  if (pad) { const t = new Uint8Array(js.length + pad).fill(0x20); t.set(js); js = t; }
  const total = 12 + 8 + js.length + 8 + bin.length, out = new Uint8Array(total), o = new DataView(out.buffer);
  o.setUint32(0, 0x46546c67, true); o.setUint32(4, 2, true); o.setUint32(8, total, true);
  o.setUint32(12, js.length, true); o.setUint32(16, 0x4e4f534a, true); out.set(js, 20);
  o.setUint32(20 + js.length, bin.length, true); o.setUint32(24 + js.length, 0x004e4942, true); out.set(bin, 28 + js.length);
  return out;
}
const src = readFileSync(resolve(here, '../character/out/character-uv.glb'));
writeFileSync(resolve(outDir, 'character-folded.glb'), stripUV1(src));
const repo = (p) => '/repo/' + p;
const open = async (glb, extra = '') => {
  await page.goto(`${base}?scene=glb&glb=${encodeURIComponent(glb)}&preset=sweat&anim=0&t=0.5${extra}`);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 120000 });
  return page.evaluate(() => window.__info.uv);
};
// 1. UV de texture repliées seules : refusées, atlas généré dans UV1
const u1 = await open(repo('tools/shots/out/s43/character-folded.glb'));
check(u1.channel === 1 && u1.generated && /superposées/.test(u1.uv0), `UV0 repliées seules : ${JSON.stringify(u1)}`);
const exp = new Uint8Array(await page.evaluate(() => window.__exportGlb()));
writeFileSync(resolve(outDir, 'character-folded-uv.glb'), exp);
const { json } = parseGlb(exp);
const prim = json.meshes[0].primitives[0];
check(['TEXCOORD_0', 'TEXCOORD_1', 'JOINTS_0', 'WEIGHTS_0'].every((a) => a in prim.attributes) && !Object.keys(prim.attributes).some((a) => a.startsWith('_')), `export : attributs ${Object.keys(prim.attributes).join(', ')}`);
check(json.skins?.length === 1 && json.animations?.length === 1, `export : ${json.skins?.length ?? 0} peau, ${json.animations?.length ?? 0} clip`);
// 2. l'export relu : UV1 propres, prises telles quelles
const u2 = await open(repo('tools/shots/out/s43/character-folded-uv.glb'));
check(u2.channel === 1 && !u2.generated, `export relu : ${JSON.stringify(u2)}`);
// 3. fichier de l'outil (TEXCOORD_1 écrit par atlasChannel) : même choix
const u3 = await open(repo('tools/character/out/character-uv.glb'));
check(u3.channel === 1 && !u3.generated, `character-uv.glb : ${JSON.stringify(u3)}`);
// 4. personnage d'origine (UV propres) : canal 0, rien de généré
const u4 = await open(repo('tools/character/out/character.glb'));
check(u4.channel === 0 && !u4.generated && u4.uv0 === 'ok', `character.glb : ${JSON.stringify(u4)}`);
await browser.close();
await server.close();
process.exit(fail ? 1 : 0);

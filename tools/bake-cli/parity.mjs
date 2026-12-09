// Parité du bake en ligne de commande avec le Studio (étape 4.4) : même glb, même preset, même graine, mêmes
// paramètres imposés → même fichier .dsweat au bit près (SHA-256), pour un support au repos, un support animé et un
// support dont l'atlas est généré. Compare aussi les matrices d'os du clip (échantillonnage sans three contre
// AnimationMixer) et relit le glb réécrit par le CLI dans le Studio (canal 1 retenu, rien de régénéré).
// Usage : node --experimental-strip-types --no-warnings tools/bake-cli/parity.mjs   (après pnpm character et
// node tools/shots/uv-check.mjs ; une dizaine de minutes)
import { createServer } from 'vite';
import { chromium } from '@playwright/test';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createIO, listCandidates, pickSupport, readSupport, sampleSkinPose } from './src/gltf.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../..');
const appRoot = resolve(repo, 'apps/studio');
const outDir = resolve(repo, 'tools/shots/out/s44');
mkdirSync(outDir, { recursive: true });
// boucle de 20 s et budget réduit : le contrôle porte sur l'identité des fichiers, pas sur l'aspect
const P = { siteDensity: 4000, maxDrops: 3000, loopDuration: 20 };
let fail = 0;
const check = (ok, msg) => { console.log(`${ok ? 'ok   ' : 'ÉCHEC'} ${msg}`); if (!ok) fail++; };

function cli(glb, out, extra = []) {
  const args = ['--experimental-strip-types', '--no-warnings', resolve(here, 'src/main.ts'), glb, '-o', out, '--report', out + '.json', '-q',
    ...Object.entries(P).flatMap(([k, v]) => ['--set', `${k}=${v}`]), ...extra];
  const t0 = performance.now();
  const r = spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`bake-cli : ${r.stderr || r.stdout}`);
  const rep = JSON.parse(readFileSync(out + '.json', 'utf8'));
  return { ...rep, s: (performance.now() - t0) / 1000 };
}

const server = await createServer({ root: appRoot, configFile: resolve(appRoot, 'vite.config.ts'), logLevel: 'error', server: { port: 5179, strictPort: false } });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'] });
const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
page.on('pageerror', (e) => console.log(`[page error] ${e.message}`));
async function studio(glb, anim, bake = true) {
  const q = `scene=glb&glb=${encodeURIComponent('/repo/' + glb)}&preset=sweat&seed=1&anim=${anim ? 1 : 0}${bake ? '&bake' : ''}&bakeres=1024&shot=1&p=${encodeURIComponent(JSON.stringify(P))}`;
  const t0 = performance.now();
  await page.goto(`${base}?${q}`);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 1800000, polling: 1000 });
  const d = await page.evaluate(() => window.__bakeDigest());
  return { ...d, info: await page.evaluate(() => window.__info), pose: await page.evaluate(() => window.__poseMatrices()), s: (performance.now() - t0) / 1000 };
}

const cases = [
  { name: 'repos', glb: 'tools/character/out/character.glb', anim: false },
  { name: 'animé', glb: 'tools/character/out/character.glb', anim: true },
  { name: 'atlas', glb: 'tools/shots/out/s43/character-folded.glb', anim: false },
];
for (const c of cases) {
  const out = resolve(outDir, `parity-${c.name}.dsweat`);
  const a = cli(resolve(repo, c.glb), out, c.anim ? [] : ['--static']);
  const b = await studio(c.glb, c.anim);
  console.log(`${c.name} : CLI ${a.s.toFixed(1)} s (bake ${(a.timingsMs.bake / 1000).toFixed(1)} s), Studio ${b.s.toFixed(1)} s ; ${a.bake.tracks} pistes, boucle ${a.bake.kind}`);
  check(b.bytes > 0 && a.sha256 === b.sha256, `${c.name} : fichier CLI ${a.sha256.slice(0, 16)}… (${readFileSync(out).length} o), Studio ${b.sha256?.slice(0, 16)}… (${b.bytes} o)`);
  check(a.uv.channel === b.info.uv.channel && a.uv.generated === b.info.uv.generated, `${c.name} : canal d'UV CLI ${a.uv.channel}${a.uv.generated ? ' (atlas)' : ''}, Studio ${b.info.uv.channel}${b.info.uv.generated ? ' (atlas)' : ''}`);
  if (c.anim) {
    // matrices d'os : échantillonnage du CLI contre celui du Studio (AnimationMixer)
    const io = await createIO();
    const doc = await io.read(resolve(repo, c.glb));
    const sup = pickSupport(listCandidates(doc));
    const pd = sampleSkinPose(sup, readSupport(sup), doc.getRoot().listAnimations()[0]);
    let max = 0;
    for (let i = 0; i < pd.matrices.length; i++) max = Math.max(max, Math.abs(pd.matrices[i] - b.pose[i]));
    check(b.pose && pd.matrices.length === b.pose.length && max < 1e-5, `${c.name} : matrices d'os ${pd.matrices.length / 16} (échantillons × os), écart max ${max.toExponential(2)}`);
  }
  if (a.glb) {
    // glb réécrit par le CLI : le Studio y lit l'atlas (canal 1) sans en générer un autre
    const rel = a.glb.slice(repo.length + 1).replaceAll('\\', '/');
    const r = await studio(rel, false, false);
    check(r.info.uv.channel === 1 && !r.info.uv.generated, `${c.name} : glb réécrit relu par le Studio : ${JSON.stringify(r.info.uv)}`);
  }
}
await browser.close();
await server.close();
process.exit(fail ? 1 : 0);

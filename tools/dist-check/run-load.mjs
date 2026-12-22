// Banc de charge Web (lot 6.3e) : consommateur isolé (paquet @drop-sweat/three empaqueté), servi sous /sub/drop-sweat/,
// Chrome sans fenêtre en 2560 × 1440, WebGPU puis WebGL2. Mêmes scènes, disposition, caméra et états que le banc
// Unreal (6.3d). Deux passages par palier : « cpu » (aucune requête de temps, aucune attente du GPU) et « gpu »
// (trackTimestamp, temps des passes lu après chaque image). CSV au format de 6.3d, plus upload_bytes :
// tools/bench/out/load-<webgpu|webgl2>-<scène>-<n>-<date>.csv ; rapport commun tools/bench/load-report.mjs.
//   node tools/dist-check/run-load.mjs [--scene plant,character,mixed] [--count 1,10,50] [--pairs 3] [--frames 2000]
//     [--backends webgpu,webgl2] [--skip-build] [--no-pause]   (--no-pause : supports hors champ évalués, avant 6.5a)
// Sans --scene : plantes 1, 10, 50 ; personnages 1, 2, 10 ; mixed.
import { execSync, spawn } from 'node:child_process';
import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { buildReport, parseCsv, toMarkdown } from '../bench/load-report.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const consumerDir = join(here, 'web-consumer');
const publicDir = join(consumerDir, 'public');
const distDir = join(consumerDir, 'dist');
const outDir = join(root, 'tools', 'bench', 'out');
mkdirSync(outDir, { recursive: true });

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : def; };
const pairs = Number(opt('pairs', '3'));
const frames = Number(opt('frames', '2000'));
const backends = opt('backends', 'webgpu,webgl2').split(',');
const WARMUP = 300, SKIP = 60;
let plan;
if (opt('scene')) {
  const counts = opt('count', '1').split(',').map(Number);
  plan = opt('scene').split(',').flatMap((s) => (s === 'mixed' ? [[s, 3]] : counts.map((n) => [s, n])));
} else {
  plan = [['plant', 1], ['plant', 10], ['plant', 50], ['character', 1], ['character', 2], ['character', 10], ['mixed', 3]];
}

const run = (cmd, cwd) => {
  console.log(`\n> [${cwd}] ${cmd}`);
  execSync(cmd, { cwd, stdio: 'inherit' });
};

if (!args.includes('--skip-build')) {
  // 1. paquet @drop-sweat/three, ressources, consommateur installé hors de l'espace de travail
  run('pnpm --filter @drop-sweat/three build', root);
  run(`pnpm --filter @drop-sweat/three pack --pack-destination "${consumerDir}"`, root);
  mkdirSync(publicDir, { recursive: true });
  for (const [src, dst] of [
    ['examples/minimal/public/ledge.glb', 'ledge.glb'],
    ['examples/minimal/public/ledge-storm.dsweat', 'ledge-storm.dsweat'],
    ['tools/plant/out/plant.glb', 'plant.glb'],
    ['tools/plant/out/plant-leafrain.dsweat', 'plant-leafrain.dsweat'],
    ['tools/character/out/character.glb', 'character.glb'],
    ['tools/character/out/character-sweat.dsweat', 'character-sweat.dsweat'],
  ]) copyFileSync(join(root, src), join(publicDir, dst));
  // le paquet garde son numéro de version : réinstallation forcée, sinon pnpm garde l'ancienne archive
  run('pnpm install --ignore-workspace --force', consumerDir);
  run('pnpm run typecheck', consumerDir);
  run('pnpm run build', consumerDir);
}

// 2. serveur sous /sub/drop-sweat/
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.glb': 'model/gltf-binary', '.dsweat': 'application/octet-stream', '.json': 'application/json', '.png': 'image/png' };
const SUBPATH = '/sub/drop-sweat/';
const server = createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  if (!urlPath.startsWith(SUBPATH)) { res.writeHead(404); res.end('404 outside subpath'); return; }
  const filePath = resolve(distDir, urlPath.slice(SUBPATH.length) || 'index.html');
  if (!filePath.startsWith(distDir) || !existsSync(filePath) || statSync(filePath).isDirectory()) { res.writeHead(404); res.end('404 not found'); return; }
  res.writeHead(200, { 'Content-Type': MIME[extname(filePath)] || 'application/octet-stream' });
  createReadStream(filePath).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const baseUrl = `http://127.0.0.1:${server.address().port}${SUBPATH}`;

// 3. poste calme : aucun Unreal (autre séance), affichage maintenu (l'économiseur d'écran dessine sur le GPU)
const tasks = () => { try { return execSync('tasklist /fo csv /nh', { encoding: 'utf8' }); } catch { return ''; } };
async function waitCalm() {
  const limit = Date.now() + 30 * 60e3;
  let said = false;
  for (;;) {
    const t = tasks();
    if (/\.scr"/i.test(t)) console.log('Attention : économiseur d\'écran actif, mesures GPU perturbées.');
    if (!/"UnrealEditor(-Cmd)?\.exe"/i.test(t)) return;
    if (!said) { console.log('Un Unreal tourne : attente (30 min au plus).'); said = true; }
    if (Date.now() > limit) throw new Error('banc Web : un Unreal tourne encore après 30 min');
    await new Promise((r) => setTimeout(r, 15e3));
  }
}
const awake = spawn('powershell.exe', ['-NoProfile', '-Command',
  "Add-Type -Namespace DS -Name P -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f);'; [DS.P]::SetThreadExecutionState([uint32]'0x80000003') | Out-Null; Start-Sleep -Seconds 86400"],
  { stdio: 'ignore' });

// 4. Chrome sans fenêtre ; développeur WebGPU : temps des requêtes sans quantification à 100 µs
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--enable-webgpu-developer-features'],
});
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
const written = { webgpu: [], webgl2: [] };
try {
  for (const backend of backends) {
    for (const [scene, count] of plan) {
      const rows = [];
      let columns = null;
      for (const timing of ['cpu', 'gpu']) {
        await waitCalm();
        const page = await browser.newPage({ viewport: { width: 2560, height: 1440 }, deviceScaleFactor: 1 });
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
        const url = `${baseUrl}load.html?scene=${scene}&count=${count}&timing=${timing}&frames=${frames}${args.includes('--no-pause') ? '&offscreen=0' : ''}${backend === 'webgl2' ? '&webgl=1' : ''}`;
        await page.goto(url, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.__ready === true, null, { timeout: 180e3 });
        const info = await page.evaluate(() => ({ backend: window.__load.backend, supports: window.__load.supports, groups: window.__load.groups, columns: window.__load.columns }));
        if (info.backend !== backend) throw new Error(`${backend} demandé, ${info.backend} obtenu`);
        columns = info.columns;
        const t0 = Date.now();
        await page.evaluate(async (w) => { window.__load.setState('full'); await window.__load.run(w); }, WARMUP);
        for (let pair = 1; pair <= pairs; pair++) {
          for (const state of ['full', 'nodrops', 'bare']) {
            await page.evaluate(async ([s, skip, n, p]) => {
              window.__load.setState(s);
              await window.__load.run(skip);
              await window.__load.run(n, true, p);
            }, [state, SKIP, frames, pair]);
          }
        }
        const got = await page.evaluate(() => ({ rows: window.__load.rows(), checks: window.__load.checks() }));
        await page.close();
        // une passe vide renvoie 0 ns : la scène doit dessiner, et le GPU répondre
        if (got.checks.drawnFrames === 0) throw new Error(`${backend} ${scene} ${count} : aucun appel de dessin`);
        if (timing === 'gpu' && got.checks.gpuFrames === 0) throw new Error(`${backend} ${scene} ${count} : aucun temps GPU (requêtes de temps indisponibles ?)`);
        if (errors.length) console.log(`  erreurs de la page : ${errors.slice(0, 3).join(' | ')}`);
        rows.push(...got.rows);
        console.log(`${backend} ${scene} × ${count} (${timing}) : ${info.supports} supports ${JSON.stringify(info.groups)}, ${got.rows.length} lignes, ${((Date.now() - t0) / 1000).toFixed(0)} s, ${got.checks.gpuFrames} images avec temps GPU`);
      }
      const file = join(outDir, `load-${backend}-${scene}-${count}-${stamp}.csv`);
      writeFileSync(file, columns.join(',') + '\n' + rows.join('\n') + '\n');
      written[backend].push(file);
      console.log(`  CSV ${file}`);
    }
  }
} finally {
  await browser.close();
  server.close();
  awake.kill();
}

// 5. rapports séparés WebGPU et WebGL2
for (const backend of backends) {
  if (!written[backend].length) continue;
  const report = buildReport(written[backend].map((f) => parseCsv(readFileSync(f, 'utf8'))));
  report.sources = written[backend];
  const base = join(outDir, `load-${backend}-${stamp}`);
  const md = toMarkdown(report);
  writeFileSync(`${base}.md`, md);
  writeFileSync(`${base}.json`, JSON.stringify(report, null, 2) + '\n');
  console.log(`\nrapport ${backend} : ${base}.md`);
  console.log(md.split('\n').slice(0, 2 + report.groups.length).join('\n'));
}

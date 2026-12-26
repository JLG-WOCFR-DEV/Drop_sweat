// Films côte à côte WebGPU | Unreal | WebGL2 (jalon 6.7) : même modèle, même boucle, même caméra, mêmes instants, pas fixe.
//   node tools/film/film.mjs [--only pierre,feuille] [--engines webgpu,webgl2,ue] [--speeds normal,lent] [--skip-build]
//     [--ue <DropSweatHost.exe empaqueté en Development>] [--out <dossier>] [--frames 12 pour un essai court]
// Vitesse normale : 30 images par seconde de boucle. « lent » (× 0,1) : 300 images par seconde de boucle, relues à 30.
// Images dans <out>/<séquence>-<vitesse>/<moteur>/f0000.*, montage par tools/film/montage.py (Python, OpenCV).
// Prérequis : pnpm assets, puis unreal/build.ps1 -Build -Content -Package -Config Development. Toujours sans fenêtre.
import { execFile, execSync, spawn } from 'node:child_process';
import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const consumer = join(root, 'tools/dist-check/web-consumer');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const defaultOut = args.includes('--frames') ? join(here, 'out', `essai-${Date.now()}`) : join(here, 'out');
const out = resolve(opt('out', defaultOut));
const engines = opt('engines', 'webgpu,webgl2,ue').split(',');
const speeds = opt('speeds', engines.length === 1 && engines[0] === 'webgl2' ? 'normal' : 'normal,lent').split(',');
const ueExe = resolve(opt('ue', join(root, 'unreal/Packaged/Development/Windows/DropSweatHost.exe')));

// cam : œil puis cible, mètres, repère du glTF ; t : instant de départ dans la boucle ; clés « temps du film : valeur »
const LEDGE = ['examples/minimal/public/ledge.glb', 'examples/minimal/public/ledge-storm.dsweat'];
const PLANT = ['tools/plant/out/plant.glb', 'tools/plant/out/plant-leafrain.dsweat'];
const BODY = ['tools/character/out/character.glb', 'tools/character/out/character-sweat.dsweat'];
const SEQUENCES = {
  pierre: { files: LEDGE, mat: 'stone', scene: 'ledge', cam: '0.12,0.04,0.25,0,0,0.02',
    normal: { t: 3, n: 300, dryness: '0:0,5:0,10:0.8' }, lent: { t: 7, n: 300 } },
  peau: { files: BODY, mat: 'skin', scene: 'character', cam: '0.2,0.6,0.42,0,0.56,0', normal: { t: 20, n: 300 }, lent: { t: 25, n: 300 } },
  'peau-gel': { files: BODY, mat: 'skin', scene: 'character', cam: '0.2,0.6,0.42,0,0.56,0', normal: { t: 20, n: 300, frost: '0:0,1:0,4:0.85,5:0.85,8:0' }, lent: { t: 25, n: 300, frost: '0:0,0.4:0.85,0.5:0.85,0.9:0' } },
  feuille: { files: PLANT, mat: 'leaf', scene: 'plant', cam: '0.08,0.22,0.2,0,0.18,0', normal: { t: 3, n: 300 }, lent: { t: 7, n: 300 } },
  givre: { files: PLANT, mat: 'leaf', scene: 'plant', cam: '0.08,0.22,0.2,0,0.18,0',
    normal: { t: 3, n: 300, frost: '0:0,1:0,5:0.85,6:0.85,9:0' }, lent: { t: 7, n: 600, frost: '0:0,0.9:0.7,1.1:0.7,2:0' } },
};
const only = opt('only', Object.keys(SEQUENCES).join(',')).split(',');
for (const [label, values, allowed] of [
  ['moteurs', engines, ['webgpu', 'webgl2', 'ue']], ['vitesses', speeds, ['normal', 'lent']], ['séquences', only, Object.keys(SEQUENCES)],
]) {
  if (new Set(values).size !== values.length || values.some((v) => !allowed.includes(v))) {
    throw new Error(`Liste de ${label} invalide : ${values.join(', ')}`);
  }
}
const jobs = only.flatMap((name) => speeds.map((speed) => ({ id: `${name}-${speed}`, ...SEQUENCES[name], ...SEQUENCES[name][speed], hz: speed === 'lent' ? 300 : 30 })));
if (args.includes('--frames')) {
  const limit = Number(opt('frames'));
  if (!Number.isInteger(limit) || limit < 2) throw new Error('--frames demande un entier supérieur ou égal à 2.');
  for (const job of jobs) job.n = Math.min(job.n, limit);
}
// Le contrôle WebGL2 porte sur la vitesse normale. Ne jamais reprendre une ancienne piste du dossier.
const tracks = (hz) => ['webgpu', 'ue', 'webgl2'].filter((e) => engines.includes(e) && (e !== 'webgl2' || hz === 30));
if (jobs.some((job) => !tracks(job.hz).length)) throw new Error('Le ralenti demande WebGPU ou Unreal. Pour WebGL2 seul, utiliser --speeds normal.');
console.log(`Dossier des films : ${out}`);

const track = (keys) => keys?.split(',').map((k) => k.split(':').map(Number));
const at = (keys, t) => {
  if (!keys) return undefined;
  const k = keys.findIndex(([x]) => t < x);
  if (k < 0) return keys.at(-1)[1];
  if (k === 0) return keys[0][1];
  const [a, b] = [keys[k - 1], keys[k]];
  return a[1] + ((b[1] - a[1]) * (t - a[0])) / (b[0] - a[0]);
};
const file = (p) => p.split('/').at(-1);
const folder = (job, engine) => { const d = join(out, job.id, engine); rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true }); return d; };

const web = engines.filter((e) => e !== 'ue');
if (web.length) {
  if (!args.includes('--skip-build')) {
    const run = (cmd, cwd) => execSync(cmd, { cwd, stdio: 'inherit' });
    run('pnpm --filter @drop-sweat/three build', root);
    run(`pnpm --filter @drop-sweat/three pack --pack-destination "${consumer}"`, root);
    mkdirSync(join(consumer, 'public'), { recursive: true });
    for (const s of Object.values(SEQUENCES)) for (const f of s.files) copyFileSync(join(root, f), join(consumer, 'public', file(f)));
    run('pnpm install --ignore-workspace --force', consumer);
    run('pnpm run typecheck', consumer);
    run('pnpm run build', consumer);
  }
  const dist = join(consumer, 'dist');
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.glb': 'model/gltf-binary' };
  const server = createServer((req, res) => {
    const f = resolve(dist, `.${(req.url ?? '/').split('?')[0]}`);
    if (!f.startsWith(dist) || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': MIME[extname(f)] ?? 'application/octet-stream' });
    createReadStream(f).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  await Promise.all(web.map(async (engine) => {
    const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'] });
    for (const job of jobs) {
      if (!tracks(job.hz).includes(engine)) continue;
      const dir = folder(job, engine), t0 = Date.now();
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      const q = new URLSearchParams({ pair: job.files.map(file).join(','), mat: job.mat, cam: job.cam, t: String(job.t), ...(engine === 'webgl2' ? { webgl: '1' } : {}) });
      await page.goto(`http://127.0.0.1:${server.address().port}/film.html?${q}`);
      await page.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
      const backend = await page.evaluate(() => window.__film.backend);
      if (backend !== engine) throw new Error(`${engine} demandé, ${backend} obtenu`);
      const frost = track(job.frost), dryness = track(job.dryness);
      let last;
      for (let i = 0; i < job.n; i++) {
        last = await page.evaluate(([dt, v]) => window.__film.frame(dt, v), [1 / job.hz, { frost: at(frost, i / job.hz), dryness: at(dryness, i / job.hz) }]);
        await page.screenshot({ path: join(dir, `f${String(i).padStart(4, '0')}.jpg`), type: 'jpeg', quality: 95 });
      }
      await page.close();
      console.log(`${job.id} ${engine} : ${job.n} images, fin à τ ${last.tau.toFixed(3)} s, ${last.drops} gouttes, ${errors.length} erreur, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      if (errors.length) { console.log(errors.slice(0, 3).join('\n')); process.exitCode = 1; }
    }
    await browser.close();
  }));
  server.close();
}

if (engines.includes('ue')) {
  if (!existsSync(ueExe)) throw new Error(`exécutable absent : ${ueExe}`);
  const film = async (job) => {
    const dir = folder(job, 'ue').replaceAll('\\', '/'), t0 = Date.now();
    const log = `${dir}/journal.txt`;
    const a = ['/Engine/Maps/Entry?game=/Script/DropSweatHost.DropSweatShotMode', `-DropSweatScene=${job.scene}`, `-DropSweatShot=${dir}`, `-DropSweatFilm=${job.n}`, `-DropSweatTimes=${job.t}`, `-DropSweatCamera=${job.cam}`,
      ...(job.frost ? [`-DropSweatFilmFrost=${job.frost}`] : []), ...(job.dryness ? [`-DropSweatFilmDryness=${job.dryness}`] : []),
      '-benchmark', `-fps=${job.hz}`, '-RenderOffscreen', '-ForceRes', '-resx=1280', '-resy=800', '-unattended', '-nosplash', '-nosound', `-abslog=${log}`];
    const code = await new Promise((r) => { const p = spawn(ueExe, a, { windowsHide: true, stdio: 'ignore' }); const k = setTimeout(() => p.kill(), 300e3); p.on('exit', (c) => { clearTimeout(k); r(c); }); });
    const lines = existsSync(log) ? readFileSync(log, 'utf8').split(/\r?\n/).filter((l) => l.includes('film :')).map((l) => l.split('film : ')[1]) : [];
    const last = existsSync(`${dir}/f${String(job.n - 1).padStart(4, '0')}.png`);
    console.log(`${job.id} ue : code ${code}, ${last ? 'complet' : 'INCOMPLET'}, ${lines.join(' ; ')}, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    if (code !== 0 || !last) process.exitCode = 1;
  };
  const queue = [...jobs]; // deux jeux à la fois : pas fixe, la charge ne change pas les images
  await Promise.all([0, 1].map(async () => { while (queue.length) await film(queue.shift()); }));
}

if (process.exitCode) throw new Error('Capture en échec. Montage annulé.');
await Promise.all(jobs.map((job) => new Promise((done) => {
  execFile('python', [join(here, 'montage.py'), join(out, job.id), '--frames', String(job.n), '--engines', ...tracks(job.hz)], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } },
    (e, stdout, stderr) => { console.log((stdout || stderr || String(e)).trim()); if (e) process.exitCode = 1; done(); });
})));
if (!process.exitCode) {
  const takes = jobs.map(({ id, n, hz, t, cam, files, frost, dryness }) => ({
    id, frames: n, hz, t, cam, files, frost, dryness, engines: tracks(hz),
  }));
  writeFileSync(join(out, 'cadrages.json'), `${JSON.stringify(SEQUENCES, null, 1)}\n`);
  writeFileSync(join(out, 'prises.json'), `${JSON.stringify(takes, null, 1)}\n`);
}

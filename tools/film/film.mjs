// Films côte à côte WebGPU | Unreal | WebGL2 (jalon 6.7) : même modèle, même boucle, même caméra, mêmes instants, pas fixe.
//   node tools/film/film.mjs [--only pierre,feuille,vitre,canette] [--engines webgpu,webgl2,ue] [--speeds normal,lent]
//     [--skip-build] [--ue <DropSweatHost.exe empaqueté en Development>] [--out <dossier>] [--frames 12 pour un essai court]
//     [--slow-frames 300 pour un ralenti court]
//     [--pinch 0 : durée du col des gouttes qui se détachent, celle du lecteur par défaut (lot 6.4d.3)]
//     [--lens 1 : lentille des gouttes pendantes et en vol, celle du matériau par défaut (lot 6.4d.4)]
//     [--relief 0 : relief du film d'eau, celui du matériau par défaut (lot 7.3a)] [--cam ex,ey,ez,tx,ty,tz : autre caméra]
//     [--mud 0:0.25 --muddry 0:0 : boue et séchage selon le temps, séquences mur et chaussure (lot 7.6b)]
//     [--campath "t:ex,ey,ez,tx,ty,tz;…" : trajectoire de caméra]
// Vitesse normale : 30 images par seconde de boucle (10 s = 300 images). « lent » (× 0,1) : 300 images par seconde de boucle
// (10 s = 3 000 images, mêmes courbes que normal), relues à 30.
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
const CAN = ['tools/film/out/assets/can.glb', 'tools/film/out/assets/can-condensation.dsweat'];
const GLASS = ['tools/film/out/assets/glass.glb', 'tools/film/out/assets/glass-rain.dsweat'];
const WALL = ['tools/film/out/assets/wall.glb', 'tools/film/out/assets/wall-rain.dsweat'];
const SHOE = ['tools/film/out/assets/shoe.glb', 'tools/film/out/assets/shoe-rain.dsweat'];

const SEQUENCES = {
  pierre: {
    files: LEDGE, mat: 'stone', scene: 'ledge', cam: '0.12,0.04,0.25,0,0,0.02',
    normal: { t: 3, n: 300, dryness: '0:0,5:0,10:0.8' },
    lent: { t: 3, n: 3000, dryness: '0:0,5:0,10:0.8' },
  },
  peau: {
    files: BODY, mat: 'skin', scene: 'character', cam: '0.2,0.6,0.42,0,0.56,0',
    normal: { t: 20, n: 300 },
    lent: { t: 20, n: 3000 },
  },
  'peau-gel': {
    files: BODY, mat: 'skin', scene: 'character', cam: '0.2,0.6,0.42,0,0.56,0',
    normal: { t: 20, n: 300, frost: '0:0,1:0,4:0.85,5:0.85,8:0' },
    lent: { t: 20, n: 3000, frost: '0:0,1:0,4:0.85,5:0.85,8:0' },
  },
  feuille: {
    files: PLANT, mat: 'leaf', scene: 'plant', cam: '0.08,0.22,0.2,0,0.18,0',
    normal: { t: 3, n: 300 },
    lent: { t: 3, n: 3000 },
  },
  // macro sous un bord de feuille : une goutte de 2 mm y pend puis tombe à τ 1,29 s (lot 6.4d.2)
  pointe: {
    files: PLANT, mat: 'leaf', scene: 'plant', cam: '0.1,0.225,0.155,0.057,0.214,0.107',
    normal: { t: 0.5, n: 60 },
    lent: { t: 1, n: 180 },
  },
  // goutte pendante devant un paysage : la lentille l'inverse (lot 6.4d.4)
  lentille: {
    files: PLANT, mat: 'leaf', scene: 'plant', cam: '-0.1514,0.1375,0.094,-0.132,0.139,0.057', fond: true,
    normal: { t: 11.85, n: 60 },
    lent: { t: 12.35, n: 180 },
  },
  givre: {
    files: PLANT, mat: 'leaf', scene: 'plant', cam: '0.08,0.22,0.2,0,0.18,0',
    normal: { t: 3, n: 300, frost: '0:0,1:0,5:0.85,6:0.85,9:0' },
    lent: { t: 3, n: 3000, frost: '0:0,1:0,5:0.85,6:0.85,9:0' },
  },
  vitre: {
    files: GLASS, mat: 'glass', scene: 'glass', cam: '0,0,0.16,0,0,0',
    normal: { t: 6, n: 300 },
    lent: { t: 6, n: 3000 },
  },
  canette: {
    files: CAN, mat: 'can', scene: 'can', cam: '0,0,0.22,0,0,0', micro: 0.6, cond: 1, fogage: 20,
    normal: { t: 5, n: 300 },
    lent: { t: 5, n: 3000 },
  },
  // boue (lot 7.6b) : mud, muddry « temps : valeur », reach en mètres au-dessus de y = 0 ; rain 0 : sans gouttes ni humidité
  mur: {
    files: WALL, mat: 'stone', scene: 'wall', cam: '0,1.1,3.5,0,1.1,0', rain: 0,
    normal: { t: 1, n: 300, mud: '0:0,7:1,10:1', muddry: '0:0,7:0,9.5:1' },
  },
  chaussure: {
    files: SHOE, mat: 'cuir', scene: 'shoe', crust: true, cam: '0.4,0.32,0.85,0,0.085,0', reach: 0.24,
    normal: { t: 1, n: 300, mud: '0:0,7:1,10:1', muddry: '0:0,7:0,9.5:1' },
  },
  raccord: {
    files: LEDGE, mat: 'stone', scene: 'ledge', cam: '0.12,0.04,0.25,0,0,0.02',
    normal: { t: 18.5, n: 300 },
  },
  distance: {
    files: LEDGE, mat: 'stone', scene: 'ledge', cam: '0.12,0.04,0.25,0,0,0.02', autolod: true, wetlod2: true,
    camPath: '0:0.12,0.04,0.25,0,0,0.02;4.5:1.6,0.5,3.2,0,0,0.02;5.5:1.6,0.5,3.2,0,0,0.02;10:0.12,0.04,0.25,0,0,0.02',
    normal: { t: 3, n: 300 },
  },
  visite: {
    files: LEDGE, mat: 'stone', scene: 'ledge', cam: '1.5,0.45,3.0,0,0,0.02', autolod: true, wetlod2: true, webOnly: true,
    camPath: '0:1.5,0.45,3.0,0,0,0.02;2.5:0.65,0.2,1.25,0,0,0.02;5:0.14,0.05,0.3,0,0,0.02;7.5:0.35,0.04,0.12,0,0,0.02;10:1.2,0.35,2.4,0,0,0.02',
    normal: { t: 3, n: 300 },
  },
};

const only = opt('only', Object.keys(SEQUENCES).join(',')).split(',');
for (const [label, values, allowed] of [
  ['moteurs', engines, ['webgpu', 'webgl2', 'ue']], ['vitesses', speeds, ['normal', 'lent']], ['séquences', only, Object.keys(SEQUENCES)],
]) {
  if (new Set(values).size !== values.length || values.some((v) => !allowed.includes(v))) {
    throw new Error(`Liste de ${label} invalide : ${values.join(', ')}`);
  }
}
const jobs = only.flatMap((name) => speeds
  .filter((speed) => SEQUENCES[name][speed])
  .map((speed) => ({ id: `${name}-${speed}`, seq: name, speed, ...SEQUENCES[name], ...SEQUENCES[name][speed], pinch: opt('pinch', null), lens: opt('lens', null), relief: opt('relief', null), ...(opt('cam') ? { cam: opt('cam') } : {}), ...(opt('campath') ? { camPath: opt('campath') } : {}), ...(opt('mud') ? { mud: opt('mud') } : {}), ...(opt('muddry') ? { muddry: opt('muddry') } : {}), hz: speed === 'lent' ? 300 : 30 })));
if (args.includes('--slow-frames')) {
  const lim = Number(opt('slow-frames'));
  if (!Number.isInteger(lim) || lim < 2) throw new Error('--slow-frames demande un entier >= 2.');
  for (const job of jobs) if (job.speed === 'lent') job.n = Math.min(job.n, lim);
}
if (args.includes('--frames')) {
  const limit = Number(opt('frames'));
  if (!Number.isInteger(limit) || limit < 2) throw new Error('--frames demande un entier supérieur ou égal à 2.');
  for (const job of jobs) job.n = Math.min(job.n, limit);
}
// Le contrôle WebGL2 porte sur la vitesse normale. Ne jamais reprendre une ancienne piste du dossier.
const tracks = (job) => ['webgpu', 'ue', 'webgl2'].filter((e) => engines.includes(e) && (e !== 'webgl2' || job.hz === 30) && !(e === 'ue' && job.webOnly));
if (!jobs.length) throw new Error('Aucune prise à exécuter pour ces options.');
if (jobs.some((job) => !tracks(job).length)) throw new Error('Le ralenti demande WebGPU ou Unreal. Pour WebGL2 seul, utiliser --speeds normal.');
console.log(`Dossier des films : ${out} (${jobs.length} prises)`);

const track = (keys) => keys?.split(',').map((k) => k.split(':').map(Number));
const at = (keys, t) => {
  if (!keys) return undefined;
  const k = keys.findIndex(([x]) => t < x);
  if (k < 0) return keys.at(-1)[1];
  if (k === 0) return keys[0][1];
  const [a, b] = [keys[k - 1], keys[k]];
  return a[1] + ((b[1] - a[1]) * (t - a[0])) / (b[0] - a[0]);
};
const parseCamPath = (spec) => spec?.split(';').map((e) => {
  const [ts, vs] = e.split(':');
  return [Number(ts), vs.split(',').map(Number)];
});
const camAt = (path, t) => {
  if (!path) return undefined;
  const k = path.findIndex(([x]) => t < x);
  if (k < 0) return path.at(-1)[1];
  if (k === 0) return path[0][1];
  const [t0, a] = path[k - 1], [t1, b] = path[k];
  const f = (t - t0) / Math.max(t1 - t0, 1e-6);
  return a.map((v, i) => v + (b[i] - v) * f);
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
    copyFileSync(join(root, 'packages/three/assets/mud.webp'), join(consumer, 'public', 'mud.webp'));
    for (const s of Object.values(SEQUENCES)) {
      for (const f of s.files) {
        const src = join(root, f);
        if (existsSync(src)) copyFileSync(src, join(consumer, 'public', file(f)));
      }
    }
    run('pnpm install --ignore-workspace --force', consumer);
    run('pnpm run typecheck', consumer);
    run('pnpm run build', consumer);
  }
  const dist = join(consumer, 'dist');
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.glb': 'model/gltf-binary', '.png': 'image/png' };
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
      if (!tracks(job).includes(engine)) continue;
      const dir = folder(job, engine), t0 = Date.now();
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      const q = new URLSearchParams({
        pair: job.files.map(file).join(','), mat: job.mat, cam: job.cam, t: String(job.t),
        ...(job.micro !== undefined ? { micro: String(job.micro) } : {}),
        ...(job.cond !== undefined ? { cond: String(job.cond) } : {}),
        ...(job.fogage !== undefined ? { fogage: String(job.fogage) } : {}),
        ...(job.pinch !== null ? { pinch: job.pinch } : {}),
        ...(job.lens !== null ? { lens: job.lens } : {}),
        ...(job.relief !== null ? { relief: job.relief } : {}),
        ...(job.fond ? { fond: '1' } : {}),
        ...(job.mud ? { mud: '1', reach: String(job.reach ?? 0), ...(job.crust ? { crust: '1' } : {}) } : {}),
        ...(job.rain !== undefined ? { rain: String(job.rain) } : {}),
        ...(job.autolod ? { autolod: '1' } : {}),
        ...(job.wetlod2 ? { wetlod2: '1' } : {}),
        ...(engine === 'webgl2' ? { webgl: '1' } : {}),
      });
      await page.goto(`http://127.0.0.1:${server.address().port}/film.html?${q}`);
      await page.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
      const backend = await page.evaluate(() => window.__film.backend);
      if (backend !== engine) throw new Error(`${engine} demandé, ${backend} obtenu`);
      const frost = track(job.frost), dryness = track(job.dryness), mud = track(job.mud), muddry = track(job.muddry), cpath = parseCamPath(job.camPath);
      const log = [];
      let last;
      for (let i = 0; i < job.n; i++) {
        const tm = i / job.hz;
        const dt = i === 0 ? 0 : 1 / job.hz;
        last = await page.evaluate(([step, v]) => window.__film.frame(step, v), [dt, { frost: at(frost, tm), dryness: at(dryness, tm), mud: at(mud, tm), muddry: at(muddry, tm), cam: camAt(cpath, tm) }]);
        log.push({ i, t: Number(tm.toFixed(4)), tau: Number(last.tau.toFixed(4)), drops: last.drops, lod: last.lod, pxPerMm: Number(last.pxPerMm.toFixed(3)), dist: Number(last.dist.toFixed(3)) });
        await page.screenshot({ path: join(dir, `f${String(i).padStart(4, '0')}.jpg`), type: 'jpeg', quality: 95 });
      }
      writeFileSync(join(dir, 'frames.json'), `${JSON.stringify(log, null, 1)}\n`);
      await page.close();
      console.log(`${job.id} ${engine} : ${job.n} images, fin à τ ${last.tau.toFixed(3)} s, ${last.drops} gouttes, ${errors.length} erreur, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      if (errors.length) { console.log(errors.slice(0, 3).join('\n')); process.exitCode = 1; }
    }
    await browser.close();
  }));
  server.close();
}

const ueJobs = jobs.filter((job) => tracks(job).includes('ue'));
if (ueJobs.length) {
  if (!existsSync(ueExe)) throw new Error(`exécutable absent : ${ueExe}`);
  const film = async (job) => {
    const dir = folder(job, 'ue').replaceAll('\\', '/'), t0 = Date.now();
    const log = `${dir}/journal.txt`;
    const a = ['/Engine/Maps/Entry?game=/Script/DropSweatHost.DropSweatShotMode', `-DropSweatScene=${job.scene}`, `-DropSweatShot=${dir}`, `-DropSweatFilm=${job.n}`, `-DropSweatTimes=${job.t}`, `-DropSweatCamera=${job.cam}`,
      ...(job.frost ? [`-DropSweatFilmFrost=${job.frost}`] : []), ...(job.dryness ? [`-DropSweatFilmDryness=${job.dryness}`] : []),
      ...(job.camPath ? [`-DropSweatCamPath=${job.camPath}`] : []),
      ...(job.pinch !== null ? [`-DropSweatPinch=${job.pinch}`] : []),
      ...(job.lens !== null ? [`-DropSweatLens=${job.lens}`] : []), ...(job.fond ? ['-DropSweatLandscape'] : []),
      ...(job.relief !== null || job.reach !== undefined ? [`-DropSweatHostScalars=${[...(job.relief !== null ? [`FilmHeight:${job.relief}`] : []), ...(job.reach !== undefined ? [`MudReach:${job.reach}`] : [])].join(',')}`] : []),
      ...(job.crust ? ['-DropSweatCrust'] : []),
      ...(job.mud ? [`-DropSweatFilmMud=${job.mud}`, `-DropSweatFilmMudDryness=${job.muddry}`] : []),
      ...(job.rain !== undefined ? [`-DropSweatIntensity=${job.rain}`] : []),
      ...(job.autolod ? ['-DropSweatAutoLod'] : []), ...(job.wetlod2 ? ['-DropSweatWetMapAtLod2'] : []),
      ...(job.micro !== undefined ? [`-DropSweatMicro=${job.micro}`] : []),
      ...(job.cond !== undefined ? [`-DropSweatCondensation=${job.cond}`] : []),
      ...(job.fogage !== undefined ? [`-DropSweatFogAge=${job.fogage}`] : []),
      '-benchmark', `-fps=${job.hz}`, '-RenderOffscreen', '-ForceRes', '-resx=1280', '-resy=800', '-unattended', '-nosplash', '-nosound', `-abslog=${log}`];
    const timeoutMs = Math.max(300e3, job.n * 200);
    const code = await new Promise((r) => { const p = spawn(ueExe, a, { windowsHide: true, stdio: 'ignore' }); const k = setTimeout(() => p.kill(), timeoutMs); p.on('exit', (c) => { clearTimeout(k); r(c); }); });
    const lines = existsSync(log) ? readFileSync(log, 'utf8').split(/\r?\n/).filter((l) => l.includes('film :')).map((l) => l.split('film : ')[1]) : [];
    const last = existsSync(`${dir}/f${String(job.n - 1).padStart(4, '0')}.png`);
    console.log(`${job.id} ue : code ${code}, ${last ? 'complet' : 'INCOMPLET'}, ${lines.join(' ; ')}, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    if (code !== 0 || !last) process.exitCode = 1;
  };
  const queue = [...ueJobs]; // deux jeux à la fois : pas fixe, la charge ne change pas les images
  await Promise.all([0, 1].map(async () => { while (queue.length) await film(queue.shift()); }));
}

if (process.exitCode) throw new Error('Capture en échec. Montage annulé.');
await Promise.all(jobs.map((job) => new Promise((done) => {
  execFile('python', [join(here, 'montage.py'), join(out, job.id), '--frames', String(job.n), '--engines', ...tracks(job)], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } },
    (e, stdout, stderr) => { console.log((stdout || stderr || String(e)).trim()); if (e) process.exitCode = 1; done(); });
})));

if (!process.exitCode) {
  const takes = jobs.map((job) => ({
    id: job.id, frames: job.n, hz: job.hz, t: job.t, cam: job.cam, camPath: job.camPath,
    files: job.files, frost: job.frost, dryness: job.dryness, autolod: !!job.autolod, engines: tracks(job),
  }));
  writeFileSync(join(out, 'cadrages.json'), `${JSON.stringify(SEQUENCES, null, 1)}\n`);
  writeFileSync(join(out, 'prises.json'), `${JSON.stringify(takes, null, 1)}\n`);

  // Vérification automatique des instants communs (normal vs lent, et entre moteurs) + transitions LOD / raccord
  const loadLog = (id, eng) => {
    const p = join(out, id, eng, 'frames.json');
    return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
  };
  const verif = {};
  for (const job of jobs) {
    const logs = Object.fromEntries(tracks(job).map((e) => [e, loadLog(job.id, e)]).filter(([, v]) => v));
    const entry = { engines: Object.keys(logs), seconds: [], transitions: [] };
    const step = job.hz;
    for (let i = 0; i < job.n; i += step) {
      const row = { s: Math.round(i / step) };
      for (const [e, arr] of Object.entries(logs)) if (arr[i]) row[e] = { tau: arr[i].tau, drops: arr[i].drops, lod: arr[i].lod, dist: arr[i].dist };
      entry.seconds.push(row);
    }
    for (const [e, arr] of Object.entries(logs)) {
      for (let i = 1; i < arr.length; i++) {
        if (arr[i].lod !== arr[i - 1].lod) entry.transitions.push({ engine: e, kind: 'lod', i, from: arr[i - 1].lod, to: arr[i].lod, dist: arr[i].dist, pxPerMm: arr[i].pxPerMm });
        if (arr[i].tau < arr[i - 1].tau - 1) entry.transitions.push({ engine: e, kind: 'wrap', i, from: arr[i - 1].tau, to: arr[i].tau, dropsBefore: arr[i - 1].drops, dropsAfter: arr[i].drops });
      }
    }
    verif[job.id] = entry;
  }
  writeFileSync(join(out, 'verif.json'), `${JSON.stringify(verif, null, 1)}\n`);
}

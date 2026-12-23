// Parcours complet d'un modèle quelconque jusqu'aux gouttes dans Unreal (lot 6.3b), sans code ni fenêtre :
//   1. Studio sans fenêtre : glb chargé, masque peint, bake, couple glb exporté + .dsweat ;
//   2. -run=DropSweatBind dans DropSweatHost (unreal/build.ps1 -Bind), sous /Game/DropSweatPipeline ;
//   3. relecture : captures Unreal de chaque liaison (unreal/build.ps1 -Shots -Binding) et consommateur Web isolé
//      (paquet @drop-sweat/three, WebGPU et WebGL2).
// Cas valides : UV propres (rebord), atlas régénéré dans UV1 (personnage aux UV repliées), boucle animée (personnage
// et son clip). Erreurs volontaires : mauvais modèle, canal d'UV absent, modèle décimé ; chacune doit être refusée par
// un message qui désigne le maillage ou le canal.
// Prérequis : unreal/build.ps1 -Build ; ressources « pnpm --filter example-minimal assets » et « pnpm character --uv ».
// Usage : node tools/dist-check/run-pipeline.mjs [--skip-studio] [--skip-ue] [--skip-shots] [--skip-web]
// Sorties : tools/dist-check/out/pipeline (rapport report.json, fichiers du Studio, captures Web), tools/shots/out/bind.
import { execSync, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { decodeDsweat, parseMeta } from '../../packages/format/src/index.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const OUT = join(ROOT, 'tools/dist-check/out/pipeline');
const CONSUMER = join(ROOT, 'tools/dist-check/web-consumer');
const UE_DEST = '/Game/DropSweatPipeline';
const MAX_RESIDUAL_MM = 0.1;
const skip = (k) => process.argv.includes(`--skip-${k}`);
mkdirSync(OUT, { recursive: true });

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'RÉUSSI' : 'ÉCHEC '} ${name}${detail !== undefined ? ` : ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
}

// ------------------------------------------------------------------------------------------- variantes des modèles
const LEDGE = join(ROOT, 'examples/minimal/public/ledge.glb');
const CHAR = join(ROOT, 'tools/character/out/character.glb');
const CHAR_UV = join(ROOT, 'tools/character/out/character-uv.glb');
for (const f of [LEDGE, CHAR, CHAR_UV]) if (!existsSync(f)) throw new Error(`${f} absent : « pnpm --filter example-minimal assets » et « pnpm character --uv »`);
const variant = (inp, args, out) => execSync(`node --experimental-strip-types --no-warnings tools/bake-cli/src/variant.ts "${inp}" ${args} "${out}"`, { cwd: ROOT, stdio: 'pipe' }).toString().trim();
// personnage aux UV de texture repliées, sans second canal : le Studio doit générer l'atlas des traînées dans UV1
const CHAR_FOLDED = join(OUT, 'character-folded.glb');
console.log(variant(CHAR_UV, '--strip-uv1', CHAR_FOLDED));

const CASES = [
  { key: 'clean', label: 'UV propres', glb: LEDGE, preset: 'lightRain', animate: false, mask: 1 },
  { key: 'atlas', label: 'atlas régénéré (UV1)', glb: CHAR_FOLDED, preset: 'sweat', animate: false, mask: 0.6 },
  { key: 'anim', label: 'boucle animée', glb: CHAR, preset: 'sweat', animate: true, mask: 0.6 },
];
const LOOP_S = 10;

// ------------------------------------------------------------------------------------------- 1. Studio sans fenêtre
async function runStudio() {
  const PORT = 5194;
  const srv = spawn('pnpm', ['--filter', 'studio', 'dev', '--port', String(PORT), '--strictPort'], { cwd: ROOT, shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let browser;
  try {
    const url = `http://localhost:${PORT}/?scene=sphere&preset=sweat`;
    for (let t0 = Date.now(); ; ) {
      try { if ((await fetch(url)).ok) break; } catch {}
      if (Date.now() - t0 > 30000) throw new Error(`Studio non joignable sur ${url}`);
      await new Promise((r) => setTimeout(r, 250));
    }
    browser = await chromium.launch({ headless: true, channel: 'chrome', args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(window.__ready && window.__studio), null, { timeout: 60000 });
    for (const c of CASES) {
      const bytes = Array.from(readFileSync(c.glb));
      const t0 = Date.now();
      const r = await page.evaluate(async ({ name, bytes, preset, animate, mask, loop }) => {
        const s = window.__studio;
        await s.loadGlbBytes(name, bytes);
        s.applyPreset(preset);
        s.params.loopDuration = loop;
        s.params.maxDrops = 1500;
        s.state.animate = animate;
        s.rebuildSim();
        // « peindre » : masque uniforme à la fraction voulue (1 = sans masque)
        s.setMaskFraction(mask);
        s.startBake();
        const t0 = Date.now();
        while (s.getBakeStatus() === 'en cours' && Date.now() - t0 < 600000) await new Promise((r) => setTimeout(r, 200));
        return { status: s.getBakeStatus(), bake: s.state.bake, dsweat: s.getBakedBytes(), glb: await window.__exportGlb() };
      }, { name: `pipeline-${c.key}.glb`, bytes, preset: c.preset, animate: c.animate, mask: c.mask, loop: LOOP_S });
      if (r.status !== 'prêt' || !r.dsweat || !r.glb) throw new Error(`Studio ${c.key} : ${r.status}, ${r.bake}`);
      const file = decodeDsweat(new Uint8Array(r.dsweat)), meta = parseMeta(file);
      const uv = meta.uvChannel ?? 0, pose = Boolean(meta.pose);
      check(`Studio ${c.label} : bake prêt`, uv === (c.key === 'atlas' ? 1 : 0) && pose === c.animate,
        `${((Date.now() - t0) / 1000).toFixed(0)} s, ${file.tracks.count} pistes, canal d'UV ${uv}, ${pose ? `clip « ${meta.pose.clip} »` : 'sans clip'}`);
      writeFileSync(join(OUT, `${c.key}.dsweat`), Buffer.from(r.dsweat));
      writeFileSync(join(OUT, `${c.key}.glb`), Buffer.from(r.glb));
      console.log(`  ${c.key}.glb ${r.glb.length} o, ${c.key}.dsweat ${r.dsweat.length} o — ${r.bake.split('\n').slice(0, 3).join(' · ')}`);
    }
    check('Studio : aucune erreur de page', errors.length === 0, errors.slice(0, 3).join(' | ') || 'aucune');
  } finally {
    if (browser) await browser.close();
    if (srv.pid) { try { execSync(`taskkill /PID ${srv.pid} /T /F`, { stdio: 'ignore' }); } catch { srv.kill(); } }
  }
}

// ------------------------------------------------------------------------------------------- 2. Unreal
function ps(args) {
  const r = spawnSync('powershell', ['-ExecutionPolicy', 'Bypass', '-File', join(ROOT, 'unreal/build.ps1'), ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 });
  return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
}
function bind(name, args) {
  const report = join(OUT, `${name}-bind.json`);
  if (existsSync(report)) writeFileSync(report, '');
  const r = ps(['-Bind', ...args, '-Report', report]);
  let rep = null;
  try { rep = JSON.parse(readFileSync(report, 'utf8').replace(/^﻿/, '')); } catch {}
  return { code: r.code, rep, out: r.out };
}

const ue = {};
function runUnreal() {
  for (const c of CASES) {
    const meshName = c.key === 'clean' ? 'SM_PipelineClean' : `SK_Pipeline${c.key[0].toUpperCase()}${c.key.slice(1)}`;
    const r = bind(c.key, ['-Dsweat', join(OUT, `${c.key}.dsweat`), '-Glb', join(OUT, `${c.key}.glb`), '-Mesh', `${UE_DEST}/${c.key}/${meshName}`, '-Dest', `${UE_DEST}/${c.key}`]);
    ue[c.key] = r.rep;
    const ok = r.code === 0 && r.rep?.ok && r.rep.maxResidualMm <= MAX_RESIDUAL_MM;
    check(`Unreal ${c.label} : liaison ≤ ${MAX_RESIDUAL_MM} mm`, ok, r.rep ? (r.rep.ok
      ? `${r.rep.meshClass}, échelle ${r.rep.scale}, résidu max ${r.rep.maxResidualMm.toFixed(4)} mm, écart d'UV ${Number(r.rep.uvMismatch).toPrecision(3)}, ${r.rep.ties} ex aequo, canal ${r.rep.uvChannel}, cycles ${r.rep.poseCycles}${r.rep.anim ? `, clip ${r.rep.anim}` : ''}`
      : r.rep.error) : `code ${r.code}, sans rapport\n${r.out.slice(-1500)}`);
  }
  // erreurs volontaires : la liaison doit être refusée, le message doit désigner le maillage ou le canal
  const errors = [];
  if (ue.clean?.ok && ue.atlas?.ok) {
    errors.push({ key: 'wrong-mesh', label: 'mauvais modèle', args: ['-Dsweat', ue.clean.asset.split('.')[0], '-Mesh', ue.atlas.mesh.split('.')[0], '-Binding', `${UE_DEST}/errors/DSB_WrongMesh`],
      expect: [ue.atlas.mesh.split('.').pop(), 'résidu'] });
    errors.push({ key: 'no-uv1', label: "canal d'UV absent", args: ['-Dsweat', ue.atlas.asset.split('.')[0], '-Glb', CHAR_FOLDED, '-Mesh', `${UE_DEST}/errors/SK_PipelineNoUV1`, '-Binding', `${UE_DEST}/errors/DSB_NoUV1`],
      expect: ['SK_PipelineNoUV1', "canal d'UV 1"] });
  }
  if (ue.clean?.ok) {
    const dec = join(OUT, 'clean-decimated.glb');
    console.log(variant(join(OUT, 'clean.glb'), '--decimate 6', dec));
    errors.push({ key: 'decimated', label: 'modèle décimé', args: ['-Dsweat', ue.clean.asset.split('.')[0], '-Glb', dec, '-Mesh', `${UE_DEST}/errors/SM_PipelineDecimated`, '-Binding', `${UE_DEST}/errors/DSB_Decimated`],
      expect: ['SM_PipelineDecimated', 'résidu'] });
  }
  for (const e of errors) {
    const r = bind(e.key, e.args);
    const msg = r.rep?.error ?? '';
    check(`Unreal erreur « ${e.label} » refusée, message explicite`, r.code !== 0 && r.rep && !r.rep.ok && e.expect.every((w) => msg.includes(w)), msg || `code ${r.code}\n${r.out.slice(-800)}`);
  }
  if (errors.length < 3) check('Unreal : trois erreurs volontaires jouées', false, `${errors.length} seulement (cas valides en échec)`);
}

function runShots() {
  for (const c of CASES) {
    const rep = ue[c.key];
    if (!rep?.ok) continue;
    const r = ps(['-Shots', '-Binding', rep.binding.split('.')[0]]);
    const lines = r.out.split('\n').filter((l) => /LogDropSweatShot/.test(l)).map((l) => l.replace(/^.*LogDropSweatShot: (Display: )?/, '').trim());
    const counts = lines.filter((l) => l.startsWith('capture ')).map((l) => Number((l.match(/\((\d+) gouttes\)/) ?? [])[1] ?? 0));
    check(`Unreal ${c.label} : captures`, r.code === 0 && counts.length >= 3 && counts.every((n) => n > 0), `${counts.join(' / ')} gouttes ; ${lines.find((l) => l.startsWith('liaison ')) ?? ''}`);
  }
}

// ------------------------------------------------------------------------------------------- 3. consommateur Web
async function runWeb() {
  const run = (cmd, cwd) => execSync(cmd, { cwd, stdio: 'inherit' });
  run('pnpm --filter @drop-sweat/three build', ROOT);
  run(`pnpm --filter @drop-sweat/three pack --pack-destination "${CONSUMER}"`, ROOT);
  const pub = join(CONSUMER, 'public/pipeline');
  mkdirSync(pub, { recursive: true });
  for (const c of CASES) for (const ext of ['glb', 'dsweat']) copyFileSync(join(OUT, `${c.key}.${ext}`), join(pub, `${c.key}.${ext}`));
  run('pnpm install --ignore-workspace --force', CONSUMER);
  run('pnpm run typecheck', CONSUMER);
  run('pnpm run build', CONSUMER);
  const dist = join(CONSUMER, 'dist');
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.glb': 'model/gltf-binary', '.dsweat': 'application/octet-stream' };
  const server = createServer((req, res) => {
    const rel = (req.url || '/').split('?')[0].slice(1) || 'index.html';
    const f = resolve(dist, rel);
    if (!f.startsWith(dist) || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': MIME[extname(f)] || 'application/octet-stream' });
    createReadStream(f).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch({ headless: true, channel: 'chrome', args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'] });
  try {
    for (const mode of ['webgpu', 'webgl2']) for (const c of CASES) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      await page.goto(`${base}index.html?pair=pipeline/${c.key}.glb,pipeline/${c.key}.dsweat${mode === 'webgl2' ? '&webgl=1' : ''}`);
      try {
        await page.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
      } catch {
        check(`Web ${mode} ${c.label} : relecture`, false, `page non prête : ${errors.join(' | ') || 'délai dépassé'}`);
        await page.close();
        continue;
      }
      const r = await page.evaluate(async (loop) => {
        const p = window.__pair;
        await p.seek(loop * 0.45);
        await p.advance(0.5);
        return { backend: p.backend, meta: p.meta, warnings: p.warnings, snap: p.snapshot() };
      }, LOOP_S);
      await page.screenshot({ path: join(OUT, `web-${c.key}-${mode}.png`) });
      const ok = r.backend === mode && r.meta.bindGapMm <= MAX_RESIDUAL_MM && r.snap.instances > 0 && errors.length === 0 && r.warnings.length === 0
        && (c.key !== 'anim' || r.meta.pose) && (c.key !== 'atlas' || r.meta.uvChannel === 1);
      check(`Web ${mode} ${c.label} : relecture`, ok, `${r.backend}, écart ${r.meta.bindGapMm} mm, ${r.snap.instances} gouttes, canal ${r.meta.uvChannel}, clip ${r.meta.clip ?? '-'}${r.meta.pose ? ' (suivi)' : ''}${errors.length ? `, erreurs : ${errors.join(' | ')}` : ''}${r.warnings.length ? `, avertissements : ${r.warnings.join(' | ')}` : ''}`);
      await page.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
}

if (!skip('studio')) await runStudio();
if (!skip('ue')) runUnreal();
if (!skip('shots') && !skip('ue')) runShots();
if (!skip('web')) await runWeb();
writeFileSync(join(OUT, 'report.json'), JSON.stringify({ createdAt: new Date().toISOString(), cases: CASES.map((c) => c.key), unreal: ue, checks }, null, 2) + '\n');
const failed = checks.filter((c) => !c.ok);
console.log(`\nParcours : ${checks.length - failed.length}/${checks.length} contrôles réussis (${join(OUT, 'report.json')})`);
process.exit(failed.length ? 1 : 0);

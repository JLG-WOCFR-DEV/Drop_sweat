// Recette Playwright 6.1a (PLAN §14.3) : fiabilité des liaisons Tweakpane, bornes des préréglages,
// révision / annulation / obsolescence / erreur / rechargement GLB homonyme et décodage du .dsweat produit.
import { execSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { decodeDsweat, parseMeta } from '../../packages/format/src/index.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const PORT = 5193;

function assert(cond, msg) {
  if (!cond) throw new Error(`ECHEC 6.1a : ${msg}`);
}

const srv = spawn('pnpm', ['--filter', 'studio', 'dev', '--port', String(PORT), '--strictPort'], {
  cwd: ROOT,
  shell: true,
  stdio: ['ignore', 'pipe', 'pipe'],
});

async function waitForServer(url, timeoutMs = 25000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Studio non joignable sur ${url}`);
}

let browser;
try {
  const baseUrl = `http://localhost:${PORT}/?scene=sphere&preset=sweat`;
  await waitForServer(baseUrl);
  browser = await chromium.launch({
    headless: true,
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });

  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => Boolean(window.__ready && window.__studio), null, { timeout: 30000 });

  // 1) Passer de sweat -> dew -> leafRain, vérifier les bornes des préréglages (120 000 sites/m², angle 115°)
  const presetChecks = await page.evaluate(() => {
    const s = window.__studio;
    const out = {};
    out.sweat = { siteDensity: s.getSimParams().siteDensity, contactAngle: s.getSimParams().contactAngle };
    s.applyPreset('dew');
    out.dew = { siteDensity: s.getSimParams().siteDensity, contactAngle: s.getSimParams().contactAngle };
    s.applyPreset('leafRain');
    out.leafRain = { siteDensity: s.getSimParams().siteDensity, contactAngle: s.getSimParams().contactAngle };
    // Modifier un curseur après changement de preset (vérifie la conservation d'identité de params)
    s.params.pinRadius = 2.75;
    // Simuler un événement change sur le panneau en poussant dans le solveur comme le fait Tweakpane
    const slider = document.querySelectorAll('input[type="text"]');
    return { out, sliderCount: slider.length };
  });
  assert(presetChecks.out.dew.siteDensity === 120000, `dew.siteDensity=${presetChecks.out.dew.siteDensity} != 120000`);
  assert(presetChecks.out.leafRain.contactAngle === 115, `leafRain.contactAngle=${presetChecks.out.leafRain.contactAngle} != 115`);
  console.log('PASS presets:', JSON.stringify(presetChecks.out));

  // Vérifier les liaisons Tweakpane réelles sur le DOM : changer preset via le <select>, modifier pinRadius + réfraction après changement de scène
  const bindingCheck = await page.evaluate(async () => {
    const s = window.__studio;
    // Sélectionner 'dew' via le <select> Tweakpane
    const selects = Array.from(document.querySelectorAll('select'));
    const presetSelect = selects.find((el) => Array.from(el.options).some((o) => o.value === 'rosée'));
    if (!presetSelect) throw new Error('select preset introuvable');
    presetSelect.value = 'rosée';
    presetSelect.dispatchEvent(new Event('change', { bubbles: true }));
    const dewDensity = s.getSimParams().siteDensity;

    // Passer sur 'leafRain' via le <select>
    presetSelect.value = 'pluie sur feuille';
    presetSelect.dispatchEvent(new Event('change', { bubbles: true }));
    const leafAngle = s.getSimParams().contactAngle;

    // Changer de scène (sphere -> plane) via le <select>
    const sceneSelect = selects.find((el) => Array.from(el.options).some((o) => o.value === 'plan incliné'));
    if (!sceneSelect) throw new Error('select scene introuvable');
    sceneSelect.value = 'plan incliné';
    sceneSelect.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 200));

    // Régler la réfraction via l'objet lié au curseur Aspect
    s.aspect.refract = 2.25;
    s.syncAspect();
    const matAfterScene = s.getMaterialUniforms();

    // Retour à sphere + sweat courte boucle (5 s) pour tester les bakes rapidement
    sceneSelect.value = 'sphère';
    sceneSelect.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 200));
    s.applyPreset('sweat');
    s.params.loopDuration = 5;
    s.params.maxDrops = 600;
    s.rebuildSim();
    // Vérifier que la réfraction survit au changement de scène !
    const matPersisted = s.getMaterialUniforms();
    return { dewDensity, leafAngle, matAfterScene, matPersisted };
  });
  assert(bindingCheck.dewDensity === 120000, `DOM select dew density=${bindingCheck.dewDensity}`);
  assert(bindingCheck.leafAngle === 115, `DOM select leafRain angle=${bindingCheck.leafAngle}`);
  assert(Math.abs(bindingCheck.matAfterScene.refract - 2.25) < 1e-4, `refract after scene=${bindingCheck.matAfterScene.refract}`);
  assert(Math.abs(bindingCheck.matPersisted.refract - 2.25) < 1e-4, `refract persisted=${bindingCheck.matPersisted.refract}`);
  console.log('PASS bindings:', JSON.stringify(bindingCheck));

  // 2) Modifier le masque pendant un calcul -> le résultat tardif ne peut pas passer en 'prêt'
  const midMaskCheck = await page.evaluate(async () => {
    const s = window.__studio;
    s.startBake();
    const during = s.getBakeStatus();
    s.setMaskFraction(0.5);
    const afterMask = s.getBakeStatus();
    const dlDisabled = s.isDownloadDisabled();
    await new Promise((r) => setTimeout(r, 300));
    const afterWait = s.getBakeStatus();
    return { during, afterMask, dlDisabled, afterWait };
  });
  assert(midMaskCheck.during === 'en cours', `status during=${midMaskCheck.during}`);
  assert(midMaskCheck.afterMask !== 'prêt' && midMaskCheck.dlDisabled === true, `midMaskCheck=${JSON.stringify(midMaskCheck)}`);
  console.log('PASS mid-bake mask invalidation:', JSON.stringify(midMaskCheck));

  // 3) Provoquer une erreur contrôlée -> statut 'échec', téléchargement désactivé
  const errCheck = await page.evaluate(async () => {
    const s = window.__studio;
    s.startBake({ forceError: 'erreur test 6.1a' });
    const t0 = Date.now();
    while (s.getBakeStatus() === 'en cours' && Date.now() - t0 < 10000) {
      await new Promise((r) => setTimeout(r, 50));
    }
    return { status: s.getBakeStatus(), dlDisabled: s.isDownloadDisabled(), msg: s.state.bake };
  });
  assert(errCheck.status === 'échec', `errCheck status=${errCheck.status}`);
  assert(errCheck.dlDisabled === true, 'download should be disabled on error');
  console.log('PASS error state:', JSON.stringify({ status: errCheck.status, dlDisabled: errCheck.dlDisabled }));

  // 4) Relancer un bake propre, vérifier 'prêt', mouvement de caméra ne rend pas obsolète, puis décoder le .dsweat
  const bakeRes = await page.evaluate(async () => {
    const s = window.__studio;
    s.setMaskFraction(1);
    s.startBake();
    const t0 = Date.now();
    while (s.getBakeStatus() === 'en cours' && Date.now() - t0 < 60000) {
      await new Promise((r) => setTimeout(r, 100));
    }
    const statusAfterBake = s.getBakeStatus();
    const filename = s.getBakeFilename();
    const dlDisabled = s.isDownloadDisabled();
    const fpBeforeCam = s.getCurrentFingerprint();
    s.setCam('side');
    s.aspect.refract = 1.6;
    s.syncAspect();
    const fpAfterCam = s.getCurrentFingerprint();
    const statusAfterCam = s.getBakeStatus();
    const bytes = s.getBakedBytes();

    // Changer un paramètre -> devient obsolète et désactive l'export
    s.params.pinRadius = 3.1;
    s.refreshBakeStatus();
    const statusAfterParam = s.getBakeStatus();
    const dlDisabledAfterParam = s.isDownloadDisabled();
    return { statusAfterBake, filename, dlDisabled, fpBeforeCam, fpAfterCam, statusAfterCam, statusAfterParam, dlDisabledAfterParam, bytes };
  });
  assert(bakeRes.statusAfterBake === 'prêt', `statusAfterBake=${bakeRes.statusAfterBake}`);
  assert(bakeRes.dlDisabled === false, 'download should be enabled when prêt');
  assert(bakeRes.filename === 'sphere-sweat-s1-1024.dsweat', `unexpected filename=${bakeRes.filename}`);
  assert(bakeRes.fpBeforeCam === bakeRes.fpAfterCam, 'camera/aspect must not change fingerprint');
  assert(bakeRes.statusAfterCam === 'prêt', `camera move made bake stale: ${bakeRes.statusAfterCam}`);
  assert(bakeRes.statusAfterParam === 'obsolète' && bakeRes.dlDisabledAfterParam === true, 'param change must stale bake');
  assert(Array.isArray(bakeRes.bytes) && bakeRes.bytes.length > 100, 'exported bytes missing');

  const decoded = decodeDsweat(new Uint8Array(bakeRes.bytes));
  const meta = parseMeta(decoded);
  assert(meta.loopDuration === 5, `decoded loopDuration=${meta.loopDuration} != 5`);
  assert(decoded.tracks.count > 0, `decoded tracks=${decoded.tracks.count}`);
  console.log('PASS bake + camera + stale + decode:', JSON.stringify({
    filename: bakeRes.filename,
    bytes: bakeRes.bytes.length,
    tracks: decoded.tracks.count,
    loopDuration: meta.loopDuration,
  }));

  // 5) Charger un GLB puis un autre GLB portant le MÊME nom -> empreinte différente
  const charBytes = Array.from(readFileSync(resolve(ROOT, 'tools/character/out/character.glb')));
  const ledgeBytes = Array.from(readFileSync(resolve(ROOT, 'examples/minimal/public/ledge.glb')));
  const glbCheck = await page.evaluate(async ({ charBytes, ledgeBytes }) => {
    const s = window.__studio;
    await s.loadGlbBytes('same-name.glb', charBytes);
    const fp1 = s.getCurrentFingerprint();
    await s.loadGlbBytes('same-name.glb', ledgeBytes);
    const fp2 = s.getCurrentFingerprint();
    return { fp1, fp2 };
  }, { charBytes, ledgeBytes });
  assert(glbCheck.fp1 !== glbCheck.fp2, `same-name GLB collision: ${glbCheck.fp1} === ${glbCheck.fp2}`);
  console.log('PASS same-name GLB fingerprint change:', JSON.stringify(glbCheck));

  // Ignore the intentional console.error from forceError test
  const unexpectedErrors = errors.filter((e) => !e.includes('erreur test 6.1a'));
  assert(unexpectedErrors.length === 0, `unexpected browser errors: ${unexpectedErrors.join('; ')}`);
  console.log('ALL 6.1a PLAYWRIGHT CHECKS PASSED');
} finally {
  if (browser) await browser.close();
  if (srv.pid) {
    try { execSync(`taskkill /PID ${srv.pid} /T /F`, { stdio: 'ignore' }); } catch { srv.kill(); }
  }
}

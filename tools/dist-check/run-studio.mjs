// Contrôles du Studio en navigateur sans fenêtre (bilan du 22 décembre 2026) : fichiers absents, abîmés ou inconnus,
// chargements concurrents, boucle déposée, lumière d'un nœud tourné, export, textures libérées.
//   node tools/dist-check/run-studio.mjs [--port 5194]
// La recette des bakes est dans test-studio-61a.mjs.
import { execSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const ROOT = resolve(import.meta.dirname, '../..');
const at = process.argv.indexOf('--port');
const PORT = at > 0 ? Number(process.argv[at + 1]) : 5194;
const BASE = `http://localhost:${PORT}/`;
const srv = spawn('pnpm', ['--filter', 'studio', 'dev', '--port', String(PORT), '--strictPort'], { cwd: ROOT, shell: true, stdio: 'ignore' });

/** même glb, nœud du maillage tourné de 90° autour de Z (paquet glTF binaire réécrit) */
function rotatedGlb(bytes) {
  const jsonLen = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.subarray(20, 20 + jsonLen).toString('utf8'));
  for (const n of json.nodes) if (n.mesh !== undefined) n.rotation = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
  let text = Buffer.from(JSON.stringify(json));
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const head = Buffer.from(bytes.subarray(0, 20)), rest = bytes.subarray(20 + jsonLen);
  head.writeUInt32LE(20 + text.length + rest.length, 8);
  head.writeUInt32LE(text.length, 12);
  return Buffer.concat([head, text, rest]);
}

const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'ok    ' : 'ÉCHEC '} ${name}${detail ? ` : ${detail}` : ''}`); };

let browser;
try {
  for (let i = 0; i < 100; i++) { try { if ((await fetch(BASE)).ok) break; } catch { /* serveur en cours de démarrage */ } await new Promise((r) => setTimeout(r, 250)); }
  browser = await chromium.launch({ headless: true, channel: 'chrome', args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
  const open = async (query) => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(BASE + query);
    const ready = await page.waitForFunction(() => Boolean(window.__ready && window.__studio), null, { timeout: 30000 }).then(() => true, () => false);
    return { page, errors, ready };
  };
  const notice = (page) => page.evaluate(() => { const n = document.getElementById('notice'); return n && !n.hidden ? { kind: n.dataset.kind, text: n.textContent } : null; });
  const file = (p) => readFileSync(resolve(ROOT, p));
  const ledge = file('examples/minimal/public/ledge.glb'), character = file('tools/character/out/character.glb');
  const loop = file('examples/minimal/public/ledge-storm.dsweat');

  await Promise.all([
    (async () => {
      const { page, errors, ready } = await open('?scene=glb&glb=/absent.glb');
      const n = ready && await notice(page), s = ready && await page.evaluate(() => window.__studio.getSupport());
      check('glb absent au démarrage : le Studio s\'ouvre et le dit', ready && n?.kind === 'error' && s.scene === 'sphere' && !errors.length, ready ? n?.text : errors[0]);
      await page.close();
    })(),
    (async () => {
      const { page, errors, ready } = await open('?dsweat=/absent.dsweat');
      const n = ready && await notice(page);
      check('boucle absente au démarrage : le Studio s\'ouvre et le dit', ready && n?.kind === 'error' && !errors.length, ready ? n?.text : errors[0]);
      await page.close();
    })(),
    (async () => {
      const { page, errors } = await open('?scene=ledge&preset=storm');
      const send = (name, bytes) => page.evaluate(([n, b]) => window.__studio.openFile(n, b), [name, Array.from(bytes)]);
      const support = () => page.evaluate(() => window.__studio.getSupport());

      await send('photo.png', Buffer.from('x'));
      check('type inconnu refusé avec un message', (await notice(page))?.kind === 'error', (await notice(page))?.text);
      await send('casse.glb', Buffer.from('pas un glb'));
      check('glb illisible : support conservé', (await support()).scene === 'ledge' && (await notice(page))?.kind === 'error', (await notice(page))?.text);

      // boucle déposée : jouée ; la même tronquée : refusée, la première continue
      await send('ledge.glb', ledge);
      await send('ledge-storm.dsweat', loop);
      const playing = () => page.evaluate(() => ({ src: window.__studio.state.source, info: window.__studio.state.bake }));
      const a = await playing(), na = await notice(page);
      check('boucle déposée : jouée sur son support', a.src === 'file' && na?.kind === 'info', na?.text);
      await send('tronque.dsweat', loop.subarray(0, loop.length >> 1));
      const b = await playing();
      check('boucle tronquée refusée, la précédente continue', b.info === a.info && (await notice(page))?.kind === 'error', (await notice(page))?.text);
      await send('character.glb', character);
      await send('ledge-storm.dsweat', loop);
      check('boucle d\'un autre support : signalée', /calculée sur un support/.test((await notice(page))?.text ?? ''), (await notice(page))?.text);

      // deux chargements lancés ensemble, puis une scène de test pendant un chargement : la dernière demande gagne
      const race = await page.evaluate(async ([c, l]) => {
        const s = window.__studio;
        await Promise.all([s.openFile('character.glb', c), s.openFile('ledge.glb', l)]);
        const first = s.getSupport();
        const pending = s.openFile('character.glb', c);
        s.state.scene = 'sphere';
        await Promise.all([pending, s.rebuildScene()]);
        return { first, second: s.getSupport() };
      }, [Array.from(character), Array.from(ledge)]);
      check('chargements concurrents : la dernière demande gagne', race.first.file === 'ledge.glb' && race.second.scene === 'sphere' && race.second.file === null, JSON.stringify(race));

      // nœud tourné : lumière dans le repère du support
      await send('tourne.glb', rotatedGlb(ledge));
      await page.waitForTimeout(200);
      const dir = await page.evaluate(() => [window.__studio.getLightDir(), window.__studio.getExpectedLightDir()]);
      const gap = Math.max(...dir[0].map((v, k) => Math.abs(v - dir[1][k])));
      check('nœud tourné : lumière des gouttes dans le repère du support', gap < 1e-5, `écart ${gap.toExponential(1)}`);
      const attrs = await page.evaluate(() => window.__studio.exportedAttributes());
      check('export glb : aucun attribut propre au Studio', attrs && !attrs.some((n) => /ds(Mask|Frost)/i.test(n)), attrs?.join(', '));

      // reconstructions répétées : les textures d'humidité et de masque sont rendues
      const tex = await page.evaluate(async () => {
        const s = window.__studio, frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        s.state.scene = 'sphere';
        await s.rebuildScene(); await frame();
        const out = [s.getSupport().textures];
        for (let i = 0; i < 12; i++) { s.rebuildSim(); await frame(); }
        out.push(s.getSupport().textures);
        for (let i = 0; i < 4; i++) { s.setMaskFraction(0.5); await s.rebuildScene(); await frame(); s.setMaskFraction(1); await frame(); }
        out.push(s.getSupport().textures);
        return out;
      });
      check('12 reconstructions du solveur puis 4 scènes : textures stables', tex[1] <= tex[0] && tex[2] <= tex[0] + 1, tex.join(' → '));
      check('aucune erreur de page', errors.length === 0, errors[0]);
      await page.close();
    })(),
    (async () => {
      // panneau : l'essentiel visible à 1280 × 720, unités lisibles, contrôles sans objet cachés, clavier
      const { page, errors } = await open('?scene=ledge&preset=storm&p=' + encodeURIComponent('{"loopDuration":3,"maxDrops":400}'));
      const seen = (text) => page.evaluate((t) => {
        const el = [...document.querySelectorAll('.tp-btnv_t, .tp-lblv_l, .tp-fldv_t')].find((e) => e.textContent.trim() === t);
        if (!el) return 'absent';
        const r = el.getBoundingClientRect();
        return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight ? 'visible' : 'caché';
      }, text);
      const first = await Promise.all(['support', 'ambiance', 'état', 'Baker la boucle', 'Télécharger .dsweat', 'Diagnostic'].map(seen));
      check('1280 × 720 : support, ambiance et bake visibles sans défiler', first.every((v) => v === 'visible'), first.join(', '));
      const other = await Promise.all(['animation', 'inclinaison (°)', 'affichage', 'Annuler le bake'].map(seen));
      check('contrôles sans objet cachés (glb, plan, fichier, annulation)', other.every((v) => v !== 'visible'), other.join(', '));

      await page.locator('.tp-fldv_t', { hasText: 'Réglages (nouveau bake)' }).click();
      await page.locator('.tp-fldv_t', { hasText: 'Traînées' }).click();
      const film = page.locator('.tp-lblv', { hasText: 'film (µm)' }).locator('input[type="text"]');
      const shown = await film.inputValue();
      const state = () => page.evaluate(() => ({ film: window.__studio.params.filmThickness, bake: window.__studio.getBakeStatus(), hud: document.getElementById('hud-bake').textContent, playing: window.__studio.state.playing, fp: window.__studio.getCurrentFingerprint() }));

      // bake au clavier, alors que le dernier clic était sur un dossier du panneau
      await page.keyboard.press('b');
      await page.waitForFunction(() => window.__studio.getBakeStatus() !== 'en cours', null, { timeout: 60000 });
      await page.waitForTimeout(300);
      const done = await state();
      await film.fill('12.5'); await film.press('Enter');
      const changed = await state();
      await film.fill('8'); await film.press('Enter');
      const back = await state();
      check('film affiché en µm, écrit en mètres', Number(shown) === 8 && changed.film === 1.25e-5, `${shown} µm, puis ${changed.film} m`);
      check('touche B : bake ; réglage changé : obsolète ; remis : prêt, même empreinte', done.bake === 'prêt' && /prêt/.test(done.hud) && changed.bake === 'obsolète' && back.bake === 'prêt' && back.fp === done.fp, `${done.bake}, ${changed.bake}, ${back.bake}`);
      check('fichier baké : choix d\'affichage proposé', (await page.locator('.tp-lblv_l', { hasText: 'affichage' }).isVisible()));

      // une lettre tapée dans un champ n'est pas un raccourci ; ailleurs, si
      await film.focus(); await page.keyboard.press(' ');
      const typing = (await state()).playing;
      await page.locator('#view').click({ position: { x: 200, y: 300 } });
      await page.evaluate(() => document.activeElement?.blur());
      await page.keyboard.press(' ');
      const paused = (await state()).playing;
      await page.keyboard.press('?');
      check('raccourcis : espace met en pause hors saisie, ? montre l\'aide', typing === true && paused === false && await page.locator('#help').isVisible());

      const scale = await page.evaluate(async () => {
        const s = window.__studio;
        [...document.querySelectorAll('.tp-fldv_t')].find((e) => /Taille/.test(e.textContent)).closest('button').click();
        await new Promise((r) => setTimeout(r, 500));
        [...document.querySelectorAll('.tp-btnv_t')].find((e) => /Voir à cette/.test(e.textContent)).closest('button').click();
        await new Promise((r) => setTimeout(r, 300));
        const { distance, fov, width } = s.gameView;
        const game = width / (2 * distance * Math.tan(fov * Math.PI / 360)), here = innerHeight / (2 * s.getCameraDistance() * Math.tan(35 * Math.PI / 360));
        return { report: s.gameView.report, ratio: here / game };
      });
      check('taille à l\'écran : bilan et vue à la même échelle que le jeu', /px/.test(scale.report) && Math.abs(scale.ratio - 1) < 0.01, scale.report.split('\n').join(' ; '));
      // matière du support : préréglage appliqué au matériau, gardé après une reconstruction, puis rendu au support
      await page.locator('.tp-fldv_t', { hasText: 'Aspect (immédiat)' }).click();
      const matiere = page.locator('.tp-lblv', { hasText: 'matière' }).locator('select').first();
      const look = () => page.evaluate(() => window.__studio.getMaterialUniforms().host);
      const before = await look();
      await matiere.selectOption({ label: 'pierre calcaire' });
      const stone = await look();
      await page.evaluate(() => window.__studio.rebuildScene());
      await page.waitForFunction(() => window.__studio.getMaterialUniforms().host, null, { timeout: 20e3 });
      const kept = await look();
      await matiere.selectOption({ label: 'celle du support' });
      check('matière du support : appliquée, gardée après reconstruction, rendue', stone === '0.85 0.55 4 0.15' && kept === stone && (await look()) === before, `${before} → ${stone} → ${await look()}`);
      // valeurs posées par le programme, hors du pas des curseurs : le panneau les montre sans les arrondir ni rien relancer
      const byCode = await page.evaluate(async () => {
        const s = window.__studio, seen = () => [s.state.support, s.aspect.porosity, s.params.growthRate, s.state.preset, s.getCameraDistance().toFixed(4)].join(' ');
        s.state.support = 'plaster'; s.state.preset = 'dew'; s.state.scene = 'can'; s.aspect.porosity = 1 / 3; s.params.growthRate = 1 / 3e9;
        const before = seen();
        await new Promise((r) => setTimeout(r, 800));
        return [before, seen(), s.getSupport().scene];
      });
      check('panneau rafraîchi : aucune valeur réécrite, aucune action relancée', byCode[0] === byCode[1], byCode.join(' → '));
      check('panneau : aucune erreur de page', errors.length === 0, errors[0]);
      await page.close();
    })(),
  ]);
} finally {
  await browser?.close();
  if (srv.pid) { try { execSync(`taskkill /PID ${srv.pid} /T /F`, { stdio: 'ignore' }); } catch { srv.kill(); } }
}
const failed = results.filter((ok) => !ok).length;
console.log(`Studio : ${results.length - failed}/${results.length}`);
process.exit(failed ? 1 : 0);

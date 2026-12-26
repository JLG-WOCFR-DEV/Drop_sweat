// Contrôles du Studio en navigateur sans fenêtre (bilan du 22 décembre 2026) : fichiers absents, abîmés ou inconnus,
// chargements concurrents, boucle déposée, lumière d'un nœud tourné, export, textures libérées.
//   node tools/dist-check/run-studio.mjs [--port 5194] [--reprises]   (--reprises : seulement les contrôles du lot 6.9e)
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

/** même glb, description JSON changée (paquet glTF binaire réécrit) */
function editGlb(bytes, edit) {
  const jsonLen = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.subarray(20, 20 + jsonLen).toString('utf8'));
  edit(json);
  let text = Buffer.from(JSON.stringify(json));
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const head = Buffer.from(bytes.subarray(0, 20)), rest = bytes.subarray(20 + jsonLen);
  head.writeUInt32LE(20 + text.length + rest.length, 8);
  head.writeUInt32LE(text.length, 12);
  return Buffer.concat([head, text, rest]);
}
/** nœud du maillage tourné de 90° autour de Z */
const rotatedGlb = (bytes) => editGlb(bytes, (j) => { for (const n of j.nodes) if (n.mesh !== undefined) n.rotation = [0, 0, Math.SQRT1_2, Math.SQRT1_2]; });
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
/** texture ajoutée : son écriture laisse passer des images de l'écran pendant l'export */
const texturedGlb = (bytes) => editGlb(bytes, (j) => {
  j.images = [{ uri: PIXEL }]; j.textures = [{ source: 0 }];
  j.materials[0].pbrMetallicRoughness.baseColorTexture = { index: 0 };
});
/** assez d'os pour que Three.js les range dans une texture, et non dans un tampon */
const manyBonesGlb = (bytes) => editGlb(bytes, (j) => {
  const skin = j.skins[0], root = j.nodes[skin.joints[0]];
  delete skin.inverseBindMatrices;
  root.children = [...(root.children ?? [])];
  while (skin.joints.length < 1100) { root.children.push(j.nodes.length); skin.joints.push(j.nodes.length); j.nodes.push({ name: `os${j.nodes.length}` }); }
});

const b64 = (bytes) => Buffer.from(bytes).toString('base64');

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
    // fichiers passés en base64 : un tableau de nombres prenait 35 s pour 5 Mo
    await page.addInitScript(() => { window.__bin = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); });
    await page.goto(BASE + query);
    const ready = await page.waitForFunction(() => Boolean(window.__ready && window.__studio), null, { timeout: 30000 }).then(() => true, () => false);
    return { page, errors, ready };
  };
  /** trois images dessinées : la page a posé lumière et textures du support affiché, même sur une machine chargée */
  const drawn = (page) => page.evaluate(async () => { for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame); });
  const notice = (page) => page.evaluate(() => { const n = document.getElementById('notice'); return n && !n.hidden ? { kind: n.dataset.kind, text: n.textContent } : null; });
  const file = (p) => readFileSync(resolve(ROOT, p));
  const ledge = file('examples/minimal/public/ledge.glb'), character = file('tools/character/out/character.glb');
  const loop = file('examples/minimal/public/ledge-storm.dsweat');

  const reprises = async () => {
    // fichiers et reprises (lot 6.9e)
    const { page, errors } = await open('?scene=ledge&preset=storm&mask=z%2B&p=' + encodeURIComponent('{"loopDuration":3,"maxDrops":400}'));
    const send = (name, bytes) => page.evaluate(([n, b]) => window.__studio.openFile(n, __bin(b)), [name, b64(bytes)]);
    const status = () => page.evaluate(() => window.__studio.getBakeStatus());
    const baked = () => page.waitForFunction(() => window.__studio.getBakeStatus() !== 'en cours', null, { timeout: 20000 }).then(status, () => 'jamais fini');
    const row = (label) => page.locator('.tp-lblv', { has: page.locator('.tp-lblv_l', { hasText: new RegExp(`^${label}$`) }) }).first();

    const flat = await page.evaluate(async () => { const s = window.__studio; s.state.scene = 'plane'; await s.rebuildScene(); return window.__mask.coverage(); });
    check('masque le long d\'un axe sans épaisseur : émet partout, et le dit', flat === 1 && /z\+/.test((await notice(page))?.text ?? ''), `${flat}, ${(await notice(page))?.text}`);
    await page.evaluate(async () => { const s = window.__studio; s.state.scene = 'ledge'; await s.rebuildScene(); s.setMaskFraction(1); });

    await page.evaluate(() => window.__studio.startBake());
    await send('casse.dsweat', Buffer.from('illisible'));
    const during = await status(), end = await baked();
    check('boucle illisible pendant un bake : le calcul continue', during === 'en cours' && end === 'prêt', `${during}, ${end}`);

    // givre posé d'un coup, simulation en pause : pris dès l'image suivante, dans le fichier et dans A
    await send('ledge-storm.dsweat', loop);
    const frozen = await page.evaluate(async () => {
      const s = window.__studio, frame = () => new Promise(requestAnimationFrame);
      window.__live.step(300);
      s.keepAsReference(); s.state.playing = false;
      for (let i = 0; i < 5; i++) await frame();
      const before = s.getFrozen();
      s.state.frost = 1; await frame();
      const after = s.getFrozen();
      s.state.frost = 0; s.state.playing = true;
      return [before, after];
    });
    check('givre pris à l\'image même, dans le fichier et dans A', frozen[0].every((n) => n === 0) && frozen[1].every((n) => n > 0), frozen.map((v) => v.join(' et ')).join(' → '));

    const choice = row('affichage'), seen = [await choice.isVisible()];
    await choice.locator('select').selectOption({ label: 'simulation' });
    await page.evaluate(() => window.__studio.rebuildSim());
    seen.push(await choice.isVisible());
    check('fichier ouvert, simulation affichée : on peut revenir au fichier', seen.every(Boolean), seen.join(', '));
    await page.evaluate(async (b) => { const s = window.__studio; await s.openFile('ledge-storm.dsweat', __bin(b)); s.state.showBaked = true; s.state.scene = 'can'; await s.rebuildScene(); }, b64(loop));
    const next = await page.evaluate(() => { const { source, showBaked, bake } = window.__studio.state; return { source, showBaked, bake }; });
    check('autre support : le panneau ne parle plus de l\'ancien fichier', next.source === 'live' && !next.showBaked && next.bake === 'aucun bake' && !await choice.isVisible(), JSON.stringify(next));

    // même nom, autre contenu : Ctrl+S doit demander un nouveau fichier de projet
    const asked = await page.evaluate(async ([a, b]) => {
      const s = window.__studio, h = await (await navigator.storage.getDirectory()).getFileHandle('homonyme.dsproj.json', { create: true });
      let n = 0;
      window.showSaveFilePicker = async () => { n++; return h; };
      const save = async () => {
        document.getElementById('notice').textContent = '';
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, cancelable: true, bubbles: true }));
        for (let i = 0; i < 250 && !/nregistré/.test(document.getElementById('notice').textContent); i++) await new Promise((r) => setTimeout(r, 20));
        return n;
      };
      const out = [];
      for (const model of [a, a, b]) { await s.openFile('homonyme.glb', __bin(model)); out.push(await save()); }
      return out;
    }, [b64(ledge), b64(rotatedGlb(ledge))]);
    check('modèle de même nom, autre contenu : le projet du premier n\'est pas réécrit', asked.join() === '1,1,2', `fenêtre ouverte ${asked.join(', puis ')} fois`);

    // export pendant l'animation : la pose de repos, la même à chaque fois
    await send('texture.glb', texturedGlb(character));
    const nodes = await page.evaluate(async () => {
      const out = new Set(), s = window.__studio;
      for (let i = 0; i < 4; i++) {
        const b = new Uint8Array(await window.__exportGlb()), v = new DataView(b.buffer);
        out.add(JSON.stringify(JSON.parse(new TextDecoder().decode(b.subarray(20, 20 + v.getUint32(12, true)))).nodes));
        await new Promise((r) => setTimeout(r, 150));
      }
      await Promise.all([s.exportedAttributes(), s.exportedAttributes()]);
      return [...out];
    });
    const rest = nodes.length === 1 && JSON.parse(nodes[0]).every((n) => !n.rotation || n.rotation[3] > 0.999999);
    check('export pendant l\'animation : pose de repos, toujours la même', rest, `${nodes.length} pose(s) ${rest ? '' : nodes[0]}`);
    const own = await page.evaluate(() => window.__studio.getDisplayed());
    check('deux exports lancés ensemble : le support garde son matériau et ses gouttes', own, String(own));

    // squelette rangé dans une texture : rendue avec le modèle
    const many = manyBonesGlb(character), textures = [];
    for (let i = 0; i < 4; i++) {
      await send(`os${i}.glb`, many);
      await drawn(page);
      textures.push(await page.evaluate(() => window.__studio.getSupport().textures));
    }
    check('modèle à 1100 os chargé quatre fois : textures stables', Math.max(...textures.slice(2)) <= Math.max(...textures.slice(0, 2)), textures.join(' → '));

    // erreur hors du calcul : le fil du bake ne reste pas en vie
    await page.route(/bakeWorker\.ts/, (r) => r.fulfill({ contentType: 'text/javascript', body: 'setTimeout(() => { throw new Error("essai"); }, 50);' }));
    await page.evaluate(() => window.__studio.startBake());
    const failed = await baked();
    await page.waitForTimeout(300);
    check('erreur du fil de calcul : bake en échec, fil arrêté', failed === 'échec' && page.workers().length === 0, `${failed}, ${page.workers().length} fil(s)`);
    const other = errors.filter((e) => e !== 'essai');
    check('fichiers et reprises : aucune autre erreur de page', other.length === 0, other[0]);
    await page.close();
  };

  if (process.argv.includes('--reprises')) await reprises();
  else {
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
      const send = (name, bytes) => page.evaluate(([n, b]) => window.__studio.openFile(n, __bin(b)), [name, b64(bytes)]);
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
        await Promise.all([s.openFile('character.glb', __bin(c)), s.openFile('ledge.glb', __bin(l))]);
        const first = s.getSupport();
        const pending = s.openFile('character.glb', __bin(c));
        s.state.scene = 'sphere';
        await Promise.all([pending, s.rebuildScene()]);
        return { first, second: s.getSupport() };
      }, [b64(character), b64(ledge)]);
      check('chargements concurrents : la dernière demande gagne', race.first.file === 'ledge.glb' && race.second.scene === 'sphere' && race.second.file === null, JSON.stringify(race));

      // nœud tourné : lumière dans le repère du support
      await send('tourne.glb', rotatedGlb(ledge));
      await drawn(page);
      const gap = await page.evaluate(() => { const s = window.__studio, a = s.getLightDir(), b = s.getExpectedLightDir(); return Math.max(...a.map((v, k) => Math.abs(v - b[k]))); });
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
    (async () => {
      // projet (lot 6.6a) : peindre, baker, enregistrer, recharger la page, rouvrir, rebaker : mêmes octets
      const P = encodeURIComponent('{"loopDuration":3,"maxDrops":400}');
      let { page, errors } = await open(`?preset=storm&p=${P}`);
      const act = {
        send: (name, bytes) => page.evaluate(([n, b]) => window.__studio.openFile(n, __bin(b)), [name, b64(bytes)]),
        bake: async () => {
          await page.evaluate(() => window.__studio.startBake());
          await page.waitForFunction(() => window.__studio.getBakeStatus() !== 'en cours', null, { timeout: 60000 });
          return page.evaluate(() => window.__bakeDigest());
        },
        // tout ce qui se voit ou se bake, sans l'heure
        look: () => drawn(page).then(() => page.evaluate(() => { const s = window.__studio; return JSON.stringify({ fp: s.getCurrentFingerprint(), aspect: s.aspect, uniforms: s.getMaterialUniforms(), cover: window.__mask.coverage(), seed: s.state.seed, support: s.state.support, frost: s.state.frost, file: s.getSupport().file, light: s.getLightDir() }); })),
        cam: () => page.evaluate(() => window.__studio.getCamera()),
      };
      await act.send('corniche.glb', ledge);
      await page.evaluate(() => {
        const s = window.__studio;
        s.state.seed = s.params.seed = 7; s.params.growthRate = 1 / 3e9; s.state.support = 'limestone'; s.aspect.porosity = 1 / 3; s.state.frost = 0.25;
        s.syncAspect(); s.rebuildSim();
        document.getElementById('hud').style.display = 'none';
        window.__mask.setPaint(true);
      });
      // vrai trait de pinceau, puis vue tournée
      await page.mouse.move(560, 360); await page.mouse.down(); await page.mouse.move(700, 380, { steps: 8 }); await page.mouse.up();
      await page.evaluate(() => { window.__mask.state.brushMode = 'erase'; });
      await page.mouse.move(600, 330); await page.mouse.down(); await page.mouse.move(680, 400, { steps: 8 }); await page.mouse.up();
      await page.evaluate(() => { window.__mask.setPaint(false); window.__live.look([0.1, 0.15, 0.4], [0.01, 0.02, 0]); });
      await page.waitForTimeout(400);
      const first = await act.bake(), painted = await page.evaluate(() => window.__mask.coverage()), before = await act.look(), camBefore = await act.cam();
      const text = await page.evaluate(() => window.__studio.saveProject());
      await page.close();
      const errorsA = errors;

      // page neuve, autre préréglage : le projet attend son modèle, refuse un homonyme, puis s'applique
      ({ page, errors } = await open('?scene=ledge'));
      await page.evaluate(() => localStorage.clear());
      const untouched = await act.look();
      await act.send('corniche.dsproj.json', Buffer.from(text));
      const asked = await notice(page);
      check('projet sans son modèle : le demande, rien n\'est appliqué', asked?.kind === 'ask' && /corniche\.glb/.test(asked.text) && await act.look() === untouched, asked?.text);
      await act.send('corniche.glb', rotatedGlb(ledge));
      const refused = await notice(page);
      check('modèle homonyme différent : refusé, rien n\'est appliqué', refused?.kind === 'error' && await act.look() === untouched, refused?.text);
      await act.send('corniche.dsproj.json', Buffer.from(text));
      await act.send('renomme.glb', ledge);
      const opened = await notice(page), after = await act.look(), camAfter = await act.cam();
      check('projet rouvert : mêmes entrées, même aspect, même masque', opened?.kind === 'info' && after === before && painted > 0 && painted < 1, `${opened?.text} masque ${painted}${after === before ? '' : `\n${before}\n${after}`}`);
      const camGap = Math.max(...['position', 'target'].flatMap((k) => camAfter[k].map((v, i) => Math.abs(v - camBefore[k][i]))));
      check('projet rouvert : même caméra', camGap < 1e-6, `écart ${camGap.toExponential(1)} m`);
      const again = await act.bake();
      await page.waitForTimeout(100);
      const said = await page.evaluate(() => window.__studio.state.bake);
      check('nouveau bake du projet : mêmes octets, et le Studio le dit', first && again.sha256 === first.sha256 && again.bytes === first.bytes && /identique au fichier du projet/.test(said), `${first?.sha256.slice(0, 16)}… (${first?.bytes} o)`);
      const kept = await page.evaluate(() => window.__studio.saveProject());
      check('enregistré à nouveau : même projet', JSON.stringify({ ...JSON.parse(kept), view: 0 }) === JSON.stringify({ ...JSON.parse(text), view: 0 }));

      // projets refusés : l'état reste, au bit près
      const now = await act.look();
      const bad = { tronque: text.slice(0, text.length >> 1), version: text.replace('"version": 1', '"version": 9'), maillage: text.replace(/"hash": "\w+"/, '"hash": "0"'), binaire: 'glTF' };
      const said2 = [];
      for (const [name, t] of Object.entries(bad)) { await act.send(`${name}.dsproj.json`, Buffer.from(t)); const n = await notice(page); said2.push(n?.kind === 'error' ? n.text : `PAS REFUSÉ (${name})`); }
      check('projet tronqué, d\'une autre version ou au maillage changé : refusé, rien ne change', said2.every((t) => !t.startsWith('PAS')) && await act.look() === now, said2.join(' | '));

      // déposés ensemble, modèle en tête : le projet déjà servi par le modèle affiché ne doit pas être remplacé par lui
      const both = await page.evaluate(async ([t, b]) => {
        const s = window.__studio, d = new DataTransfer();
        d.items.add(new File([__bin(b)], 'corniche.glb')); d.items.add(new File([t], 'corniche.dsproj (1).json'));
        s.state.scene = 'sphere';
        await s.rebuildScene();
        window.dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 2500));
        return s.getCurrentFingerprint();
      }, [text, b64(ledge)]);
      check('projet et modèle déposés ensemble : projet affiché', both === JSON.parse(text).bake.fingerprint, both);
      check('scène de test : projet enregistré et rouvert sans modèle', await page.evaluate(async () => {
        const s = window.__studio;
        s.state.scene = 'plane'; s.state.tilt = 40;
        await s.rebuildScene();
        const fp = s.getCurrentFingerprint(), t = await s.saveProject();
        s.state.scene = 'sphere';
        await s.rebuildScene();
        await s.loadProject(t);
        return s.state.scene === 'plane' && s.state.tilt === 40 && s.getCurrentFingerprint() === fp;
      }));
      check('projet : aucune erreur de page', errors.length + errorsA.length === 0, errors[0] ?? errorsA[0]);
      await page.close();
    })(),
    (async () => {
      // Ctrl+S et Ctrl+O : fenêtres de Chrome remplacées par un vrai fichier du stockage privé de la page
      const { page, errors } = await open('?scene=sphere');
      await page.evaluate(async () => {
        const h = await (await navigator.storage.getDirectory()).getFileHandle('essai.dsproj.json', { create: true });
        window.__asked = 0;
        window.showSaveFilePicker = async () => { window.__asked++; return h; };
        window.showOpenFilePicker = async () => [h];
        window.__read = async () => JSON.parse(await (await h.getFile()).text());
      });
      await page.waitForTimeout(100);
      const saved = () => page.waitForFunction(() => /enregistré/.test(document.getElementById('notice')?.textContent ?? ''), null, { timeout: 20000 });
      await page.keyboard.press('Control+s'); await saved();
      const one = await page.evaluate(async () => { document.getElementById('notice').textContent = ''; window.__studio.state.intensity = 0.4; return (await window.__read()).ambience.intensity; });
      await page.keyboard.press('Control+s'); await saved();
      const two = await page.evaluate(async () => { document.getElementById('notice').textContent = ''; window.__studio.state.intensity = 1; return { v: (await window.__read()).ambience.intensity, asked: window.__asked }; });
      await page.keyboard.press('Control+o');
      const reopened = await page.waitForFunction(() => window.__studio.state.intensity === 0.4, null, { timeout: 30000 }).then(() => true, () => false);
      // autre support : ne jamais réécrire le projet du premier
      await page.evaluate(async () => { const s = window.__studio; s.state.scene = 'can'; await s.rebuildScene(); document.getElementById('notice').textContent = ''; });
      await page.keyboard.press('Control+s'); await saved();
      const asked = await page.evaluate(() => window.__asked);
      check('Ctrl+S réécrit le même fichier, le redemande pour un autre support ; Ctrl+O le rouvre', one === 1 && two.v === 0.4 && two.asked === 1 && reopened && asked === 2, `${one}, ${two.v}, fenêtre ouverte ${two.asked} puis ${asked} fois`);
      check('clavier du projet : aucune erreur de page', errors.length === 0, errors[0]);
      await page.close();
    })(),
    reprises(),
  ]);

  // après les autres : beaucoup de gestes chronométrés, des bakes, des images comparées
  const undoRedo = async () => {
    // annuler et rétablir (lot 6.6b) : vrais gestes de souris et de clavier, chaque état retrouvé dans les deux sens
    const { page, errors } = await open('?scene=ledge&preset=sweat&p=' + encodeURIComponent('{"loopDuration":3,"maxDrops":400}'));
    const look = () => page.evaluate(() => { const s = window.__studio; return JSON.stringify([s.getCurrentFingerprint(), s.params, s.aspect, s.getMaterialUniforms(), s.state.preset, s.state.support, s.state.intensity, s.getSimParams()]); });
    const row = (label) => page.locator('.tp-lblv', { has: page.locator('.tp-lblv_l', { hasText: new RegExp(`^${label}$`) }) }).first();
    const names = [], states = [await look()];
    const gesture = async (name, act) => { await act(); await page.waitForTimeout(450); names.push(name); states.push(await look()); };
    await gesture('ambiance', () => row('ambiance').locator('select').selectOption({ label: 'orage' }));
    await gesture('graine', async () => {
      const b = await row('graine').locator('.tp-sldv_t').boundingBox();
      await page.mouse.move(b.x + 20, b.y + b.height / 2); await page.mouse.down();
      await page.mouse.move(b.x + 40, b.y + b.height / 2, { steps: 4 }); await page.waitForTimeout(600);
      await page.mouse.move(b.x + 60, b.y + b.height / 2, { steps: 4 }); await page.mouse.up();
    });
    await gesture('intensité', async () => { const f = row('intensité').locator('input[type="text"]'); await f.fill('0.4'); await f.press('Enter'); });
    await page.evaluate(() => { window.__mask.setPaint(true); window.__mask.state.brushMode = 'erase'; });
    await gesture('trait', async () => { await page.mouse.move(560, 360); await page.mouse.down(); await page.mouse.move(700, 380, { steps: 6 }); await page.mouse.up(); });
    await page.evaluate(() => window.__mask.setPaint(false));
    await page.locator('.tp-fldv_t', { hasText: /^Masque$/ }).click();
    await gesture('inverser', () => page.locator('.tp-btnv_t', { hasText: 'Inverser' }).click());
    await page.locator('.tp-fldv_t', { hasText: 'Aspect (immédiat)' }).click();
    await gesture('matière', () => row('matière').locator('select').selectOption({ label: 'pierre calcaire' }));
    const distinct = new Set(states).size === states.length, wrong = [];
    for (let i = names.length - 1; i >= 0; i--) { await page.keyboard.press('Control+z'); if (await look() !== states[i]) wrong.push(`annuler ${names[i]}`); }
    const empty = await page.locator('#undo').isDisabled();
    for (let i = 1; i <= names.length; i++) { if (i % 2) await page.keyboard.press('Control+Shift+Z'); else await page.locator('#redo').click(); if (await look() !== states[i]) wrong.push(`rétablir ${names[i - 1]}`); }
    check('annuler et rétablir : un geste, une entrée ; chaque état retrouvé', distinct && !wrong.length && empty && await page.locator('#redo').isDisabled(), `${names.join(', ')}${wrong.length ? ` ; ${wrong.join(', ')}` : ''}${distinct ? '' : ' ; états confondus'}${empty ? '' : ' ; entrées en trop'}`);

    // le bake redevient « prêt » quand on revient aux réglages du fichier ; une frappe non validée reste au champ
    await page.evaluate(() => window.__studio.startBake());
    await page.waitForFunction(() => window.__studio.getBakeStatus() !== 'en cours', null, { timeout: 60000 });
    const status = () => page.evaluate(() => window.__studio.getBakeStatus());
    const seed = row('graine').locator('input[type="text"]'), bakes = [await status()];
    await seed.fill('55'); await page.keyboard.press('Control+z');
    const kept = await look() === states.at(-1);
    await seed.fill('55'); await seed.press('Enter');
    bakes.push(await status()); await page.keyboard.press('Control+z'); bakes.push(await status());
    check('bake : prêt, obsolète après un réglage, prêt après annulation', bakes.join() === 'prêt,obsolète,prêt' && kept, bakes.join(', '));
    // un fichier affiché garde son angle de contact et son séchage ; la simulation suit le panneau
    await row('affichage').locator('select').selectOption({ label: 'fichier baké' });
    const drop = () => page.evaluate(() => { const u = window.__studio.getMaterialUniforms(); return `${u.contactAngleDeg}/${u.dryTime}`; });
    const own = await drop();
    await page.evaluate(() => window.__studio.applyPreset('leafRain'));
    const inFile = await drop();
    await row('affichage').locator('select').selectOption({ label: 'simulation' });
    const inLive = await drop();
    check('fichier affiché : son angle de contact et son séchage, pas ceux du panneau', own === inFile && inLive !== own, `${own}, ${inFile}, simulation ${inLive}`);
    await page.evaluate(async () => { window.__studio.state.scene = 'sphere'; await window.__studio.rebuildScene(); });
    check('autre support : historique vidé', await page.locator('#undo').isDisabled() && await page.locator('#redo').isDisabled());
    check('historique : aucune erreur de page', errors.length === 0, errors[0]);
    await page.close();
  };

  // comparaison A | B (lot 6.6c) : image comparée au pixel près, interface cachée, simulation en pause
  const compare = async (backend) => {
    const name = backend ? 'WebGL2' : 'WebGPU';
    const { page, errors } = await open('?scene=ledge&preset=storm' + backend + '&p=' + encodeURIComponent('{"loopDuration":3,"maxDrops":600}'));
    const show = (label) => page.locator('.tp-lblv', { has: page.locator('.tp-lblv_l', { hasText: /^affichage$/ }) }).locator('select').selectOption({ label });
    const grab = async () => {
      await page.evaluate(() => document.body.classList.add('shot'));
      await page.waitForTimeout(400);
      const png = (await page.screenshot()).toString('base64');
      await page.evaluate(() => document.body.classList.remove('shot'));
      return png;
    };
    /** octets différents à gauche et à droite du milieu. WebGL2 : un cran d'écart admis, il l'a aussi entre deux images identiques en pause */
    const diff = (a, b) => page.evaluate(async ([noise, ...pngs]) => {
      const [x, y] = await Promise.all(pngs.map(async (s) => {
        const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + s)).blob()), c = new OffscreenCanvas(img.width, img.height).getContext('2d');
        c.drawImage(img, 0, 0);
        return c.getImageData(0, 0, img.width, img.height);
      }));
      const n = [0, 0];
      for (let k = 0; k < x.data.length; k++) if (Math.abs(x.data[k] - y.data[k]) > noise) n[(k >> 2) % x.width < x.width / 2 ? 0 : 1]++;
      return n;
    }, [backend ? 1 : 0, a, b]);
    await page.evaluate(() => window.__studio.startBake());
    await page.waitForFunction(() => window.__studio.getBakeStatus() === 'prêt', null, { timeout: 60000 });
    await show('fichier baké');
    await page.evaluate(() => { window.__studio.state.playing = false; });
    const alone = await grab();
    await page.keyboard.press('c');
    const same = [];
    for (const x of [0.5, 0, 1]) { await page.evaluate((v) => window.__studio.setCurtain(v), x); same.push(...await diff(alone, await grab())); }
    check(`comparer, ${name} : A contre A redonne l'image simple, rideau au milieu et aux bords`, same.every((n) => n === 0), same.join(' '));
    // Changer la vue après avoir gardé A. La carte et le masquage doivent affecter les deux lecteurs.
    await page.keyboard.press('d');
    const layers = page.locator('.tp-lblv', { hasText: 'couches' }).locator('select');
    const hide = page.locator('.tp-lblv', { hasText: 'masquer gouttes' }).locator('label');
    await layers.selectOption({ label: 'Film et absorption' });
    await page.evaluate(() => window.__studio.setCurtain(0.5));
    const map = await grab();
    const changed = await diff(alone, map);
    await hide.click();
    const hidden = await grab();
    const masked = await diff(map, hidden);
    await page.evaluate(() => window.__studio.setCurtain(0));
    const equal = await diff(hidden, await grab());
    await hide.click();
    await layers.selectOption({ label: 'Rendu normal' });
    await layers.blur();
    await page.keyboard.press('d');
    const restored = await diff(alone, await grab());
    check(`diagnostic, ${name} : couches et masquage des deux côtés, retour à l'identique`,
      [...changed, ...masked].every((n) => n > 0) && [...equal, ...restored].every((n) => n === 0),
      [changed, masked, equal, restored].join(' / '));
    await page.evaluate(() => { const s = window.__studio; s.setCurtain(0.5); s.aspect.porosity = 0.9; s.aspect.darken = 0.2; s.syncAspect(); });
    const look = await diff(alone, await grab());
    await show('simulation');
    const live = await diff(alone, await grab());
    check(`comparer, ${name} : seule la moitié droite change avec B`, look[0] === 0 && live[0] === 0 && look[1] > 0 && live[1] > 0, `aspect ${look.join(' ')}, simulation ${live.join(' ')}`);
    if (!backend) {
      const box = await page.locator('#curtain').boundingBox();
      await page.mouse.move(box.x + 8, 300); await page.mouse.down(); await page.mouse.move(320, 300, { steps: 4 }); await page.mouse.up();
      const dragged = await page.evaluate(() => window.__studio.getCompare().curtain);
      await page.locator('#curtain').focus(); await page.keyboard.press('ArrowRight');
      const nudged = await page.evaluate(() => window.__studio.getCompare().curtain);
      await page.keyboard.press('c');
      const hidden = await page.locator('#curtain').isHidden();
      check('rideau : souris, flèches, touche C', dragged === 0.25 && Math.abs(nudged - 0.26) < 1e-9 && hidden, `${dragged}, ${nudged}, caché ${hidden}`);
      // garder A plusieurs fois ne remplit pas la carte graphique
      const memory = [];
      for (let k = 0; k < 4; k++) { memory.push(await page.evaluate(async () => { window.__studio.keepAsReference(); for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame); return window.__studio.getSupport().textures; })); }
      check('comparer : textures stables quand A est remplacée', memory[1] === memory[3], memory.join(' '));
      const before = await page.evaluate(() => window.__studio.getCompare().name);
      await page.evaluate((bytes) => window.__studio.openReference('perso.dsweat', __bin(bytes)), b64(loop.subarray(0, 200)));
      const kept = await page.evaluate(() => window.__studio.getCompare()?.name);
      await page.evaluate(async () => { window.__studio.state.scene = 'sphere'; await window.__studio.rebuildScene(); });
      const gone = await page.evaluate(() => window.__studio.getCompare() === null);
      await page.evaluate((bytes) => window.__studio.openReference('corniche.dsweat', __bin(bytes)), b64(loop));
      const other = await page.evaluate(() => window.__studio.getCompare() === null), said = await notice(page);
      check('A illisible : l\'ancienne reste ; autre support : A retirée, et refusée si elle vient d\'un autre maillage', kept === before && gone && other && said?.kind === 'error', said?.text);
    } else {
      // export pendant une comparaison : même image ensuite (les attributs du Studio sont retirés un instant)
      await page.evaluate(async (bytes) => { await window.__studio.loadGlbBytes('perso.glb', __bin(bytes)); }, b64(character));
      await page.evaluate(() => window.__studio.startBake());
      await page.waitForFunction(() => window.__studio.getBakeStatus() === 'prêt', null, { timeout: 60000 });
      await page.evaluate(() => window.__studio.keepAsReference());
      const full = await grab();
      await page.evaluate(() => window.__studio.exportedAttributes());
      const after = await diff(full, await grab());
      check('export pendant une comparaison : même image ensuite', after[0] + after[1] === 0, after.join(' '));
    }
    check(`comparer, ${name} : aucune erreur de page`, errors.length === 0, errors[0]);
    await page.close();
  };
  await Promise.all([undoRedo(), compare(''), compare('&webgl=1')]);
  }
} finally {
  await browser?.close();
  if (srv.pid) { try { execSync(`taskkill /PID ${srv.pid} /T /F`, { stdio: 'ignore' }); } catch { srv.kill(); } }
}
const failed = results.filter((ok) => !ok).length;
console.log(`Studio : ${results.length - failed}/${results.length}`);
process.exit(failed ? 1 : 0);

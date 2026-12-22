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
  ]);
} finally {
  await browser?.close();
  if (srv.pid) { try { execSync(`taskkill /PID ${srv.pid} /T /F`, { stdio: 'ignore' }); } catch { srv.kill(); } }
}
const failed = results.filter((ok) => !ok).length;
console.log(`Studio : ${results.length - failed}/${results.length}`);
process.exit(failed ? 1 : 0);

// Captures de la transition d'absorption des fusions (mergeBlend) dans le Studio, en mode live, tick par tick.
// Usage : node tools/shots/merge-shots.mjs [--query "scene=plane;preset=sweat;t=12"] [--min 0.8] [--out dir] [--webgl]
// (« ; » pour « & » dans --query : sous Windows, le lanceur node.cmd couperait l'argument aux « & »)
// 1. charge la scène, avance tick par tick jusqu'à une fusion à transition d'au moins 8 ticks (survivante lente) dont
//    l'absorbée fait au moins --min mm de rayon ;
// 2. recharge la même scène deux ticks avant (le solveur est déterministe), caméra posée à 2,5 cm de la fusion, et
//    capture les instants m − 1 … m + 13 (m : instant de la fusion, transition de 12 ticks).
import { createServer } from 'vite';
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const query = arg('--query', 'scene=plane;preset=sweat;t=12').replace(/;/g, '&');
const minR = Number(arg('--min', '0.8')) * 1e-3;
const outDir = resolve(arg('--out', resolve(here, 'out/s47')));
const webgl = args.includes('--webgl') ? '&webgl=1' : '';
mkdirSync(outDir, { recursive: true });

const appRoot = resolve(root, 'apps/studio');
const server = await createServer({ root: appRoot, configFile: resolve(appRoot, 'vite.config.ts'), logLevel: 'error', server: { port: 5179, strictPort: false } });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'] });
const page = await browser.newPage({ viewport: { width: 900, height: 700 }, deviceScaleFactor: 1 });
page.on('pageerror', (e) => console.log(`[page error] ${e.message}`));
const frames = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

// 1. recherche d'une fusion visible
await page.goto(`${base}?${query}&shot=1${webgl}`);
await page.waitForFunction(() => window.__ready === true, null, { timeout: 180000 });
const ev = await page.evaluate((minR) => {
  const L = window.__live, sim = L.get().sim, prev = sim.listener;
  let found = null;
  sim.listener = {
    ...prev,
    onMerge(s, k) {
      prev.onMerge?.(s, k);
      const rk = sim.radiusOf(sim.vol[k]);
      const L2 = window.__live.get().blend, vs = Math.hypot(sim.vel[s * 3], sim.vel[s * 3 + 1], sim.vel[s * 3 + 2]);
      if (found || rk < minR || L2.durationFor(vs) < 8) return; // transitions longues seulement (survivante lente)
      const P = [0, 0, 0], Q = [0, 0, 0];
      sim.position(k, P); sim.position(s, Q);
      const t = sim.tri[k] * 3, n = [sim.px.n[t], sim.px.n[t + 1], sim.px.n[t + 2]];
      found = { m: sim.tick + 1, dur: L2.durationFor(vs), speed: vs, victim: P, survivor: Q, n, rk, rs: sim.radiusOf(sim.vol[s] - sim.vol[k]), rt: sim.radiusOf(sim.vol[s]), vState: sim.state[k], sState: sim.state[s] };
    },
  };
  for (let i = 0; i < 2400 && !found; i++) L.step(1);
  sim.listener = prev;
  return found;
}, minR);
if (!ev) { console.log('aucune fusion trouvée'); process.exit(1); }
console.log('fusion', JSON.stringify(ev));

// 2. capture tick par tick autour de la fusion
const t = (ev.m - 2) / 120;
const q2 = query.replace(/(^|&)t=[^&]*/, '') + `&t=${t}`;
await page.goto(`${base}?${q2}&shot=1${webgl}`);
await page.waitForFunction(() => window.__ready === true, null, { timeout: 180000 });
const mid = ev.victim.map((x, i) => (x + ev.survivor[i]) / 2);
const cam = mid.map((x, i) => x + ev.n[i] * 0.025);
await page.evaluate(({ cam, mid }) => window.__live.look(cam, mid), { cam, mid });
let tick = await page.evaluate(() => window.__live.get().sim.tick);
for (const target of [ev.m - 1, ev.m, ev.m + 2, ev.m + 4, ev.m + 6, ev.m + 8, ev.m + 10, ev.m + 12, ev.m + 13]) {
  await page.evaluate((n) => window.__live.step(n), target - tick);
  tick = target;
  await frames();
  const name = `merge-${String(target - ev.m).replace('-', 'm')}.png`;
  await page.screenshot({ path: resolve(outDir, name) });
  console.log(name);
}
await browser.close();
await server.close();

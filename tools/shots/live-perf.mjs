// Coût CPU du mode live dans le navigateur (étape 4.5) : examples/minimal/live.html en marche réelle (balancement
// automatique, 60 images/s), moyenne de DropSweatLive.stats sur `frames` images après `warm` secondes.
// Usage : node tools/shots/live-perf.mjs [--webgl] [--warm 10] [--frames 600]
import { preview } from 'vite';
import { chromium } from '@playwright/test';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, '../../examples/minimal');
const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? Number(args[i + 1]) : d; };
const warm = arg('--warm', 10), frames = arg('--frames', 600);
const server = await preview({ root: appRoot, configFile: resolve(appRoot, 'vite.config.ts'), logLevel: 'error', preview: { port: 5180, strictPort: false } });
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
await page.goto(`${base}live.html?${args.includes('--webgl') ? 'webgl=1' : ''}`);
await page.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
await page.waitForTimeout(warm * 1000);
const r = await page.evaluate((n) => new Promise((done) => {
  const live = window.__live, acc = { frames: 0, ticks: 0, pose: 0, step: 0, fill: 0, total: 0, max: 0, inst: 0, dropped: 0 };
  const t0 = performance.now();
  const tick = () => {
    const s = live.stats, tot = s.poseMs + s.rainMs + s.stepMs + s.fillMs;
    acc.frames++; acc.ticks += s.ticks; acc.pose += s.poseMs; acc.step += s.stepMs; acc.fill += s.fillMs; acc.total += tot;
    acc.max = Math.max(acc.max, tot); acc.inst += s.instances; acc.dropped += s.dropped;
    if (acc.frames < n) requestAnimationFrame(tick); else done({ ...acc, wallMs: performance.now() - t0, simTime: live.time });
  };
  requestAnimationFrame(tick);
}), frames);
const f = r.frames;
console.log(`${args.includes('--webgl') ? 'WebGL 2' : 'WebGPU'} : ${f} images en ${(r.wallMs / 1000).toFixed(1)} s (${(f / r.wallMs * 1000).toFixed(0)} images/s), ${(r.ticks / f).toFixed(2)} ticks/image, ${(r.inst / f).toFixed(0)} instances, ` +
  `CPU ${(r.total / f).toFixed(3)} ms/image (max ${r.max.toFixed(2)}) dont ticks ${(r.step / f).toFixed(3)}, remplissage ${(r.fill / f).toFixed(3)} ; ticks abandonnés ${r.dropped} ; ${r.simTime.toFixed(1)} s simulées`);
await browser.close();
await server.close();

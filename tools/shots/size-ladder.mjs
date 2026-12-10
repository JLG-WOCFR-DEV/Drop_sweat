// Captures de l'échelle des tailles (jalon 5.1) : apps/studio/ladder.html sur 4 planches × 2 vues, forme réaliste
// et ancienne forme (?flat=1). Usage : node tools/shots/size-ladder.mjs [--out dir] [--webgl]
import { createServer } from 'vite';
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const outDir = resolve(arg('--out', resolve(here, 'out/s51')));
const webgl = args.includes('--webgl') ? '&webgl=1' : '';
mkdirSync(outDir, { recursive: true });
const appRoot = resolve(root, 'apps/studio');
const server = await createServer({ root: appRoot, configFile: resolve(appRoot, 'vite.config.ts'), logLevel: 'error', server: { port: 5181, strictPort: false } });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'] });
const page = await browser.newPage({ viewport: { width: 1100, height: 520 }, deviceScaleFactor: 1 });
page.on('pageerror', (e) => console.log(`[page error] ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log(`[console] ${m.text()}`); });
for (const board of args.includes('--profiles') ? [] : ['floor', 'slope', 'wall', 'ceiling']) for (const view of [0, 1]) for (const flat of [0, 1]) {
  await page.goto(`${base}ladder.html?board=${board}&view=${view}&flat=${flat}${webgl}`);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
  await page.evaluate(() => new Promise((r) => setTimeout(r, 600)));
  const file = resolve(outDir, `ladder-${board}-${view}${flat ? '-flat' : ''}.png`);
  await page.screenshot({ path: file });
  console.log(file);
}
// profils : chaque goutte cadrée de côté ; planche de 5 tailles × (60°, 120°, 60° en glisse) × (nouvelle, ancienne)
const SIZES = [1, 3, 4, 5, 6]; // indices dans R = 0,2 0,5 1 1,6 2,5 4 6 mm
const sharp = await import('sharp').catch(() => null);
await page.setViewportSize({ width: 240, height: 240 });
for (const board of ['floor', 'slope', 'wall', 'ceiling']) {
  const tiles = [];
  for (const row of board === 'floor' ? [0, 1] : [0, 1, 2]) for (const flat of [false, true]) {
    await page.goto(`${base}ladder.html?board=${board}&profile=1&row=${row}${webgl}`);
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
    for (const k of SIZES) {
      await page.evaluate(([k, flat]) => window.__frame(k, flat), [k, flat]);
      await page.evaluate(() => new Promise((r) => setTimeout(r, 120)));
      tiles.push(await page.screenshot());
    }
  }
  const file = resolve(outDir, `profiles-${board}.png`);
  if (sharp) {
    const cols = SIZES.length, rowsN = tiles.length / cols;
    await sharp.default({ create: { width: cols * 240, height: rowsN * 240, channels: 3, background: '#000' } })
      .composite(tiles.map((t, i) => ({ input: t, left: (i % cols) * 240, top: Math.floor(i / cols) * 240 }))).png().toFile(file);
  } else tiles.forEach((t, i) => writeFileSync(file.replace('.png', `-${i}.png`), t));
  console.log(file);
}
await browser.close();
await server.close();

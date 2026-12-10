// Captures de la démo en ligne (examples/minimal/demo.html, build de production à construire avant avec --base ./).
// Usage : node tools/shots/demo-shots.mjs [--out dir] [--headed]
// Chaque capture choisit un objet et un preset, attend en temps réel, peut lancer le gel, puis photographie la page.
import { preview } from 'vite';
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const outDir = resolve(outIdx >= 0 ? args[outIdx + 1] : resolve(here, 'out/demo'));
mkdirSync(outDir, { recursive: true });

const shots = [
  { name: 'demo_plant_dew', object: 'plant', preset: 'dew', wait: 20 },
  { name: 'demo_plant_dew_frost', object: 'plant', preset: 'dew', wait: 14, freeze: 24 },
  { name: 'demo_plant_rain', object: 'plant', preset: 'leafRain', wait: 15 },
  { name: 'demo_can', object: 'can', preset: 'condensation', wait: 12 },
  { name: 'demo_plant_phone', object: 'plant', preset: 'dew', wait: 10, w: 400, h: 800 },
];

const appRoot = resolve(root, 'examples/minimal');
const server = await preview({ root: appRoot, configFile: resolve(appRoot, 'vite.config.ts'), logLevel: 'error', preview: { port: 5181, strictPort: false } });
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({
  channel: 'chrome',
  headless: !args.includes('--headed'),
  args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'],
});
for (const s of shots) {
  const page = await browser.newPage({ viewport: { width: s.w ?? 1280, height: s.h ?? 800 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => console.log(`[page error] ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') console.log(`[page error] ${m.text()}`); });
  await page.goto(`${base}demo.html`);
  await page.waitForFunction(() => !document.getElementById('info').textContent.startsWith('démarrage'));
  await page.selectOption('#object', s.object);
  await page.selectOption('#preset', s.preset);
  await page.waitForTimeout(s.wait * 1000);
  if (s.freeze) { await page.click('#freeze'); await page.waitForTimeout(s.freeze * 1000); }
  const info = await page.textContent('#info');
  await page.screenshot({ path: resolve(outDir, `${s.name}.png`) });
  console.log(`${s.name}  ${info}`);
  await page.close();
}
await browser.close();
await server.close();

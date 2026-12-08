// Exporte l'environnement RoomEnvironment de Three.js en HDR équirectangulaire (apps/studio/envmap.html) pour les
// captures Unreal : node tools/envmap/dump.mjs [--out tools/envmap/room.hdr] [--width 512]
import { createServer } from 'vite';
import { chromium } from '@playwright/test';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const args = process.argv.slice(2);
const opt = (k, d) => (args.indexOf(k) >= 0 ? args[args.indexOf(k) + 1] : d);
const out = resolve(opt('--out', resolve(here, 'room.hdr')));
const width = Number(opt('--width', 512));

const appRoot = resolve(root, 'apps/studio');
const server = await createServer({ root: appRoot, configFile: resolve(appRoot, 'vite.config.ts'), logLevel: 'error', server: { port: 5177, strictPort: false } });
await server.listen();
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'] });
const page = await browser.newPage();
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log(`[page ${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => console.log(`[page error] ${e.message}`));
try {
  await page.goto(`${server.resolvedUrls.local[0]}envmap.html?w=${width}`);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
  const env = await page.evaluate(() => window.__env);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, Buffer.from(env.base64, 'base64'));
  console.log(`${out} : ${env.width} × ${env.height}, moyenne ${env.mean.toFixed(3)}, maximum ${env.peak.value.toFixed(1)} en (u ${env.peak.u.toFixed(3)}, v ${env.peak.v.toFixed(3)})`);
} finally {
  await browser.close();
  await server.close();
}

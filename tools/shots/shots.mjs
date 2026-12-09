// Captures automatiques du Studio (PLAN §7.4).
// Usage : node tools/shots/shots.mjs [liste.json | url-query ...] [--headed] [--out dir] [--root dir] [--preview]
// --root : application Vite servie (défaut apps/studio ; examples/minimal pour l'exemple du jalon 2.6).
// --preview : sert le build de production (dist/, à construire avant) au lieu du serveur de développement.
// Sans argument : liste par défaut tools/shots/list.json. Champ `page` d'une capture : page servie (ex. live.html).
import { createServer, preview } from 'vite';
import { chromium } from '@playwright/test';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const args = process.argv.slice(2);
const headed = args.includes('--headed');
const outIdx = args.indexOf('--out');
const outDir = resolve(outIdx >= 0 ? args[outIdx + 1] : resolve(here, 'out'));
const rootIdx = args.indexOf('--root');
const appRoot = resolve(root, rootIdx >= 0 ? args[rootIdx + 1] : 'apps/studio');
const rest = args.filter((a, i) => !a.startsWith('--') && !(outIdx >= 0 && i === outIdx + 1) && !(rootIdx >= 0 && i === rootIdx + 1));

let shots;
if (rest.length === 0 || rest[0].endsWith('.json')) {
  const file = rest[0] ? resolve(rest[0]) : resolve(here, 'list.json');
  shots = JSON.parse(readFileSync(file, 'utf8'));
} else {
  shots = rest.map((q, i) => ({ name: `shot${i}`, query: q }));
}
mkdirSync(outDir, { recursive: true });

const viteOpts = { root: appRoot, configFile: resolve(appRoot, 'vite.config.ts'), logLevel: 'error' };
const server = args.includes('--preview')
  ? await preview({ ...viteOpts, preview: { port: 5178, strictPort: false } })
  : await createServer({ ...viteOpts, server: { port: 5178, strictPort: false } });
if (server.listen) await server.listen();
const base = server.resolvedUrls.local[0];

const browser = await chromium.launch({
  channel: 'chrome',
  headless: !headed,
  args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log(`[page ${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => console.log(`[page error] ${e.message}`));
let failed = 0;
for (const s of shots) {
  const url = `${base}${s.page ?? ''}?${s.query}${s.query.includes('shot=') ? '' : '&shot=1'}`;
  const t0 = Date.now();
  try {
    await page.goto(url);
    await page.waitForFunction(() => window.__ready === true, null, { timeout: s.timeout ?? 120000 });
    await page.waitForTimeout(150);
    const info = await page.evaluate(() => window.__info ?? null);
    const file = resolve(outDir, `${s.name}.png`);
    await page.screenshot({ path: file });
    console.log(`${s.name}  ${Date.now() - t0} ms  ${info ? JSON.stringify(info) : ''}`);
  } catch (e) {
    failed++;
    console.log(`${s.name}  ÉCHEC : ${e.message.split('\n')[0]}`);
  }
}
await browser.close();
await server.close();
process.exit(failed ? 1 : 0);

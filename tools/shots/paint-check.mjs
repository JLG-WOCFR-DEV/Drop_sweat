// Contrôle du pinceau de masque du Studio (étape 4.1) : vide le masque, peint un trait à la souris, vérifie la part
// émettrice, la reconstruction du solveur live et la mémoire du navigateur. Usage : node tools/shots/paint-check.mjs
import { createServer } from 'vite';
import { chromium } from '@playwright/test';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, '../../apps/studio');
const server = await createServer({ root: appRoot, configFile: resolve(appRoot, 'vite.config.ts'), logLevel: 'error', server: { port: 5178, strictPort: false } });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('pageerror', (e) => console.log(`[page error] ${e.message}`));
let fail = 0;
const check = (ok, msg) => { console.log(`${ok ? 'ok   ' : 'ÉCHEC'} ${msg}`); if (!ok) fail++; };
await page.goto(`${base}?scene=sphere&preset=sweat&cam=front`);
await page.evaluate(() => localStorage.clear());
await page.goto(`${base}?scene=sphere&preset=sweat&cam=front`);
await page.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
check(await page.evaluate(() => window.__mask.coverage()) === 1, 'masque plein au départ');
// « Rien » puis pinceau
await page.getByRole('button', { name: 'Masque' }).click(); // dossier replié par défaut
await page.getByRole('button', { name: 'Rien', exact: true }).click();
check(await page.evaluate(() => window.__mask.coverage()) === 0, 'bouton Rien : plus rien n\'émet');
await page.evaluate(() => { window.__mask.setPaint(true); window.__mask.state.brushMm = 20; window.__mask.state.brushStrength = 1; });
// trait horizontal au centre de la sphère (vue de face)
await page.mouse.move(560, 400);
await page.mouse.down();
for (let x = 560; x <= 720; x += 8) await page.mouse.move(x, 400);
await page.mouse.up();
await page.waitForTimeout(300);
const c1 = await page.evaluate(() => window.__mask.coverage());
check(c1 > 0.01 && c1 < 0.3, `trait peint : ${(c1 * 100).toFixed(1)} % de la surface émet`);
await page.screenshot({ path: resolve(here, 'out/s41/41_paint_stroke.png') });
// clic droit : la vue tourne, sans peindre
await page.mouse.move(640, 300); await page.mouse.down({ button: 'right' }); await page.mouse.move(700, 300); await page.mouse.up({ button: 'right' });
check(await page.evaluate(() => window.__mask.coverage()) === c1, 'clic droit : rien de peint');
// mémoire du navigateur
await page.reload();
await page.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
const c2 = await page.evaluate(() => window.__mask.coverage());
check(Math.abs(c2 - c1) < 0.002, `masque retrouvé après rechargement : ${(c2 * 100).toFixed(1)} %`);
// effacer
await page.evaluate(() => { window.__mask.setPaint(true); window.__mask.state.brushMode = 'erase'; window.__mask.state.brushMm = 60; });
await page.mouse.move(640, 400); await page.mouse.down(); await page.mouse.move(650, 400); await page.mouse.up();
await page.waitForTimeout(200);
const c3 = await page.evaluate(() => window.__mask.coverage());
check(c3 < c2 * 0.5, `effacement : ${(c3 * 100).toFixed(1)} %`);
await page.evaluate(() => localStorage.clear());
await browser.close();
await server.close();
process.exit(fail ? 1 : 0);

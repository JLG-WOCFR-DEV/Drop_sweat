// pnpm test:diagnostic. Vérifie le Studio local, sans captures ni mesures de performance.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { CASES } from '../../apps/studio/src/diagnostics.ts';

const server = await createServer({ root: resolve(import.meta.dirname, '../../apps/studio'), logLevel: 'error', server: { port: 5196 } });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
  const baseline = new Map();
  for (const backend of ['webgpu', 'webgl2']) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    const sample = () => page.evaluate(async () => {
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
      return window.__studio.diagnostic();
    });
    for (const c of CASES) {
      const q = new URLSearchParams(c.query);
      await page.goto(server.resolvedUrls.local[0] + '?essai=' + c.name + (backend === 'webgl2' ? '&webgl=1' : ''));
      await page.waitForFunction(() => window.__ready, null, { timeout: 90000 });
      const d = await sample();
      assert.equal(d.backend, backend);
      assert.equal(d.initialCase, c.name);
      assert.equal(d.scene, q.get('scene'));
      if (c.name === 'peau') assert.ok(await page.evaluate(() => window.__info.clip));
      assert.equal(d.tick, Number(q.get('t')) * 120);
      assert.equal(d.view, Number(q.get('wetdebug')));
      assert.equal(d.playing, false);
      assert.ok(d.instances > 0 && d.instances < d.capacity);
      assert.equal(d.invalid, 0);
      const frame = [d.tick, d.instances, d.airborne, d.frozen, d.live];
      if (backend === 'webgpu') baseline.set(c.name, frame);
      else assert.deepEqual(frame, baseline.get(c.name));
      if (c.name === 'givre') {
        assert.ok(d.frozen > 0);
        assert.equal((await sample()).frost, d.frost);
        await page.keyboard.press('ArrowRight');
        const step = await sample();
        assert.equal(step.tick, d.tick + 1);
        assert.equal(step.frost, d.frost + d.frostRate / 120);
        assert.equal((await sample()).frost, step.frost);
        const fp = () => page.evaluate(() => window.__studio.getCurrentFingerprint());
        const before = await fp();
        const select = page.locator('.tp-lblv', { hasText: 'couches' }).locator('select');
        await select.selectOption({ label: 'Film et absorption' });
        assert.equal((await sample()).view, 2);
        assert.equal(await fp(), before);
        const download = page.waitForEvent('download');
        await page.getByText('Télécharger le diagnostic (.json)', { exact: true }).click();
        const json = JSON.parse(await readFile(await (await download).path(), 'utf8'));
        assert.equal(json.tick, step.tick);
        assert.equal(json.fingerprint, before);
        assert.equal(json.view, 2);
        const storage = () => page.evaluate(() => JSON.stringify(localStorage));
        const saved = await storage();
        await page.evaluate(() => window.__studio.setMaskFraction(0));
        assert.equal(await storage(), saved);
      }
      assert.deepEqual(errors, []);
      console.log(`${backend} ${c.name} OK · ${d.instances} instances · ${d.frozen} gelées`);
    }
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}

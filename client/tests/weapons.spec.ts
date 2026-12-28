import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { basename, resolve } from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

// The Go server hosts one shared lobby/match, so this spec spawns its own
// ephemeral-port server (same pattern as match-scene.spec.ts).
function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolvePort(port));
    });
  });
}

async function startIsolatedServer(): Promise<{ url: string; stop: () => void }> {
  const root = basename(process.cwd()) === 'client' ? resolve(process.cwd(), '..') : process.cwd();
  const port = await freePort();
  const child: ChildProcess = spawn('go', ['run', './cmd/server', '-addr', `127.0.0.1:${port}`], {
    cwd: root,
    stdio: 'ignore',
  });
  const url = `http://127.0.0.1:${port}`;
  let exited = false;
  child.once('exit', () => {
    exited = true;
  });
  const stop = (): void => {
    if (process.platform === 'win32' && child.pid) {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      child.kill();
    }
  };
  const deadline = Date.now() + 50_000;
  while (Date.now() < deadline) {
    if (exited) throw new Error('isolated server exited before becoming healthy');
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return { url, stop };
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  stop();
  throw new Error('isolated server did not become healthy');
}

declare global {
  interface Window {
    __appState?: 'menu' | 'lobby' | 'loading' | 'match' | 'error';
    __debug?: {
      localPos: () => { x: number; y: number; z: number };
      phase: () => string;
      mapSolidCount: () => number;
      viewmodelId: () => string;
      viewmodelTriangles: () => number;
      setViewModelVisible: (visible: boolean) => void;
      remotePlayerCount: () => number;
      input: () => { keys: string[]; forward: number; side: number; buttons: number; slot: number };
    };
  }
}

async function join(page: Page, baseURL: string, name: string): Promise<void> {
  await page.goto(`${baseURL}/`);
  await page.locator('#player-name').fill(name);
  await page.locator('#connect-btn').click();
  await expect(page.locator('#lobby')).toBeVisible();
  await expect(page.locator('#lobby-players')).toContainText(name);
  await page.waitForFunction(() => window.__appState === 'lobby');
}

async function pickTeam(page: Page, team: 'raiders' | 'wardens'): Promise<void> {
  const btn = page.locator(`[data-team="${team}"]`);
  if ((await btn.getAttribute('aria-pressed')) !== 'true') {
    await expect(btn).toBeEnabled();
    await btn.click();
  }
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
}

test('weapons: real Sparrow viewmodel, HUD, firing, reload and slots', async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const server = await startIsolatedServer();
  const baseURL = server.url;
  const viewport = { width: 1280, height: 720 };
  const ctxA = await browser.newContext({ baseURL, viewport });
  const ctxB = await browser.newContext({ baseURL, viewport });
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  try {
    await runWeaponsTest(a, b, baseURL, testInfo);
  } finally {
    await ctxA.close().catch(() => {});
    await ctxB.close().catch(() => {});
    server.stop();
  }
});

async function runWeaponsTest(a: Page, b: Page, baseURL: string, testInfo: TestInfo): Promise<void> {
  const consoleErrors: string[] = [];
  for (const [label, p] of [
    ['A', a],
    ['B', b],
  ] as const) {
    p.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`${label}: ${msg.text()}`);
    });
    p.on('pageerror', (err) => consoleErrors.push(`${label} pageerror: ${String(err)}`));
  }

  await join(a, baseURL, 'Alice');
  await join(b, baseURL, 'Bob');
  await pickTeam(a, 'raiders');
  await pickTeam(b, 'wardens');
  await a.locator('#ready-btn').click();
  await b.locator('#ready-btn').click();

  for (const [label, p] of [
    ['A', a],
    ['B', b],
  ] as const) {
    await expect(p.locator('#lobby'), `${label} lobby hidden`).toBeHidden({ timeout: 15_000 });
    await p.waitForFunction(() => window.__appState === 'match', undefined, { timeout: 15_000 });
    await p.waitForFunction(
      () => Boolean(window.__debug) && window.__debug!.mapSolidCount() > 50,
      undefined,
      { timeout: 15_000 },
    );
    await p.waitForFunction(() => window.__debug?.phase() === 'live', undefined, { timeout: 25_000 });
    await expect(p.locator('#match-placeholder canvas'), `${label} canvas`).toBeVisible();
  }

  // Page A is the Raider with the default Sparrow pistol.
  await a.waitForFunction(() => window.__debug?.viewmodelId() === 'sparrow', undefined, { timeout: 8_000 });
  await a.waitForFunction(() => (window.__debug?.viewmodelTriangles() ?? 0) > 0, undefined, { timeout: 20_000 });
  await expect(a.locator('#hud-money')).toHaveText('$800');
  await expect(a.locator('#hud-health')).toHaveText('100');
  await expect(a.locator('#hud-armor')).toHaveText('0');
  await expect(a.locator('#hud-ammo')).toHaveText('20 / 120');
  await expect(a.locator('#hud-timer')).toHaveText(/^\d:\d\d$/);

  // Weapon icon <img> loads from the local asset server.
  await a.waitForFunction(
    () => {
      const img = document.querySelector<HTMLImageElement>('#hud-weapon');
      return Boolean(img && img.complete && img.naturalWidth > 0);
    },
    undefined,
    { timeout: 10_000 },
  );
  const iconSrc = await a.locator('#hud-weapon').getAttribute('src');
  expect(iconSrc).toBe('/assets/local/icons/sparrow.webp');

  // Let the viewmodel settle, then prove the gun and the team arms/hands draw pixels by
  // pixel-diffing against a frame with the viewmodel pass disabled. The arms region sits
  // around the gun's grip at the lower-right (hands, sleeve and glove), so the gun alone
  // cannot fill it.
  await a.waitForTimeout(600);
  const diff = await a.evaluate(async () => {
    const canvas = document.querySelector<HTMLCanvasElement>('#match-placeholder canvas');
    if (!canvas) return { quadrant: 0, total: 0, arms: 0 };
    const w = 320;
    const h = 180;
    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    const ctx = off.getContext('2d');
    if (!ctx) return { quadrant: 0, total: 0, arms: 0 };
    const nextFrame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));
    const sample = (): Uint8ClampedArray => {
      ctx.drawImage(canvas, 0, 0, w, h);
      return ctx.getImageData(0, 0, w, h).data;
    };
    for (let attempt = 0; attempt < 30; attempt++) {
      const withGun = sample();
      window.__debug!.setViewModelVisible(false);
      await nextFrame();
      await nextFrame();
      const withoutGun = sample();
      window.__debug!.setViewModelVisible(true);
      await nextFrame();
      await nextFrame();
      let quadrant = 0;
      let total = 0;
      let arms = 0;
      const quadPixels = (w / 2) * (h / 2);
      // Region around the lower-right grip where the gloved hands and team sleeve sit.
      const armX0 = Math.floor(w * 0.68);
      const armX1 = Math.floor(w * 0.98);
      const armY0 = Math.floor(h * 0.72);
      const armPixels = (armX1 - armX0) * (h - armY0);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const d =
            Math.abs(withGun[i]! - withoutGun[i]!) +
            Math.abs(withGun[i + 1]! - withoutGun[i + 1]!) +
            Math.abs(withGun[i + 2]! - withoutGun[i + 2]!);
          if (d > 30) {
            total++;
            if (x >= w / 2 && y >= h / 2) quadrant++;
            if (x >= armX0 && x < armX1 && y >= armY0) arms++;
          }
        }
      }
      const result = { quadrant: quadrant / quadPixels, total: total / (w * h), arms: arms / armPixels };
      if (result.arms > 0.05) return result;
      await new Promise((r) => setTimeout(r, 250));
    }
    return { quadrant: 0, total: 0, arms: 0 };
  });
  expect(diff.quadrant, `viewmodel pixel diff lower-right ${JSON.stringify(diff)}`).toBeGreaterThan(0.01);
  expect(diff.total, `viewmodel pixel diff total ${JSON.stringify(diff)}`).toBeGreaterThan(0.005);
  expect(diff.arms, `arms/hands pixel diff around the grip ${JSON.stringify(diff)}`).toBeGreaterThan(0.05);

  await a.screenshot({ path: testInfo.outputPath('weapons-raider.png') });

  // Click the canvas (pointer lock may fail in headless) and fire one pistol shot.
  await a.locator('#match-placeholder canvas').click({ position: { x: 640, y: 360 } });
  await expect
    .poll(
      async () => {
        const text = (await a.locator('#hud-ammo').textContent()) ?? '';
        const m = /^(\d+) \/ (\d+)$/.exec(text.trim());
        return m ? Number(m[1]) : 99;
      },
      { timeout: 8_000, message: 'magazine should drop after one shot' },
    )
    .toBeLessThan(20);
  await expect(a.locator('#hud-ammo')).toHaveText('19 / 120');

  // Reload: the server draws the missing round from the reserve (120 -> 119).
  await a.keyboard.press('r');
  await expect(a.locator('#hud-ammo')).toHaveText('20 / 119', { timeout: 10_000 });

  // Slot keys 3 and 2 switch to the blade and back to the Sparrow; each slot
  // request is one-shot and must not stick in later input frames.
  await a.keyboard.press('3');
  await a.waitForFunction(() => window.__debug?.viewmodelId() === 'blade', undefined, { timeout: 8_000 });
  await expect(a.locator('#hud-weapon')).toHaveAttribute('src', /blade\.webp$/);
  await a.waitForTimeout(400);
  await a.screenshot({ path: testInfo.outputPath('weapons-blade.png') });
  await a.keyboard.press('2');
  await a.waitForFunction(() => window.__debug?.viewmodelId() === 'sparrow', undefined, { timeout: 8_000 });
  await expect(a.locator('#hud-weapon')).toHaveAttribute('src', /sparrow\.webp$/);
  await a.waitForTimeout(600);
  expect(await a.evaluate(() => window.__debug!.input().slot)).toBe(0);
  expect(await a.evaluate(() => window.__debug!.viewmodelId())).toBe('sparrow');

  await a.screenshot({ path: testInfo.outputPath('weapons-final.png') });

  expect(consoleErrors).toEqual([]);
}

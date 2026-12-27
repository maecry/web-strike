import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { basename, resolve } from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

// The Go server hosts one shared lobby/match, so this spec spawns its own
// ephemeral-port server (same pattern as match-scene/weapons specs).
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
      remotePlayerCount: () => number;
      buyOpen: () => boolean;
      pauseOpen: () => boolean;
      spectating: () => boolean;
      spectateTarget: () => number | null;
      liveElapsed: () => number;
      input: () => { keys: string[]; forward: number; side: number; buttons: number; pointerLocked: boolean };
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

test('hud: buy menu, scoreboard, radar and pause/settings', async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const server = await startIsolatedServer();
  const baseURL = server.url;
  const viewport = { width: 1280, height: 720 };
  const ctxA = await browser.newContext({ baseURL, viewport });
  const ctxB = await browser.newContext({ baseURL, viewport });
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  try {
    await runHudTest(a, b, baseURL, testInfo);
  } finally {
    await ctxA.close().catch(() => {});
    await ctxB.close().catch(() => {});
    server.stop();
  }
});

async function runHudTest(a: Page, b: Page, baseURL: string, testInfo: TestInfo): Promise<void> {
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
    await expect(p.locator('#match-placeholder canvas'), `${label} canvas`).toBeVisible();
  }

  // --- Buy menu during freeze / live buy window ---
  await expect(a.locator('#hud-money')).toHaveText('$800');
  await a.keyboard.press('b');
  await expect(a.locator('#buy-menu')).toBeVisible();
  expect(await a.evaluate(() => window.__debug!.buyOpen())).toBe(true);
  expect(await a.evaluate(() => document.pointerLockElement === null)).toBe(true);
  await expect(a.locator('#buy-reason')).toHaveText('');
  await expect(a.locator('#buy-menu .buy-cat')).toHaveCount(6);
  await a.screenshot({ path: testInfo.outputPath('hud-buy.png') });

  // Rook is in Pistols: $300 of the starting $800.
  const rook = a.locator('#buy-menu .buy-item[data-item-id="rook"]');
  await expect(rook).toBeVisible();
  await rook.click();
  await expect(a.locator('#buy-money')).toHaveText('$500', { timeout: 6_000 });
  await expect(a.locator('#hud-money')).toHaveText('$500', { timeout: 6_000 });
  await expect(rook).toContainText('Owned');
  await expect(rook).toHaveClass(/is-owned/);
  await expect(rook.locator('.buy-sell')).toBeVisible();
  // Non-owned items do not show a Sell button.
  await expect(a.locator('#buy-menu .buy-item[data-item-id="wasp"] .buy-sell')).toHaveCount(0);
  await a.screenshot({ path: testInfo.outputPath('hud-buy-owned.png') });

  await a.keyboard.press('b');
  await expect(a.locator('#buy-menu')).toBeHidden();
  expect(await a.evaluate(() => window.__debug!.buyOpen())).toBe(false);

  // --- Scoreboard: Tab hold/release ---
  await a.keyboard.down('Tab');
  await expect(a.locator('#scoreboard')).toBeVisible();
  await expect(a.locator('#scoreboard')).toContainText('Alice');
  await expect(a.locator('#scoreboard')).toContainText('Bob');
  await expect(a.locator('#scoreboard .score-team.team-raiders')).toContainText('Alice');
  await expect(a.locator('#scoreboard .score-team.team-wardens')).toContainText('Bob');
  await expect(a.locator('#scoreboard tr.is-local')).toHaveCount(1);
  await a.screenshot({ path: testInfo.outputPath('hud-scoreboard.png') });
  await a.keyboard.up('Tab');
  await expect(a.locator('#scoreboard')).toBeHidden();

  // --- After live begins (> 5 s) the buy menu is still available in spawn until 20 s ---
  await a.waitForFunction(
    () => window.__debug?.phase() === 'live' && window.__debug!.liveElapsed() > 5,
    undefined,
    { timeout: 30_000 },
  );
  const elapsed = await a.evaluate(() => window.__debug!.liveElapsed());
  expect(elapsed).toBeGreaterThan(5);
  expect(elapsed).toBeLessThanOrEqual(20);
  await a.keyboard.press('b');
  await expect(a.locator('#buy-menu')).toBeVisible();
  await expect(a.locator('#buy-reason')).toHaveText('');
  await expect(a.locator('#buy-menu .buy-item[data-item-id="rook"]')).toContainText('Owned');
  await a.keyboard.press('b');
  await expect(a.locator('#buy-menu')).toBeHidden();

  // --- Radar canvas has non-background pixels (map + markers) ---
  const radarPixels = await a.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#radar-canvas');
    if (!canvas) return { opaque: 0, lit: 0, w: 0, h: 0, rect: null as DOMRect | null };
    const ctx = canvas.getContext('2d');
    if (!ctx) return { opaque: 0, lit: 0, w: canvas.width, h: canvas.height, rect: null };
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let opaque = 0;
    let lit = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3]! > 200) opaque++;
      const max = Math.max(data[i]!, data[i + 1]!, data[i + 2]!);
      if (data[i + 3]! > 200 && max > 80) lit++;
    }
    return { opaque, lit, w: canvas.width, h: canvas.height, rect: canvas.getBoundingClientRect().toJSON() };
  });
  expect(radarPixels.opaque, `radar opaque pixels ${JSON.stringify(radarPixels)}`).toBeGreaterThan(1000);
  expect(radarPixels.lit, `radar lit pixels ${JSON.stringify(radarPixels)}`).toBeGreaterThan(500);
  expect(radarPixels.rect?.width).toBe(180);
  await a.screenshot({ path: testInfo.outputPath('hud-live.png') });

  // --- Pause menu (Esc), Tab hidden while open, settings persisted ---
  await a.keyboard.press('Escape');
  await expect(a.locator('#pause-menu')).toBeVisible();
  expect(await a.evaluate(() => window.__debug!.pauseOpen())).toBe(true);
  expect(await a.evaluate(() => document.pointerLockElement === null)).toBe(true);
  await a.keyboard.down('Tab');
  await expect(a.locator('#scoreboard')).toBeHidden();
  await a.keyboard.up('Tab');
  await expect(a.locator('#set-sensitivity')).toHaveValue('1');
  await expect(a.locator('#set-resolution')).toHaveValue('1');
  await expect(a.locator('#set-crosshair-color')).toHaveValue('#00ff00');
  await a.screenshot({ path: testInfo.outputPath('hud-pause.png') });

  await a.locator('#set-resolution').selectOption('0.75');
  expect(await a.evaluate(() => window.localStorage.getItem('ws.resolutionScale'))).toBe('0.75');
  await a.locator('#set-sensitivity').fill('2.5');
  expect(await a.evaluate(() => window.localStorage.getItem('ws.sensitivity'))).toBe('2.5');
  await a.keyboard.press('m');
  expect(await a.evaluate(() => window.localStorage.getItem('ws.muted'))).toBe('true');
  await expect(a.locator('#pause-mute-state')).toContainText('Muted');

  // Esc closes, then Esc + Resume button closes and re-locks the pointer.
  await a.keyboard.press('Escape');
  await expect(a.locator('#pause-menu')).toBeHidden();
  expect(await a.evaluate(() => window.__debug!.pauseOpen())).toBe(false);
  await a.keyboard.press('Escape');
  await expect(a.locator('#pause-menu')).toBeVisible();
  await a.locator('#pause-resume').click();
  await expect(a.locator('#pause-menu')).toBeHidden();

  expect(consoleErrors).toEqual([]);
}

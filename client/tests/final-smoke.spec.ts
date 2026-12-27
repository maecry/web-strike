import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { basename, resolve } from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

// Final smoke: two pages on an isolated ephemeral-port Go server play the real
// buy/utility/combat/UI loop and check the perf hook budgets. Screenshots go to
// testInfo.outputPath unless WEBSTRIKE_SHOT_DIR is set (used for the task report).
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
  // WEBSTRIKE_SERVER_EXE opts into testing a prebuilt binary (e.g. dist/webstrike.exe) instead of `go run`.
  const exe = process.env.WEBSTRIKE_SERVER_EXE;
  const child: ChildProcess = exe
    ? spawn(resolve(exe), ['-addr', `127.0.0.1:${port}`], { cwd: root, stdio: 'ignore' })
    : spawn('go', ['run', './cmd/server', '-addr', `127.0.0.1:${port}`], { cwd: root, stdio: 'ignore' });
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

interface PerfSnapshot {
  avgFps: number;
  p95FrameMs: number;
  drawCalls: number;
  triangles: number;
  smokeAndFireSprites: number;
  transientSprites: number;
}

declare global {
  interface Window {
    __appState?: 'menu' | 'lobby' | 'loading' | 'match' | 'error';
    __debug?: {
      localPos: () => { x: number; y: number; z: number };
      phase: () => string;
      mapSolidCount: () => number;
      buyOpen: () => boolean;
      pauseOpen: () => boolean;
      liveElapsed: () => number;
      smokeCount: () => number;
      audioCounters: () => { sources: number; failedLoads: number };
      setView: (yawDeg: number, pitchDeg: number) => void;
      perf: () => PerfSnapshot;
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

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const dir = process.env.WEBSTRIKE_SHOT_DIR;
  await page.screenshot({ path: dir ? resolve(dir, name) : testInfo.outputPath(name) });
}

async function canvasSample(page: Page): Promise<number[]> {
  return page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#match-placeholder canvas');
    if (!canvas) return [];
    const w = 64;
    const h = 36;
    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    const ctx = off.getContext('2d');
    if (!ctx) return [];
    ctx.drawImage(canvas, 0, 0, w, h);
    return Array.from(ctx.getImageData(0, 0, w, h).data);
  });
}

function diffFraction(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let changed = 0;
  const pixels = a.length / 4;
  for (let i = 0; i < a.length; i += 4) {
    const d = Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(a[i + 2]! - b[i + 2]!);
    if (d > 24) changed++;
  }
  return changed / pixels;
}

test('final smoke: two-page match with real buy menu, utility, combat, HUD/UI and perf budgets', async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const server = await startIsolatedServer();
  const baseURL = server.url;
  const viewport = { width: 1280, height: 720 };
  const ctxA = await browser.newContext({ baseURL, viewport });
  const ctxB = await browser.newContext({ baseURL, viewport });
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  try {
    await runFinalSmoke(a, b, baseURL, testInfo);
  } finally {
    await ctxA.close().catch(() => {});
    await ctxB.close().catch(() => {});
    server.stop();
  }
});

async function runFinalSmoke(a: Page, b: Page, baseURL: string, testInfo: TestInfo): Promise<void> {
  const consoleErrors: string[] = [];
  const badResponses: string[] = [];
  for (const [label, p] of [
    ['A', a],
    ['B', b],
  ] as const) {
    p.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`${label}: ${msg.text()}`);
    });
    p.on('pageerror', (err) => consoleErrors.push(`${label} pageerror: ${String(err)}`));
    p.on('response', (res) => {
      if (res.status() >= 400) badResponses.push(`${label}: ${res.status()} ${res.url()}`);
    });
  }

  // --- Lobby: host sets first-to 5, both ready ---
  await join(a, baseURL, 'Alice');
  await join(b, baseURL, 'Bob');
  await pickTeam(a, 'raiders');
  await pickTeam(b, 'wardens');
  await a.bringToFront();
  await a.locator('#first-to').selectOption('5');
  await expect(a.locator('#lobby-first-to-label')).toHaveText('5');
  await shot(a, testInfo, 'task-17-lobby.png');

  await a.locator('#ready-btn').click();
  await b.locator('#ready-btn').click();

  for (const [label, p] of [
    ['A', a],
    ['B', b],
  ] as const) {
    await expect(p.locator('#lobby'), `${label} lobby hidden`).toBeHidden({ timeout: 15_000 });
    await p.waitForFunction(() => window.__appState === 'match' && Boolean(window.__debug), undefined, {
      timeout: 20_000,
    });
    await p.waitForFunction(() => window.__debug!.mapSolidCount() > 50, undefined, { timeout: 15_000 });
    await expect(p.locator('#match-placeholder canvas'), `${label} canvas`).toBeVisible();
  }
  await a.bringToFront();

  // --- Buy smoke + flashbang + Frag through the real buy menu (freeze/buy window) ---
  await expect(a.locator('#hud-money')).toHaveText('$800');
  await a.keyboard.press('b');
  await expect(a.locator('#buy-menu')).toBeVisible();
  expect(await a.evaluate(() => window.__debug!.buyOpen())).toBe(true);
  await expect(a.locator('#buy-reason')).toHaveText('');
  await a.locator('#buy-menu .buy-cat[data-cat="Utility"]').click();

  const buy = async (id: string, money: string): Promise<void> => {
    const item = a.locator(`#buy-menu .buy-item[data-item-id="${id}"]`);
    await expect(item).toBeVisible();
    await expect(item).toHaveAttribute('data-enabled', 'true');
    await item.click();
    await expect(a.locator('#buy-money')).toHaveText(money, { timeout: 8_000 });
    await expect(a.locator('#hud-money')).toHaveText(money, { timeout: 8_000 });
  };
  await buy('smoke', '$500'); // 300
  await buy('flashbang', '$300'); // 200
  await buy('frag', '$0'); // 300 -> all $800 spent
  await expect(a.locator('#buy-menu .buy-item[data-item-id="smoke"]')).toHaveClass(/is-owned/);
  await expect(a.locator('#buy-menu .buy-item[data-item-id="flashbang"]')).toHaveClass(/is-owned/);
  await expect(a.locator('#buy-menu .buy-item[data-item-id="frag"]')).toHaveClass(/is-owned/);
  await shot(a, testInfo, 'task-17-buy.png');
  await a.keyboard.press('b');
  await expect(a.locator('#buy-menu')).toBeHidden();
  expect(await a.evaluate(() => window.__debug!.buyOpen())).toBe(false);

  // --- Live: Raider spawn with HUD ---
  for (const p of [a, b]) {
    await p.waitForFunction(() => window.__debug?.phase() === 'live', undefined, { timeout: 30_000 });
  }
  await a.bringToFront();
  await a.waitForTimeout(2_000);
  const liveSample = await canvasSample(a);
  expect(liveSample.length, 'live canvas sample').toBeGreaterThan(0);
  await shot(a, testInfo, 'task-17-live.png');

  // --- Radar renders non-background pixels (map + markers) ---
  const radarPixels = await a.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#radar-canvas');
    if (!canvas) return { opaque: 0, lit: 0 };
    const ctx = canvas.getContext('2d');
    if (!ctx) return { opaque: 0, lit: 0 };
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let opaque = 0;
    let lit = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3]! > 200) opaque++;
      const max = Math.max(data[i]!, data[i + 1]!, data[i + 2]!);
      if (data[i + 3]! > 200 && max > 80) lit++;
    }
    return { opaque, lit };
  });
  expect(radarPixels.opaque, `radar opaque pixels ${JSON.stringify(radarPixels)}`).toBeGreaterThan(1000);
  expect(radarPixels.lit, `radar lit pixels ${JSON.stringify(radarPixels)}`).toBeGreaterThan(500);

  // --- Throw the smoke: slot 4 starts on Frag, wheel cycles Frag -> Flashbang -> Smoke ---
  const canvas = a.locator('#match-placeholder canvas');
  await a.keyboard.press('4');
  await a.waitForTimeout(400);
  await canvas.hover({ position: { x: 640, y: 360 } });
  await a.mouse.wheel(0, 100);
  await a.waitForTimeout(300);
  await a.mouse.wheel(0, 100);
  await a.waitForTimeout(400);
  await a.evaluate(() => window.__debug!.setView(-90, -8));
  await a.waitForTimeout(300);
  const beforeSmoke = await canvasSample(a);
  await canvas.click({ position: { x: 640, y: 360 } });
  await expect
    .poll(async () => a.evaluate(() => window.__debug?.smokeCount() ?? 0), { timeout: 12_000 })
    .toBeGreaterThanOrEqual(1);
  await a.waitForTimeout(1_200);
  await expect(a.locator('#smoke-fog')).toBeHidden();
  const afterSmoke = await canvasSample(a);
  expect(diffFraction(beforeSmoke, afterSmoke), 'smoke bloom changes the rendered frame').toBeGreaterThan(0.02);
  await shot(a, testInfo, 'task-17-smoke.png');

  // --- Fire and reload the Sparrow (slot 2) ---
  await a.keyboard.press('2');
  await a.waitForTimeout(600);
  const ammoBefore = (await a.locator('#hud-ammo').textContent())?.trim() ?? '';
  expect(ammoBefore, 'sparrow ammo before firing').not.toBe('');
  const [magBefore, reserveBefore] = ammoBefore.split('/').map((s) => Number(s.trim()));
  await canvas.click({ position: { x: 640, y: 360 } });
  await expect.poll(async () => (await a.locator('#hud-ammo').textContent())?.trim(), { timeout: 8_000 }).not.toBe(ammoBefore);
  const ammoFired = (await a.locator('#hud-ammo').textContent())?.trim() ?? '';
  expect(Number(ammoFired.split('/')[0]), `ammo after firing ${ammoFired}`).toBe(magBefore! - 1);
  await expect
    .poll(async () => a.evaluate(() => window.__debug?.audioCounters().sources ?? 0), { timeout: 8_000 })
    .toBeGreaterThan(0);
  expect((await a.evaluate(() => window.__debug!.audioCounters())).failedLoads).toBe(0);
  await a.keyboard.press('r');
  // Reload refills the magazine from reserve: "mag / reserve-1".
  await expect
    .poll(
      async () => {
        const text = (await a.locator('#hud-ammo').textContent())?.trim() ?? '';
        const [mag, reserve] = text.split('/').map((s) => Number(s.trim()));
        return mag === magBefore && reserve === reserveBefore! - 1;
      },
      { timeout: 8_000 },
    )
    .toBe(true);

  // --- Scoreboard (Tab hold/release) ---
  await a.keyboard.down('Tab');
  await expect(a.locator('#scoreboard')).toBeVisible();
  await expect(a.locator('#scoreboard')).toContainText('Alice');
  await expect(a.locator('#scoreboard')).toContainText('Bob');
  await a.keyboard.up('Tab');
  await expect(a.locator('#scoreboard')).toBeHidden();

  // --- Buy menu open/close during live ---
  await a.keyboard.press('b');
  await expect(a.locator('#buy-menu')).toBeVisible();
  expect(await a.evaluate(() => window.__debug!.buyOpen())).toBe(true);
  await a.keyboard.press('b');
  await expect(a.locator('#buy-menu')).toBeHidden();
  expect(await a.evaluate(() => window.__debug!.buyOpen())).toBe(false);

  // --- Pause menu (Esc) ---
  await a.keyboard.press('Escape');
  await expect(a.locator('#pause-menu')).toBeVisible();
  expect(await a.evaluate(() => window.__debug!.pauseOpen())).toBe(true);
  await a.keyboard.press('Escape');
  await expect(a.locator('#pause-menu')).toBeHidden();
  expect(await a.evaluate(() => window.__debug!.pauseOpen())).toBe(false);

  // --- Perf: wait for the first 5 s window, then assert budgets ---
  await a.waitForFunction(() => (window.__debug?.perf().avgFps ?? 0) > 0, undefined, { timeout: 20_000 });
  const perf = await a.evaluate(() => window.__debug!.perf());
  testInfo.annotations.push({ type: 'perf', description: JSON.stringify(perf) });
  console.log(`FINAL-SMOKE PERF ${JSON.stringify(perf)}`);
  expect(perf.drawCalls, 'draw calls per frame').toBeGreaterThan(0);
  expect(perf.drawCalls, 'draw calls per frame').toBeLessThanOrEqual(200);
  expect(perf.triangles, 'triangles per frame').toBeGreaterThan(0);
  expect(perf.triangles, 'triangles per frame').toBeLessThanOrEqual(500_000);
  expect(perf.smokeAndFireSprites, 'smoke/fire sprites').toBeLessThanOrEqual(64);
  expect(perf.transientSprites, 'transient sprites').toBeLessThanOrEqual(32);
  expect(perf.avgFps).toBeGreaterThan(0);
  expect(perf.p95FrameMs).toBeGreaterThan(0);

  expect(consoleErrors, JSON.stringify(badResponses)).toEqual([]);
  expect(badResponses, 'HTTP >= 400 responses').toEqual([]);
}

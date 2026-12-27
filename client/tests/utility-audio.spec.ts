import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { basename, resolve } from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

// Isolated server per spec: the Go server keeps one shared lobby/match.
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

async function startIsolatedServer(): Promise<{ url: string; stop: () => Promise<void> }> {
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
  const stop = async (): Promise<void> => {
    if (exited || !child.pid) return;
    if (process.platform === 'win32') {
      await new Promise<void>((resolveStop) => {
        const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        const timer = setTimeout(resolveStop, 5000);
        (timer as unknown as { unref?: () => void }).unref?.();
        const done = (): void => {
          clearTimeout(timer);
          resolveStop();
        };
        killer.once('exit', done);
        killer.once('error', done);
      });
    } else {
      child.kill();
      await new Promise<void>((resolveStop) => child.once('exit', () => resolveStop()));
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
  await stop();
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
      input: () => { keys: string[]; forward: number; side: number; buttons: number; slot: number };
      buy: (id: string) => void;
      smokeCount: () => number;
      fireCount: () => number;
      audioCounters: () => { sources: number; failedLoads: number };
      smokePositions: () => { x: number; y: number; z: number; radius: number }[];
      setView: (yawDeg: number, pitchDeg: number) => void;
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

/** Coarse canvas pixel sample for before/after visual diffing. */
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

test('utility + audio: smoke throw blooms, hides fog outside, and Sparrow shot plays reference audio', async ({ browser }, testInfo) => {
  test.setTimeout(150_000);
  const server = await startIsolatedServer();
  const baseURL = server.url;
  const viewport = { width: 1280, height: 720 };
  const ctxA = await browser.newContext({ baseURL, viewport });
  const ctxB = await browser.newContext({ baseURL, viewport });
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  try {
    await runUtilityAudioTest(a, b, baseURL, testInfo);
  } finally {
    await ctxA.close().catch(() => {});
    await ctxB.close().catch(() => {});
    await server.stop();
  }
});

async function runUtilityAudioTest(a: Page, b: Page, baseURL: string, testInfo: TestInfo): Promise<void> {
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

  await join(a, baseURL, 'Alice');
  await join(b, baseURL, 'Bob');
  await pickTeam(a, 'raiders');
  await pickTeam(b, 'wardens');
  await a.locator('#ready-btn').click();
  await b.locator('#ready-btn').click();
  // A hidden background page gets its rAF loop throttled, stalling prediction.
  await a.bringToFront();

  // Page A enters the match and buys a smoke during the buy window (freeze or early live).
  await a.waitForFunction(() => window.__appState === 'match' && Boolean(window.__debug), undefined, { timeout: 20_000 });
  await expect(a.locator('#hud-money')).toHaveText('$800');
  await a.evaluate(() => window.__debug!.buy('smoke'));
  await expect(a.locator('#hud-money')).toHaveText('$500', { timeout: 8_000 });

  await b.waitForFunction(() => window.__appState === 'match' && Boolean(window.__debug), undefined, { timeout: 20_000 });
  for (const p of [a, b]) {
    await p.waitForFunction(() => window.__debug?.phase() === 'live', undefined, { timeout: 25_000 });
    await expect(p.locator('#match-placeholder canvas')).toBeVisible();
  }
  await expect(a.locator('#smoke-fog')).toBeHidden();

  // Select slot 4 (the smoke), face east into the open lane and aim slightly down.
  await a.keyboard.press('4');
  await a.waitForTimeout(400);
  await a.evaluate(() => window.__debug!.setView(-90, -8));
  await a.waitForTimeout(250);
  const beforeSample = await canvasSample(a);
  await a.screenshot({ path: testInfo.outputPath('utility-before-throw.png') });

  // LMB on the canvas throws the smoke forward; bloom occurs ~1.5 s later.
  const canvas = a.locator('#match-placeholder canvas');
  await canvas.click({ position: { x: 640, y: 360 } });
  await expect
    .poll(async () => a.evaluate(() => window.__debug?.smokeCount() ?? 0), { timeout: 10_000 })
    .toBeGreaterThanOrEqual(1);
  await a.waitForTimeout(1_200);
  await expect(a.locator('#smoke-fog')).toBeHidden();
  const posNow = await a.evaluate(() => ({ pos: window.__debug!.localPos(), smokes: window.__debug!.smokePositions() }));
  expect(posNow.smokes.length, JSON.stringify(posNow)).toBeGreaterThan(0);
  const afterSample = await canvasSample(a);
  const changed = diffFraction(beforeSample, afterSample);
  expect(changed, 'smoke bloom changes the rendered frame').toBeGreaterThan(0.02);
  await a.screenshot({ path: testInfo.outputPath('utility-smoke-bloom.png') });

  // Draw the Sparrow again and fire once; sample counters after the draw sound
  // settles so only the shot itself can raise the count (smoke hiss already played).
  await a.keyboard.press('2');
  await a.waitForTimeout(600);
  const beforeShot = await a.evaluate(() => window.__debug!.audioCounters());
  await canvas.click({ position: { x: 640, y: 360 } });
  await expect
    .poll(async () => a.evaluate(() => window.__debug?.audioCounters().sources ?? 0), { timeout: 10_000 })
    .toBeGreaterThan(beforeShot.sources);
  const counters = await a.evaluate(() => window.__debug!.audioCounters());
  expect(counters.failedLoads).toBe(0);
  await a.waitForTimeout(300);
  await a.screenshot({ path: testInfo.outputPath('utility-after-fire.png') });

  expect(consoleErrors, JSON.stringify(badResponses)).toEqual([]);
}

import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { basename, resolve } from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

// The Go server keeps a single shared lobby/match; run this spec against its own
// fresh server so it can run alongside lobby.spec.ts in the same Playwright run.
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
      input: () => { keys: string[]; forward: number; side: number; buttons: number };
      buy: (id: string) => void;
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

test('match: siesta scene renders, remote players sync and W moves the local player north', async ({ browser }, testInfo) => {
  const server = await startIsolatedServer();
  const baseURL = server.url;
  const viewport = { width: 1280, height: 720 };
  const ctxA = await browser.newContext({ baseURL, viewport });
  const ctxB = await browser.newContext({ baseURL, viewport });
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  try {
    await runMatchTest(a, b, baseURL, testInfo);
  } finally {
    await ctxA.close().catch(() => {});
    await ctxB.close().catch(() => {});
    server.stop();
  }
});

async function runMatchTest(a: Page, b: Page, baseURL: string, testInfo: TestInfo): Promise<void> {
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

  // A connects first so A (id 1) is host. A plays Raider (yaw 0 faces north), B plays Warden.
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
    await expect(p.locator('#lobby'), `${label} lobby hidden`).toBeHidden({ timeout: 8_000 });
    await p.waitForFunction(() => window.__appState === 'match', undefined, { timeout: 8_000 });
    await p.waitForFunction(
      () => Boolean(window.__debug) && window.__debug!.mapSolidCount() > 50,
      undefined,
      { timeout: 8_000 },
    );
    await p.waitForFunction(() => window.__debug!.phase() === 'live', undefined, { timeout: 12_000 });
    await expect(p.locator('#match-placeholder canvas'), `${label} canvas`).toBeVisible();
    await p.waitForFunction(() => window.__debug!.remotePlayerCount() > 0, undefined, { timeout: 8_000 });
  }

  // Let the operator models finish streaming, then grab a screenshot of A's view.
  await a.waitForTimeout(2_000);
  const screenshotA = testInfo.outputPath('match-scene-a.png');
  const screenshotB = testInfo.outputPath('match-scene-b.png');
  await a.screenshot({ path: screenshotA });
  await b.screenshot({ path: screenshotB });

  // WebGL canvas must show the textured map/sky, not a blank background.
  const differingFraction = await a.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#match-placeholder canvas');
    if (!canvas) return 0;
    const bg = getComputedStyle(document.body).backgroundColor;
    const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(bg);
    const bgRgb = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
    const size = 128;
    const off = document.createElement('canvas');
    off.width = size;
    off.height = size;
    const ctx = off.getContext('2d');
    if (!ctx) return 0;
    ctx.drawImage(canvas, 0, 0, size, size);
    const data = ctx.getImageData(0, 0, size, size).data;
    let differing = 0;
    for (let i = 0; i < data.length; i += 4) {
      const diff =
        Math.abs(data[i]! - bgRgb[0]!) + Math.abs(data[i + 1]! - bgRgb[1]!) + Math.abs(data[i + 2]! - bgRgb[2]!);
      if (diff > 24) differing++;
    }
    return differing / (size * size);
  });
  expect(differingFraction, 'non-background pixel fraction').toBeGreaterThan(0.3);

  // Hold W: Raider spawn faces north, so the predicted z must decrease by > 100 u.
  const zBefore = await a.evaluate(() => window.__debug!.localPos().z);
  await a.keyboard.down('w');
  await a.waitForFunction(() => window.__debug!.input().keys.includes('KeyW'), undefined, { timeout: 2_000 });
  await a.waitForTimeout(700);
  await a.keyboard.up('w');
  await a.waitForTimeout(150);
  const zAfter = await a.evaluate(() => window.__debug!.localPos().z);
  expect(zBefore - zAfter, `z moved from ${zBefore} to ${zAfter}`).toBeGreaterThan(100);

  expect(consoleErrors).toEqual([]);
}

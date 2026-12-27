import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { basename, resolve } from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

// Isolated server (same pattern as weapons.spec.ts): this spec drives lobby knife
// selection, the selected knife viewmodel and the cosmetic inspect animation.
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
    __lobbyDebug?: { knife: () => string; setKnife: (id: string) => void };
    __debug?: {
      localPos: () => { x: number; y: number; z: number };
      phase: () => string;
      mapSolidCount: () => number;
      viewmodelId: () => string;
      viewmodelTriangles: () => number;
      viewmodelReady: () => boolean;
      setViewModelVisible: (visible: boolean) => void;
      remotePlayerCount: () => number;
      input: () => { keys: string[]; forward: number; side: number; buttons: number; slot: number };
      knife: () => string;
      setKnife: (id: string) => void;
      setViewModel: (id: string | null) => void;
      inspectActive: () => boolean;
      inspectTime: () => number;
    };
  }
}

const KNIVES = [
  'blade_butterfly',
  'blade_karambit',
  'blade_m9',
  'blade_flip',
  'blade_huntsman',
  'blade_falchion',
  'blade_bowie',
  'blade_stiletto',
  'blade_talon',
  'blade_ursus',
  'blade_navaja',
  'blade_gut',
];

async function pickTeam(page: Page, team: 'raiders' | 'wardens'): Promise<void> {
  const btn = page.locator(`[data-team="${team}"]`);
  if ((await btn.getAttribute('aria-pressed')) !== 'true') {
    await expect(btn).toBeEnabled();
    await btn.click();
  }
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
}

test('knives + inspect: lobby picker, selected knife viewmodel, F inspect and cancellations', async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const server = await startIsolatedServer();
  const baseURL = server.url;
  const viewport = { width: 1280, height: 720 };
  const ctxA = await browser.newContext({ baseURL, viewport });
  const ctxB = await browser.newContext({ baseURL, viewport });
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  try {
    await runKnivesTest(a, b, baseURL, testInfo);
  } finally {
    await ctxA.close().catch(() => {});
    await ctxB.close().catch(() => {});
    server.stop();
  }
});

async function runKnivesTest(a: Page, b: Page, baseURL: string, testInfo: TestInfo): Promise<void> {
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

  // A picks name + karambit in the lobby UI BEFORE joining; the picker is filled from game data.
  await a.goto(`${baseURL}/`);
  await expect(a.locator('#knife-select option[value="blade_karambit"]')).toHaveCount(1);
  await expect(a.locator('#knife-select option')).toHaveCount(13);
  await a.locator('#player-name').fill('Alice');
  await a.locator('#knife-select').selectOption('blade_karambit');
  await a.locator('#connect-btn').click();
  await expect(a.locator('#lobby-players')).toContainText('Alice');
  await a.waitForFunction(() => window.__appState === 'lobby');
  const cardA = a.locator('#lobby-players .player-card', { hasText: 'Alice' });
  await expect(cardA).toHaveAttribute('data-player-knife', 'blade_karambit');
  await expect(cardA).toContainText('Karambit Blade');
  await a.waitForFunction(() => window.__lobbyDebug?.knife() === 'blade_karambit');

  // B picks butterfly before joining; A's roster sees B's knife, and B sees A's karambit.
  await b.goto(`${baseURL}/`);
  await expect(b.locator('#knife-select option[value="blade_butterfly"]')).toHaveCount(1);
  await b.locator('#player-name').fill('Bob');
  await b.locator('#knife-select').selectOption('blade_butterfly');
  await b.locator('#connect-btn').click();
  await expect(b.locator('#lobby-players')).toContainText('Bob');
  await b.waitForFunction(() => window.__appState === 'lobby');
  const cardBOnA = a.locator('#lobby-players .player-card', { hasText: 'Bob' });
  await expect(cardBOnA).toHaveAttribute('data-player-knife', 'blade_butterfly');
  await expect(cardBOnA).toContainText('Butterfly Blade');
  await expect(b.locator('#lobby-players .player-card', { hasText: 'Alice' })).toContainText('Karambit Blade');
  await a.screenshot({ path: testInfo.outputPath('lobby-knife-picker.png') });

  // Changing the knife after joining sends immediately and broadcasts to the other player.
  await b.locator('#knife-select').selectOption('blade_talon');
  await expect(cardBOnA).toHaveAttribute('data-player-knife', 'blade_talon');
  await expect(cardBOnA).toContainText('Talon Blade');
  await b.waitForFunction(() => window.__lobbyDebug?.knife() === 'blade_talon');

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
  }

  // A holds the default Sparrow first; `viewmodelId` reports the selected knife id on slot 3.
  await a.waitForFunction(() => window.__debug?.viewmodelId() === 'sparrow', undefined, { timeout: 8_000 });
  await a.waitForFunction(() => (window.__debug?.viewmodelTriangles() ?? 0) > 0, undefined, { timeout: 20_000 });
  await a.keyboard.press('3');
  await a.waitForFunction(() => window.__debug?.viewmodelId() === 'blade_karambit', undefined, { timeout: 8_000 });
  await a.waitForFunction(() => window.__debug?.viewmodelReady() === true, undefined, { timeout: 20_000 });
  await a.waitForFunction(() => (window.__debug?.viewmodelTriangles() ?? 0) > 0, undefined, { timeout: 20_000 });
  expect(await a.evaluate(() => window.__debug!.knife())).toBe('blade_karambit');
  await expect(a.locator('#hud-weapon')).toHaveAttribute('src', /blade\.webp$/);
  await a.waitForTimeout(700);

  // The selected knife (and its team arms) draw pixels over the world.
  const viewDiff = await a.evaluate(async () => {
    const canvas = document.querySelector<HTMLCanvasElement>('#match-placeholder canvas');
    if (!canvas) return { total: 0, quadrant: 0 };
    const w = 320;
    const h = 180;
    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    const ctx = off.getContext('2d');
    if (!ctx) return { total: 0, quadrant: 0 };
    const nextFrame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));
    const sample = (): Uint8ClampedArray => {
      ctx.drawImage(canvas, 0, 0, w, h);
      return ctx.getImageData(0, 0, w, h).data;
    };
    for (let attempt = 0; attempt < 20; attempt++) {
      const shown = sample();
      window.__debug!.setViewModelVisible(false);
      await nextFrame();
      await nextFrame();
      const hidden = sample();
      window.__debug!.setViewModelVisible(true);
      await nextFrame();
      await nextFrame();
      let total = 0;
      let quadrant = 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const d =
            Math.abs(shown[i]! - hidden[i]!) + Math.abs(shown[i + 1]! - hidden[i + 1]!) + Math.abs(shown[i + 2]! - hidden[i + 2]!);
          if (d > 30) {
            total++;
            if (x >= w / 2 && y >= h / 2) quadrant++;
          }
        }
      }
      const result = { total: total / (w * h), quadrant: quadrant / ((w / 2) * (h / 2)) };
      if (result.total > 0.005) return result;
      await new Promise((r) => setTimeout(r, 250));
    }
    return { total: 0, quadrant: 0 };
  });
  expect(viewDiff.total, `karambit viewmodel pixel diff ${JSON.stringify(viewDiff)}`).toBeGreaterThan(0.005);
  expect(viewDiff.quadrant, `karambit lower-right diff ${JSON.stringify(viewDiff)}`).toBeGreaterThan(0.01);

  const saveFrame = (): Promise<void> =>
    a.evaluate(() => {
      const w = 160;
      const h = 90;
      const canvas = document.querySelector<HTMLCanvasElement>('#match-placeholder canvas');
      const off = document.createElement('canvas');
      off.width = w;
      off.height = h;
      const ctx = off.getContext('2d');
      const store = window as unknown as { __frame?: number[] };
      if (canvas && ctx) {
        ctx.drawImage(canvas, 0, 0, w, h);
        store.__frame = Array.from(ctx.getImageData(0, 0, w, h).data);
      }
      return Promise.resolve();
    });
  const diffFromSaved = (): Promise<{ changed: number; total: number }> =>
    a.evaluate(() => {
      const w = 160;
      const h = 90;
      const canvas = document.querySelector<HTMLCanvasElement>('#match-placeholder canvas');
      const off = document.createElement('canvas');
      off.width = w;
      off.height = h;
      const ctx = off.getContext('2d');
      const store = window as unknown as { __frame?: number[] };
      if (!canvas || !ctx || !store.__frame) return Promise.resolve({ changed: 0, total: 1 });
      ctx.drawImage(canvas, 0, 0, w, h);
      const now = ctx.getImageData(0, 0, w, h).data;
      let changed = 0;
      let total = 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const d =
            Math.abs(now[i]! - store.__frame[i]!) + Math.abs(now[i + 1]! - store.__frame[i + 1]!) + Math.abs(now[i + 2]! - store.__frame[i + 2]!);
          if (d > 40) changed++;
          total++;
        }
      }
      return Promise.resolve({ changed, total });
    });

  // Karambit idle screenshot + frame, then F starts the inspect.
  await a.screenshot({ path: testInfo.outputPath('inspect-knife-karambit-idle.png') });
  await saveFrame();
  await a.keyboard.press('f');
  await expect.poll(() => a.evaluate(() => window.__debug!.inspectActive()), { timeout: 3_000 }).toBe(true);
  await a.waitForTimeout(450);
  expect(await a.evaluate(() => window.__debug!.inspectActive()), 'still inspecting mid-motion').toBe(true);
  const karambitDiff = await diffFromSaved();
  expect(karambitDiff.changed / karambitDiff.total, `inspect pixel diff ${JSON.stringify(karambitDiff)}`).toBeGreaterThan(0.01);
  await a.screenshot({ path: testInfo.outputPath('inspect-knife-karambit-mid.png') });

  // Plays once and returns to idle by itself.
  await expect.poll(() => a.evaluate(() => window.__debug!.inspectActive()), { timeout: 4_000 }).toBe(false);

  // Retrigger restarts from zero.
  await a.keyboard.press('f');
  await expect.poll(() => a.evaluate(() => window.__debug!.inspectTime()), { timeout: 2_000 }).toBeGreaterThan(0.15);
  const beforeRestart = await a.evaluate(() => window.__debug!.inspectTime());
  await a.keyboard.press('f');
  const afterRestart = await a.evaluate(() => window.__debug!.inspectTime());
  expect(afterRestart, `retrigger restarts (${beforeRestart} -> ${afterRestart})`).toBeLessThan(beforeRestart);

  // Firing cancels the inspect immediately (LMB click on the canvas).
  await a.locator('#match-placeholder canvas').click({ position: { x: 640, y: 360 } });
  await expect.poll(() => a.evaluate(() => window.__debug!.inspectActive()), { timeout: 2_000 }).toBe(false);

  // Weapon switch cancels the inspect.
  await a.keyboard.press('f');
  await expect.poll(() => a.evaluate(() => window.__debug!.inspectActive()), { timeout: 2_000 }).toBe(true);
  // Headless pointer-lock/focus timing occasionally drops a key press; retry the slot key.
  for (let attempt = 0; attempt < 3; attempt++) {
    await a.keyboard.press('2');
    try {
      await a.waitForFunction(() => window.__debug?.viewmodelId() === 'sparrow', undefined, { timeout: 3_000 });
      break;
    } catch (err) {
      if (attempt === 2) throw err;
    }
  }
  await expect.poll(() => a.evaluate(() => window.__debug!.inspectActive()), { timeout: 1_000 }).toBe(false);

  // Pistol inspect: plays, cancels on reload (R), and is visually distinct from idle.
  await a.waitForTimeout(600);
  await saveFrame();
  await a.keyboard.press('f');
  await expect.poll(() => a.evaluate(() => window.__debug!.inspectActive()), { timeout: 2_000 }).toBe(true);
  await a.waitForTimeout(420);
  const pistolDiff = await diffFromSaved();
  expect(pistolDiff.changed / pistolDiff.total, `pistol inspect pixel diff ${JSON.stringify(pistolDiff)}`).toBeGreaterThan(0.01);
  await a.screenshot({ path: testInfo.outputPath('inspect-pistol-mid.png') });
  await a.keyboard.press('r');
  await expect.poll(() => a.evaluate(() => window.__debug!.inspectActive()), { timeout: 1_000 }).toBe(false);

  // Debug viewmodel preview: rifle (Marauder) inspect screenshot; then butterfly mid-flip.
  await a.evaluate(() => window.__debug!.setViewModel('marauder'));
  await a.waitForFunction(() => window.__debug?.viewmodelId() === 'marauder', undefined, { timeout: 8_000 });
  await a.waitForFunction(() => window.__debug?.viewmodelReady() === true, undefined, { timeout: 20_000 });
  await a.waitForFunction(() => (window.__debug?.viewmodelTriangles() ?? 0) > 0, undefined, { timeout: 20_000 });
  await a.waitForTimeout(700);
  await a.keyboard.press('f');
  await expect.poll(() => a.evaluate(() => window.__debug!.inspectActive()), { timeout: 2_000 }).toBe(true);
  await a.waitForTimeout(650);
  await a.screenshot({ path: testInfo.outputPath('inspect-rifle-mid.png') });
  await expect.poll(() => a.evaluate(() => window.__debug!.inspectActive()), { timeout: 4_000 }).toBe(false);

  await a.evaluate(() => window.__debug!.setViewModel('blade_butterfly'));
  await a.waitForFunction(() => window.__debug?.viewmodelId() === 'blade_butterfly', undefined, { timeout: 8_000 });
  await a.waitForFunction(() => window.__debug?.viewmodelReady() === true, undefined, { timeout: 20_000 });
  await a.waitForFunction(() => (window.__debug?.viewmodelTriangles() ?? 0) > 0, undefined, { timeout: 20_000 });
  await a.waitForTimeout(700);
  await a.screenshot({ path: testInfo.outputPath('knife-butterfly-idle.png') });
  await a.keyboard.press('f');
  await expect.poll(() => a.evaluate(() => window.__debug!.inspectActive()), { timeout: 2_000 }).toBe(true);
  await a.waitForTimeout(520);
  await a.screenshot({ path: testInfo.outputPath('inspect-knife-butterfly-flip.png') });
  await expect.poll(() => a.evaluate(() => window.__debug!.inspectActive()), { timeout: 4_000 }).toBe(false);

  // Every knife (12) loads and renders its real viewmodel; capture one screenshot each.
  for (const id of KNIVES) {
    await a.evaluate((knife) => window.__debug!.setViewModel(knife), id);
    await a.waitForFunction((knife) => window.__debug?.viewmodelId() === knife, id, { timeout: 10_000 });
    await a.waitForFunction(() => window.__debug?.viewmodelReady() === true, undefined, { timeout: 20_000 });
    await a.waitForFunction(() => (window.__debug?.viewmodelTriangles() ?? 0) > 0, undefined, { timeout: 20_000 });
    await a.waitForTimeout(600);
    await a.screenshot({ path: testInfo.outputPath(`knife-${id}.png`) });
    expect(await a.evaluate(() => window.__debug!.viewmodelId()), id).toBe(id);
  }
  await a.evaluate(() => window.__debug!.setViewModel(null));
  await a.waitForFunction(() => window.__debug?.viewmodelId() === 'sparrow', undefined, { timeout: 8_000 });

  expect(consoleErrors).toEqual([]);
}

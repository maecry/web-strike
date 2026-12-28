import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join as joinPath, resolve } from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

// Three-map rotation + post-match vote e2e. Spawns its own ephemeral server
// with WEBSTRIKE_TEST_FAST_MATCH=1 so the match can be fast-forwarded into
// match-end through the test-only testFinishMatch message.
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
    env: { ...process.env, WEBSTRIKE_TEST_FAST_MATCH: '1' },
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

interface VoteStateShape {
  open: boolean;
  lastMap: string;
  winner?: string;
  votes: { playerId: number; map: string }[];
}

declare global {
  interface Window {
    __voteDebug?: {
      state: () => VoteStateShape | null;
      lastResult: () => { winner: string; maps: { id: string; name: string }[] } | null;
    };
    __debug?: {
      phase: () => string;
      mapId: () => string;
      mapSolidCount: () => number;
      voteState: () => VoteStateShape | null;
      lastVoteResult: () => { winner: string; maps: { id: string; name: string }[] } | null;
      testFinishMatch?: (winner?: 'raiders' | 'wardens') => void;
      localPos: () => { x: number; y: number; z: number };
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

async function waitForMatch(page: Page, expectMapId: string, expectSolids: number): Promise<void> {
  await expect(page.locator('#lobby')).toBeHidden({ timeout: 10_000 });
  await page.waitForFunction(() => window.__appState === 'match', undefined, { timeout: 10_000 });
  await page.waitForFunction(
    (want) => Boolean(window.__debug) && window.__debug!.mapId() === want && window.__debug!.mapSolidCount() > 50,
    expectMapId,
    { timeout: 20_000 },
  );
  expect(await page.evaluate(() => window.__debug!.mapSolidCount())).toBe(expectSolids);
}

async function readyUpAndWaitForMatch(page: Page, expectMapId: string, expectSolids: number): Promise<void> {
  await expect(page.locator('#ready-btn')).toBeEnabled();
  if ((await page.locator('#ready-btn').getAttribute('data-ready')) !== 'true') {
    await page.locator('#ready-btn').click();
  }
  await waitForMatch(page, expectMapId, expectSolids);
}

test('map-vote: match-end vote overlay rotates siesta -> medina and the next match renders medina', async ({ browser }, testInfo: TestInfo) => {
  test.setTimeout(150_000);
  const server = await startIsolatedServer();
  const baseURL = server.url;
  const viewport = { width: 1280, height: 720 };
  const shotDir = process.env.WEBSTRIKE_SHOT_DIR ?? joinPath(tmpdir(), 'webstrike-shots');
  mkdirSync(shotDir, { recursive: true });
  const ctxA = await browser.newContext({ baseURL, viewport });
  const ctxB = await browser.newContext({ baseURL, viewport });
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  try {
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

    // Map JSON fixture counts straight from the HTTP API.
    const solidsOf = async (id: string): Promise<number> => {
      const res = await fetch(`${baseURL}/api/map?map=${id}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('application/json');
      const map = (await res.json()) as { name: string; solids: unknown[]; brush?: { tris: number[] } };
      expect(map.name).toBe(id);
      return map.solids.length + (map.brush ? Math.floor(map.brush.tris.length / 9) : 0);
    };
    const siestaSolids = await solidsOf('siesta');
    const medinaSolids = await solidsOf('medina');
    const zocoSolids = await solidsOf('zoco');
    expect(new Set([siestaSolids, medinaSolids, zocoSolids]).size).toBe(3);

    // Lobby starts on Siesta with the dynamic map title.
    await join(a, baseURL, 'Alice');
    await join(b, baseURL, 'Bob');
    await expect(a.locator('#lobby-map-name')).toHaveText('Siesta');
    await expect(b.locator('#lobby-map-name')).toHaveText('Siesta');
    await expect(a.locator('#lobby') ).not.toContainText('Desert three-lane');
    await pickTeam(a, 'raiders');
    await pickTeam(b, 'wardens');

    // Both ready -> match on siesta.
    await a.locator('#ready-btn').click();
    await readyUpAndWaitForMatch(b, 'siesta', siestaSolids);
    await waitForMatch(a, 'siesta', siestaSolids);
    expect(await a.evaluate(() => typeof window.__debug!.testFinishMatch)).toBe('function');
    expect(await a.evaluate(() => window.__debug!.mapId())).toBe('siesta');

    // Fast-forward the match into match-end through the normal afterRoundEnd path.
    await a.evaluate(() => window.__debug!.testFinishMatch!('raiders'));
    for (const [label, p] of [
      ['A', a],
      ['B', b],
    ] as const) {
      await p.waitForFunction(() => window.__debug?.phase() === 'match-end', undefined, { timeout: 10_000 });
      await p.waitForFunction(() => window.__debug?.voteState()?.open === true, undefined, { timeout: 10_000 });
      await expect(p.locator('#vote-menu'), `${label} vote overlay`).toBeVisible();
      await expect(p.locator('#vote-menu .vote-card'), `${label} map cards`).toHaveCount(3);
      const names = await p.locator('#vote-menu .vote-card-name').allTextContents();
      expect(names).toEqual(['Siesta', 'Medina', 'Zoco']);
      await expect(p.locator('#vote-title')).toHaveText('Vote for the next map');
      const countdown = Number(await p.locator('#vote-countdown').textContent());
      expect(countdown).toBeGreaterThan(0);
      expect(countdown).toBeLessThanOrEqual(15);
      await expect(p.locator('#vote-result')).toBeHidden();
      await expect(p.locator('#vote-menu .vote-card', { hasText: 'Siesta' })).toContainText('Just played');
    }

    // A votes Siesta with the keyboard, then switches to Medina with a click.
    await a.keyboard.press('1');
    await expect(a.locator('#vote-menu .vote-card[data-map-id="siesta"]')).toHaveAttribute('data-voted', 'true');
    await expect(b.locator('#vote-menu .vote-card[data-map-id="siesta"]')).toHaveAttribute('data-vote-count', '1');
    await expect(b.locator('#vote-menu .vote-card[data-map-id="siesta"]')).toContainText('Alice');

    await a.locator('#vote-menu .vote-card[data-map-id="medina"]').click();
    await expect(a.locator('#vote-menu .vote-card[data-map-id="medina"]')).toHaveAttribute('data-voted', 'true');
    await expect(a.locator('#vote-menu .vote-card[data-map-id="medina"]')).toHaveAttribute('data-vote-count', '1');
    await expect(a.locator('#vote-menu .vote-card[data-map-id="medina"]')).toContainText('Your vote');
    await expect(a.locator('#vote-menu .vote-card[data-map-id="siesta"]')).toHaveAttribute('data-vote-count', '0');
    await expect(b.locator('#vote-menu .vote-card[data-map-id="medina"]')).toHaveAttribute('data-vote-count', '1');
    await expect(b.locator('#vote-menu .vote-card[data-map-id="medina"]')).toContainText('Alice');
    // Changing a vote does not close the vote: B has not voted yet.
    expect(await a.evaluate(() => window.__debug!.voteState()?.open)).toBe(true);
    expect(await b.evaluate(() => window.__debug!.voteState()?.votes)).toEqual([{ playerId: 1, map: 'medina' }]);

    await a.screenshot({ path: `${shotDir}/task-18b2-vote-overlay.png` });

    // B votes Medina -> everyone voted -> closes 2-0 for Medina; result is
    // broadcast before the server rotates the room.
    await b.locator('#vote-menu .vote-card[data-map-id="medina"]').click();
    for (const [label, p] of [
      ['A', a],
      ['B', b],
    ] as const) {
      await p.waitForFunction(
        () => window.__voteDebug?.lastResult()?.winner === 'medina',
        undefined,
        { timeout: 10_000 },
      );
      await expect(p.locator('#lobby'), `${label} back in lobby`).toBeVisible({ timeout: 10_000 });
      await p.waitForFunction(() => window.__appState === 'lobby', undefined, { timeout: 10_000 });
      await expect(p.locator('#lobby-map-name'), `${label} lobby map title`).toHaveText('Medina');
      await expect(p.locator('#lobby-status'), `${label} next map notice`).toContainText('Next map: Medina');
      await expect(p.locator('#vote-menu')).toHaveCount(0);
      await expect(p.locator('#vote-menu .vote-card')).toHaveCount(0);
    }
    expect(await a.evaluate(() => window.__debug)).toBeUndefined();
    // Host/team/players survive the rotation.
    await expect(a.locator('#lobby-players .player-card', { hasText: 'Alice' })).toHaveAttribute('data-player-team', 'raiders');
    await expect(a.locator('#lobby-players .player-card', { hasText: 'Bob' })).toHaveAttribute('data-player-team', 'wardens');
    await expect(a.locator('#ready-btn')).toHaveAttribute('data-ready', 'false');
    await expect(a.locator('#first-to')).toBeEnabled();
    await a.screenshot({ path: `${shotDir}/task-18b2-lobby-medina.png` });

    // Next match starts on Medina without a reload and renders the medina world.
    await a.locator('#ready-btn').click();
    await expect(a.locator('#ready-btn')).toHaveAttribute('data-ready', 'true');
    await b.locator('#ready-btn').click();
    await waitForMatch(a, 'medina', medinaSolids);
    await waitForMatch(b, 'medina', medinaSolids);
    await a.waitForFunction(() => window.__debug?.phase() === 'live', undefined, { timeout: 15_000 });
    expect(await a.evaluate(() => window.__debug!.mapSolidCount())).toBe(medinaSolids);
    expect(medinaSolids).not.toBe(siestaSolids);
    // Medina Raider spawn is the high southern terrace (+96, z ~1400), unlike siesta's (+64).
    const posA = await a.evaluate(() => window.__debug!.localPos());
    expect(posA.y, `medina spawn y (${JSON.stringify(posA)})`).toBeGreaterThan(80);
    expect(posA.z).toBeGreaterThan(1200);
    // /api/map now serves the rotated current map.
    const currentRes = await fetch(`${baseURL}/api/map`);
    const current = (await currentRes.json()) as { name: string; solids: unknown[] };
    expect(current.name).toBe('medina');
    expect(current.solids.length).toBe(medinaSolids);

    await a.waitForTimeout(2_000);
    await a.screenshot({ path: `${shotDir}/task-18b2-next-match-medina.png` });
    await b.waitForTimeout(200);

    expect(consoleErrors).toEqual([]);
  } finally {
    await ctxA.close().catch(() => {});
    await ctxB.close().catch(() => {});
    server.stop();
  }
});

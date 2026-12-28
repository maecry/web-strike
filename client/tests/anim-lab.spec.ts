import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { basename, resolve } from 'node:path';
import { expect, test } from '@playwright/test';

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
    __labReady?: boolean;
    __lab?: {
      setMode: (mode: 'auto' | 'idle' | 'fire' | 'reload' | 'inspect' | 'draw') => void;
      items: () => { id: string; kind: string; clips: string[]; clip: string }[];
      errors: string[];
    };
  }
}

test('anim lab: every gun and knife shows decoded idle/fire/reload/inspect clips', async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  const server = await startIsolatedServer();
  try {
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error' && !msg.text().includes('Failed to load resource')) consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => consoleErrors.push(String(err)));
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.goto(`${server.url}/?debugAnims=idle`);
    await page.waitForFunction(() => window.__labReady === true && Boolean(window.__lab), undefined, { timeout: 90_000 });

    const items = await page.evaluate(() => window.__lab!.items());
    const errors = await page.evaluate(() => window.__lab!.errors);
    expect(errors).toEqual([]);
    const guns = items.filter((i) => i.kind === 'gun');
    const knives = items.filter((i) => i.kind === 'knife');
    expect(guns).toHaveLength(13);
    expect(knives).toHaveLength(13);
    for (const item of items) {
      expect(item.clips.length, `${item.id} clips ${item.clips.join(',')}`).toBeGreaterThan(3);
      expect(item.clip, `${item.id} idle clip`).toMatch(/idle/i);
    }
    for (const gun of guns) {
      expect(gun.clips.some((c) => /fire|shoot/i.test(c)), `${gun.id} fire clip`).toBe(true);
      expect(gun.clips.some((c) => /reload/i.test(c)), `${gun.id} reload clip`).toBe(true);
      expect(gun.clips.some((c) => /draw/i.test(c)), `${gun.id} draw clip`).toBe(true);
      expect(gun.clips.some((c) => /lookat|inspect/i.test(c)), `${gun.id} inspect clip`).toBe(true);
    }
    for (const knife of knives) {
      expect(knife.clips.some((c) => /light_miss1|heavy_miss1/i.test(c)), `${knife.id} attack clip`).toBe(true);
      expect(knife.clips.some((c) => /lookat/i.test(c)), `${knife.id} inspect clip`).toBe(true);
      expect(knife.clips.some((c) => /draw/i.test(c)), `${knife.id} draw clip`).toBe(true);
    }
    await page.waitForTimeout(500);
    await page.screenshot({ path: testInfo.outputPath('anim-lab-idle.png'), fullPage: true });

    await page.evaluate(() => window.__lab!.setMode('fire'));
    await expect
      .poll(async () => (await page.evaluate(() => window.__lab!.items())).every((i) => /fire|shoot|light_miss|heavy_miss/i.test(i.clip)), {
        timeout: 10_000,
      })
      .toBe(true);
    await page.waitForTimeout(200);
    await page.screenshot({ path: testInfo.outputPath('anim-lab-fire.png'), fullPage: true });

    await page.evaluate(() => window.__lab!.setMode('inspect'));
    await expect
      .poll(async () => (await page.evaluate(() => window.__lab!.items())).every((i) => /lookat|inspect/i.test(i.clip)), {
        timeout: 10_000,
      })
      .toBe(true);
    expect(consoleErrors).toEqual([]);
  } finally {
    server.stop();
  }
});

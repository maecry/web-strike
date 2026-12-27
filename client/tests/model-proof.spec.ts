import { expect, test } from '@playwright/test';

const DEBUG_MODELS = ['marauder', 'operator_raiders', 'operator_wardens'] as const;

interface ModelState {
  ready: boolean;
  error: string | undefined;
  stats: { meshes: number; triangles: number; bones: number } | undefined;
}

for (const id of DEBUG_MODELS) {
  test(`${id} renders the real reference model`, async ({ page }, testInfo) => {
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => consoleErrors.push(String(err)));

    // Frame tall operators in a square viewport and the long rifle in a wide one.
    await page.setViewportSize(
      id.startsWith('operator') ? { width: 900, height: 900 } : { width: 1280, height: 720 },
    );
    await page.goto(`/?debugModel=${id}`);
    await page.waitForFunction(
      () => {
        const w = window as unknown as { __modelReady?: boolean; __modelError?: string };
        return w.__modelReady === true || Boolean(w.__modelError);
      },
      undefined,
      { timeout: 20_000 },
    );

    const state = await page.evaluate<ModelState>(() => {
      const w = window as unknown as {
        __modelReady?: boolean;
        __modelError?: string;
        __modelStats?: { meshes: number; triangles: number; bones: number };
      };
      return { ready: w.__modelReady === true, error: w.__modelError, stats: w.__modelStats };
    });

    expect(state.error, `__modelError for ${id}`).toBeFalsy();
    expect(state.ready, `__modelReady for ${id}`).toBe(true);
    expect(state.stats, `__modelStats for ${id}`).toBeDefined();
    expect(state.stats!.meshes).toBeGreaterThan(0);
    expect(state.stats!.triangles).toBeGreaterThan(0);
    if (id.startsWith('operator')) {
      expect(state.stats!.bones).toBeGreaterThan(0);
    }

    const screenshot = testInfo.outputPath(`model-${id}.png`);
    await page.screenshot({ path: screenshot });

    // Sample the rendered WebGL canvas and require at least 10% of pixels to differ from the page background.
    const differingFraction = await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas');
      if (!canvas) return 0;
      const bg = getComputedStyle(document.body).backgroundColor;
      const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(bg);
      const bgRgb = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
      const size = 96;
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
    expect(differingFraction, `pixels differing from background for ${id}`).toBeGreaterThanOrEqual(0.1);

    expect(consoleErrors, `console errors for ${id}`).toEqual([]);
  });
}

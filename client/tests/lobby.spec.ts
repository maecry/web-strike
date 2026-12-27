import { expect, test, type Page } from '@playwright/test';

declare global {
  interface Window {
    __appState?: 'menu' | 'lobby' | 'loading' | 'match' | 'error';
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

test('lobby: join, teams, host first-to setting, ready up into the match placeholder', async ({ browser }, testInfo) => {
  const baseURL = String(testInfo.project.use.baseURL ?? 'http://127.0.0.1:18080');
  const viewport = { width: 1280, height: 720 };
  const ctxA = await browser.newContext({ baseURL, viewport });
  const ctxB = await browser.newContext({ baseURL, viewport });
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();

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

  // A connects first so the server makes A (id 1) host.
  await join(a, baseURL, 'Alice');
  await join(b, baseURL, 'Bob');

  await expect(a.locator('#lobby-players .player-card')).toHaveCount(2);
  await expect(b.locator('#lobby-players .player-card')).toHaveCount(2);
  await expect(a.locator('#first-to')).toBeEnabled();
  await expect(b.locator('#first-to')).toBeDisabled();

  // A moves to Wardens, B moves to Raiders; each page shows the other's new team tag.
  await a.locator('[data-team="wardens"]').click();
  await expect(a.locator('[data-team="wardens"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(b.locator('#lobby-players .player-card', { hasText: 'Alice' })).toHaveAttribute(
    'data-player-team',
    'wardens',
  );

  await b.locator('[data-team="raiders"]').click();
  await expect(b.locator('[data-team="raiders"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(a.locator('#lobby-players .player-card', { hasText: 'Bob' })).toHaveAttribute(
    'data-player-team',
    'raiders',
  );

  // Host picks first-to 5; the non-host select mirrors the value but stays disabled.
  await a.locator('#first-to').selectOption('5');
  await expect(a.locator('#first-to')).toHaveValue('5');
  await expect(b.locator('#first-to')).toHaveValue('5');
  await expect(b.locator('#first-to')).toBeDisabled();

  // Both ready up.
  await a.locator('#ready-btn').click();
  await expect(a.locator('#ready-btn')).toHaveAttribute('data-ready', 'true');
  await expect(b.locator('#lobby-players .player-card', { hasText: 'Alice' })).toContainText('Ready');
  await b.locator('#ready-btn').click();

  // The server flips to freeze and the lobby gives way to the match placeholder.
  for (const [label, p] of [
    ['A', a],
    ['B', b],
  ] as const) {
    await expect(p.locator('#lobby'), `${label} lobby hidden`).toBeHidden({ timeout: 8_000 });
    await p.waitForFunction(() => window.__appState === 'match', undefined, { timeout: 8_000 });
    await expect(p.locator('#match-placeholder'), `${label} placeholder`).toBeVisible();
    await expect(p.locator('#match-placeholder')).toContainText('loading world');
  }

  expect(consoleErrors).toEqual([]);

  await ctxA.close();
  await ctxB.close();
});

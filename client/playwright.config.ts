import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  outputDir: join(tmpdir(), 'webstrike-model-proof'),
  timeout: 60_000,
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:18080',
    viewport: { width: 900, height: 900 },
  },
  webServer: {
    command: 'go run ./cmd/server -addr 127.0.0.1:18080',
    cwd: '..',
    url: 'http://127.0.0.1:18080/api/health',
    reuseExistingServer: true,
    timeout: 120_000,
  },
});

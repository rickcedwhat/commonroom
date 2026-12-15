import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  use: { channel: process.env.PLAYWRIGHT_CHANNEL || undefined },
  expect: { timeout: 8000 },
});

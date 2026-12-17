import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.', testMatch: 'admin-project-progress.live.ts', workers: 1,
  outputDir: '../../dist/parity-admin-project-progress',
  use: { browserName: 'chromium', actionTimeout: 12_000, locale: 'en-US', timezoneId: 'UTC' },
});

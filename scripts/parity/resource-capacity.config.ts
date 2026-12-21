import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.', testMatch: 'resource-capacity.live.ts', workers: 1,
  outputDir: '../../dist/parity-resource-capacity',
  use: { browserName: 'chromium', actionTimeout: 12_000, locale: 'en-US', timezoneId: 'UTC' },
});

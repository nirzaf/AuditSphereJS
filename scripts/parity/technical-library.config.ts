import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.', testMatch: 'technical-library.live.ts', workers: 1,
  outputDir: '../../dist/parity-technical-library',
  use: { browserName: 'chromium', actionTimeout: 12_000, locale: 'en-US', timezoneId: 'UTC' },
});

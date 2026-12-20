import { defineConfig } from '@playwright/test';

// Run only from apps/api/tests/screen-render-ui.integration.ts, which seeds the fixture and passes SCREEN_FIXTURE.
export default defineConfig({
  testDir: '.',
  testMatch: 'screens.live.ts',
  outputDir: '../../dist/parity-screens',
  workers: 1,
  reporter: [['list']],
  use: { browserName: 'chromium', locale: 'en-US', timezoneId: 'UTC' },
});

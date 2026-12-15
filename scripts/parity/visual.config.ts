import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: process.env['INTAKE_FIXTURE_ID'] ? 'intake.live.ts' : process.env['ACTIVATION_FIXTURE_ID'] ? 'activation.live.ts' : 'acceptance.visual.ts',
  outputDir: process.env['INTAKE_FIXTURE_ID'] ? '../../dist/parity-intake' : process.env['ACTIVATION_FIXTURE_ID'] ? '../../dist/parity-activation' : '../../dist/parity-screenshots',
  workers: 1, use: { browserName: 'chromium', locale: 'en-US', timezoneId: 'UTC' },
});

import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: process.env['RUN_TASK_PLAN_BROWSER'] === '1' && process.env['TASK_PLAN_ORIGIN'] ? 'task-plan.live.ts' : process.env['DIMENSION_CLIENT_ID'] ? 'dimension-review.live.ts' : process.env['PROGRESS_FIXTURE_ID'] ? 'progress.live.ts' : process.env['EVIDENCE_FIXTURE_ID'] ? 'evidence.live.ts' : (process.env['INTAKE_FIXTURE_ID'] || process.env['CURRENCY_FIXTURE_ORIGIN']) ? 'intake.live.ts' : process.env['ACTIVATION_FIXTURE_ID'] ? 'activation.live.ts' : 'acceptance.visual.ts',
  outputDir: process.env['RUN_TASK_PLAN_BROWSER'] === '1' && process.env['TASK_PLAN_ORIGIN'] ? '../../dist/parity-task-plan' : process.env['DIMENSION_CLIENT_ID'] ? '../../dist/parity-dimension-review' : process.env['PROGRESS_GROUPED'] === '1' ? '../../dist/parity-progress-grouped' : process.env['PROGRESS_CLIENT_ID'] ? '../../dist/parity-progress-lists' : process.env['PROGRESS_FIXTURE_ID'] ? '../../dist/parity-progress' : process.env['EVIDENCE_FIXTURE_ID'] ? '../../dist/parity-evidence' : (process.env['INTAKE_FIXTURE_ID'] || process.env['CURRENCY_FIXTURE_ORIGIN']) ? '../../dist/parity-intake' : process.env['ACTIVATION_FIXTURE_ID'] ? '../../dist/parity-activation' : '../../dist/parity-screenshots',
  workers: 1, use: { browserName: 'chromium', locale: 'en-US', timezoneId: 'UTC' },
});

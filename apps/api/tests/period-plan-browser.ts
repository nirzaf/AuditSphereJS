import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { assignPeriodTeam } from './native-planning-basis-fixture.js';
import { createProgressHttpApp } from './progress-http-fixture.js';

// Only the dedicated, disposable copy made by fee-payments-ui.integration.ts.
const target = new URL(process.env.DATABASE_URL ?? 'about:blank');
assert.ok(process.env.NODE_ENV === 'test' && process.env.RUN_PERIOD_PLAN_BROWSER === '1' &&
  ['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) && target.pathname === '/period_plan_browser');
const [engagementId, preparer, reviewer, period, dataset, mapping, assigner] = process.argv.slice(2);
assert.ok(engagementId && preparer && reviewer && period && dataset && mapping && assigner);
const { db, fixtureUser } = await import('@auditsphere/server');
try {
  const { firmId, clientId, version } = await db.engagement.findUniqueOrThrow({ where: { id: engagementId } });
  await db.$transaction(tx => assignPeriodTeam(tx, { firmId, clientId, engagementId }, fixtureUser, preparer, reviewer, assigner));
  const milestone = await db.engagementMilestonePlan.findFirstOrThrow({ where: { engagementId }, orderBy: { revision: 'desc' } });
  const http = await createProgressHttpApp(true);
  try {
    await new Promise<void>((done, reject) => {
      const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts'], {
        env: { ...process.env, RUN_PLAN_RENEWAL_BROWSER: '1', PLAN_ACTION: 'period', PLAN_RENEWAL_ORIGIN: http.origin,
          PLAN_RENEWAL_ID: engagementId, PLAN_CUTOFF: milestone.statutoryFilingCutoff.toISOString().slice(0, 10) }, stdio: 'inherit',
      });
      child.once('error', reject);
      child.once('exit', code => code === 0 ? done() : reject(new Error('Period approval browser verification failed')));
    });
    const saved = await db.engagement.findUniqueOrThrow({ where: { id: engagementId } });
    assert.equal(saved.state, 'FIELDWORK_EXECUTION');
    assert.equal(saved.version, version + 1);
    const rows = await db.engagementTransition.findMany({ where: { engagementId, command: 'START_FIELDWORK' } });
    assert.equal(rows.length, 1);
    const source = (rows[0]!.evidence as { planningApproval: { source: Record<string, unknown> } }).planningApproval.source;
    assert.deepEqual([source.periodId, source.datasetId, source.mappingId, source.publicationId], [period, dataset, mapping, undefined]);
  } finally { await http.app.close(); }
} finally { await db.$disconnect(); }

// Local rehearsal only. No caller-supplied database URL is accepted.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const { Client } = createRequire(resolve('packages/server/package.json'))('pg') as typeof import('pg');
const prisma = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const first = '202612150018_acceptance_question_evidence';
const ids = readdirSync('prisma/migrations', { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort();
const split = ids.indexOf(first);
assert.ok(split > 0 && ids[split - 1] === '202612150017_fee_invoice_drafting');
mkdirSync('dist', { recursive: true });
const parent = realpathSync('dist');
assert.equal(dirname(parent), realpathSync('.'));
const work = mkdtempSync(join(parent, 'upgrade-'));
const user = 'rehearsal_owner';
let postgres: Awaited<ReturnType<PostgreSqlContainer['start']>> | undefined;
async function connect<T>(url: string, work: (client: import('pg').Client) => Promise<T>) {
  const client = new Client({ connectionString: url });
  await client.connect();
  try { return await work(client); } finally { await client.end(); }
}
async function snapshot(client: import('pg').Client) {
  return (await client.query(`SELECT c."firmId", c.id, e.id AS engagement, e.state, d.key, d.sha256,
    i.status, r.code, r.current::text, r.prior::text FROM "Client" c
    JOIN "Engagement" e ON (e."firmId", e."clientId") = (c."firmId", c.id)
    JOIN "Document" d ON d."engagementId" = e.id
    JOIN "TbImport" i ON (i."engagementId", i."documentId") = (e.id, d.id)
    JOIN "TbRow" r ON r."importId" = i.id ORDER BY c.id, r.code`)).rows;
}
async function history(client: import('pg').Client) {
  return (await client.query(`SELECT migration_name, checksum FROM _prisma_migrations
    WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`)).rows;
}
async function seed(client: import('pg').Client) {
  for (const [current, prior] of [['9007199254740993.123456', '-0.000001'], ['-1234.560001', '0.000001']]) {
    const [firm, account, engagement, doc, batch] = Array.from({ length: 5 }, () => randomUUID());
    await client.query(`INSERT INTO "Firm" (id, name) VALUES ($1, 'Synthetic')`, [firm]);
    await client.query(`INSERT INTO "Client" (id,"firmId",name) VALUES ($1,$2,'Same name')`, [account, firm]);
    await client.query(`INSERT INTO "Engagement" (id,"firmId","clientId",name) VALUES ($1,$2,$3,'Test year')`, [engagement, firm, account]);
    await client.query(`INSERT INTO "Document" (id,"engagementId",key,sha256,filename)
      VALUES ($1,$2,$3,$4,'opening.csv')`, [doc, engagement, engagement + '/' + doc, 'a'.repeat(64)]);
    await client.query(`INSERT INTO "TbImport" (id,"firmId","clientId","engagementId","documentId",sha256,status)
      VALUES ($1,$2,$3,$4,$5,$6,'MAPPING_REQUIRED')`, [batch, firm, account, engagement, doc, 'b'.repeat(64)]);
    await client.query(`INSERT INTO "TbRow" (id,"importId",position,code,name,current,prior)
      VALUES ($1,$2,0,'1010','Opening balance',$3,$4)`, [randomUUID(), batch, current, prior]);
  }
}

try {
  postgres = await new PostgreSqlContainer('postgres:18.6')
    .withStartupTimeout(process.platform === 'win32' ? 240_000 : 120_000)
    .withDatabase('auditsphere')
    .withUsername(user).withPassword(randomBytes(24).toString('hex')).start();
  const url = postgres.getConnectionUri();
  assert.ok(['127.0.0.1', 'localhost'].includes(new URL(url).hostname));
  const env = { ...process.env, NODE_ENV: 'test', DATABASE_URL: url, MIGRATION_DATABASE_URL: url,
    WORKER_DATABASE_URL: '', REPORT_DATABASE_URL: '', DOTENV_CONFIG_PATH: join(work, '.env') };
  const run = (label: string, ...args: string[]) => {
    const result = spawnSync(process.execPath, args, { cwd: work, env, timeout: 240_000, encoding: 'utf8' });
    if (result.status !== 0) {
      const diagnostic = (result.stderr || result.stdout || (result.error as NodeJS.ErrnoException | undefined)?.code || 'unknown error')
        .replace(/postgres(ql)?:\/\/\S+/gi, '[database]').slice(-600);
      throw new Error(label + ' failed: ' + diagnostic);
    }
    console.log(label + ' passed');
  };
  const pg = async (...args: string[]) => {
    assert.ok(postgres);
    const result = await postgres.exec(args);
    assert.equal(result.exitCode, 0, args[0] + ' failed: ' + result.output.slice(-400));
  };
  writeFileSync(join(work, '.env'), '', { mode: 0o600 });
  for (const file of ['prisma.config.ts', 'prisma/schema.prisma', 'prisma/migrations/migration_lock.toml'])
    cpSync(file, join(work, file));
  const copy = (name: string) => cpSync(join('prisma/migrations', name), join(work, 'prisma/migrations', name), { recursive: true });
  ids.slice(0, split).forEach(copy);
  run('Pre-upgrade schema', prisma, 'migrate', 'deploy');
  const before = await connect(url, async client => {
    await seed(client);
    return { rows: await snapshot(client), migrations: await history(client) };
  });
  assert.equal(before.rows.length, 2);
  assert.deepEqual(before.migrations.map(m => m.migration_name), ids.slice(0, split));
  assert.ok(before.rows.some(row => row.current === '9007199254740993.123456' && row.prior === '-0.000001'));
  await pg('pg_dump', '-U', user, '-Fc', '-f', '/tmp/before.dump', 'auditsphere');
  ids.slice(split).forEach(copy);
  run('Forward migration', prisma, 'migrate', 'deploy');
  run('Replay', prisma, 'migrate', 'deploy');
  run('Role provisioning', resolve('packages/server/scripts/provision-local-roles.ts'));
  await connect(url, async client => {
    const migrated = await history(client);
    assert.deepEqual(migrated.slice(0, split), before.migrations);
    assert.deepEqual(migrated.map(m => m.migration_name), ids);
    assert.deepEqual(await snapshot(client), before.rows);
    for (const table of ['RetainedWorkpaper', 'RetainedWorkpaperContent', 'WorkpaperCommand', 'ProcedureRiskLink', 'CurrencyConfiguration', 'CurrencyObservation', 'CurrencyApproval', 'AccountingProfileRevision', 'FxSchedule', 'FxDecision', 'ExternalPack', 'ExternalPackDecision', 'ComponentPin', 'PinApproval', 'IntercompanyMatch', 'MatchApproval', 'GroupProfile', 'GroupAcceptance', 'PerimeterApproval', 'GroupJournal', 'GroupReview', 'MatchReservation', 'ConsolidationRun', 'RunApproval', 'GroupDeliverable', 'GroupDeliveryAction', 'AdvancedSchedule', 'AdvancedExecution', 'ScheduleReview', 'ExecutionReview', 'ConsolidationOwnership', 'ConsolidationScope', 'ConsolidationGroup', 'ConsolidationGrant', 'ConsolidationRevocation', 'ConsolidationMember', 'PlanningReceipt', 'AccountingEvidenceAction', 'RetainedAccountingLink', 'AcceptanceQuestionEvidence', 'EngagementActivation', 'EngagementDirectory', 'EngagementDirectoryCategory', 'ClientOffboardingRecord',
      'StatementPin', 'StatementContentReview', 'StatementArtifact', 'StatementComposition', 'PackageDecision', 'StatementRender', 'ClientLedgerProof', 'ClientLedgerProofReview', 'ClientLedgerBatch', 'ClientLedgerJournal', 'ClientLedgerLine', 'ClientLedgerDecision',
      'ClientDimensionRevision', 'ClientDimensionEdit',
      'NativeJournalManagementDecision', 'NativeAnalyticalPreparation', 'ClientLedgerRiskProvenance', 'NativeJournalRiskFlagPreparation', 'NativeOpeningBalanceVerification', 'NativeOpeningBalanceRevision', 'NativeOpeningBalanceReceipt',
      'NativeSubsequentEvent', 'NativeSubsequentEventRevision', 'NativeSubsequentEventReceipt',
      'NativePracticeTimeTask', 'NativePracticeTimeEntry', 'NativePracticeTimeEvent',
      'WorkTask', 'WorkflowTaskBinding', 'WorkflowTaskActivity', 'WorkflowTaskPlanReceipt', 'WorkflowTaskPlanReceiptItem',
      'WorkflowTaskDependencyRevision', 'WorkflowTaskPlanDependencyPin', 'WorkflowTaskPlanEvidenceRule', 'WorkflowTaskEvidenceAmendment',
      'ClientLedgerChart', 'ClientLedgerAccount', 'ClientLedgerAlias', 'ClientLedgerDimension',
      'ClientReportingBook', 'ClientReportingPeriod', 'PeriodDataset', 'PeriodDatasetRow', 'PeriodSourceDecision', 'FirmExpense', 'FirmAccount', 'FirmPeriod', 'FirmJournal', 'FirmJournalLine',
      'FirmPosting', 'FirmPostingLine', 'LedgerSourceLink', 'LedgerPostingReceipt', 'PeriodCloseDecision']) {
      const result = await client.query(`SELECT has_table_privilege('auditsphere_api',$1,'SELECT') AS readable,
        has_table_privilege('auditsphere_api',$1,'INSERT') AS insertable,
        has_table_privilege('auditsphere_api',$1,'UPDATE,DELETE,TRUNCATE') AS mutable,
        has_table_privilege('auditsphere_report',$1,'INSERT,UPDATE,DELETE,TRUNCATE') AS report_write,
        has_table_privilege('auditsphere_worker',$1,'INSERT,UPDATE,DELETE,TRUNCATE') AS worker_write`, ['"' + table + '"']);
      assert.deepEqual(result.rows[0], { readable: true, insertable: true, mutable: false, report_write: false, worker_write: false }, table);
    }
    // The team graph can identify an immutable required plan, but cannot read
    // its policy/session identity or decision contents, or manufacture a link.
    const planIdentity = await client.query<{ name: string }>(`SELECT attname AS name FROM pg_attribute
      WHERE attrelid='"NativeSimulatedConditionalTaskPlan"'::regclass AND attnum>0 AND NOT attisdropped
      AND has_column_privilege('auditsphere_api',attrelid,attnum,'SELECT')`);
    assert.deepEqual(planIdentity.rows.map(row => row.name).sort(), ['id', 'firmId', 'clientId', 'engagementId', 'receiptId',
      'templateRevisionId', 'templateStepId', 'bindingId', 'workTaskId', 'itemOrdinal'].sort());
    for (const roleName of ['auditsphere_api', 'auditsphere_report', 'auditsphere_worker']) {
      const protectedPlan = await client.query(`SELECT
        has_any_column_privilege($1::name,'"NativeSimulatedConditionalTaskPlan"','INSERT,UPDATE') OR
        has_table_privilege($1::name,'"NativeSimulatedConditionalTaskPlan"','DELETE,TRUNCATE') OR
        ($1::name<>'auditsphere_api' AND has_any_column_privilege($1::name,'"NativeSimulatedConditionalTaskPlan"','SELECT')) OR
        has_any_column_privilege($1::name,'"NativeSimulatedTaskApplicabilityEvent"','SELECT,INSERT,UPDATE') OR
        has_table_privilege($1::name,'"NativeSimulatedTaskApplicabilityEvent"','DELETE,TRUNCATE') AS exposed`, [roleName]);
      assert.equal(protectedPlan.rows[0].exposed, false, roleName);
      const privateKeys = await client.query(`SELECT has_any_column_privilege($1::name,'"NativeJournalRequestKey"','SELECT,INSERT,UPDATE')
        OR has_table_privilege($1::name,'"NativeJournalRequestKey"','DELETE,TRUNCATE') AS exposed`, [roleName]);
      assert.equal(privateKeys.rows[0].exposed, false, roleName);
    }
    for (const table of ['NativeJournalManagementDecision', 'NativeAnalyticalPreparation', 'ClientLedgerRiskProvenance', 'NativeJournalRiskFlagPreparation', 'NativeOpeningBalanceVerification', 'NativeOpeningBalanceRevision', 'NativeOpeningBalanceReceipt',
      'NativeSubsequentEvent', 'NativeSubsequentEventRevision', 'NativeSubsequentEventReceipt']) {
      const restricted = await client.query(`SELECT has_table_privilege('auditsphere_worker',$1,'SELECT')
        OR has_table_privilege('auditsphere_report',$1,'SELECT')
        OR has_any_column_privilege('auditsphere_api',$1,'UPDATE') AS exposed`, ['"' + table + '"']);
      assert.equal(restricted.rows[0].exposed, false, table);
    }
    const tasks = await client.query(`SELECT
      has_column_privilege('auditsphere_api','"WorkflowTaskBinding"','revision','UPDATE') AS advance,
      has_column_privilege('auditsphere_api','"WorkflowTaskBinding"','sourceKey','UPDATE') AS relink,
      has_column_privilege('auditsphere_api','"WorkTask"','status','UPDATE') AS complete,
      has_column_privilege('auditsphere_api','"WorkTask"','engagementId','UPDATE') AS move,
      has_any_column_privilege('auditsphere_api','"NativePracticeTimeTask"','UPDATE') OR
      has_any_column_privilege('auditsphere_api','"NativePracticeTimeEntry"','UPDATE') OR
      has_any_column_privilege('auditsphere_api','"NativePracticeTimeEvent"','UPDATE') OR
      has_table_privilege('auditsphere_report','"NativePracticeTimeTask"','SELECT') OR
      has_table_privilege('auditsphere_report','"NativePracticeTimeEntry"','SELECT') OR
      has_table_privilege('auditsphere_report','"NativePracticeTimeEvent"','SELECT') OR
      has_table_privilege('auditsphere_worker','"NativePracticeTimeTask"','SELECT') OR
      has_table_privilege('auditsphere_worker','"NativePracticeTimeEntry"','SELECT') OR
      has_table_privilege('auditsphere_worker','"NativePracticeTimeEvent"','SELECT') OR
      has_any_column_privilege('auditsphere_api','"WorkflowTaskPlanReceipt"','UPDATE') OR
      has_any_column_privilege('auditsphere_api','"WorkflowTaskPlanReceiptItem"','UPDATE') OR
      has_any_column_privilege('auditsphere_api','"WorkflowTaskPlanDependencyPin"','UPDATE') OR
      has_any_column_privilege('auditsphere_api','"WorkflowTaskPlanEvidenceRule"','UPDATE') OR
      has_any_column_privilege('auditsphere_api','"WorkflowTaskEvidenceAmendment"','UPDATE') OR
      has_table_privilege('auditsphere_api','"WorkflowTaskEffectiveEvidenceRule"','INSERT,UPDATE,DELETE,TRUNCATE') OR
      has_table_privilege('auditsphere_api','"WorkflowTaskEvidenceRequestKey"','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') OR
      has_table_privilege('auditsphere_worker','"WorkflowTaskEvidenceRequestKey"','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') OR
      has_table_privilege('auditsphere_report','"WorkflowTaskEvidenceRequestKey"','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') OR
      has_function_privilege('auditsphere_api','workflow_task_evidence_cross_store_key()', 'EXECUTE') OR
      has_any_column_privilege('auditsphere_api','"WorkflowTaskDependencyRevision"','UPDATE') AS rewrite`);
    assert.deepEqual(tasks.rows[0], { advance: true, relink: false, complete: true, move: false, rewrite: false });
    const commandTables = ['NativePracticeTimeCurrent', 'NativePracticeTimeChangeReceipt', 'NativePbcDraft', 'NativePbcDraftCommunication', 'WorkflowTaskPlanPbcDraftLink'];
    for (const t of commandTables) {
      const controls = await client.query(`SELECT has_table_privilege('auditsphere_api',$1,'SELECT') AS readable,
        has_table_privilege('auditsphere_api',$1,'INSERT,UPDATE,DELETE,TRUNCATE') AS broad_write,
        has_any_column_privilege('auditsphere_api',$1,'UPDATE') AS rewrite,
        has_any_column_privilege('auditsphere_api',$1,'INSERT') AS command,
        has_table_privilege('auditsphere_worker',$1,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AS worker,
        has_table_privilege('auditsphere_report',$1,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AS report`, ['"' + t + '"']);
      assert.deepEqual(controls.rows[0], { readable: true, broad_write: false, rewrite: false,
        command: t === 'NativePracticeTimeChangeReceipt' || t === 'NativePbcDraft' || t === 'WorkflowTaskPlanPbcDraftLink', worker: false, report: false });
    }
    const timeColumns = await client.query(`SELECT column_name FROM information_schema.column_privileges
      WHERE table_schema='public' AND table_name='NativePracticeTimeChangeReceipt' AND grantee='auditsphere_api'
        AND privilege_type='INSERT'`);
    assert.deepEqual(timeColumns.rows.map(row => row.column_name).sort(), ['id','firmId','clientId','engagementId',
      'sourceEntryId','resultEntryId','requestId','actorUserId','actorEpoch','requestHash','kind','sourceRevision',
      'reason','workDate','startMinute','durationMinutes','activity','narrative'].sort());
    const draftColumns = await client.query(`SELECT column_name FROM information_schema.column_privileges
      WHERE table_schema='public' AND table_name='NativePbcDraft' AND grantee='auditsphere_api'
        AND privilege_type='INSERT'`);
    assert.deepEqual(draftColumns.rows.map(row => row.column_name).sort(), ['id','firmId','clientId','engagementId',
      'clientMembershipId','clientOwnerUserId','createdByUserId','reviewerUserId','requestId','actorEpoch','reviewBasis',
      'dueDate','objective','entityScope','area','requestedFormat','controlTotals','confidentiality','acceptanceCriteria','planLinkId'].sort());
    const linkColumns = await client.query(`SELECT column_name FROM information_schema.column_privileges
      WHERE table_schema='public' AND table_name='WorkflowTaskPlanPbcDraftLink' AND grantee='auditsphere_api'
        AND privilege_type='INSERT'`);
    assert.deepEqual(linkColumns.rows.map(row => row.column_name).sort(), ['id','firmId','clientId','engagementId',
      'receiptId','itemOrdinal','templateRevisionId','templateStepId','workflowTaskBindingId','workTaskId',
      'nativePbcDraftId','previousTaskRevision','actorUserId','actorEpoch'].sort());
    const privileged = await client.query(`SELECT proname FROM pg_proc
      WHERE pronamespace='public'::regnamespace AND (proname LIKE 'native_practice_time_%' OR proname LIKE 'native_pbc_draft_%'
        OR proname LIKE '%task_plan_pbc_draft_link%') AND prosecdef
        AND (has_function_privilege('auditsphere_api',oid,'EXECUTE') OR
        has_function_privilege('auditsphere_worker',oid,'EXECUTE') OR has_function_privilege('auditsphere_report',oid,'EXECUTE'))`);
    assert.equal(privileged.rowCount, 0);
    // Exercise the service's actual lock targets under the non-owner role, not only metadata.
    await client.query('BEGIN');
    try {
      await client.query('SET LOCAL ROLE auditsphere_api');
      const role = await client.query('SELECT current_user AS name');
      assert.equal(role.rows[0].name, 'auditsphere_api');
      await client.query('SELECT "predecessorBindingId", "successorBindingId" FROM "WorkflowTaskEffectiveDependency" LIMIT 1');
      await client.query('SELECT "templateOriginId", "ruleKey", state FROM "WorkflowTaskEffectiveEvidenceRule" LIMIT 1');
      await client.query('SELECT id FROM "EngagementMilestonePlan" LIMIT 1');
      for (const table of commandTables) {
        await client.query('SELECT 1 FROM "' + table + '" LIMIT 1');
        await client.query('SAVEPOINT no_time_rewrite');
        await assert.rejects(client.query('DELETE FROM "' + table + '" WHERE false'), /permission denied/i);
        await client.query('ROLLBACK TO SAVEPOINT no_time_rewrite');
      }
      await assert.rejects(client.query('UPDATE "NativePracticeTimeCurrent" SET revision=2 WHERE false'), /permission denied/i);
      await client.query('ROLLBACK TO SAVEPOINT no_time_rewrite');
      for (const table of ['Firm', 'Client', 'Engagement', 'WorkflowTemplate', 'WorkflowTemplateRevision', 'StaffSession', 'User', 'RoleGrant', 'WorkTask', 'WorkflowTaskBinding'])
        await client.query('SELECT id FROM "' + table + '" WHERE false FOR SHARE');
      await client.query('SELECT "userId" FROM "Membership" WHERE false FOR SHARE');
    } finally {
      await client.query('ROLLBACK');
    }
    const render = await client.query(`SELECT
      has_table_privilege('auditsphere_worker','pending_statement_snapshots','SELECT') AS pending,
      has_table_privilege('auditsphere_worker','"StatementPin"','SELECT') AS all_pins,
      has_column_privilege('auditsphere_worker','"StatementRender"','bytes','UPDATE') AND
      has_column_privilege('auditsphere_worker','"StatementRender"','format','SELECT') AS render,
      has_column_privilege('auditsphere_worker','"StatementRender"','identity','UPDATE') AS retarget,
      has_column_privilege('auditsphere_api','"StatementRender"','bytes','UPDATE') AS overwrite`);
    assert.deepEqual(render.rows[0], { pending: true, all_pins: false, render: true, retarget: false, overwrite: false });
    const batches = await client.query(`SELECT
      has_column_privilege('auditsphere_api','"ClientLedgerBatch"','importState','UPDATE') AS seal,
      has_column_privilege('auditsphere_api','"ClientLedgerBatch"','rawFileSha256','UPDATE') AS edit`);
    assert.deepEqual(batches.rows[0], { seal: true, edit: false });
    const charts = await client.query(`SELECT
      has_column_privilege('auditsphere_api','"ClientLedgerChart"','publicationDigest','UPDATE') AS publish,
      has_column_privilege('auditsphere_api','"ClientLedgerChart"','sourceScope','UPDATE') AS edit`);
    assert.deepEqual(charts.rows[0], { publish: true, edit: false });
    const schema = await client.query(`SELECT
      has_column_privilege('auditsphere_api','"ClientDimensionRevision"','validatedAt','UPDATE') AS validate,
      has_column_privilege('auditsphere_api','"ClientDimensionRevision"','createdByUserId','UPDATE') AS reassign`);
    assert.deepEqual(schema.rows[0], { validate: true, reassign: false });
    for (const table of ['ClientDimensionDefinition', 'ClientDimensionValue']) {
      const access = await client.query(`SELECT
        has_table_privilege('auditsphere_api',$1::text,'SELECT') AND has_table_privilege('auditsphere_api',$1::text,'INSERT')
          AND has_table_privilege('auditsphere_api',$1::text,'DELETE') AS replace,
        has_table_privilege('auditsphere_api',$1::text,'UPDATE,TRUNCATE') AS mutate,
        has_table_privilege('auditsphere_report',$1::text,'INSERT,UPDATE,DELETE,TRUNCATE') AS report_write,
        has_table_privilege('auditsphere_worker',$1::text,'INSERT,UPDATE,DELETE,TRUNCATE') AS worker_write`, ['"' + table + '"']);
      assert.deepEqual(access.rows[0], { replace: true, mutate: false, report_write: false, worker_write: false }, table);
    }
    for (const table of ['RetainedPeriodTask', 'RetainedPbcRequest', 'RetainedReconciliation', 'RetainedReconciliationProof', 'RetainedReconciliationItem', 'RetainedReconciliationPreparation', 'RetainedValuationPreparation', 'RetainedValuation', 'RetainedJournalRisk', 'RetainedAnalyticalReview', 'RetainedAuditProcedure', 'RetainedProcedureDefinition', 'CurrentAuditProcedure', 'RetainedWorkpaperDraft', 'RetainedProcedureResult']) {
      const access = await client.query(`SELECT
        has_table_privilege('auditsphere_api', $1::text, 'SELECT') AS readable,
        has_table_privilege('auditsphere_api', $1::text, 'INSERT,UPDATE,DELETE,TRUNCATE') AS writable,
        has_table_privilege('auditsphere_worker', $1::text, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AS worker`, ['"' + table + '"']);
      assert.deepEqual(access.rows[0], { readable: true, writable: false, worker: false }, table);
    }
    const ledger = await client.query(`SELECT
      has_column_privilege('auditsphere_api','"FirmPeriod"','closedAt','UPDATE') AS close,
      has_column_privilege('auditsphere_api','"FirmJournal"','approvedAt','UPDATE') AS approve,
      has_column_privilege('auditsphere_api','"FirmJournal"','postedAt','UPDATE') AS post,
      has_column_privilege('auditsphere_api','"FirmJournal"','supportingEvidenceContent','UPDATE') AS evidence,
      has_column_privilege('auditsphere_api','"FirmPeriod"','periodCode','UPDATE') AS rename`);
    assert.deepEqual(ledger.rows[0], { close: true, approve: true, post: true, evidence: false, rename: false });
    const scope = await client.query(`SELECT
      has_column_privilege('auditsphere_api','"PeriodDataset"','importState','UPDATE') AS seal,
      has_column_privilege('auditsphere_api','"PeriodDataset"','canonicalCsv','UPDATE') AS edit,
      has_table_privilege('auditsphere_worker','"PeriodDataset"','SELECT') AS source,
      has_table_privilege('auditsphere_worker','"PeriodDatasetRow"','SELECT') AS rows,
      has_table_privilege('auditsphere_worker','background_operations','UPDATE') AS validate,
      has_table_privilege('auditsphere_worker','"AuditEvent"','INSERT') AS audit`);
    assert.deepEqual(scope.rows[0], { seal: true, edit: false, source: true, rows: true, validate: true, audit: false });
  });
  await pg('createdb', '-U', user, 'rehearsal_restore');
  await pg('pg_restore', '-U', user, '--exit-on-error', '-d', 'rehearsal_restore', '/tmp/before.dump');
  const restored = new URL(url);
  restored.pathname = '/rehearsal_restore';
  await connect(restored.href, async client => {
    assert.deepEqual(await snapshot(client), before.rows);
    assert.deepEqual(await history(client), before.migrations);
    assert.equal((await client.query(`SELECT to_regclass('"EngagementDirectory"') AS receipt`)).rows[0].receipt, null);
  });
  console.log(`Verified ${split} -> ${ids.length} migrations, replay, dimension revision and member privileges, ledger, retained evidence and validator privileges and isolated restore of two synthetic firms.`);
} finally {
  if (dirname(realpathSync(work)) === parent && basename(work).startsWith('upgrade-'))
    rmSync(work, { recursive: true, force: false });
  await postgres?.stop();
}

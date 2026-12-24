// Local rehearsal only. No caller-supplied database URL is accepted.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { capturePreUpgradeReceivables, seedPreUpgradeReceivables } from './rehearse-upgrade-finance.js';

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
type TenantSnapshotRow = {
  firmId: string; id: string; client: string; engagement: string; state: string;
  document: string; key: string; sha256: string; filename: string; batch: string;
  status: string; batchSha256: string; rowId: string; code: string; current: string; prior: string;
};
async function snapshot(client: import('pg').Client) {
  return (await client.query<TenantSnapshotRow>(`SELECT c."firmId", c.id, c.name AS client, e.id AS engagement, e.state,
    d.id AS document, d.key, d.sha256, d.filename, i.id AS batch, i.status, i.sha256 AS "batchSha256",
    r.id AS "rowId", r.code, r.current::text, r.prior::text FROM "Client" c
    JOIN "Engagement" e ON (e."firmId", e."clientId") = (c."firmId", c.id)
    JOIN "Document" d ON d."engagementId" = e.id
    JOIN "TbImport" i ON (i."firmId", i."clientId", i."engagementId", i."documentId") = (c."firmId", c.id, e.id, d.id)
    JOIN "TbRow" r ON r."importId" = i.id ORDER BY c.id, r.code`)).rows;
}
async function history(client: import('pg').Client) {
  return (await client.query<{ migration_name: string; checksum: string }>(`SELECT migration_name, checksum FROM _prisma_migrations
    WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`)).rows;
}
async function checkpoint(client: import('pg').Client) {
  return { rows: await snapshot(client), finance: await capturePreUpgradeReceivables(client), migrations: await history(client) };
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

type RehearsalClient = import('pg').Client;
/** R23-D08: a notification alone kept the first person's place on a team. The others keep theirs for a reason of their own. */
async function seedTeamPlaces(client: RehearsalClient) {
  const { firm, account, engagement } = (await client.query<{ firm: string; account: string; engagement: string }>(
    'SELECT "firmId" AS firm,"clientId" AS account,id AS engagement FROM "Engagement" ORDER BY id LIMIT 1')).rows[0]!;
  for (const [name, notified, rights] of [
    ['left', true, ['revoked']], ['returned', true, ['revoked', 'current']], ['firm-wide', true, []], ['not-notified', false, ['revoked']],
  ] as const) {
    const person = randomUUID();
    await client.query(`INSERT INTO "User" (id,email,role) VALUES ($1,$2,'PREPARER')`, [person, `${name}@places.invalid`]);
    await client.query(`INSERT INTO "Membership" ("userId","firmId","clientId","engagementId",role) VALUES ($1,$2,$3,$4,'PREPARER')`,
      [person, firm, account, engagement]);
    for (const right of rights) await client.query(`INSERT INTO "RoleGrant"(id,"userId","firmId","clientId","engagementId",capability,"grantedBy","grantedAt","revokedAt","revokedBy")
      VALUES ($1,$2,$3,$4,$5,'ENGAGEMENT_READ',$2,now() - interval '2 days',CASE WHEN $6 THEN now() END,CASE WHEN $6 THEN $2::uuid END)`,
      [randomUUID(), person, firm, account, engagement, right === 'revoked']);
    if (notified) await client.query(`INSERT INTO "Notification" (id,"engagementId","recipientUserId","eventKey",kind,title,body)
      VALUES ($1,$2,$3,'places','LIFECYCLE','Planning started','Planning started.')`, [randomUUID(), engagement, person]);
  }
}
async function teamPlaces(client: RehearsalClient) {
  return (await client.query<{ email: string; member: boolean; notified: boolean }>(`SELECT u.email,
      EXISTS (SELECT 1 FROM "Membership" m WHERE m."userId" = u.id) AS member, EXISTS (SELECT 1 FROM "Notification" n WHERE n."recipientUserId" = u.id) AS notified
    FROM "User" u WHERE u.email LIKE '%@places.invalid' ORDER BY u.email`)).rows.map(row => [row.email.split('@')[0], row.member, row.notified]);
}
const portalUpgrade = '202612240002_portal_intent_per_engagement';
/**
 * Clients who came back while a client could have only one portal record. The later engagements have none, and one
 * record stayed behind at its activation because the contact had changed. Each year brought a new evaluation, which at
 * that time also raised the number of the client's facts.
 */
async function seedPortalRecords(client: RehearsalClient) {
  const { firm } = (await client.query<{ firm: string }>('SELECT "firmId" AS firm FROM "Engagement" ORDER BY id LIMIT 1')).rows[0]!;
  const [maker, reviewer] = [randomUUID(), randomUUID()], digest = 'c'.repeat(64);
  for (const user of [maker, reviewer]) await client.query(`INSERT INTO "User" (id,email,role) VALUES ($1,$2,'APPROVER')`, [user, user + '@example.invalid']);
  for (const [name, contacts, years] of [
    ['Portal changed contact', ['left', 'current'], [['2025', 'E2025', 'left']]],
    ['Portal returning', ['first', 'current'], [['2025', 'E2025', 'first'], ['2026', 'E2026', null], ['2027', null, null]]],
    ['Portal without contact', ['left'], [['2025', 'E2025', 'left'], ['2026', 'E2026', null]]],
  ] as const) {
    const account = randomUUID(), lead = randomUUID(), decision = randomUUID(), people = new Map<string, string>();
    await client.query(`INSERT INTO "Client" (id,"firmId",name,status,"inputGeneration") VALUES ($1,$2,$3,'ACTIVE',$4)`, [account, firm, name, years.length]);
    await client.query(`INSERT INTO "Lead" (id,"firmId",source,"legalName","createdBy") VALUES ($1,$2,'REFERRAL',$3,$4)`, [lead, firm, name, maker]);
    for (const [index] of years.entries()) await client.query(`INSERT INTO "ClientAcceptanceDecision" (id,"firmId","clientId",decision,"serviceRoute",generation,path,"decidedByUserId","decidedAt")
      VALUES ($1,$2,$3,'Accepted','FinancialStatementAudit',$4,$5,$6,now())`, [index ? randomUUID() : decision, firm, account, index + 1, index ? 'CONTINUANCE' : 'NEW_CLIENT', maker]);
    for (const person of contacts) {
      people.set(person, randomUUID());
      await client.query(`INSERT INTO "ClientContact" (id,"firmId","clientId",name,email,role,"clientPrimary","isActive","createdBy")
        VALUES ($1,$2,$3,$4,$5,'AUDIT_LIAISON',$6,$6,$7)`, [people.get(person), firm, account, person, person + '@portal.invalid', person === 'current', maker]);
    }
    for (const [year, engagementName, recorded] of years) {
      const opportunity = randomUUID(), proposal = randomUUID(), from = year + '-01-01', to = year + '-12-31', at = year + '-02-01T08:00:00Z';
      await client.query(`INSERT INTO "Opportunity" (id,"firmId","leadId","serviceRoute","entityScope","periodStart","periodEnd")
        VALUES ($1,$2,$3,'FinancialStatementAudit','Synthetic scope',$4,$5)`, [opportunity, firm, lead, from, to]);
      await client.query(`INSERT INTO "OpportunityProposal" (id,"firmId","opportunityId",revision,"serviceProfileId",scope,exclusions,deliverables,dependencies,
        fee,currency,"periodStart","periodEnd","createdAt",status,"practiceClientId","preparedByUserId","approvedByUserId","approvedAt","sentAt","sentOfferSha256",
        "responseAt","responseOfferSha256","respondentName","respondentEmail")
        VALUES ($1,$2,$3,1,'FinancialStatementAudit',$4,'','Synthetic report','',0,'QAR',$5,$6,$7,'ACCEPTED',$8,$9,$10,$7,$7,$11,$7,$11,'Synthetic','client@portal.invalid')`,
        [proposal, firm, opportunity, year, from, to, at, account, maker, reviewer, digest]);
      await client.query(`INSERT INTO "ClientConversion" (id,"firmId","proposalId","clientId","actorId","actorGeneration","requestId","requestHash","reviewBasis","previewJson","createdAt")
        VALUES (gen_random_uuid(),$1,$2,$3,$4,'0',gen_random_uuid(),$5,$5,'{}',$6)`, [firm, proposal, account, maker, digest, at]);
      let engagement: string | null = null;
      if (engagementName) {
        engagement = 'ffffffff' + randomUUID().slice(8); // Later steps work on the first engagement by id.
        await client.query(`INSERT INTO "Engagement" (id,"firmId","clientId",name,state,"serviceRoute","periodStart","periodEnd",currency,version)
          VALUES ($1,$2,$3,$4,'PORTAL_ACTIVE_PLANNING','FinancialStatementAudit',$5,$6,'QAR',2)`, [engagement, firm, account, engagementName, from, to]);
        await client.query(`INSERT INTO "EngagementActivation" (id,"firmId","clientId","engagementId","actorId","actorGeneration","requestId","requestHash","reviewBasis",
          "acceptanceDecisionId","acceptancePath","clientGeneration","engagementGeneration","resultGeneration","activatedAt",evidence)
          VALUES (gen_random_uuid(),$1,$2,$3,$4,'0',gen_random_uuid(),$5,$5,$6,'NEW_CLIENT',1,1,2,$7::timestamptz + interval '1 day',$8)`,
          [firm, account, engagement, maker, digest, decision, at, JSON.stringify({ state: { commercial: { proposalId: proposal } } })]);
      }
      if (recorded) await client.query(`INSERT INTO "ClientPortalIntent" (id,"firmId","clientId","clientContactId","recipientEmail","sourceProposalId",state,"activatedEngagementId","createdAt","updatedAt")
        VALUES (gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7,$8,$8)`, [firm, account, people.get(recorded), recorded + '@portal.invalid', proposal,
        recorded === 'left' && contacts.length > 1 ? 'AWAITING_ACCEPTANCE' : 'READY_TO_INVITE', recorded === 'left' && contacts.length > 1 ? null : engagement, at]);
    }
  }
}
async function portalRecords(client: RehearsalClient) {
  return (await client.query<Record<string, string | null>>(`SELECT c.name, p.scope AS year, split_part(i."recipientEmail",'@',1) AS person, i.state, e.name AS engagement,
      to_char(i."createdAt" AT TIME ZONE 'UTC','YYYY-MM-DD') AS created, to_char(i."updatedAt" AT TIME ZONE 'UTC','YYYY-MM-DD') AS updated
    FROM "ClientPortalIntent" i JOIN "Client" c ON c.id = i."clientId" JOIN "OpportunityProposal" p ON p.id = i."sourceProposalId"
    LEFT JOIN "Engagement" e ON e.id = i."activatedEngagementId" WHERE c.name LIKE 'Portal %' ORDER BY c.name, p.scope`)).rows.map(row => Object.values(row));
}
/** Each client's facts and evaluation, and the same two numbers of its decisions. */
async function evaluationRounds(client: RehearsalClient) {
  return (await client.query<{ name: string; current: string; decisions: string }>(`SELECT c.name, c."inputGeneration" || '/' || c."evaluationRound" AS current,
      string_agg(d.generation || '/' || d."evaluationRound", ' ' ORDER BY d."evaluationRound") AS decisions
    FROM "Client" c JOIN "ClientAcceptanceDecision" d ON d."clientId" = c.id WHERE c.name LIKE 'Portal %' GROUP BY c.id ORDER BY c.name`)).rows.map(row => [row.name, row.current, row.decisions]);
}
type ReminderRole = 'auditsphere_api' | 'auditsphere_worker' | 'auditsphere_report';
const retainedReminderTables = ['"NativeTaskReminderRun"', '"NativeTaskReminderOutcome"'] as const;
async function asReminderRole<T>(client: RehearsalClient, role: ReminderRole, run: () => Promise<T>) {
  await client.query('BEGIN');
  try {
    await client.query('SET LOCAL ROLE ' + role);
    assert.equal((await client.query('SELECT current_user AS name')).rows[0].name, role);
    const result = await run();
    await client.query('COMMIT');
    return result;
  } catch (error) { await client.query('ROLLBACK'); throw error; }
}
async function expectReminderSqlDenied(client: RehearsalClient, sql: string, values: unknown[] = [], code = '42501', message?: RegExp) {
  await client.query('SAVEPOINT rejected_reminder_statement');
  try {
    await assert.rejects(client.query(sql, values), (error: unknown) => {
      const pgError = error as { code?: string; message?: string };
      return pgError.code === code && (!message || message.test(pgError.message ?? ''));
    });
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT rejected_reminder_statement');
    await client.query('RELEASE SAVEPOINT rejected_reminder_statement');
  }
}
async function reminderFixture(client: RehearsalClient) {
  // Artificial retained request with a stale rule head. This exercises scoped replay,
  // worker suppression and restore without certifying a new business admission.
  const { firm, account, engagement } = (await client.query<{ firm: string; account: string; engagement: string }>(
    'SELECT "firmId" AS firm,"clientId" AS account,id AS engagement FROM "Engagement" ORDER BY id LIMIT 1')).rows[0]!;
  const [actor, session, rule, revision, decision, task, binding, operation, request] = Array.from({ length: 9 }, () => randomUUID());
  const hash = 'a'.repeat(64);
  await client.query('INSERT INTO "User" (id,email,role) VALUES ($1,$2,\'APPROVER\')', [actor, actor + '@example.invalid']);
  await client.query(`INSERT INTO "RoleGrant"(id,"userId","firmId",capability,"grantedBy","grantedAt")
    VALUES ($1,$2,$3,'ENGAGEMENT_READ',$2,clock_timestamp())`, [randomUUID(), actor, firm]);
  await client.query(`INSERT INTO "StaffSession"(id,"userId","tokenHash","expiresAt")
    VALUES ($1,$2,$3,clock_timestamp()+interval '2 hours')`, [session, actor, 'b'.repeat(64)]);
  await client.query(`INSERT INTO "WorkflowReminderRule"(id,"firmId","createdByUserId","createdAt",revision)
    VALUES ($1,$2,$3,clock_timestamp(),2)`, [rule, firm, actor]);
  await client.query(`INSERT INTO "WorkflowReminderRuleRevision"(id,"firmId","ruleId",version,"creationRequestKey","creationRequestDigest",
    name,"sourceKind","recipientKind","offsetDays","repeatEveryDays","timeZoneId","quietHoursStart","quietHoursEnd","effectiveFromUtc",status,
    "contentDigest","createdByUserId","lastEditedByUserId","createdAt","updatedAt",revision)
    VALUES ($1,$2,$3,1,$4,$5,'Synthetic stale fixture rule','TASK_DUE','RESPONSIBLE_STAFF',0,0,'UTC',
      to_char((clock_timestamp()+interval '2 hours') AT TIME ZONE 'UTC','HH24:MI'),
      to_char((clock_timestamp()+interval '3 hours') AT TIME ZONE 'UTC','HH24:MI'),
      clock_timestamp()-interval '1 day','DRAFT',$5,$6,$6,clock_timestamp(),clock_timestamp(),1)`,
    [revision, firm, rule, randomUUID(), hash, actor]);
  await client.query(`INSERT INTO "WorkflowReminderRuleDecision"(id,"firmId","ruleId","ruleRevisionId",kind,"contentDigest",rationale,"actorUserId","occurredAt")
    VALUES ($1,$2,$3,$4,'DRAFT_CREATED',$5,'Synthetic stale receipt data; not publication evidence',$6,clock_timestamp())`,
    [decision, firm, rule, revision, hash, actor]);
  await client.query(`INSERT INTO "WorkTask"(id,"firmId","clientId","engagementId",title,status,"assigneeUserId","dueDate","createdAt")
    VALUES ($1,$2,$3,$4,'Synthetic reminder task','OPEN',$5,CURRENT_DATE,clock_timestamp())`, [task, firm, account, engagement, actor]);
  await client.query(`INSERT INTO "WorkflowTaskBinding"(id,"firmId","clientId","engagementId","workTaskId",phase,ordinal,"sourceKey",
    "creationRequestDigest",generation,"dueDatePolicy","assigneeUserIdSnapshot","assignmentSource","createdAt","createdByUserId",revision)
    VALUES ($1,$2,$3,$4,$5,'AUDIT_FIELDWORK',1,'TEST:ROLE-WITNESS',$6,1,'FIXED',$7,'MANUAL',clock_timestamp(),$7,1)`,
    [binding, firm, account, engagement, task, hash, actor]);
  await client.query(`INSERT INTO background_operations(id,"firmId","clientId","engagementId",type,state)
    VALUES ($1,$2,$3,$4,'CreateWorkflowReminderTask.v1','QUEUED')`, [operation, firm, account, engagement]);
  await client.query(`INSERT INTO "NativeTaskReminderRun"(id,"firmId","clientId","engagementId","ruleId","ruleRevisionId","ruleRevision","ruleVersion",
    "publicationId","ruleDigest","taskId","bindingId","taskRevision","dueRevision","dueDate","windowDate","recipientUserId",
    "actorUserId","actorSessionId","actorEpoch","requestId","requestHash","createdAt")
    VALUES ($1,$2,$3,$4,$5,$6,1,1,$7,$8,$9,$10,1,1,CURRENT_DATE,CURRENT_DATE,$11,$11,$12,0,$13,$8,clock_timestamp())`,
    [operation, firm, account, engagement, rule, revision, decision, hash, task, binding, actor, session, request]);
  return { operation, admission: [firm, actor, session, 0, rule, task, request, hash] };
}
async function reminderAclAndRecovery(client: RehearsalClient, fixture: Awaited<ReturnType<typeof reminderFixture>>, drain: boolean) {
  const signatures = [
    'native_task_reminder_epoch(uuid)', 'native_task_reminder_firm(uuid,uuid,timestamptz)',
    'native_task_reminder_scope(uuid,uuid,uuid,uuid,boolean,timestamptz)', 'native_task_reminder_quiet(timestamptz,text,text)',
    'native_task_reminder_basis(uuid,uuid,uuid,bigint,uuid,uuid,uuid)', 'native_task_reminder_admit(uuid,uuid,uuid,bigint,uuid,uuid,uuid,text)',
    'native_task_reminder_pending()', 'native_task_reminder_execute(uuid)',
  ];
  const acl = (await client.query(`SELECT signature,
    has_function_privilege('auditsphere_api',signature,'EXECUTE') AS api,
    has_function_privilege('auditsphere_worker',signature,'EXECUTE') AS worker,
    has_function_privilege('auditsphere_report',signature,'EXECUTE') AS report,
    EXISTS (SELECT 1 FROM pg_proc p
      CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a
      WHERE p.oid=to_regprocedure(signature) AND a.grantee=0 AND a.privilege_type='EXECUTE') AS public_execute
    FROM unnest($1::text[]) WITH ORDINALITY f(signature,i) ORDER BY i`, [signatures])).rows;
  assert.deepEqual(acl, signatures.map((signature,i) => ({ signature, api: i < 6, worker: i >= 6, report: false, public_execute: false })));
  for (const table of retainedReminderTables) {
    const access = await client.query(`SELECT has_table_privilege('auditsphere_api',$1::text,'SELECT') AS api_read,
      has_table_privilege('auditsphere_api',$1::text,'INSERT,UPDATE,DELETE,TRUNCATE') AS api_write,
      has_table_privilege('auditsphere_worker',$1::text,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AS worker_access,
      has_table_privilege('auditsphere_report',$1::text,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AS report_access`, [table]);
    assert.deepEqual(access.rows[0], { api_read: true, api_write: false, worker_access: false, report_access: false }, table);
  }
  const admit = 'SELECT (native_task_reminder_admit($1::uuid,$2::uuid,$3::uuid,$4::bigint,$5::uuid,$6::uuid,$7::uuid,$8::text))->>\'id\' AS id';
  await asReminderRole(client, 'auditsphere_api', async () => {
    const recovered = await client.query(admit, fixture.admission);
    assert.equal(recovered.rows[0].id, fixture.operation);
    const mistaken = [...fixture.admission]; mistaken[2] = randomUUID();
    await expectReminderSqlDenied(client, admit, mistaken, '42501', /Current reminder authorization required/);
    await expectReminderSqlDenied(client, 'SELECT * FROM native_task_reminder_pending()');
    await expectReminderSqlDenied(client, 'SELECT native_task_reminder_execute($1::uuid)', [fixture.operation]);
    for (const table of retainedReminderTables) {
      await client.query('SELECT 1 FROM ' + table + ' LIMIT 1');
      await expectReminderSqlDenied(client, 'DELETE FROM ' + table + ' WHERE false');
    }
  });
  await asReminderRole(client, 'auditsphere_worker', async () => {
    await expectReminderSqlDenied(client, admit, fixture.admission);
    for (const table of retainedReminderTables) await expectReminderSqlDenied(client, 'SELECT 1 FROM ' + table + ' LIMIT 1');
    const queued = await client.query('SELECT id FROM native_task_reminder_pending()');
    assert.deepEqual(queued.rows, drain ? [{ id: fixture.operation }] : []);
    for (const expected of drain ? [true,false] : [false]) {
      const done = await client.query('SELECT native_task_reminder_execute($1::uuid) AS executed', [fixture.operation]);
      assert.equal(done.rows[0].executed, expected);
    }
  });
  await asReminderRole(client, 'auditsphere_report', async () => {
    await expectReminderSqlDenied(client, admit, fixture.admission);
    await expectReminderSqlDenied(client, 'SELECT * FROM native_task_reminder_pending()');
    await expectReminderSqlDenied(client, 'SELECT native_task_reminder_execute($1::uuid)', [fixture.operation]);
  });
  await client.query('BEGIN');
  try {
    for (const table of retainedReminderTables)
      await expectReminderSqlDenied(client, 'DELETE FROM ' + table + ' WHERE false', [], '23514', /history is immutable/);
  } finally { await client.query('ROLLBACK'); }
  const evidence = (await client.query(`SELECT to_jsonb(n) AS request,to_jsonb(o) AS outcome, op.state, op.result
    FROM "NativeTaskReminderRun" n JOIN "NativeTaskReminderOutcome" o ON o."operationId"=n.id
    JOIN background_operations op ON op.id=n.id WHERE n.id=$1`, [fixture.operation])).rows;
  assert.equal(evidence.length, 1);
  assert.deepEqual([evidence[0].outcome.status,evidence[0].outcome.reasonCode,evidence[0].outcome.followUpTaskId,evidence[0].state],
    ['SUPPRESSED','rule-changed',null,'COMPLETED']);
  return evidence;
}

async function catalogueAcl(client: RehearsalClient) {
  const tableNames = ['NativeControlledCataloguePolicy', 'NativeControlledCataloguePolicyRevocation',
    'NativeControlledCatalogueVersion', 'NativeControlledCatalogueProcedure', 'NativeControlledCatalogueCommand'];
  const roles = ['auditsphere_api', 'auditsphere_worker', 'auditsphere_report'] as const;
  const acl = (await client.query(`SELECT grantee, name,
    has_table_privilege(grantee,to_regclass(format('public.%I',name)),'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      OR has_any_column_privilege(grantee,to_regclass(format('public.%I',name)),'SELECT,INSERT,UPDATE,REFERENCES') AS accessible
    FROM unnest($1::text[]) AS r(grantee) CROSS JOIN unnest($2::text[]) AS t(name)`, [roles, tableNames])).rows;
  assert.equal(acl.length, 15);
  assert.ok(acl.every(row => row.accessible === false));
  const publicEntryPoints = ['native_ctl_catalogue_read', 'native_ctl_catalogue_write', 'native_ctl_catalogue_receipt'];
  const functions = (await client.query(`SELECT p.proname AS name,p.prosecdef,p.proconfig,
    has_function_privilege('auditsphere_api',p.oid,'EXECUTE') AS api,
    has_function_privilege('auditsphere_worker',p.oid,'EXECUTE') AS worker,
    has_function_privilege('auditsphere_report',p.oid,'EXECUTE') AS report,
    EXISTS (SELECT FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a
      WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_execute
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname LIKE 'native!_ctl!_catalogue!_%' ESCAPE '!'`)).rows;
  assert.ok(functions.length > publicEntryPoints.length);
  assert.deepEqual(functions.filter(f => f.api).map(f => f.name).sort(), [...publicEntryPoints].sort());
  for (const f of functions) {
    assert.equal(f.public_execute, false);
    assert.equal(f.worker, false);
    assert.equal(f.report, false);
    if (publicEntryPoints.includes(f.name)) {
      assert.equal(f.prosecdef, true);
      assert.ok(f.proconfig?.includes('search_path=pg_catalog'));
    }
  }
}

async function catalogueFixture(client: RehearsalClient) {
  const firms=(await client.query<{ id: string }>('SELECT id FROM public."Firm" ORDER BY id')).rows;
  assert.equal(firms.length,2);
  const firm=firms[0]!.id, foreignFirm=firms[1]!.id;
  const actors=Array.from({length:3},()=>({id:randomUUID(),session:randomUUID()}));
  for (const [i,a] of actors.entries()) {
    const f=i===2?foreignFirm:firm;
    await client.query(`INSERT INTO public."User"(id,email,role) VALUES($1,$2,'APPROVER')`,[a.id,a.id+'@example.invalid']);
    // This is valid account creation by the disposable database owner, not a grant path callable by the API.
    await client.query(`INSERT INTO public."PracticeStaffGradeAssignment"(id,"firmId","userId",grade,"effectiveFrom","assignedBy")
      VALUES($1,$2,$3,'ENGAGEMENT_PARTNER',CURRENT_DATE-1,$3)`,[randomUUID(),f,a.id]);
    for (const capability of ['NATIVE_CONTROLLED_LIBRARY_READ','NATIVE_CONTROLLED_LIBRARY_MANAGE'])
      await client.query(`INSERT INTO public."RoleGrant"(id,"userId","firmId",capability,"grantedBy","grantedAt")
        VALUES($1,$2,$3,$4,$2,(clock_timestamp() AT TIME ZONE 'UTC')-interval '1 second')`,[randomUUID(),a.id,f,capability]);
    await client.query(`INSERT INTO public."StaffSession"(id,"userId","tokenHash","createdAt","expiresAt")
      VALUES($1,$2,$3,clock_timestamp() AT TIME ZONE 'UTC',(clock_timestamp() AT TIME ZONE 'UTC')+interval '2 hours')`,[a.session,a.id,randomBytes(32).toString('hex')]);
  }
  const rows=Array.from({length:101},(_,i)=>({
    sourceProcedureId:'LOCAL-REHEARSAL-'+String(i+1).padStart(3,'0'),sectionNumber:1,sectionTitle:'Fictional document control',
    ordinal:i+1,sourceWording:i===100?'Count fictional Quartz %_ examples.':'Count synthetic sample '+(i+1)+'.',
  }));
  const word=(value:string)=>{const b=Buffer.from(value,'utf8'), n=Buffer.alloc(4);n.writeInt32BE(b.length);return Buffer.concat([n,b]);};
  const int=(value:number)=>{const p=Buffer.alloc(4);p.writeInt32BE(value);return p;};
  const sha=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
  const text=JSON.stringify(rows), sourceHash=sha(text);
  const contentDigest=sha(Buffer.concat(rows.flatMap(row=>[word(row.sourceProcedureId),int(row.sectionNumber),word(row.sectionTitle),int(row.ordinal),word(row.sourceWording)])));
  const [maker, reviewer, foreign]=actors as [typeof actors[number],typeof actors[number],typeof actors[number]];
  const id=randomUUID(), draftKey=randomUUID(), reviewKey=randomUUID();
  await client.query(`INSERT INTO public."NativeControlledCataloguePolicy"
    (id,"firmId","programCode",reference,"sourceHash","contentDigest","manifestText","effectiveFrom","validUntil","authorizedByUserId","reviewedByUserId")
    VALUES($1,$2,'NATIVE-INDEPENDENT-REHEARSAL','synthetic-catalogue-rehearsal',$3,$4,$5,
      clock_timestamp()-interval '1 minute',clock_timestamp()+interval '1 hour',$6,$7)`,
  [id,firm,sourceHash,contentDigest,text,maker.id,reviewer.id]);
  return { id,firm,foreignFirm,maker,reviewer,foreign,rows,sourceHash,contentDigest,draftKey,reviewKey };
}

async function catalogueAdmission(client: RehearsalClient, f: Awaited<ReturnType<typeof catalogueFixture>>, fresh: boolean) {
  const read='SELECT public.native_ctl_catalogue_read($1::uuid,$2::uuid,$3::uuid,$4::bigint,$5::text,$6::uuid,$7::int,$8::text) AS result';
  const write='SELECT public.native_ctl_catalogue_write($1::uuid,$2::uuid,$3::uuid,$4::bigint,$5::uuid,$6::text,$7::uuid,$8::boolean,$9::jsonb) AS result';
  const receipt='SELECT public.native_ctl_catalogue_receipt($1::uuid,$2::uuid,$3::uuid,$4::bigint,$5::uuid) AS result';
  const actor=(a:typeof f.maker)=>[f.firm,a.id,a.session,0] as const;
  const readArgs=[...actor(f.maker),'LIBRARY',null,null,null];
  const result=async(sql:string,args:unknown[]) => (await client.query(sql,args)).rows[0].result;
  await catalogueAcl(client);
  for (const role of ['auditsphere_worker','auditsphere_report'] as const) await asReminderRole(client,role,async()=>{
    await expectReminderSqlDenied(client,read,readArgs);
    await expectReminderSqlDenied(client,'SELECT id FROM public."NativeControlledCataloguePolicy" LIMIT 1');
  });
  const retained=await asReminderRole(client,'auditsphere_api',async()=>{
    await expectReminderSqlDenied(client,'SELECT "manifestText" FROM public."NativeControlledCataloguePolicy"');
    await expectReminderSqlDenied(client,'INSERT INTO public."NativeControlledCataloguePolicy" DEFAULT VALUES');
    await expectReminderSqlDenied(client,'INSERT INTO public."NativeControlledCataloguePolicyRevocation" DEFAULT VALUES');
    await expectReminderSqlDenied(client,"SELECT public.native_ctl_catalogue_manifest('[]')");
    await expectReminderSqlDenied(client,read,[...actor(f.foreign),'LIBRARY',null,null,null]);
    await expectReminderSqlDenied(client,read,[f.foreignFirm,f.foreign.id,f.foreign.session,0,'LIBRARY',null,null,null],'P0002');
    if (fresh) {
      const initial=await result(read,readArgs);
      assert.equal(initial.policy.id,f.id);assert.deepEqual(initial.versions,[]);
      const prepare=[...actor(f.maker),f.draftKey,'PREPARE',null,true,{version:'SYNTHETIC-REHEARSAL',sourceHash:f.sourceHash}];
      const draft=await result(write,prepare);
      assert.equal(draft.status,'DRAFT');
      assert.equal(draft.contentDigest,f.contentDigest);
      assert.deepEqual(await result(write,prepare),draft);
      const fields={programVersionId:draft.programVersionId,expectedContentDigest:f.contentDigest,
        publicationReviewReference:'synthetic independent rehearsal review'};
      await expectReminderSqlDenied(client,write,[...actor(f.maker),randomUUID(),'PUBLISH',draft.programVersionId,true,fields]);
      const publication=await result(write,[...actor(f.reviewer),f.reviewKey,'PUBLISH',draft.programVersionId,true,fields]);
      assert.equal(publication.status,'PUBLISHED');assert.equal(publication.approvedByUserId,f.reviewer.id);
    }
    const approved=await result(receipt,[...actor(f.reviewer),f.reviewKey]);
    assert.equal(approved.found,true);
    assert.equal(approved.receipt.result.status,'PUBLISHED');
    assert.deepEqual(await result(receipt,[...actor(f.maker),f.reviewKey]),{found:false,receipt:null});
    const library=await result(read,readArgs);
    const section=await result(read,[...actor(f.reviewer),'SECTION',approved.receipt.result.programVersionId,1,null]);
    assert.equal(library.selectedVersion.programVersionId,approved.receipt.result.programVersionId);
    assert.equal(section.totalCount,101);
    assert.deepEqual(section.items.map((item:{sourceProcedureId:string})=>item.sourceProcedureId),f.rows.slice(0,100).map(item=>item.sourceProcedureId));
    const exact=[...actor(f.reviewer),'SECTION:2',approved.receipt.result.programVersionId,1,null];
    const next=await result(read,exact);
    assert.deepEqual([next.page,next.pageSize,next.totalCount,next.items.length],[2,100,101,1]);
    assert.equal(next.items[0].sourceProcedureId,f.rows[100]!.sourceProcedureId);
    assert.equal(next.items[0].sourceWording,f.rows[100]!.sourceWording);
    assert.equal(next.items[0].applicabilityCondition,null);
    assert.equal(next.items[0].expectedEvidence,null);
    const lookup=(term:string,kind='SECTION')=>result(read,[...actor(f.reviewer),kind,approved.receipt.result.programVersionId,1,term]);
    const literal=await lookup(' %_ ');
    assert.deepEqual(literal.items,next.items);
    const noMatch=await lookup('quartz');
    assert.deepEqual([noMatch.items,noMatch.totalCount,noMatch.sectionTitle],[[],0,next.sectionTitle]);
    const past=await lookup('%_','SECTION:5');
    assert.deepEqual([past.items,past.totalCount,past.page],[[],1,5]);
    await expectReminderSqlDenied(client,read,[...actor(f.reviewer),'SECTION:6',approved.receipt.result.programVersionId,1,null],'22023');
    await expectReminderSqlDenied(client,read,[...actor(f.foreign),...exact.slice(4)]);
    return {approved,library,section,next};
  });
  await client.query('BEGIN');
  try {
    for (const table of ['NativeControlledCataloguePolicy','NativeControlledCatalogueVersion',
      'NativeControlledCatalogueProcedure','NativeControlledCatalogueCommand','NativeControlledCataloguePolicyRevocation']) {
      await expectReminderSqlDenied(client,`DELETE FROM public."${table}" WHERE false`,[],'P0001',/append-only/);
    }
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  const rowCounts=(await client.query(`SELECT
    (SELECT count(*)::int FROM public."NativeControlledCataloguePolicy") AS policies,
    (SELECT count(*)::int FROM public."NativeControlledCataloguePolicyRevocation") AS revocations,
    (SELECT count(*)::int FROM public."NativeControlledCatalogueVersion") AS versions,
    (SELECT count(*)::int FROM public."NativeControlledCatalogueProcedure") AS procedures,
    (SELECT count(*)::int FROM public."NativeControlledCatalogueCommand") AS commands`)).rows[0];
  assert.deepEqual(rowCounts,{policies:1,revocations:0,versions:1,procedures:101,commands:2});
  return {retained,rowCounts};
}

async function firstTaskDueFixture(client: RehearsalClient) {
  // Only the prerequisite historical facts are installed by the disposable owner.
  // Never seed the pulse receipt, background operation, worker outcome or resulting task.
  const { id: firm } = (await client.query<{ id: string }>('SELECT id FROM public."Firm" ORDER BY id LIMIT 1')).rows[0]!;
  const [account, engagement, maker, reviewer, assignee, session, lead, opportunity, proposal, contact,
    decision, activation, intent, rule, revision, publication, task, binding, request] =
    Array.from({length:19},()=>randomUUID());
  const digest='d'.repeat(64);
  const email=contact+'@example.invalid';
  const recorded=(await client.query<{ now: Date }>('SELECT date_trunc(\'second\',clock_timestamp()) AS now')).rows[0]!.now;
  // The application also checks the canonical rule digest; do not seed an arbitrary matching pair of hashes.
  const quiet=(hours:number)=>new Date(recorded.getTime()+hours*3_600_000).toISOString().slice(11,16);
  const effectiveFromUtc=new Date(recorded.getTime()-3_600_000).toISOString().slice(0,19)+'+00:00';
  const ruleDigest=createHash('sha256').update(JSON.stringify({name:'Synthetic independently reviewed TaskDue',sourceKind:'TASK_DUE',
    recipientKind:'RESPONSIBLE_STAFF',offsetDays:0,repeatEveryDays:0,timeZoneId:'UTC',quietHoursStart:quiet(2),quietHoursEnd:quiet(3),
    effectiveFromUtc})).digest('hex');
  await client.query(`INSERT INTO public."User"(id,email,role) VALUES
    ($1,$1::uuid::text||'@example.invalid','APPROVER'),($2,$2::uuid::text||'@example.invalid','APPROVER'),($3,$3::uuid::text||'@example.invalid','PREPARER')`,
    [maker,reviewer,assignee]);
  await client.query(`INSERT INTO public."Client"(id,"firmId",name,status,"inputGeneration") VALUES($1,$2,'Synthetic TaskDue client','ACTIVE',1)`,[account,firm]);
  await client.query(`INSERT INTO public."Engagement"(id,"firmId","clientId",name,state,"serviceRoute","periodStart","periodEnd",currency,version)
    VALUES($1,$2,$3,'Synthetic TaskDue audit','FIELDWORK_EXECUTION','FinancialStatementAudit',(clock_timestamp() AT TIME ZONE 'UTC')::date-365,(clock_timestamp() AT TIME ZONE 'UTC')::date,'QAR',2)`,[engagement,firm,account]);
  await client.query(`INSERT INTO public."Membership"("userId","firmId","clientId","engagementId",role)
    VALUES($1,$2,$3,$4,'APPROVER'),($5,$2,$3,$4,'PREPARER')`,[maker,firm,account,engagement,assignee]);
  await client.query(`INSERT INTO public."RoleGrant"(id,"userId","firmId","clientId","engagementId",capability,"grantedBy","grantedAt")
    VALUES(gen_random_uuid(),$1,$2,NULL,NULL,'ENGAGEMENT_READ',$1,(clock_timestamp() AT TIME ZONE 'UTC')-interval '1 minute'),
      (gen_random_uuid(),$1,$2,$3,$4,'FIELDWORK_WRITE',$1,(clock_timestamp() AT TIME ZONE 'UTC')-interval '1 minute'),
      (gen_random_uuid(),$5,$2,$3,$4,'ENGAGEMENT_READ',$1,(clock_timestamp() AT TIME ZONE 'UTC')-interval '1 minute'),
      (gen_random_uuid(),$5,$2,$3,$4,'FIELDWORK_WRITE',$1,(clock_timestamp() AT TIME ZONE 'UTC')-interval '1 minute')`,
    [maker,firm,account,engagement,assignee]);
  await client.query(`INSERT INTO public."StaffSession"(id,"userId","tokenHash","createdAt","expiresAt")
    VALUES($1,$2,$3,$4::timestamptz AT TIME ZONE 'UTC',($4::timestamptz AT TIME ZONE 'UTC')+interval '2 hours')`,[session,maker,randomBytes(32).toString('hex'),recorded]);
  await client.query(`INSERT INTO public."Lead"(id,"firmId",source,"legalName","createdBy")
    VALUES($1,$2,'REFERRAL','Synthetic TaskDue lead',$3)`,[lead,firm,maker]);
  await client.query(`INSERT INTO public."Opportunity"(id,"firmId","leadId","serviceRoute","entityScope","periodStart","periodEnd")
    VALUES($1,$2,$3,'FinancialStatementAudit','Synthetic scope',(clock_timestamp() AT TIME ZONE 'UTC')::date-365,(clock_timestamp() AT TIME ZONE 'UTC')::date)`,[opportunity,firm,lead]);
  // The active intent needs an existing scoped proposal, not a dispatched or external message.
  await client.query(`INSERT INTO public."OpportunityProposal"(id,"firmId","opportunityId",revision,"serviceProfileId",scope,
    exclusions,deliverables,dependencies,fee,currency,"periodStart","periodEnd","createdAt")
    VALUES($1,$2,$3,1,'FinancialStatementAudit','Synthetic scope','','Synthetic report','',0,'QAR',(clock_timestamp() AT TIME ZONE 'UTC')::date-365,(clock_timestamp() AT TIME ZONE 'UTC')::date,$4)`,
    [proposal,firm,opportunity,recorded]);
  await client.query(`INSERT INTO public."ClientContact"(id,"firmId","clientId",name,email,role,"createdBy")
    VALUES($1,$2,$3,'Synthetic TaskDue contact',$4,'AUDIT_LIAISON',$5)`,[contact,firm,account,email,maker]);
  await client.query(`INSERT INTO public."ClientAcceptanceDecision"(id,"firmId","clientId",decision,"serviceRoute",generation,path,"decidedByUserId","decidedAt")
    VALUES($1,$2,$3,'Accepted','FinancialStatementAudit',1,'NEW_CLIENT',$4,$5)`,[decision,firm,account,reviewer,recorded]);
  await client.query(`INSERT INTO public."EngagementActivation"(id,"firmId","clientId","engagementId","actorId","actorGeneration",
    "requestId","requestHash","reviewBasis","acceptanceDecisionId","acceptancePath","clientGeneration","engagementGeneration","resultGeneration","activatedAt",evidence)
    VALUES($1,$2,$3,$4,$5,'0',$6,$7,$7,$8,'NEW_CLIENT',1,1,2,$9,'{}')`,
    [activation,firm,account,engagement,maker,randomUUID(),digest,decision,recorded]);
  await client.query(`INSERT INTO public."ClientPortalIntent"(id,"firmId","clientId","clientContactId","recipientEmail",
    "sourceProposalId",state,"activatedEngagementId","createdAt","updatedAt")
    VALUES($1,$2,$3,$4,$5,$6,'READY_TO_INVITE',$7,$8,$8)`,[intent,firm,account,contact,email,proposal,engagement,recorded]);
  await client.query(`INSERT INTO public."WorkflowReminderRule"(id,"firmId","createdByUserId","createdAt",revision)
    VALUES($1,$2,$3,$4,1)`,[rule,firm,maker,recorded]);
  await client.query(`INSERT INTO public."WorkflowReminderRuleRevision"(id,"firmId","ruleId",version,"creationRequestKey","creationRequestDigest",
    name,"sourceKind","recipientKind","offsetDays","repeatEveryDays","timeZoneId","quietHoursStart","quietHoursEnd","effectiveFromUtc",status,
    "contentDigest","createdByUserId","lastEditedByUserId","reviewedByUserId","reviewedAt","publishedByUserId","publishedSessionGeneration",
    "publishedAt","createdAt","updatedAt",revision)
    VALUES($1,$2,$3,1,$4,$5,'Synthetic independently reviewed TaskDue','TASK_DUE','RESPONSIBLE_STAFF',0,0,'UTC',
    to_char(($8::timestamptz+interval '2 hours') AT TIME ZONE 'UTC','HH24:MI'),
    to_char(($8::timestamptz+interval '3 hours') AT TIME ZONE 'UTC','HH24:MI'),
    $8::timestamptz-interval '1 hour','PUBLISHED',$5,$6,$6,$7,$8::timestamptz-interval '1 second',$6,'0',
    $8,$8::timestamptz-interval '2 seconds',$8,1)`,[revision,firm,rule,randomUUID(),ruleDigest,maker,reviewer,recorded]);
  await client.query(`INSERT INTO public."WorkflowReminderRuleDecision"(id,"firmId","ruleId","ruleRevisionId",kind,"contentDigest",rationale,"actorUserId","occurredAt")
    VALUES($1,$2,$3,$4,'REVIEWED',$5,'Synthetic independent review',$6,$7::timestamptz-interval '1 second'),
    ($8,$2,$3,$4,'PUBLISHED',$5,'Synthetic exact rule publication',$9,$7)`,[randomUUID(),firm,rule,revision,ruleDigest,reviewer,recorded,publication,maker]);
  await client.query(`UPDATE public."WorkflowReminderRule" SET "currentPublishedRevisionId"=$1,revision=2 WHERE id=$2`,[revision,rule]);
  await client.query(`INSERT INTO public."WorkTask"(id,"firmId","clientId","engagementId",title,status,"assigneeUserId","dueDate","createdAt")
    VALUES($1,$2,$3,$4,'Synthetic first-admission task','OPEN',$5,($6::timestamptz AT TIME ZONE 'UTC')::date-1,$6)`,
    [task,firm,account,engagement,assignee,recorded]);
  await client.query(`INSERT INTO public."WorkflowTaskBinding"(id,"firmId","clientId","engagementId","workTaskId",phase,ordinal,"sourceKey","creationRequestDigest",
    generation,"dueDatePolicy","assigneeUserIdSnapshot","assignmentSource","createdAt","createdByUserId",revision)
    VALUES($1,$2,$3,$4,$5,'AUDIT_FIELDWORK',1,'TEST:FIRST-ADMISSION',$6,1,'FIXED',$7,'MANUAL',$8,$9,1)`,
    [binding,firm,account,engagement,task,digest,assignee,recorded,maker]);
  return {firm,account,engagement,task,binding,publication,assignee,args:[firm,maker,session,0,rule,task,request]};
}

async function firstTaskDueAdmission(client: RehearsalClient, f: Awaited<ReturnType<typeof firstTaskDueFixture>>,
  restored?: { operation: string; hash: string }) {
  const basisSql='SELECT public.native_task_reminder_basis($1::uuid,$2::uuid,$3::uuid,$4::bigint,$5::uuid,$6::uuid,$7::uuid) AS row';
  const admitSql='SELECT public.native_task_reminder_admit($1::uuid,$2::uuid,$3::uuid,$4::bigint,$5::uuid,$6::uuid,$7::uuid,$8::text) AS row';
  const workerSql='SELECT public.native_task_reminder_execute($1::uuid) AS executed';
  // Production opens both the API and worker connections in UTC (platform/db.ts).
  // Transaction-local setting is discarded even if the role probe rolls back.
  const useProductionTimeZone=async()=>{
    await client.query("SET LOCAL TIME ZONE 'UTC'");
    assert.equal((await client.query("SELECT current_setting('TimeZone') AS tz")).rows[0].tz,'UTC');
  };
  const evidence=await asReminderRole(client,'auditsphere_api',async()=>{
    await useProductionTimeZone();
    if (restored) {
      const replay=(await client.query(admitSql,[...f.args,restored.hash])).rows[0].row;
      assert.equal(replay.id,restored.operation);return restored;
    }
    const before=await client.query('SELECT count(*)::int AS n FROM public."NativeTaskReminderRun" WHERE "engagementId"=$1',[f.engagement]);
    assert.equal(before.rows[0].n,0);
    const basis=(await client.query(basisSql,f.args)).rows[0].row;
    assert.deepEqual([basis.publicationId,basis.bindingId,basis.engagementId,basis.recipientUserId],
      [f.publication,f.binding,f.engagement,f.assignee]);
    const hash=basis.requestHash as string;
    assert.match(hash,/^[a-f0-9]{64}$/);
    await expectReminderSqlDenied(client,admitSql,[...f.args,'0'.repeat(64)],'40001');
    const commandArgs=[...f.args,hash];
    const inserted=(await client.query(admitSql,commandArgs)).rows[0].row;
    assert.deepEqual([inserted.engagementId,inserted.taskId,inserted.requestHash,inserted.recipientUserId],
      [f.engagement,f.task,hash,f.assignee]);
    assert.deepEqual((await client.query(admitSql,commandArgs)).rows[0].row,inserted);
    await expectReminderSqlDenied(client,workerSql,[inserted.id]);
    return {operation:inserted.id as string,hash};
  });
  await asReminderRole(client,'auditsphere_worker',async()=>{
    await useProductionTimeZone();
    await expectReminderSqlDenied(client,basisSql,f.args);
    await expectReminderSqlDenied(client,admitSql,[...f.args,evidence.hash]);
    const pending=(await client.query('SELECT id FROM public.native_task_reminder_pending()')).rows.map(row=>row.id);
    assert.equal(pending.includes(evidence.operation),!restored);
    assert.equal((await client.query(workerSql,[evidence.operation])).rows[0].executed,!restored);
    assert.equal((await client.query(workerSql,[evidence.operation])).rows[0].executed,false);
  });
  const rows=(await client.query(`SELECT r.id,o.status outcome,o."followUpTaskId",t."assigneeUserId",b."sourceKey",
    (SELECT count(*)::int FROM public."WorkflowTaskActivity" a WHERE a."workflowTaskBindingId"=b.id) activities,
    op.state operation,op."attemptCount",
    (SELECT count(*)::int FROM public."NativeTaskReminderRun" WHERE "engagementId"=r."engagementId") runs
    FROM public."NativeTaskReminderRun" r JOIN public."NativeTaskReminderOutcome" o ON o."operationId"=r.id
    JOIN public."WorkTask" t ON t.id=o."followUpTaskId" JOIN public."WorkflowTaskBinding" b ON b.id=o."followUpBindingId" AND b."workTaskId"=t.id
    JOIN public.background_operations op ON op.id=r.id WHERE r.id=$1 AND r."engagementId"=$2`,[evidence.operation,f.engagement])).rows;
  assert.equal(rows.length,1);
  const row=rows[0];
  assert.deepEqual([row.outcome,row.assigneeUserId,row.sourceKey,row.activities,row.operation,row.attemptCount,row.runs],
    ['COMPLETED',f.assignee,'LOCAL-REMINDER:'+evidence.operation,2,'COMPLETED',1,1]);
  assert.notEqual(row.followUpTaskId,f.task);
  return {evidence,rows};
}

try {
  postgres = await new PostgreSqlContainer('postgres:18.6')
    .withStartupTimeout(process.platform === 'win32' ? 240_000 : 120_000)
    .withDatabase('auditsphere')
    .withUsername(user).withPassword(randomBytes(24).toString('hex')).start();
  const url = postgres.getConnectionUri();
  assert.ok(['127.0.0.1', 'localhost'].includes(new URL(url).hostname));
  const env = { ...process.env, NODE_ENV: 'test',
    WORKER_DATABASE_URL: '', REPORT_DATABASE_URL: '', DOTENV_CONFIG_PATH: join(work, '.env') };
  const runAgainst = (databaseUrl: string, label: string, ...args: string[]) => {
    const started = performance.now();
    const result = spawnSync(process.execPath, args, { cwd: work,
      env: { ...env, DATABASE_URL: databaseUrl, MIGRATION_DATABASE_URL: databaseUrl }, timeout: 240_000, encoding: 'utf8' });
    if (result.status !== 0) {
      const diagnostic = (result.stderr || result.stdout || (result.error as NodeJS.ErrnoException | undefined)?.code || 'unknown error')
        .replace(/postgres(ql)?:\/\/\S+/gi, '[database]').slice(-600);
      throw new Error(label + ' failed: ' + diagnostic);
    }
    console.log(`${label} passed (${Math.round(performance.now() - started)} ms)`);
  };
  const run = (label: string, ...args: string[]) => runAgainst(url, label, ...args);
  const pg = async (...args: string[]) => {
    assert.ok(postgres);
    const started = performance.now();
    const result = await postgres.exec(args);
    assert.equal(result.exitCode, 0, args[0] + ' failed: ' + result.output.slice(-400));
    return Math.round(performance.now() - started);
  };
  writeFileSync(join(work, '.env'), '', { mode: 0o600 });
  for (const file of ['prisma.config.ts', 'prisma/schema.prisma', 'prisma/migrations/migration_lock.toml'])
    cpSync(file, join(work, file));
  const copy = (name: string) => cpSync(join('prisma/migrations', name), join(work, 'prisma/migrations', name), { recursive: true });
  ids.slice(0, split).forEach(copy);
  run('Pre-upgrade schema', prisma, 'migrate', 'deploy');
  const before = await connect(url, async client => {
    await seed(client);
    await seedPreUpgradeReceivables(client);
    await seedTeamPlaces(client);
    assert.deepEqual(await teamPlaces(client), [['firm-wide', true, true], ['left', true, true], ['not-notified', true, false], ['returned', true, true]]);
    return checkpoint(client);
  });
  assert.equal(before.rows.length, 2);
  assert.deepEqual(before.migrations.map(m => m.migration_name), ids.slice(0, split));
  assert.equal(new Set(before.rows.map(row => row.firmId)).size, 2);
  assert.ok(before.rows.every(row => row.client === 'Same name'));
  assert.deepEqual(before.rows.map(row => [row.current, row.prior]).sort(), [
    ['-1234.560001', '0.000001'], ['9007199254740993.123456', '-0.000001'],
  ]);
  const beforeDumpMs = await pg('pg_dump', '-U', user, '-Fc', '-f', '/tmp/before.dump', 'auditsphere');
  const portalAt = ids.indexOf(portalUpgrade);
  assert.ok(portalAt > split);
  ids.slice(split, portalAt).forEach(copy);
  run('Forward migration', prisma, 'migrate', 'deploy');
  await connect(url, async client => {
    await seedPortalRecords(client);
    assert.deepEqual(await portalRecords(client), [
      ['Portal changed contact', '2025', 'left', 'AWAITING_ACCEPTANCE', null, '2025-02-01', '2025-02-01'],
      ['Portal returning', '2025', 'first', 'READY_TO_INVITE', 'E2025', '2025-02-01', '2025-02-01'],
      ['Portal without contact', '2025', 'left', 'READY_TO_INVITE', 'E2025', '2025-02-01', '2025-02-01'],
    ]);
  });
  ids.slice(portalAt).forEach(copy);
  run('Forward migration with portal records', prisma, 'migrate', 'deploy');
  run('Replay', prisma, 'migrate', 'deploy');
  run('Role provisioning', resolve('packages/server/scripts/provision-local-roles.ts'));
  await connect(url, async client => {
    await asReminderRole(client, 'auditsphere_worker', async () => {
      const counts = await client.query(`
        SELECT (SELECT count(*) FROM background_operations WHERE state = 'UNKNOWN') AS operations,
               (SELECT count(*) FROM "OutboundMessage" WHERE status = 'UNKNOWN'
             OR (status = 'FAILED' AND "failureCode" ~ '^GRAPH_HTTP_[23][0-9]{2}$')) AS engagement,
               (SELECT count(*) FROM "CommercialNotification" WHERE "deliveryState" = 'UNKNOWN')
             + (SELECT unresolved FROM public.ambiguous_commercial_mail_count) AS commercial`);
      assert.deepEqual(counts.rows, [{ operations: '0', engagement: '0', commercial: '0' }]);
      for (const field of ['recipient', 'subject', 'body'])
        await expectReminderSqlDenied(client, `SELECT ${field} FROM "CommercialNotification" LIMIT 0`);
      await expectReminderSqlDenied(client, 'UPDATE "CommercialNotification" SET "deliveryState" = \'UNKNOWN\' WHERE false');
    });
    const expire = 'SELECT public.expire_commercial_mail(statement_timestamp(), 20) AS expired';
    await asReminderRole(client, 'auditsphere_worker', async () => {
      assert.deepEqual((await client.query(expire)).rows, [{ expired: 0 }]);
    });
    const dispatch = [
      'SELECT unresolved FROM public.ambiguous_commercial_mail_count',
      'SELECT public.next_commercial_mail()',
      'SELECT * FROM public.lock_commercial_mail(gen_random_uuid())',
      'SELECT public.start_commercial_mail(gen_random_uuid(), gen_random_uuid(), now(), NULL)',
      "SELECT public.finish_commercial_mail(gen_random_uuid(), 'ACCEPTED', NULL, NULL, now())",
    ];
    for (const role of ['auditsphere_api', 'auditsphere_report', 'auditsphere_worker'] as const)
      await asReminderRole(client, role, async () => {
        await expectReminderSqlDenied(client, 'SELECT * FROM public.commercial_mail_facts_for(gen_random_uuid(), now())');
        const review = 'SELECT public.lock_commercial_mail_review(gen_random_uuid(), gen_random_uuid())';
        if (role === 'auditsphere_api') await client.query(review);
        else await expectReminderSqlDenied(client, review);
        const setupLock = 'SELECT public.lock_m365_setup(gen_random_uuid(), gen_random_uuid(), gen_random_uuid()) AS held';
        if (role === 'auditsphere_api') assert.deepEqual((await client.query(setupLock)).rows, [{ held: false }]);
        else await expectReminderSqlDenied(client, setupLock);
        const recipients = 'SELECT public.outbound_recipients_current(gen_random_uuid(), now()) AS current';
        if (role === 'auditsphere_worker') {
          for (const sql of dispatch) await client.query(sql);
          assert.deepEqual((await client.query(recipients)).rows, [{ current: false }]);
          await expectReminderSqlDenied(client, 'SELECT "clientContactId" FROM "ClientContactRouting" LIMIT 0');
          await expectReminderSqlDenied(client, 'SELECT content FROM "EngagementLetterSignedPdf" LIMIT 0');
          await expectReminderSqlDenied(client, 'SELECT bytes FROM "CommercialDocument" LIMIT 0');
          await expectReminderSqlDenied(client, 'SELECT email FROM "ClientContact" LIMIT 0');
          await expectReminderSqlDenied(client, 'SELECT * FROM "CommercialMailDeliveryAttempt" LIMIT 0');
        } else {
          for (const sql of [expire, recipients, ...dispatch]) await expectReminderSqlDenied(client, sql);
        }
      });
    const migrated = await history(client);
    assert.deepEqual(migrated.slice(0, split), before.migrations);
    assert.deepEqual(migrated.map(m => m.migration_name), ids);
    assert.deepEqual(await snapshot(client), before.rows);
    assert.deepEqual(await capturePreUpgradeReceivables(client), before.finance, 'migration must preserve financial records and their reconciliation');
    assert.deepEqual(await teamPlaces(client), [['firm-wide', true, true], ['left', false, true], ['not-notified', true, false], ['returned', true, true]],
      'only the place that a notification alone had kept ends, and every notification is retained');
    assert.deepEqual(await portalRecords(client), [
      ['Portal changed contact', '2025', 'left', 'READY_TO_INVITE', 'E2025', '2025-02-01', '2025-02-02'],
      ['Portal returning', '2025', 'first', 'READY_TO_INVITE', 'E2025', '2025-02-01', '2025-02-01'],
      ['Portal returning', '2026', 'current', 'READY_TO_INVITE', 'E2026', '2026-02-01', '2026-02-02'],
      ['Portal returning', '2027', 'current', 'AWAITING_ACCEPTANCE', null, '2027-02-01', '2027-02-01'],
      ['Portal without contact', '2025', 'left', 'READY_TO_INVITE', 'E2025', '2025-02-01', '2025-02-01'],
      ['Portal without contact', '2026', 'left', 'READY_TO_INVITE', 'E2026', '2026-02-01', '2026-02-02'],
    ], 'every accepted proposal has its own portal record, tied to the engagement that was activated for it');
    assert.deepEqual(await evaluationRounds(client), [['Portal changed contact', '1/1', '1/1'], ['Portal returning', '3/3', '1/1 2/2 3/3'],
      ['Portal without contact', '2/2', '1/1 2/2']], 'every client and decision keeps its number for both counts');
    await client.query('BEGIN');
    await client.query(`UPDATE "Client" SET "evaluationRound" = "evaluationRound" + 1 WHERE name = 'Portal returning'`);
    await client.query(`UPDATE "Client" SET "inputGeneration" = "inputGeneration" + 1 WHERE name = 'Portal without contact'`);
    assert.deepEqual((await evaluationRounds(client)).map(row => row[1]), ['1/1', '3/4', '3/3'],
      'an evaluation leaves the facts as they are, and a changed fact needs a new evaluation');
    await client.query('ROLLBACK');
    for (const table of ['RetainedWorkpaper', 'RetainedWorkpaperContent', 'WorkpaperCommand', 'ProcedureRiskLink', 'WorkprogramRiskLink', 'CurrencyConfiguration', 'CurrencyObservation', 'CurrencyApproval', 'AccountingProfileRevision', 'FxSchedule', 'FxDecision', 'ExternalPack', 'ExternalPackDecision', 'ComponentPin', 'PinApproval', 'ComponentTranslation', 'TranslationReview', 'IntercompanyMatch', 'MatchApproval', 'GroupProfile', 'AuditReportingProfile', 'AuditReportingDecision', 'GroupAcceptance', 'PerimeterApproval', 'GroupJournal', 'GroupReview', 'MatchReservation', 'ConsolidationRun', 'RunApproval', 'GroupDeliverable', 'GroupDeliveryAction', 'AdvancedSchedule', 'AdvancedExecution', 'ScheduleReview', 'ExecutionReview', 'ConsolidationOwnership', 'ConsolidationScope', 'ConsolidationGroup', 'ConsolidationGrant', 'ConsolidationRevocation', 'ConsolidationMember', 'PlanningReceipt', 'AccountingEvidenceAction', 'RetainedAccountingLink', 'AcceptanceQuestionEvidence', 'EngagementActivation', 'EngagementDirectory', 'EngagementDirectoryCategory', 'ClientOffboardingRecord',
      'StatementPin', 'StatementContentReview', 'StatementArtifact', 'StatementComposition', 'PackageDecision', 'StatementRender', 'ClientLedgerProof', 'ClientLedgerProofReview', 'ClientLedgerPart', 'ClientLedgerBatch', 'ClientLedgerJournal', 'ClientLedgerLine', 'ClientLedgerDecision',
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
    const paperAccess = await client.query(`SELECT
      has_table_privilege('auditsphere_api','"AuditProcedureDraft"','SELECT') AS readable,
      has_table_privilege('auditsphere_api','"AuditProcedureDraft"','INSERT') AS writable,
      has_table_privilege('auditsphere_api','"AuditProcedureDraft"','UPDATE,DELETE,TRUNCATE') AS unrestricted,
      has_column_privilege('auditsphere_api','"AuditProcedureDraft"','version','UPDATE') AS advance,
      has_column_privilege('auditsphere_api','"AuditProcedureDraft"','ownerUserId','UPDATE') AS reassign,
      has_table_privilege('auditsphere_worker','"AuditProcedureDraft"','SELECT,INSERT,UPDATE,DELETE') AS worker,
      has_table_privilege('auditsphere_report','"AuditProcedureDraft"','SELECT,INSERT,UPDATE,DELETE') AS report`);
    assert.deepEqual(paperAccess.rows[0], { readable: true, writable: true, unrestricted: false, advance: true,
      reassign: false, worker: false, report: false });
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
    const ledgerParts = await client.query(`SELECT
      has_table_privilege('auditsphere_api','"ClientLedgerPart"','SELECT') AND
      has_table_privilege('auditsphere_api','"ClientLedgerPart"','INSERT') AS stage,
      has_table_privilege('auditsphere_api','"ClientLedgerPart"','UPDATE,DELETE,TRUNCATE') AS mutate,
      has_table_privilege('auditsphere_worker','"ClientLedgerPart"','SELECT') AS worker,
      has_table_privilege('auditsphere_report','"ClientLedgerPart"','SELECT') AS report`);
    assert.deepEqual(ledgerParts.rows[0], { stage: true, mutate: false, worker: false, report: false });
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
      -- The compliance deadline worker appends a transition and audit event at freeze.
      has_table_privilege('auditsphere_worker','"AuditEvent"','INSERT') AS audit,
      has_table_privilege('auditsphere_worker','"AuditEvent"','UPDATE,DELETE,TRUNCATE') OR
        has_any_column_privilege('auditsphere_worker','"AuditEvent"','UPDATE') AS rewrite`);
    assert.deepEqual(scope.rows[0], { seal: true, edit: false, source: true, rows: true, validate: true, audit: true, rewrite: false });
  });
  const reminder = await connect(url, reminderFixture);
  const retainedReminder = await connect(url, client => reminderAclAndRecovery(client, reminder, true));
  const catalogue = await connect(url, catalogueFixture);
  const retainedCatalogue = await connect(url, client => catalogueAdmission(client, catalogue, true));
  const firstTaskDue = await connect(url, firstTaskDueFixture);
  const retainedFirstTaskDue = await connect(url, client => firstTaskDueAdmission(client, firstTaskDue));
  const after = await connect(url, checkpoint);
  assert.deepEqual(after.rows, before.rows, 'qualifying the upgraded fixture did not change either seeded tenant');
  assert.deepEqual(after.finance, before.finance, 'rehearsal activity must not change retained receivables');
  assert.deepEqual(after.migrations.map(m => m.migration_name), ids);
  const forwardDumpMs = await pg('pg_dump', '-U', user, '-Fc', '-f', '/tmp/forward.dump', 'auditsphere');
  await pg('createdb', '-U', user, 'rehearsal_forward_restore');
  const forwardRestoreMs = await pg('pg_restore', '-U', user, '--exit-on-error', '-d', 'rehearsal_forward_restore', '/tmp/forward.dump');
  const forwardRestore = new URL(url);
  forwardRestore.pathname = '/rehearsal_forward_restore';
  await connect(forwardRestore.href, async client => {
    assert.deepEqual(await checkpoint(client), after, 'forward restore must retain both tenant records and all upgraded migration checksums');
    assert.deepEqual(await reminderAclAndRecovery(client, reminder, false), retainedReminder);
    assert.deepEqual(await firstTaskDueAdmission(client, firstTaskDue, retainedFirstTaskDue.evidence), retainedFirstTaskDue);
    // Reuse the forward dump in a fresh database. No new admission occurs during recovery.
    assert.deepEqual(await catalogueAdmission(client, catalogue, false), retainedCatalogue);
  });
  await pg('createdb', '-U', user, 'rehearsal_restore');
  const beforeRestoreMs = await pg('pg_restore', '-U', user, '--exit-on-error', '-d', 'rehearsal_restore', '/tmp/before.dump');
  const restored = new URL(url);
  restored.pathname = '/rehearsal_restore';
  await connect(restored.href, async client => {
    assert.deepEqual(await checkpoint(client), before, 'pre-upgrade restore must retain the old tenant records and migration checksums');
    assert.equal((await client.query(`SELECT to_regclass('public."NativeControlledCatalogueCommand"') AS receipt`)).rows[0].receipt,null);
    assert.equal((await client.query(`SELECT to_regclass('"NativeTaskReminderRun"') AS receipt`)).rows[0].receipt, null);
    assert.equal((await client.query(`SELECT to_regclass('"EngagementDirectory"') AS receipt`)).rows[0].receipt, null);
  });

  // Reapply releases to a separate copy so the rollback checkpoint remains inspectable.
  await pg('createdb', '-U', user, 'rehearsal_reupgrade');
  const reupgradeRestoreMs = await pg('pg_restore', '-U', user, '--exit-on-error', '-d', 'rehearsal_reupgrade', '/tmp/before.dump');
  const reupgrade = new URL(url);
  reupgrade.pathname = '/rehearsal_reupgrade';
  assert.deepEqual(await connect(reupgrade.href, checkpoint), before, 'redeploy must start from the exact pre-upgrade restore');
  runAgainst(reupgrade.href, 'Reapply migrations after pre-upgrade restore', prisma, 'migrate', 'deploy');
  assert.deepEqual(await connect(reupgrade.href, checkpoint), after, 'redeploy must preserve the original records and reach the exact reviewed migration history');
  runAgainst(reupgrade.href, 'Replay migrations after pre-upgrade restore', prisma, 'migrate', 'deploy');
  await connect(reupgrade.href, async client => {
    // Here the worker role predates the migration. No local grant repair runs on this copy.
    await asReminderRole(client, 'auditsphere_worker', async () => {
      assert.deepEqual((await client.query('SELECT * FROM public.pending_release_approval_days')).rows, []);
      await expectReminderSqlDenied(client, 'SELECT evidence FROM "EngagementTransition" LIMIT 0');
      await expectReminderSqlDenied(client, 'SELECT "signedReportBytes" FROM "AuditReportSignatureApproval" LIMIT 0');
    });
    assert.deepEqual(await checkpoint(client), after, 'redeploy replay must preserve the reconciled records and migration history');
    assert.deepEqual((await client.query('SELECT id FROM "NativeTaskReminderRun" WHERE id=$1', [reminder.operation])).rows, [],
      'schema redeploy must not reconstruct a reminder receipt recorded after the backup');
    assert.deepEqual((await client.query('SELECT "operationId" FROM "NativeTaskReminderOutcome" WHERE "operationId"=$1', [reminder.operation])).rows, [],
      'schema redeploy must not copy a later workflow outcome');
  });
  assert.deepEqual(await connect(restored.href, checkpoint), before, 'redeploy must leave the rollback checkpoint intact');
  assert.deepEqual(await connect(forwardRestore.href, checkpoint), after, 'redeploy must leave the forward checkpoint intact');
  assert.deepEqual(await connect(url, checkpoint), after, 'restore and redeploy may not change the upgraded source database');
  console.log(`Pre-upgrade dump/restore: ${beforeDumpMs}/${beforeRestoreMs} ms; forward dump/restore: ${forwardDumpMs}/${forwardRestoreMs} ms.`);
  console.log(`Isolated redeploy copy restore: ${reupgradeRestoreMs} ms; exact data and migration history matched without later reminder effects.`);
  console.log(`Verified ${split} -> ${ids.length} migrations, replay, dimension revision and member privileges, ledger, retained evidence, validator privileges, two scoped receivables and isolated restore of two synthetic firms.`);
} finally {
  if (dirname(realpathSync(work)) === parent && basename(work).startsWith('upgrade-'))
    rmSync(work, { recursive: true, force: false });
  await postgres?.stop();
}

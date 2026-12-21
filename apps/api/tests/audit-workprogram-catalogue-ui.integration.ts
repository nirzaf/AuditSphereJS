import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('Revision 2.3 20-area / 165-procedure audit workprogram adoption, tailoring, execution, independent review, ad-hoc insertion, and append-only DB triggers', { timeout: 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6')
    .withDatabase('auditsphere_workprogram_165')
    .withUsername('test_owner')
    .withPassword(randomBytes(24).toString('hex'))
    .start();
  let app: NestFastifyApplication | undefined;
  let disconnect: (() => Promise<void>) | undefined;

  try {
    const uri = container.getConnectionUri();
    const env = {
      ...process.env,
      NODE_ENV: 'test',
      SERVICE_NAME: 'integration',
      DATABASE_URL: uri,
      MIGRATION_DATABASE_URL: uri,
      DEV_AUTH_ENABLED: 'true',
      DEV_AUTH_TOKEN: 'wp-catalogue-token',
      AUTH_PROVIDER: 'development',
    };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 60_000, stdio: 'pipe' });
    Object.assign(process.env, env);

    const {
      db,
      createStaffSession,
      staffXsrfToken,
      STAFF_SESSION_COOKIE,
      STAFF_XSRF_COOKIE,
      StaffSessionController,
      StaffSignInController,
      StaffSessionGuard,
      WorkspaceUiController,
      WorkprogramUiController,
    } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID();
    const otherFirmId = randomUUID();
    const clientId = randomUUID();
    const otherClientId = randomUUID();
    const engagementId = randomUUID();
    const preparerId = randomUUID();
    const managerId = randomUUID();
    const partnerId = randomUUID();
    const outsiderId = randomUUID();
    const pastGrant = new Date(Date.now() - 60_000);

    await db.firm.createMany({ data: [{ id: firmId, name: 'WP Firm' }, { id: otherFirmId, name: 'Other Firm' }] });
    await db.client.createMany({ data: [{ id: clientId, firmId, name: 'WP Client WLL' }, { id: otherClientId, firmId: otherFirmId, name: 'Other Client' }] });
    await db.engagement.create({
      data: {
        id: engagementId,
        firmId,
        clientId,
        name: 'FY2026 Full 165-Procedure Audit',
        serviceRoute: 'FinancialStatementAudit',
        state: 'PORTAL_ACTIVE_PLANNING',
        version: 1,
      },
    });
    await db.user.createMany({
      data: [
        { id: preparerId, email: 'prep@wp.test', displayName: 'Preparer', role: 'PREPARER' },
        { id: managerId, email: 'mgr@wp.test', displayName: 'Manager', role: 'REVIEWER' },
        { id: partnerId, email: 'partner@wp.test', displayName: 'Partner', role: 'APPROVER' },
        { id: outsiderId, email: 'outsider@other.test', displayName: 'Outsider', role: 'APPROVER' },
      ],
    });
    const scope = { firmId, clientId, engagementId };
    await db.membership.createMany({
      data: [
        { userId: preparerId, ...scope, role: 'PREPARER' },
        { userId: managerId, ...scope, role: 'REVIEWER' },
        { userId: partnerId, ...scope, role: 'APPROVER' },
      ],
    });
    await db.roleGrant.createMany({
      data: [
        { userId: preparerId, capability: 'PRACTICE_READ', firmId, grantedBy: partnerId, grantedAt: pastGrant, reason: 'session' },
        { userId: preparerId, capability: 'ENGAGEMENT_READ', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'read' },
        { userId: preparerId, capability: 'LIFECYCLE_COMMAND', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'work' },
        { userId: managerId, capability: 'PRACTICE_READ', firmId, grantedBy: partnerId, grantedAt: pastGrant, reason: 'session' },
        { userId: managerId, capability: 'ENGAGEMENT_READ', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'read' },
        { userId: managerId, capability: 'LIFECYCLE_COMMAND', ...scope, grantedBy: partnerId, grantedAt: pastGrant, reason: 'review' },
        { userId: outsiderId, capability: 'PRACTICE_READ', firmId: otherFirmId, grantedBy: outsiderId, grantedAt: pastGrant, reason: 'outsider' },
        { userId: outsiderId, capability: 'LIFECYCLE_COMMAND', firmId: otherFirmId, grantedBy: outsiderId, grantedAt: pastGrant, reason: 'outsider' },
      ],
    });

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class WorkprogramModule {}
      Module({
        controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController, WorkprogramUiController],
        providers: [StaffSessionGuard],
      })(WorkprogramModule);
      return WorkprogramModule;
    })(), createFastifyAdapter(), { logger: false });
    await configureHttpSecurity(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://127.0.0.1:4200' });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;

    const sessionHeadersFor = async (userId: string) => {
      const { sessionToken } = await createStaffSession(userId);
      const xsrf = staffXsrfToken(sessionToken);
      return {
        cookie: `${STAFF_SESSION_COOKIE}=${sessionToken}; ${STAFF_XSRF_COOKIE}=${xsrf}`,
        'x-xsrf-token': xsrf,
      };
    };
    const preparerHeaders = await sessionHeadersFor(preparerId);
    const managerHeaders = await sessionHeadersFor(managerId);
    const outsiderHeaders = await sessionHeadersFor(outsiderId);

    const req = (path: string, headers: Record<string, string>, body?: unknown) =>
      fetch(`${origin}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: body === undefined ? headers : { ...headers, 'content-type': 'application/json' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    const base = `/api/ui/engagements/${engagementId}/workprogram`;

    // 1. Cross-firm outsider refused
    assert.equal((await req(base, outsiderHeaders)).status, 403);
    assert.equal((await req(`${base}/adopt`, outsiderHeaders, {})).status, 403);

    // 2. Preparer cannot adopt workprogram; Manager can adopt 20 areas / 165 procedures idempotently
    assert.equal((await req(`${base}/adopt`, preparerHeaders, {})).status, 403);
    assert.equal((await (await req(base, preparerHeaders)).json()).canAdopt, false);
    assert.equal((await (await req(base, preparerHeaders)).json()).preview, null);
    const { canAdopt, preview } = await (await req(base, managerHeaders)).json();
    assert.equal(canAdopt, true);
    const { procedures, ...identity } = preview;
    assert.equal(procedures.length, 165);
    const reviewed = { ...identity, reviewed: true };
    const apply = (patch: Record<string, unknown>) => req(base + '/adopt', managerHeaders, { ...reviewed, ...patch });
    for (const patch of [{ catalogVersion: 2 }, { catalogCode: 'WRONG' }, { catalogSha256: 'f'.repeat(64) }, { procedureCount: 164 }])
      assert.equal((await apply(patch)).status, 409);
    assert.equal((await apply({ procedures })).status, 400);
    assert.equal((await apply({ reviewed: false })).status, 400);
    assert.equal((await req(base + '/adopt', preparerHeaders, reviewed)).status, 403);
    assert.equal(await db.auditWorkprogramAdoption.count({ where: { engagementId } }), 0);
    const [adoptRes, concurrentAdoption] = await Promise.all([apply({}), apply({})]);
    assert.equal(concurrentAdoption.status, 200);
    assert.equal(adoptRes.status, 200, await adoptRes.clone().text());
    const adopted = (await adoptRes.json()) as {
      adoptionId: string; version: number; catalogCode: string; procedureCount: number; catalogSha256: string;
    };
    assert.equal((await concurrentAdoption.json()).adoptionId, adopted.adoptionId);
    assert.equal(adopted.catalogSha256, identity.catalogSha256);
    const adoptionEvents = await db.auditEvent.findMany({ where: { engagementId, action: 'AUDIT_WORKPROGRAM_ADOPTED' } });
    assert.deepEqual(adoptionEvents.map(e => e.payload), [{ ...identity, adoptionId: adopted.adoptionId, version: 1, catalogueReviewConfirmed: true }]);
    assert.equal(adopted.catalogCode, 'REV23-STD-AUDIT');
    assert.equal(adopted.procedureCount, 165);
    assert.equal(adopted.version, 1);

    const replayAdopt = await req(`${base}/adopt`, managerHeaders, {});
    assert.equal(replayAdopt.status, 200);
    assert.equal(((await replayAdopt.json()) as { adoptionId: string }).adoptionId, adopted.adoptionId);

    const initialRead = await req(base, preparerHeaders);
    assert.equal(initialRead.status, 200);
    const initialBody = (await initialRead.json()) as {
      canAddProcedure: boolean;
      areas: { code: string; procedureCount: number }[];
      procedures: { id: string; procedureCode: string; areaCode: string; duePhase: string; status: string }[];
      phaseReadiness: {
        totalCount: number;
        releaseReady: boolean;
        phases: Record<string, { totalCount: number; applicableCount: number; reviewedCount: number; openCount: number }>;
      };
    };
    assert.equal(initialBody.canAddProcedure, true);
    assert.equal(initialBody.areas.length, 20);
    assert.equal(initialBody.procedures.length, 165);
    assert.equal(initialBody.procedures[0]?.procedureCode, 'WF-01-01');
    assert.equal(initialBody.procedures[164]?.procedureCode, 'WF-20-10');
    assert.equal(initialBody.phaseReadiness.phases.PLANNING_APPROVAL.totalCount, 9);
    assert.equal(initialBody.phaseReadiness.phases.FIELDWORK_SUBMISSION.totalCount, 113);
    assert.equal(initialBody.phaseReadiness.phases.PRE_SIGNING_REVIEW.totalCount, 42);
    assert.equal(initialBody.phaseReadiness.phases.POST_SIGNING_BEFORE_RELEASE.totalCount, 1);

    // 3. Tailoring authority: Preparer cannot mark WF-01-09 NOT_APPLICABLE; Manager can
    assert.equal(
      (await req(`${base}/procedures/WF-01-09/applicability`, preparerHeaders, {
        applicability: 'NOT_APPLICABLE',
        rationale: 'Trying to skip audit strategy without manager authorization.',
      })).status,
      403,
    );
    const tailoringPath = base + '/procedures/WF-01-09';
    assert.equal((await (await req(tailoringPath, preparerHeaders)).json()).canTailor, false);
    const strategy = await (await req(tailoringPath, managerHeaders)).json();
    assert.equal(strategy.canTailor, true);
    const expectedStrategy = { procedureId: strategy.procedureId, revision: 0 };
    const exclude = { expected: expectedStrategy, applicability: 'NOT_APPLICABLE', rationale: 'Covered by group planning' };
    assert.equal((await req(tailoringPath + '/applicability', managerHeaders, { ...exclude, rationale: 'short' })).status, 400);
    assert.equal((await req(tailoringPath + '/applicability', managerHeaders, { ...exclude, applicability: 'APPLICABLE' })).status, 409);
    const naRes = await req(`${base}/procedures/WF-01-09/applicability`, managerHeaders, {
      applicability: 'NOT_APPLICABLE',
      expected: expectedStrategy,
      rationale: 'Consolidated group engagement covers overall strategy memorandum under group planning.',
    });
    assert.equal(naRes.status, 200);
    assert.equal((await req(tailoringPath + '/applicability', managerHeaders, exclude)).status, 409);
    const excluded = await (await req(tailoringPath, managerHeaders)).json();
    assert.deepEqual([excluded.canTailor, excluded.status, excluded.revision], [true, 'NOT_APPLICABLE', 1]);
    assert.equal((await req(`${base}/procedures/WF-01-09/submit`, preparerHeaders, {
      workPerformed: 'Attempting work on N/A step',
      evidenceReferences: ['DOC-NA'],
      conclusion: 'Should be rejected',
    })).status, 409);

    // 4. Submission, Return, Re-submission & Independent Review
    const path = base + '/procedures/WF-01-01';
    assert.equal((await req(path, outsiderHeaders)).status, 403);
    const initialPaper = await req(path, preparerHeaders);
    assert.equal(initialPaper.headers.get('cache-control'), 'no-store');
    const paper = await initialPaper.json();
    assert.deepEqual([paper.status, paper.revision, paper.canSubmit, paper.canReview], ['OPEN', 0, true, false]);
    const expected = { procedureId: paper.procedureId, revision: 0 };
    const attempt = (procedureId: string, revision: number) => req(path + '/submit', preparerHeaders, {
      expected: { procedureId, revision }, workPerformed: 'Stale registration draft',
      evidenceReferences: ['CR-2026-001'], conclusion: 'Must not overwrite',
    });
    assert.equal((await attempt(randomUUID(), 0)).status, 409);
    const drafts = base + '/drafts';
    const row = { procedureCode: paper.procedureCode, expected,
      content: { kind: 'work', workPerformed: 'Private partial work', referenceText: 'WP-1', conclusion: '' } };
    const second = await (await req(base + '/procedures/WF-01-02', preparerHeaders)).json();
    const row2 = { ...row, procedureCode: second.procedureCode, expected: { procedureId: second.procedureId, revision: 0 } };
    assert.equal((await req(drafts, outsiderHeaders, { drafts: [row] })).status, 403);
    assert.equal((await req(drafts, { cookie: preparerHeaders.cookie }, { drafts: [row] })).status, 403);
    assert.equal((await req(drafts, preparerHeaders, { drafts: [row, row] })).status, 400);
    assert.equal((await req(drafts, preparerHeaders, { drafts: [row, { ...row2, expected }] })).status, 400);
    assert.equal((await req(drafts, preparerHeaders, { drafts: [row, { ...row2,
      expected: { ...row2.expected, revision: 7 } }] })).status, 409);
    assert.equal((await (await req(path, preparerHeaders)).json()).draft, null);
    const batch = await req(drafts, preparerHeaders, { drafts: [row, row2] });
    assert.equal(batch.status, 200, await batch.clone().text());
    assert.equal((await batch.json()).saved.length, 2);
    const restored = await (await req(path, preparerHeaders)).json();
    assert.equal(restored.draft.workPerformed, row.content.workPerformed);
    assert.equal(restored.draft.version, 1);
    assert.equal(restored.status, 'OPEN');
    assert.equal((await (await req(path, managerHeaders)).json()).draft, null);
    const edits = await Promise.all(['One', 'Two'].map(conclusion => req(drafts, preparerHeaders, { drafts: [{
      ...row, expected: { ...expected, draftVersion: 1 }, content: { ...row.content, conclusion },
    }] })));
    assert.deepEqual(edits.map(response => response.status).sort(), [200, 409]);
    assert.equal(await db.auditWorkprogramProcedureEvent.count({ where: { procedureId: paper.procedureId } }), 0);
    const logs = await db.auditEvent.findMany({ where: { engagementId, action: 'AUDIT_PROCEDURE_DRAFT_SAVED' } });
    assert.equal(logs.length, 2);
    assert.ok(!JSON.stringify(logs).includes(row.content.workPerformed));
    assert.equal((await attempt(paper.procedureId, 0)).status, 409);
    const submit1 = await req(path + '/submit', preparerHeaders, {
      expected: { ...expected, draftVersion: 2 },
      workPerformed: 'Obtained Commercial Registration extract and Articles of Association.',
      evidenceReferences: ['CR-2026-001', 'AOA-2026'],
      conclusion: 'Registration details verified against client file.',
    });
    assert.equal(submit1.status, 200);
    assert.equal(((await submit1.json()) as { status: string }).status, 'SUBMITTED');

    assert.equal((await attempt(paper.procedureId, 0)).status, 409);
    assert.equal((await req(drafts, preparerHeaders, { drafts: [{ ...row, expected: { ...expected, draftVersion: 2 } }] })).status, 409);
    assert.equal((await (await req(path, preparerHeaders)).json()).draft, null);
    const reviewDraft = { procedureCode: paper.procedureCode, expected: { ...expected, revision: 1 },
      content: { kind: 'review', notes: 'Private review' } };
    assert.equal((await req(drafts, preparerHeaders, { drafts: [reviewDraft] })).status, 403);
    assert.equal((await req(drafts, managerHeaders, { drafts: [reviewDraft] })).status, 200);
    assert.equal((await (await req(path, preparerHeaders)).json()).draft, null);
    const submittedPaper = await (await req(path, managerHeaders)).json();
    assert.equal(submittedPaper.canReview, true);
    assert.equal(submittedPaper.canTailor, false);
    assert.equal((await req(path + '/applicability', managerHeaders, { ...exclude,
      expected: { procedureId: paper.procedureId, revision: submittedPaper.revision, draftVersion: submittedPaper.draft.version },
    })).status, 409);
    assert.equal(submittedPaper.draft.notes, 'Private review');
    assert.deepEqual(submittedPaper.evidenceReferences, ['CR-2026-001', 'AOA-2026']);
    assert.equal((await (await req(path, preparerHeaders)).json()).canReview, false);
    // Preparer cannot review own submission
    assert.equal(
      (await req(`${base}/procedures/WF-01-01/review`, preparerHeaders, {
        decision: 'ACCEPT',
        rationale: 'Self review attempt.',
      })).status,
      403,
    );

    // Manager returns WF-01-01 -> PREPARER re-submits -> Manager accepts
    const returned = await req(`${base}/procedures/WF-01-01/review`, managerHeaders, {
      expected: { ...expected, revision: 1, draftVersion: 1 }, decision: 'RETURN',
      rationale: 'Attach Chamber of Commerce certificate renewal page.',
    });
    assert.equal(returned.status, 200);
    assert.equal(((await returned.json()) as { status: string }).status, 'RETURNED');

    assert.equal((await (await req(path, managerHeaders)).json()).canSubmit, false);
    assert.equal((await req(path + '/submit', managerHeaders, {
      expected: { ...expected, revision: 2 }, workPerformed: 'Attempt to take over returned work',
      evidenceReferences: ['WP-1'], conclusion: 'Not the preparer',
    })).status, 409);
    const returnedPaper = await (await req(path, preparerHeaders)).json();
    assert.equal(returnedPaper.canSubmit, true);
    assert.match(returnedPaper.rationale, /Chamber of Commerce/);
    const submit2 = await req(path + '/submit', preparerHeaders, {
      expected: { ...expected, revision: 2 },
      workPerformed: 'Attached CR extract, Articles of Association, and Chamber of Commerce renewal certificate.',
      evidenceReferences: ['CR-2026-001', 'AOA-2026', 'COC-2026'],
      conclusion: 'All statutory registration documents obtained and verified.',
    });
    assert.equal(submit2.status, 200);
    assert.equal(((await submit2.json()) as { revision: number }).revision, 3);

    assert.equal((await req(path + '/review', managerHeaders, {
      expected: { ...expected, revision: 1 }, decision: 'ACCEPT', rationale: 'Obsolete review',
    })).status, 409);
    const accepted = await req(path + '/review', managerHeaders, {
      expected: { ...expected, revision: 3 },
      decision: 'ACCEPT',
      rationale: 'All registration documents and validity dates independently verified.',
    });
    assert.equal(accepted.status, 200);
    const acceptedBody = (await accepted.json()) as { status: string; revision: number };
    assert.equal(acceptedBody.status, 'REVIEWED');
    assert.equal(acceptedBody.revision, 4);
    assert.equal((await attempt(paper.procedureId, 4)).status, 409);
    assert.equal((await (await req(path, preparerHeaders)).json()).canSubmit, false);

    // Reviewer self-review is blocked even with REVIEWER role
    await req(`${base}/procedures/WF-02-01/submit`, managerHeaders, {
      workPerformed: 'Obtained year-end bank reconciliation for QNB operating account.',
      evidenceReferences: ['BANK-REC-QNB-2026'],
      conclusion: 'Bank reconciliation obtained.',
    });
    const selfReviewRes = await req(`${base}/procedures/WF-02-01/review`, managerHeaders, {
      decision: 'ACCEPT',
      rationale: 'Same reviewer attempting to accept own submission.',
    });
    assert.equal(selfReviewRes.status, 409);
    assert.equal((await selfReviewRes.json()).code, 'WORKPROGRAM_SELF_REVIEW_FORBIDDEN');

    // 5. Ad-hoc step insertion preserves all 165 source procedures
    const add = base + '/procedures/ad-hoc';
    const addition = { adoptionId: adopted.adoptionId, procedureCount: 165, assertion: 'Compliance',
      reason: 'The client operates under a regulated licence.' };
    const newStep = {
      addition,
      areaCode: 'WF-01',
      procedureCode: 'ADHOC-QFC-01',
      title: 'Inspect QFCRA regulatory standing letter for regulated entity.',
      duePhase: 'PLANNING_APPROVAL',
    };
    assert.equal((await req(add, outsiderHeaders, newStep)).status, 403);
    assert.equal((await req(add, preparerHeaders, { ...newStep, addition: { ...addition, assertion: ' ' } })).status, 400);
    assert.equal((await req(add, preparerHeaders, { ...newStep, addition: { ...addition, reason: 'short' } })).status, 400);
    assert.equal((await req(add, preparerHeaders, { ...newStep, addition: { ...addition, adoptionId: randomUUID() } })).status, 409);
    const attempts = await Promise.all([preparerHeaders, managerHeaders].map(h => req(add, h, newStep)));
    assert.deepEqual(attempts.map(res => res.status).sort(), [200, 409]);
    assert.equal((await req(add, preparerHeaders, { ...newStep, procedureCode: 'ADHOC-QFC-02' })).status, 409);
    const detail = await (await req(base + '/procedures/' + newStep.procedureCode, managerHeaders)).json();
    assert.deepEqual([detail.assertion, detail.additionReason, detail.title], [addition.assertion, addition.reason, newStep.title]);
    assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'AUDIT_WORKPROGRAM_ADHOC_ADDED' } }), 1);

    const afterRead = await req(base, managerHeaders);
    assert.equal(afterRead.status, 200);
    const afterBody = (await afterRead.json()) as typeof initialBody;
    assert.equal(afterBody.procedures.length, 166);
    assert.equal(afterBody.phaseReadiness.phases.PLANNING_APPROVAL.totalCount, 10);
    assert.equal(afterBody.phaseReadiness.phases.PLANNING_APPROVAL.applicableCount, 9);
    assert.equal(afterBody.phaseReadiness.phases.PLANNING_APPROVAL.reviewedCount, 1);

    const early = base + '/procedures/WF-02-03';
    const earlyPaper = await (await req(early, preparerHeaders)).json();
    assert.equal(earlyPaper.canSubmit, false);
    const draft = { workPerformed: 'Inspected the register', evidenceReferences: ['WP-2'], conclusion: 'Confirmed' };
    assert.equal((await req(early + '/submit', preparerHeaders, {
      ...draft, expected: { procedureId: earlyPaper.procedureId, revision: 0 },
    })).status, 409);
    const adHoc = base + '/procedures/ADHOC-QFC-01';
    const current = await (await req(adHoc, preparerHeaders)).json();
    const concurrent = await Promise.all(['First', 'Second'].map(label => req(adHoc + '/submit', preparerHeaders, {
      ...draft, conclusion: label + ' finding', expected: { procedureId: current.procedureId, revision: current.revision },
    })));
    assert.deepEqual(concurrent.map(response => response.status).sort(), [200, 409]);
    assert.equal(await db.auditWorkprogramProcedureEvent.count({ where: { procedureId: current.procedureId } }), 1);

    // 6. Append-only PostgreSQL immutability triggers on all 3 tables
    const wf01Proc = afterBody.procedures.find((p) => p.procedureCode === 'WF-01-01');
    assert.ok(wf01Proc);
    const latestEvent = await db.auditWorkprogramProcedureEvent.findFirstOrThrow({
      where: { procedureId: wf01Proc.id },
      orderBy: { revision: 'desc' },
    });
    await assert.rejects(
      db.$executeRaw`UPDATE "AuditWorkprogramAdoption" SET "catalogCode" = 'TAMPERED' WHERE id = ${adopted.adoptionId}::uuid`,
      /append-only/,
    );
    await assert.rejects(
      db.$executeRaw`DELETE FROM "AuditWorkprogramProcedure" WHERE id = ${wf01Proc.id}::uuid`,
      /append-only/,
    );
    await assert.rejects(
      db.$executeRaw`UPDATE "AuditWorkprogramProcedureEvent" SET status = 'REVIEWED' WHERE id = ${latestEvent.id}::uuid`,
      /append-only/,
    );
  } finally {
    await disconnect?.();
    await app?.close();
    await container.stop();
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const sha256 = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');

test('[AC-18] client reporting period lifecycle: activate, close, reopen, rollforward and DB guards', { timeout: 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6')
    .withDatabase('auditsphere_period_lifecycle')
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
      DEV_AUTH_TOKEN: 'period-lifecycle-token',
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
      PERIOD_UI_CONTROLLERS,
    } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID();
    const otherFirmId = randomUUID();
    const clientId = randomUUID();
    const otherClientId = randomUUID();
    const engagementId = randomUUID();
    const approverId = randomUUID();
    const reviewerId = randomUUID();
    const outsiderId = randomUUID();

    await db.firm.createMany({ data: [{ id: firmId, name: 'Period Firm' }, { id: otherFirmId, name: 'Other Firm' }] });
    await db.client.createMany({ data: [{ id: clientId, firmId, name: 'Period Client WLL' }, { id: otherClientId, firmId: otherFirmId, name: 'Other Client' }] });
    await db.engagement.create({
      data: { id: engagementId, firmId, clientId, name: 'FY2025 Accounting', serviceRoute: 'Accounting', state: 'PORTAL_ACTIVE_PLANNING' },
    });
    await db.user.createMany({
      data: [
        { id: approverId, email: 'approver@period.test', displayName: 'Partner Approver', role: 'APPROVER' },
        { id: reviewerId, email: 'reviewer@period.test', displayName: 'Senior Reviewer', role: 'REVIEWER' },
        { id: outsiderId, email: 'outsider@other.test', displayName: 'Other User', role: 'APPROVER' },
      ],
    });
    await db.membership.createMany({
      data: [
        { userId: approverId, firmId, clientId, engagementId, role: 'APPROVER' },
        { userId: reviewerId, firmId, clientId, engagementId, role: 'REVIEWER' },
      ],
    });

    const pastGrant = new Date(Date.now() - 60_000);
    await db.roleGrant.createMany({
      data: [
        { userId: approverId, capability: 'PRACTICE_READ', firmId, grantedBy: approverId, grantedAt: pastGrant, reason: 'firm session' },
        { userId: approverId, capability: 'FIELDWORK_WRITE', firmId, clientId, grantedBy: approverId, grantedAt: pastGrant, reason: 'write' },
        { userId: approverId, capability: 'NATIVE_PERIOD_MANAGE', firmId, clientId, grantedBy: approverId, grantedAt: pastGrant, reason: 'period manage' },
        { userId: reviewerId, capability: 'PRACTICE_READ', firmId, grantedBy: approverId, grantedAt: pastGrant, reason: 'firm session' },
        { userId: reviewerId, capability: 'FIELDWORK_WRITE', firmId, clientId, grantedBy: approverId, grantedAt: pastGrant, reason: 'write' },
        { userId: reviewerId, capability: 'NATIVE_PERIOD_MANAGE', firmId, clientId, grantedBy: approverId, grantedAt: pastGrant, reason: 'period manage' },
        { userId: outsiderId, capability: 'PRACTICE_READ', firmId: otherFirmId, grantedBy: outsiderId, grantedAt: pastGrant, reason: 'other firm' },
        { userId: outsiderId, capability: 'NATIVE_PERIOD_MANAGE', firmId: otherFirmId, grantedBy: outsiderId, grantedAt: pastGrant, reason: 'other firm' },
      ],
    });

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class PeriodLifecycleModule {}
      Module({
        controllers: [StaffSessionController, StaffSignInController, ...PERIOD_UI_CONTROLLERS],
        providers: [StaffSessionGuard],
      })(PeriodLifecycleModule);
      return PeriodLifecycleModule;
    })(), createFastifyAdapter(), { logger: false });
    await configureHttpSecurity(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://127.0.0.1:4200' });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;

    const headersFor = async (userId: string) => {
      const { sessionToken } = await createStaffSession(userId);
      const xsrf = staffXsrfToken(sessionToken);
      return {
        cookie: `${STAFF_SESSION_COOKIE}=${sessionToken}; ${STAFF_XSRF_COOKIE}=${xsrf}`,
        'x-xsrf-token': xsrf,
        'content-type': 'application/json',
      };
    };
    const approverHeaders = await headersFor(approverId);
    const reviewerHeaders = await headersFor(reviewerId);
    const outsiderHeaders = await headersFor(outsiderId);

    const post = (path: string, headers: Record<string, string>, body: unknown) =>
      fetch(`${origin}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });

    // Create FY2025 DRAFT period
    const createdPeriodRes = await post(`/api/ui/accounting/clients/${clientId}/periods`, reviewerHeaders, {
      code: 'FY2025',
      basis: 'IFRS',
      start: '2025-01-01',
      end: '2025-12-31',
      currency: 'QAR',
      priorPeriodId: null,
      reviewed: true,
    });
    assert.equal(createdPeriodRes.status, 200, await createdPeriodRes.clone().text());
    const periodId = ((await createdPeriodRes.json()) as { id: string }).id;

    // Activate fails before an accepted PeriodSourceDecision exists
    const activatePath = `/api/ui/accounting/clients/${clientId}/periods/${periodId}/activate`;
    const closePath = `/api/ui/accounting/clients/${clientId}/periods/${periodId}/close`;
    const reopenPath = `/api/ui/accounting/clients/${clientId}/periods/${periodId}/reopen`;
    const rollforwardPath = `/api/ui/accounting/clients/${clientId}/rollforward`;

    const preActivate = await post(activatePath, reviewerHeaders, {
      expectedRevision: '1',
      reason: 'Activate reporting period after TB acceptance',
      requestKey: randomUUID(),
    });
    assert.equal(preActivate.status, 409);
    assert.equal((await preActivate.json()).code, 'gate.blocked');

    // Seed sealed PeriodDataset + PeriodSourceDecision for FY2025
    const seedAcceptedSourceFor = async (targetPeriodId: string, codeSuffix: string) => {
      const operationId = randomUUID();
      const datasetId = randomUUID();
      const canonicalCsv = `accountCode,accountName,amount\n100-${codeSuffix},Cash,1000.00\n300-${codeSuffix},Equity,-1000.00\n`;
      const rawHash = sha256(canonicalCsv);
      const normHash = sha256(`normalized-${targetPeriodId}-${codeSuffix}`);
      await db.backgroundOperation.create({
        data: {
          id: operationId,
          firmId,
          clientId,
          engagementId,
          type: 'ValidateTrialBalance.v1',
          state: 'QUEUED',
        },
      });
      await db.$transaction(async (tx) => {
        await tx.periodDataset.create({
          data: {
            id: datasetId,
            firmId,
            clientId,
            engagementId,
            periodId: targetPeriodId,
            operationId,
            revision: BigInt(1),
            sourceFileSha256: rawHash,
            rawFileSha256Hex: rawHash,
            normalizedDatasetDigest: normHash,
            digestVersion: 'tb-csv-normalized.v3',
            sourceLayout: 'SIGNED_NET',
            importProfileVersion: 'tb-signed-net.v1',
            reviewRevision: '1'.repeat(64),
            periodRevision: '2'.repeat(64),
            importState: 'LOADING',
            canonicalCsv,
            formulaEvidence: [],
            currency: 'QAR',
            rowCount: 2,
            importedAt: new Date(),
            importedByUserId: reviewerId,
          },
        });
        await tx.periodDatasetRow.createMany({
          data: [
            { id: randomUUID(), datasetId, sourceLine: 2, entity: 'MAIN', accountCode: `100-${codeSuffix}`, accountName: 'Cash', amount: '1000.000000', currency: 'QAR' },
            { id: randomUUID(), datasetId, sourceLine: 3, entity: 'MAIN', accountCode: `300-${codeSuffix}`, accountName: 'Equity', amount: '-1000.000000', currency: 'QAR' },
          ],
        });
        await tx.periodDataset.update({ where: { id: datasetId }, data: { importState: 'SEALED' } });
      });
      await db.backgroundOperation.update({
        where: { id: operationId },
        data: {
          state: 'COMPLETED',
          completedAt: new Date(),
          result: { datasetId, revision: '1', digest: normHash, validationStatus: 'Accepted', balanced: true },
        },
      });
      const latestGen = await db.periodSourceDecision.findFirst({ where: { firmId, clientId }, orderBy: { generation: 'desc' }, select: { generation: true } });
      const decision = await db.periodSourceDecision.create({
        data: {
          id: randomUUID(),
          firmId,
          clientId,
          engagementId,
          datasetId,
          periodId: targetPeriodId,
          currency: 'QAR',
          entity: 'MAIN',
          sourceIdentityHash: normHash,
          reviewRevision: '1'.repeat(64),
          evidenceReference: `WP-TB-${codeSuffix}`,
          acceptedByUserId: approverId,
          generation: (latestGen?.generation ?? 0n) + 1n,
          createdAt: new Date(),
        },
      });
      return { datasetId, normHash, decisionId: decision.id };
    };

    const fy25Source = await seedAcceptedSourceFor(periodId, '2025');

    // Close and rollforward fail while FY2025 is still DRAFT
    const draftClose = await post(closePath, approverHeaders, {
      expectedRevision: '1',
      reason: 'Attempt premature close while still draft',
      requestKey: randomUUID(),
    });
    assert.equal(draftClose.status, 409);

    const rollBody = {
      priorPeriodId: periodId,
      revision: '1',
      code: 'FY2026',
      start: '2026-01-01',
      end: '2026-12-31',
      basis: 'IFRS',
      currency: 'QAR',
      sourceHash: fy25Source.normHash,
      priorClosing: '1000.000000',
      currentOpening: '1000.000000',
      evidence: 'Closing balance tie-out WP-2025-CLOSE',
      sourcePackageId: null,
      reviewed: true,
    };
    const draftRoll = await post(rollforwardPath, approverHeaders, rollBody);
    assert.equal(draftRoll.status, 409);

    // Activate DRAFT -> ACTIVE (reviewer allowed) + idempotent replay
    const activateReqKey = randomUUID();
    const actRes = await post(activatePath, reviewerHeaders, {
      expectedRevision: '1',
      reason: 'Activate FY2025 after accepted trial balance source',
      requestKey: activateReqKey,
    });
    assert.equal(actRes.status, 200, await actRes.clone().text());
    const actJson = await actRes.json();
    assert.equal(actJson.fromStatus, 'DRAFT');
    assert.equal(actJson.toStatus, 'ACTIVE');
    assert.equal(actJson.toRevision, '2');

    const actReplay = await post(activatePath, reviewerHeaders, {
      expectedRevision: '1',
      reason: 'Activate FY2025 after accepted trial balance source',
      requestKey: activateReqKey,
    });
    assert.equal(actReplay.status, 200);
    assert.deepEqual(await actReplay.json(), actJson);

    // Stale expectedRevision rejected
    const staleClose = await post(closePath, approverHeaders, {
      expectedRevision: '1',
      reason: 'Stale revision close attempt',
      requestKey: randomUUID(),
    });
    assert.equal(staleClose.status, 409);
    assert.equal((await staleClose.json()).code, 'generation.stale');

    // Reviewer cannot close (APPROVER required); outsider cannot touch (403)
    const reviewerClose = await post(closePath, reviewerHeaders, {
      expectedRevision: '2',
      reason: 'Reviewer attempting authoritative close',
      requestKey: randomUUID(),
    });
    assert.equal(reviewerClose.status, 403);
    const outsiderClose = await post(closePath, outsiderHeaders, {
      expectedRevision: '2',
      reason: 'Outsider attempting authoritative close',
      requestKey: randomUUID(),
    });
    assert.equal(outsiderClose.status, 403);

    // Active engagement hold blocks close until released
    const holdId = randomUUID();
    await db.engagementHold.create({
      data: { id: holdId, firmId, clientId, engagementId, kind: 'LEGAL', reason: 'Pending confirmation', createdAt: new Date() },
    });
    const heldClose = await post(closePath, approverHeaders, {
      expectedRevision: '2',
      reason: 'Close attempt with active hold',
      requestKey: randomUUID(),
    });
    assert.equal(heldClose.status, 409);
    assert.equal((await heldClose.json()).code, 'gate.blocked');
    await db.engagementHold.update({ where: { id: holdId }, data: { releasedAt: new Date() } });

    // Close ACTIVE -> CLOSED + idempotent replay
    const closeReqKey = randomUUID();
    const closeRes = await post(closePath, approverHeaders, {
      expectedRevision: '2',
      reason: 'Authoritative FY2025 reporting period close by Partner',
      requestKey: closeReqKey,
    });
    assert.equal(closeRes.status, 200, await closeRes.clone().text());
    const closeJson = await closeRes.json();
    assert.equal(closeJson.fromStatus, 'ACTIVE');
    assert.equal(closeJson.toStatus, 'CLOSED');
    assert.equal(closeJson.toRevision, '3');

    const closeReplay = await post(closePath, approverHeaders, {
      expectedRevision: '2',
      reason: 'Authoritative FY2025 reporting period close by Partner',
      requestKey: closeReqKey,
    });
    assert.equal(closeReplay.status, 200);
    assert.deepEqual(await closeReplay.json(), closeJson);

    // A differing opening keeps its exact residual and becomes an UNEXPLAINED bridge for review
    // rather than being rejected or silently replaced with the prior closing amount.
    const differenceRoll = await post(rollforwardPath, approverHeaders, {
      ...rollBody,
      revision: '3',
      code: 'FY2026-DIFF',
      currentOpening: '1000.000001',
    });
    assert.equal(differenceRoll.status, 200, await differenceRoll.clone().text());
    const differenceJson = await differenceRoll.json();
    assert.equal(differenceJson.openingStatus, 'UNEXPLAINED');
    assert.equal(differenceJson.residual, '0.000001');
    const differenceReceipt = await db.clientPeriodRollforwardReceipt.findUniqueOrThrow({ where: { id: differenceJson.receiptId } });
    assert.equal(differenceReceipt.residual.toFixed(6), '0.000001');
    assert.equal(differenceReceipt.status, 'UNEXPLAINED');

    const overlapRoll = await post(rollforwardPath, approverHeaders, {
      ...rollBody,
      revision: '3',
      start: '2025-12-31',
    });
    assert.equal(overlapRoll.status, 400);
    assert.equal((await overlapRoll.json()).code, 'mapping.invalid');

    // Valid rollforward from CLOSED FY2025 -> DRAFT FY2026
    const rollRes = await post(rollforwardPath, approverHeaders, { ...rollBody, revision: '3' });
    assert.equal(rollRes.status, 200, await rollRes.clone().text());
    const rolled = (await rollRes.json()) as { id: string; priorPeriodId: string; receiptId: string; status: string; revision: string };
    assert.equal(rolled.priorPeriodId, periodId);
    assert.equal(rolled.status, 'DRAFT');
    assert.equal(rolled.revision, '1');

    // Reopen CLOSED -> ACTIVE while successor is still DRAFT
    const reopenRes = await post(reopenPath, approverId ? approverHeaders : reviewerHeaders, {
      expectedRevision: '3',
      reason: 'Reopen FY2025 for post-close adjustment before FY2026 activation',
      requestKey: randomUUID(),
    });
    assert.equal(reopenRes.status, 200, await reopenRes.clone().text());
    const reopenJson = await reopenRes.json();
    assert.equal(reopenJson.fromStatus, 'CLOSED');
    assert.equal(reopenJson.toStatus, 'ACTIVE');
    assert.equal(reopenJson.toRevision, '4');

    const fy26Source = await seedAcceptedSourceFor(rolled.id, '2026');
    // Read-only legacy history: a balanced generic proof and a different reviewer
    // still identify only the trial balance, not an independent control population.
    const historicalId = randomUUID();
    const historicalAmounts = {
      sourceTotal: '1000.000000', glTotal: '1000.000000', residual: '0.000000',
      sourceHash: fy26Source.normHash, inputGeneration: 1n, createdByUserId: reviewerId, createdAt: new Date(),
    };
    await db.retainedReconciliation.create({ data: {
      ...historicalAmounts, id: historicalId, firmId, clientId, engagementId, periodId: rolled.id,
      area: 'BANK', trialBalanceDatasetId: fy26Source.datasetId, accountSelection: '100-2026',
      asOfDate: new Date('2026-12-31'), agingBasis: 'POSTING', agingBucketRuleVersion: '1',
      status: 'APPROVED', revision: 1n, reviewedByUserId: approverId, reviewedAt: new Date(),
    } });
    await db.retainedReconciliationProof.create({ data: {
      ...historicalAmounts, id: randomUUID(), reconciliationId: historicalId, formulaVersion: 'retained.v1',
      itemsSignedTotal: '0.000000', isReconciled: true, itemCount: 0, itemManifestDigest: sha256('[]'),
    } });

    // The retained successor record does not block closing the predecessor again.
    // Close again (revision 4 -> 5), then activate FY2026 -> reopening FY2025 is now blocked
    const recloseRes = await post(closePath, approverHeaders, {
      expectedRevision: '4',
      reason: 'Re-close FY2025 after adjustment',
      requestKey: randomUUID(),
    });
    assert.equal(recloseRes.status, 200);
    assert.equal((await recloseRes.json()).toRevision, '5');

    // [AC-18] Two concurrent external-source activations for the same client book/period.
    // One transaction wins the DRAFT -> ACTIVE move; the other loses on the new revision and
    // creates no second event/receipt, leaving one authoritative source mode for the period.
    const activationBody = (requestKey: string) => ({
      expectedRevision: '1',
      reason: 'Activate FY2026 successor period after accepted trial balance source',
      requestKey,
    });
    const activationKeys = [randomUUID(), randomUUID()];
    const activationResponses = await Promise.all(activationKeys.map(requestKey =>
      post(`/api/ui/accounting/clients/${clientId}/periods/${rolled.id}/activate`, reviewerHeaders, activationBody(requestKey))));
    const activationResults = await Promise.all(activationResponses.map(async response =>
      ({ status: response.status, body: await response.json() as Record<string, unknown> })));
    const activationWinners = activationResults.filter(result => result.status === 200);
    const activationLosers = activationResults.filter(result => result.status !== 200);
    assert.equal(activationWinners.length, 1, JSON.stringify(activationResults));
    assert.equal(activationLosers.length, 1);
    assert.equal(activationLosers[0]!.status, 409);
    assert.equal(activationLosers[0]!.body.code, 'generation.stale');
    const activationWinner = activationWinners[0]!.body as { eventId: string; periodId: string; action: string;
      fromStatus: string; toStatus: string; toRevision: string };
    assert.deepEqual([activationWinner.periodId, activationWinner.action, activationWinner.fromStatus,
      activationWinner.toStatus, activationWinner.toRevision], [rolled.id, 'ACTIVATE', 'DRAFT', 'ACTIVE', '2']);
    const winnerKey = activationKeys[activationResults.findIndex(result => result.status === 200)]!;
    const activationReplay = await post(`/api/ui/accounting/clients/${clientId}/periods/${rolled.id}/activate`,
      reviewerHeaders, activationBody(winnerKey));
    assert.equal(activationReplay.status, 200);
    assert.deepEqual(await activationReplay.json(), activationWinner);
    const activationEvents = await db.clientReportingPeriodEvent.findMany({
      where: { periodId: rolled.id, action: 'ACTIVATE' }, select: { id: true } });
    assert.deepEqual(activationEvents.map(event => event.id), [activationWinner.eventId]);
    const activatedSecurityEvents = (await db.securityEvent.findMany({
      where: { action: 'accounting.period.activated' }, select: { detail: true } }))
      .filter(event => (event.detail as { periodId?: string }).periodId === rolled.id);
    assert.equal(activatedSecurityEvents.length, 1);
    const activatedPeriod = await db.clientReportingPeriod.findUniqueOrThrow({ where: { id: rolled.id } });
    assert.deepEqual([activatedPeriod.status, activatedPeriod.revision], ['ACTIVE', 2n]);

    const blockedReopen = await post(reopenPath, approverHeaders, {
      expectedRevision: '5',
      reason: 'Attempt reopen after successor activation',
      requestKey: randomUUID(),
    });
    assert.equal(blockedReopen.status, 409);
    assert.equal((await blockedReopen.json()).code, 'gate.blocked');

    const closeAction = { actorId: approverId, action: 'accounting.period.closed' };
    const priorCloseAuditCount = await db.securityEvent.count({ where: closeAction });
    const close26 = await post(`/api/ui/accounting/clients/${clientId}/periods/${rolled.id}/close`, approverHeaders, {
      expectedRevision: '2',
      reason: 'Close FY2026 with source-only retained reconciliation',
      requestKey: randomUUID(),
    });
    assert.equal(close26.status, 409, await close26.clone().text());
    const close26Failure = await close26.json();
    assert.equal(close26Failure.code, 'gate.blocked');
    assert.match(close26Failure.message, /distinct independent control source/);
    const after26 = await db.clientReportingPeriod.findUniqueOrThrow({ where: { id: rolled.id } });
    assert.equal(after26.status, 'ACTIVE');
    assert.equal(after26.revision, 2n);
    assert.equal(await db.clientReportingPeriodEvent.count({ where: { periodId: rolled.id, action: 'CLOSE' } }), 0);
    assert.equal(await db.securityEvent.count({ where: closeAction }), priorCloseAuditCount);
    assert.equal((await db.retainedReconciliation.findUniqueOrThrow({ where: { id: historicalId } })).status, 'APPROVED');

    // Database triggers enforce monotonic lifecycle and append-only event/receipt tables
    await assert.rejects(
      db.$executeRaw`UPDATE "ClientReportingPeriod" SET currency = 'USD', revision = revision + 1 WHERE id = ${periodId}::uuid`,
      /identity and basis columns are immutable/,
    );
    await assert.rejects(
      db.$executeRaw`UPDATE "ClientReportingPeriod" SET status = 'DRAFT', revision = revision + 1 WHERE id = ${periodId}::uuid`,
      /Invalid ClientReportingPeriod lifecycle transition/,
    );
    await assert.rejects(
      db.$executeRaw`DELETE FROM "ClientReportingPeriod" WHERE id = ${periodId}::uuid`,
      /cannot be deleted/,
    );
    await assert.rejects(
      db.$executeRaw`UPDATE "ClientReportingPeriodEvent" SET reason = 'Tampered' WHERE "periodId" = ${periodId}::uuid`,
      /append-only/,
    );
    await assert.rejects(
      db.$executeRaw`DELETE FROM "ClientPeriodRollforwardReceipt" WHERE id = ${rolled.receiptId}::uuid`,
      /append-only/,
    );
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

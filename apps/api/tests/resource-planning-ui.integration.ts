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

test('[AC-11] resource planning serves the capacity grid, reviewed planning commands and independent certification review', { timeout: process.platform === 'win32' ? 420_000 : 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_rp').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-rp-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server');
    const {
      db, fixtureUser, ResourcePlanningUiController, StaffSessionController, StaffSignInController, StaffSessionGuard,
      certificationReview, reviewCertification, previewPlanningCommand, resourceGrid, addStaffCertification, createStaffSession, staffXsrfToken,
    } = server;
    disconnect = () => db.$disconnect();

    // The planner is a firm-wide APPROVER (the source Partner); the firm-wide ADMIN reads the grid and decides
    // certification reviews but never plans; a client-scoped grant plans nothing (D-P30).
    const firmId = randomUUID(), clientId = randomUUID(), engagementId = randomUUID(), closedEngagement = randomUUID();
    const preparer = randomUUID(), admin = randomUUID(), admin2 = randomUUID(), scoped = randomUUID(), unstaffed = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Planning firm' } });
    await db.client.create({ data: { id: clientId, firmId, name: 'Client one', commercialName: 'Client & Co' } as never });
    await db.user.create({ data: { id: fixtureUser, email: 'pia@example.test', displayName: 'Pia Partner', role: 'APPROVER' } });
    await db.user.create({ data: { id: preparer, email: 'sam@example.test', displayName: 'Sam Staff', role: 'PREPARER' } });
    await db.user.create({ data: { id: unstaffed, email: 'uma@example.test', displayName: 'Uma Staff', role: 'PREPARER' } });
    await db.user.create({ data: { id: admin, email: 'ada@example.test', displayName: 'Ada Admin', role: 'ADMIN' } });
    await db.user.create({ data: { id: admin2, email: 'abe@example.test', displayName: 'Abe Admin', role: 'ADMIN' } });
    await db.user.create({ data: { id: scoped, email: 'cal@example.test', displayName: 'Cal Partner', role: 'APPROVER' } });
    const grant = (userId: string, reason: string, scope: Record<string, string> = {}) =>
      db.roleGrant.create({ data: { userId, capability: 'ENGAGEMENT_READ', firmId, grantedBy: fixtureUser, reason, ...scope } as never });
    for (const [user, reason] of [[fixtureUser, 'partner'], [preparer, 'staff'], [unstaffed, 'staff'], [admin, 'ops'], [admin2, 'ops']] as const)
      await grant(user, reason);
    await grant(scoped, 'one client', { clientId });
    await db.engagement.create({ data: {
      id: engagementId, firmId, clientId, name: 'Audit', serviceRoute: 'StatutoryAudit', serviceProfileId: 'standard',
      periodStart: new Date('2026-01-01T00:00:00Z'), periodEnd: new Date('2026-12-31T00:00:00Z'), state: 'FIELDWORK_EXECUTION',
    } });
    await db.engagement.create({ data: { id: closedEngagement, firmId, clientId, name: 'Old audit', state: 'LEAD_INGESTION' } });
    await db.membership.create({ data: { userId: preparer, firmId, clientId, engagementId, role: 'PREPARER' } });
    await db.membership.create({ data: { userId: preparer, firmId, clientId, engagementId: closedEngagement, role: 'PREPARER' } });
    const actor = (userId: string) => ({ sessionId: randomUUID(), userId, firmId, generation: '1', staff: true, displayName: null, email: 'x@example.test' });
    const refused = (code: string, message?: string) => (error: unknown) => {
      assert.equal((error as { code?: string }).code, code, (error as Error).message);
      if (message) assert.equal((error as Error).message, message);
      return true;
    };

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class PlanningModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, ResourcePlanningUiController], providers: [StaffSessionGuard] })(PlanningModule);
      return PlanningModule;
    })(), createFastifyAdapter(), { logger: false });
    await configureHttpSecurity(app as NestFastifyApplication, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'api/commercial/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const xsrf = { 'x-xsrf-token': jar.get('XSRF-TOKEN')! };
    const base = `${origin}/api/ui/practice/resources`;
    const get = (path: string) => fetch(`${base}${path}`, { headers: { cookie } });
    const post = (path: string, body: unknown, withXsrf = true) => fetch(`${base}${path}`, {
      method: 'POST', body: JSON.stringify(body), headers: { cookie, 'content-type': 'application/json', ...(withXsrf ? xsrf : {}) },
    });
    const failure = async (response: Response, status: number, code: string, message?: string) => {
      assert.equal(response.status, status, await response.clone().text());
      const body = await response.json();
      assert.equal(body.code, code);
      if (message) assert.equal(body.message, message);
    };
    const ok = async (response: Response) => {
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json();
    };
    const value = async (response: Response) => (await ok(response)).value;

    // The grid: the planner and the firm-wide ADMIN read it; a client-scoped partner does not.
    const empty = await ok(await get('?start=2026-12-16&weeks=2'));
    assert.equal(empty.grid.firstWeek, '2026-12-13');
    assert.equal(empty.grid.weeks, 2);
    assert.deepEqual(empty.engagements, [{ id: engagementId, label: 'Client & Co · StatutoryAudit 2026-12-31' }]);
    const sam = empty.grid.rows.find((row: { userId: string }) => row.userId === preparer);
    assert.equal(sam.department, 'Unassigned');
    assert.equal(sam.hasProfile, false);
    assert.equal(sam.targetUtilizationPercent, '0');
    const week = Math.floor(Date.UTC(2026, 11, 13) / 86_400_000);
    assert.equal((await resourceGrid(actor(admin), week, 1)).weeks, 1);
    await assert.rejects(resourceGrid(actor(scoped), week, 1), refused('scope.denied'));
    await failure(await get('?start=2026-12-16&weeks=13'), 400, 'resource.invalid-range', 'Choose 1 to 12 complete supported working weeks.');
    await failure(await get('?weeks=four'), 400, 'request.invalid');
    assert.equal((await ok(await get('?start=yesterday'))).grid.weeks, 4);

    // Direct edits: the route's own messages, the CSRF check, and the planner's authority.
    await failure(await post('/profiles', { userId: preparer, department: 'Audit', weeklyCapacityMinutes: 2400, targetUtilizationPercent: 'high' }),
      400, 'request.invalid', 'Enter a target utilization percentage.');
    await failure(await post('/profiles', { userId: preparer, department: 'Audit', weeklyCapacityMinutes: 2400, targetUtilizationPercent: '80' }, false),
      403, 'csrf.invalid');
    assert.equal(await value(await post('/profiles', {
      userId: preparer, department: ' Audit ', skills: 'ifrs, tax', weeklyCapacityMinutes: 2400, targetUtilizationPercent: '80.5',
    })), true);
    await assert.rejects(addStaffCertification(actor(admin), { userId: preparer, name: 'CPA', issuer: null, expiresOn: null }), refused('scope.denied'));
    await assert.rejects(addStaffCertification(actor(scoped), { userId: preparer, name: 'CPA', issuer: null, expiresOn: null }), refused('scope.denied'));
    await failure(await post('/certifications', { userId: preparer, name: 'ACCA', expiresOn: '30/06/2027' }), 400, 'request.invalid', 'Enter the expiry as a date.');
    const certificationId = await value(await post('/certifications', { userId: preparer, name: 'ACCA', expiresOn: '2027-06-30' }));
    await failure(await post('/availability', { userId: preparer, startDate: '2026-12-13', kind: 'LEAVE', minutesPerDay: 480 }),
      400, 'request.invalid', 'Enter the unavailable dates.');
    assert.match(await value(await post('/availability', { userId: preparer, startDate: '2026-12-13', endDate: '2026-12-14', kind: 'leave', minutesPerDay: 480 })),
      /^[0-9a-f-]{36}$/);
    await failure(await post('/allocations', { engagementId, userId: preparer, weekStart: 'next week', plannedMinutes: 600, phase: 'FIELDWORK' }),
      400, 'request.invalid', 'Choose the allocation week.');
    await failure(await post('/allocations', { engagementId, userId: unstaffed, weekStart: '2026-12-15', plannedMinutes: 600, phase: 'FIELDWORK' }),
      400, 'gate.blocked', 'Staff the person on this engagement before allocating time.');
    assert.equal(await value(await post('/allocations', {
      engagementId, userId: preparer, weekStart: '2026-12-15', plannedMinutes: 1500, phase: 'fieldwork', riskArea: 'Revenue',
    })), true);
    const grid = await ok(await get('?start=2026-12-13&weeks=1'));
    const row = grid.grid.rows.find((r: { userId: string }) => r.userId === preparer);
    assert.deepEqual(row.skills, ['IFRS', 'TAX']);
    assert.equal(row.targetUtilizationPercent, '80.50');
    assert.deepEqual(row.weeks[0], {
      weekStart: '2026-12-13', capacityMinutes: 1440, unavailableMinutes: 960, plannedMinutes: 1500, approvedActualMinutes: 0,
      plannedUtilizationPercent: '104.2', actualUtilizationPercent: '0', overAllocated: true, approvedBillableMinutes: 0,
    });

    // Reviewed commands: a preview names the exact change; the command runs once against the unchanged basis and its
    // receipt is recoverable by the exact request hash.
    const requestId = randomUUID();
    const fields = { kind: 'ALLOCATION', userId: preparer, engagementId, weekStart: '2026-12-16', plannedMinutes: 600, phase: 'PLANNING' };
    await failure(await post('/preview', { requestId, fields: { ...fields, engagementId: closedEngagement } }), 400, 'protected-state.denied',
      'Allocate only to a current active engagement.');
    await failure(await post('/preview', { requestId, fields: { ...fields, name: 'stray' } }), 400, 'request.invalid',
      'Review the bounded planning fields before submitting.');
    await assert.rejects(previewPlanningCommand(actor(admin), { requestId, fields: { ...server.emptyFields('CERTIFICATION', preparer), name: 'x' }, requestHash: null, reviewBasis: null, reviewed: false }),
      refused('scope.denied', 'Planning action unavailable.'));
    const preview = await value(await post('/preview', { requestId, fields }));
    assert.equal(preview.fields.weekStart, '2026-12-13');
    assert.equal(preview.effect, "Sets this engagement's PLANNING allocation. Over-allocation remains visible; staffing, authorization and SharePoint permissions are unchanged.");
    assert.deepEqual(preview.before, {
      userName: 'Sam Staff', department: 'Audit', skills: 'IFRS,TAX', weeklyCapacityMinutes: 2400, targetUtilizationPercent: '80.5',
      plannedMinutes: null, engagementLabel: 'Client & Co · StatutoryAudit 2026-12-31', allocationPhase: null, allocationRiskArea: null,
      weekStart: '2026-12-13', capacityMinutes: 1440, unavailableMinutes: 960, totalPlannedMinutes: 1500,
    });
    const execute = { requestId, fields, requestHash: preview.requestHash, reviewBasis: preview.reviewBasis, reviewed: true };
    await failure(await post('/commands', { ...execute, reviewed: false }), 400, 'request.invalid');
    const receipt = await value(await post('/commands', execute));
    assert.equal(receipt.kind, 'ALLOCATION');
    assert.equal(receipt.requestId, requestId);
    assert.deepEqual(receipt.preview, preview);
    assert.deepEqual(await value(await post('/commands', execute)), receipt);
    await failure(await post('/commands', { ...execute, fields: { ...fields, plannedMinutes: 700 } }), 409, 'revision.stale',
      'This request belongs to a different reviewed intent.');
    assert.deepEqual(await ok(await get(`/receipts/${requestId}?requestHash=${preview.requestHash}`)), { found: true, receipt });
    await failure(await get(`/receipts/${requestId}?requestHash=${'0'.repeat(64)}`), 403, 'scope.denied');
    assert.deepEqual(await ok(await get(`/receipts/${randomUUID()}?requestHash=${preview.requestHash}`)), { found: false, receipt: null });
    await failure(await get('/receipts/not-a-guid?requestHash=x'), 404, 'not.found');

    // A changed basis after review refuses the command; nothing is written.
    const staleId = randomUUID();
    const stalePreview = await value(await post('/preview', { requestId: staleId, fields: { ...fields, plannedMinutes: 300 } }));
    await value(await post('/allocations', { engagementId, userId: preparer, weekStart: '2026-12-13', plannedMinutes: 60, phase: 'REPORTING' }));
    await failure(await post('/commands', {
      requestId: staleId, fields: { ...fields, plannedMinutes: 300 }, requestHash: stalePreview.requestHash, reviewBasis: stalePreview.reviewBasis, reviewed: true,
    }), 409, 'revision.stale', 'Planning inputs changed. Reload and review a new action.');
    assert.deepEqual(await ok(await get(`/receipts/${staleId}?requestHash=${stalePreview.requestHash}`)), { found: false, receipt: null });

    // Removing through a reviewed command records a receipt with no resource.
    const removeId = randomUUID(), removeFields = { ...fields, plannedMinutes: 0 };
    const removal = await value(await post('/preview', { requestId: removeId, fields: removeFields }));
    assert.equal(removal.effect, "Removes this engagement's allocation for this week, phase and risk area. Staffing, authorization and SharePoint permissions are unchanged.");
    assert.equal(removal.before.plannedMinutes, 600);
    const removed = await value(await post('/commands', { requestId: removeId, fields: removeFields, requestHash: removal.requestHash, reviewBasis: removal.reviewBasis, reviewed: true }));
    assert.equal(removed.resourceId, null);

    // Certification review: the planner reads but cannot decide; an independent firm-wide ADMIN decides once per request.
    const workspace = await ok(await get(`/certifications/${certificationId}/review`));
    assert.equal(workspace.revision, 0);
    assert.equal(workspace.latestReview, null);
    assert.equal(workspace.canReview, false);
    assert.equal(workspace.verifiedForCurrentSource, false);
    const decision = { certificationId, requestId: randomUUID(), sourceDigest: workspace.sourceDigest, expectedRevision: '0', decision: 'VERIFIED',
      evidenceReference: 'Register check 2026-12-15', reason: 'Membership confirmed', reviewed: true };
    await failure(await post('/certifications/reviews', { ...decision, reviewed: false }), 400, 'resource.review-invalid',
      'Review the exact source and decision before publishing.');
    await failure(await post('/certifications/reviews', { ...decision, expectedRevision: '-1' }), 400, 'resource.review-invalid');
    await failure(await post('/certifications/reviews', decision), 403, 'scope.denied');
    const request = { ...decision, expectedRevision: 0n };
    assert.equal((await certificationReview(actor(admin), certificationId)).canReview, true);
    await assert.rejects(reviewCertification(actor(admin), { ...request, decision: 'REVOKED' }),
      refused('revision.stale', 'Reload the certification source and current review before deciding.'));
    await assert.rejects(reviewCertification(actor(admin), { ...request, evidenceReference: ' ' }),
      refused('resource.review-invalid', 'An exact source, decision, reason and verification evidence are required.'));
    const { sessionToken: adminToken } = await createStaffSession(admin);
    const adminXsrf = staffXsrfToken(adminToken);
    const adminCookie = `auditsphere_session=${adminToken}; XSRF-TOKEN=${adminXsrf}`;
    const adminReview = (body: unknown) => fetch(`${base}/certifications/reviews`, {
      method: 'POST', body: JSON.stringify(body),
      headers: { cookie: adminCookie, 'content-type': 'application/json', 'x-xsrf-token': adminXsrf },
    });

    // Legacy source timestamps must represent an actual recorded date. Refuse the
    // .NET default without overwriting the retained source or publishing a decision.
    const { id: undatedCertification } = await db.staffCertification.create({ data: {
      id: randomUUID(), firmId, userId: preparer, name: 'Retained legacy qualification',
      recordedAt: new Date('0001-01-01T00:00:00.000Z'), recordedByUserId: fixtureUser,
    } });
    const legacy = await ok(await get(`/certifications/${undatedCertification}/review`));
    assert.equal(legacy.recordedAt, '0001-01-01T00:00:00.000Z');
    assert.equal(legacy.revision, 0);
    const undatedRequest = { ...decision, certificationId: undatedCertification, requestId: randomUUID(), sourceDigest: legacy.sourceDigest };
    await failure(await adminReview(undatedRequest), 400, 'resource.review-invalid', 'Future, missing or expired source evidence cannot be verified.');
    assert.equal(await db.staffCertificationReview.count({ where: { certificationId: undatedCertification } }), 0);
    assert.equal(await db.staffCertificationReview.count({ where: { requestId: undatedRequest.requestId } }), 0);
    assert.deepEqual(await ok(await get(`/certifications/${undatedCertification}/review`)), legacy);

    // A real dated source is still publishable and its exact review is recoverable.
    const reviewId = await value(await adminReview(decision));
    assert.equal(await value(await adminReview(decision)), reviewId);
    assert.equal(await reviewCertification(actor(admin), request), reviewId);
    await assert.rejects(reviewCertification(actor(admin), { ...request, reason: 'Different' }),
      refused('idempotency.conflict', 'This request identity belongs to a different decision.'));
    await assert.rejects(reviewCertification(actor(admin2), { ...request, requestId: randomUUID() }), refused('revision.stale'));
    const reviewed = await ok(await get(`/certifications/${certificationId}/review`));
    assert.equal(reviewed.revision, 1);
    assert.equal(reviewed.latestReview.id, reviewId);
    assert.equal(reviewed.latestReview.decision, 'VERIFIED');
    assert.equal(reviewed.verifiedForCurrentSource, true);
    await failure(await get(`/certifications/${randomUUID()}/review`), 403, 'scope.denied', 'Access denied.');

    // Database guards: certifications, reviews and receipts are retained as recorded.
    await assert.rejects(db.staffCertification.update({ where: { id: certificationId }, data: { name: 'Changed' } }));
    await assert.rejects(db.staffCertificationReview.delete({ where: { id: reviewId } }));
    await assert.rejects(db.resourcePlanningReceipt.delete({ where: { id: receipt.id } }));

    // The capacity grid needs retained minutes by staff and date, not the individual approved time entries.
    const effectiveFrom = new Date('2026-01-01T00:00:00Z'), grade = 'AUDIT_SENIOR';
    const rate = await db.practiceRateCard.create({ data: { firmId, grade, currency: 'QAR', hourlyRate: '300', effectiveFrom, createdBy: fixtureUser } });
    const gradeAssignment = await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: preparer, grade, effectiveFrom, assignedBy: fixtureUser } });
    const entry = (day: number, minutes: number) => ({
      id: randomUUID(), firmId, clientId, engagementId, staffUserId: preparer, gradeAssignmentId: gradeAssignment.id, rateCardId: rate.id,
      workDate: new Date(Date.UTC(2026, 11, day)), minutes, grade, currency: 'QAR', hourlyRateSnapshot: '300', chargeOutValueSnapshot: String(5 * minutes),
    });
    const original = entry(16, 60), replacement = entry(16, 45);
    const seeded = await db.practiceTimeEntry.createMany({ data: [
      ...Array.from({ length: 240 }, () => entry(16, 1)), original, replacement, entry(19, 15), entry(20, 30), entry(27, 100),
    ] });
    assert.equal(seeded.count, 245);
    await db.practiceTimeEntryCorrection.create({ data: {
      firmId, engagementId, staffUserId: preparer, originalEntryId: original.id, replacementEntryId: replacement.id,
      reason: 'Synthetic correction to the recorded duration', correctedBy: preparer,
    } });
    const timedGrid = await ok(await get('?start=2026-12-13&weeks=2'));
    const timedStaff = timedGrid.grid.rows.find((r: { userId: string }) => r.userId === preparer);
    assert.deepEqual(timedStaff.weeks.map((w: {
      weekStart: string; approvedActualMinutes: number; approvedBillableMinutes: number; capacityMinutes: number; actualUtilizationPercent: string;
    }) => [w.weekStart, w.approvedActualMinutes, w.approvedBillableMinutes, w.capacityMinutes, w.actualUtilizationPercent]), [
      ['2026-12-13', 300, 300, 1440, '20.8'], ['2026-12-20', 30, 30, 2400, '1.2'],
    ]);
    // The selector returns 200 active options after label sorting, not after taking arbitrary firm rows.
    // Seed in reverse label order and include lifecycle states which sort before every eligible option.
    const activeStates = ['PORTAL_ACTIVE_PLANNING', 'FIELDWORK_EXECUTION', 'MANAGERIAL_REVIEW', 'PARTNER_APPROVAL', 'DELIVERABLE_RELEASE'];
    const state = (index: number) => activeStates[index % activeStates.length];
    const options = Array.from({ length: 205 }, (_, index) => ({
      id: randomUUID(), firmId, clientId, name: `Reserve ${String(index).padStart(3, '0')}`,
      // Two adjacent rows deliberately have the same label but distinct IDs and states.
      serviceRoute: 'StatutoryAudit', periodEnd: new Date(Date.UTC(2028, 0, (index === 50 ? 49 : index) + 1)),
      state: state(index),
    }));
    const inactiveStates = ['LEAD_INGESTION', 'COMPLIANCE_COUNTDOWN', 'ARCHIVED_READ_ONLY'];
    const inactive = Array.from({ length: 240 }, (_, index) => ({
      firmId, clientId, name: `Inactive option ${index}`, serviceRoute: 'StatutoryAudit',
      periodEnd: new Date('2020-12-31T00:00:00Z'), state: inactiveStates[index % inactiveStates.length],
    }));
    assert.equal((await db.engagement.createMany({ data: [...inactive, ...options.toReversed()] })).count, 445);
    assert.equal(await db.engagement.count({ where: { firmId } }), 447);
    assert.equal(await db.engagement.count({ where: { firmId, state: { in: activeStates } } }), 206);
    const byId = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    const tied = options.slice(49, 51).sort(byId);
    const expected = [{ id: engagementId, label: 'Client & Co · StatutoryAudit 2026-12-31' },
      ...[...options.slice(0, 49), ...tied, ...options.slice(51, 199)]
        .map(row => ({ id: row.id, label: `Client & Co · StatutoryAudit ${row.periodEnd.toISOString().slice(0, 10)}` }))];
    const bounded = await ok(await get('?start=2026-12-13&weeks=2'));
    assert.equal(expected.length, 200);
    assert.deepEqual(bounded.engagements, expected);
    assert.deepEqual(bounded.grid, timedGrid.grid);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

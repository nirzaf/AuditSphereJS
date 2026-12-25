import { overdueArchive } from '../../../tests/integration/overdue-archive.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('workflow templates move from a Partner draft through independent review to a content-locked publication', { timeout: process.platform === 'win32' ? 420_000 : 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_wft').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-wft-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    process.env.WORKFLOW_EXPERIENCE_ENABLED = 'false';
    const server = await import('@auditsphere/server');
    const {
      db, fixtureUser, WorkflowTaskQueueUiController, EngagementWorkflowPlanUiController, WorkflowTemplatesUiController, WorkflowTasksUiController, WorkspaceUiController,
      StaffSessionController, StaffSignInController, StaffSessionGuard, createStaffSession,
      archiveWorkflowTemplate, createWorkflowTemplateDraft, engagementWorkflowTemplates, listWorkflowTemplates, publishWorkflowTemplate, reviewWorkflowTemplate,
      updateWorkflowTemplateDraft, workflowTemplateRevision, workflowTemplateDraftInput,
    } = server;
    disconnect = () => db.$disconnect();

    // A firm-wide APPROVER is the source Partner (D-P14) and configures templates; any staff member with a current
    // firm-wide read grant reads them, the operational ADMIN included (source ReadRoles); ADMIN never configures (D-P10).
    const firmId = randomUUID(), otherFirm = randomUUID();
    const partner2 = randomUUID(), preparer = randomUUID(), admin = randomUUID(), scopedOnly = randomUUID(), clientId = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Template firm' } });
    await db.firm.create({ data: { id: otherFirm, name: 'Other firm' } });
    await db.client.create({ data: { id: clientId, firmId, name: 'Client one' } as never });
    const matching = await db.engagement.create({ data: { firmId, clientId, name: 'Audit', serviceRoute: 'statutory-audit' } });
    const different = await db.engagement.create({ data: { firmId, clientId, name: 'Other service', serviceRoute: 'Statutory-Audit' } });
    const otherClient = await db.client.create({ data: { firmId: otherFirm, name: 'Separate firm client' } as never });
    const otherEngagement = await db.engagement.create({ data: { firmId: otherFirm, clientId: otherClient.id, name: 'Separate firm audit', serviceRoute: 'statutory-audit' } });
    const unclassified = await db.engagement.create({ data: { firmId, clientId, name: 'Historical no-service engagement' } });
    await db.user.create({ data: { id: fixtureUser, email: 'pia@example.test', displayName: 'Pia Partner', role: 'APPROVER' } });
    await db.user.create({ data: { id: partner2, email: 'pax@example.test', displayName: 'Pax Partner', role: 'APPROVER' } });
    await db.user.create({ data: { id: preparer, email: 'sam@example.test', displayName: 'Sam Staff', role: 'PREPARER' } });
    await db.user.create({ data: { id: admin, email: 'ada@example.test', displayName: 'Ada Admin', role: 'ADMIN' } });
    await db.user.create({ data: { id: scopedOnly, email: 'cal@example.test', displayName: 'Cal Client', role: 'APPROVER' } });
    const grant = (userId: string, reason: string, scope: Record<string, string> = {}) =>
      db.roleGrant.create({ data: { userId, capability: 'ENGAGEMENT_READ', firmId, grantedBy: fixtureUser, reason, ...scope } as never });
    await grant(fixtureUser, 'firm partner');
    await grant(partner2, 'firm partner');
    await grant(preparer, 'firm staff');
    await grant(admin, 'operations');
    await db.roleGrant.create({ data: { userId: scopedOnly, capability: 'ENGAGEMENT_READ', firmId,
      grantedBy: fixtureUser, grantedAt: new Date(Date.now() + 3_600_000), reason: 'Scheduled firm access' } });
    await grant(scopedOnly, 'one client', { clientId });
    // Templates belong to the firm; an engagement's plan opens only to its team (R23-D08). Pax is on none of these teams.
    await db.membership.createMany({ data: [
      ...[matching, different, unclassified].map(row => ({ userId: fixtureUser, firmId, clientId, engagementId: row.id, role: 'APPROVER' })),
      ...[matching, different].map(row => ({ userId: scopedOnly, firmId, clientId, engagementId: row.id, role: 'APPROVER' })),
    ] });
    const actor = (userId: string, firm = firmId) => ({ sessionId: randomUUID(), userId, firmId: firm, generation: '1', staff: true, displayName: null, email: 'x@example.test' });
    const refused = (code: string, message?: string) => (error: unknown) => {
      assert.equal((error as { code?: string }).code, code, (error as Error).message);
      if (message) assert.equal((error as Error).message, message);
      return true;
    };

    const listen = async () => {
      app = await NestFactory.create<NestFastifyApplication>((() => {
        class TemplatesModule {}
        Module({ controllers: [StaffSessionController, StaffSignInController, EngagementWorkflowPlanUiController,
          WorkflowTemplatesUiController, WorkflowTasksUiController, WorkflowTaskQueueUiController, WorkspaceUiController], providers: [StaffSessionGuard] })(TemplatesModule);
        return TemplatesModule;
      })(), createFastifyAdapter(), { logger: false });
      await configureHttpSecurity(app as NestFastifyApplication, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
      app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'api/commercial/{*splat}', 'auth/{*splat}'] });
      await app.listen(0, '127.0.0.1');
      const address = app.getHttpServer().address();
      assert.ok(address && typeof address === 'object');
      return `http://127.0.0.1:${address.port}`;
    };
    let origin = await listen();
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const xsrf = { 'x-xsrf-token': jar.get('XSRF-TOKEN')! };
    const base = 'practice/workflow-templates';
    const plan = (id: string) => fetch(`${origin}/api/ui/engagements/${id}/task-plan/templates`, { headers: { cookie } });
    const preview = (id: string, body: unknown, withXsrf = true) => fetch(`${origin}/api/ui/engagements/${id}/task-plan/preview`, {
      method: 'POST', body: JSON.stringify(body), headers: { cookie, 'content-type': 'application/json', ...(withXsrf ? xsrf : {}) },
    });
    const get = (path: string) => fetch(`${origin}/api/ui/${base}${path}`, { headers: { cookie } });
    const post = (path: string, body: unknown, withXsrf = true) => fetch(`${origin}/api/ui/${base}${path}`, {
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

    const definition = (name = 'Statutory audit checklist') => ({
      name, serviceRoute: 'statutory-audit', industryKey: 'retail', steps: [
        { stableKey: 'plan', phase: 'AUDIT_PLANNING', title: 'Agree the audit plan', instructions: 'Agree scope and timetable.',
          suggestedStaffingLevel: 'AUDIT_MANAGER', estimatedEffortMinutes: 120, dueDateOffsetDays: -10, requiredTask: true, sortOrder: 1,
          evidenceRequirements: [{ requirementKey: 'materiality', kind: 'CURRENT_MATERIALITY_APPROVED' }] },
        { stableKey: 'tb-request', phase: 'CLIENT_ONBOARDING', title: 'Request the trial balance', instructions: '', requiredTask: true, sortOrder: 2,
          dueDateOffsetDays: 5, taskGroupName: 'Client requests', dependsOnStepKeys: ['PLAN'],
          pbcDefinition: { objective: 'Year-end trial balance', entityScope: 'Parent company', area: 'General ledger', requestedFormat: 'XLSX',
            confidentiality: 'Internal', acceptanceCriteria: 'Agrees to the general ledger.' } },
        { stableKey: 'sign', phase: 'PARTNER_SIGNOFF', title: 'Partner sign-off', instructions: 'Sign the report.', requiredTask: true, sortOrder: 3,
          dependsOnStepKeys: ['tb-request', 'plan'], applicabilityCondition: 'Only for listed clients.' },
      ],
    });

    // The experience is off by default, as in the source: every route answers 404.
    await failure(await get(''), 404, 'not.found');
    await failure(await plan(matching.id), 404, 'not.found');
    await failure(await post('/drafts', definition()), 404, 'not.found');
    process.env.WORKFLOW_EXPERIENCE_ENABLED = 'true';

    // Reads: firm-wide staff and Partners; a client-scoped grant reads nothing.
    assert.deepEqual(await ok(await get('')), []);
    assert.deepEqual(await ok(await plan(matching.id)), []);
    await failure(await plan('not-a-guid'), 404, 'not.found');
    await failure(await plan(randomUUID()), 403, 'scope.denied');
    assert.deepEqual(await listWorkflowTemplates(actor(preparer)), []);
    assert.deepEqual(await listWorkflowTemplates(actor(admin)), []);
    await assert.rejects(listWorkflowTemplates(actor(scopedOnly)), refused('scope.denied', 'Access denied.'));
    await failure(await get(`/${randomUUID()}/revisions/not-a-guid`), 404, 'not.found');

    // Drafting: Partners only, the source's validation message, the CSRF check.
    await failure(await post('/drafts', definition(), false), 403, 'csrf.invalid');
    await assert.rejects(createWorkflowTemplateDraft(actor(scopedOnly), workflowTemplateDraftInput(definition())), refused('scope.denied'));
    await assert.rejects(createWorkflowTemplateDraft(actor(admin), workflowTemplateDraftInput(definition())), refused('scope.denied'));
    await assert.rejects(createWorkflowTemplateDraft(actor(preparer), workflowTemplateDraftInput(definition())), refused('scope.denied'));
    await failure(await post('/drafts', { ...definition(), steps: [] }), 400, 'workflow.template-invalid', 'A template must contain 1 to 500 steps.');
    await failure(await post('/drafts', { ...definition(), steps: [null] }), 400, 'request.invalid');
    const draft = await value(await post('/drafts', definition()));
    assert.deepEqual(await ok(await plan(matching.id)), [], 'Draft revisions never appear in the plan picker');
    const [item] = await ok(await get(''));
    const templateId = item.templateId as string;
    assert.deepEqual({ ...item, createdAt: undefined }, {
      templateId, latestRevisionId: draft, version: 1, name: 'Statutory audit checklist', serviceRoute: 'statutory-audit',
      industryKey: 'retail', revisionStatus: 'DRAFT', archived: false, createdAt: undefined, currentPublishedRevision: null,
    });
    const view = await ok(await get(`/${templateId}/revisions/${draft}`));
    assert.equal(view.status, 'DRAFT');
    assert.equal(view.revision, 1);
    assert.match(view.contentDigest, /^[0-9a-f]{64}$/);
    assert.deepEqual(view.steps.map((s: { stableKey: string; dependsOnStepKeys: string[] }) => [s.stableKey, s.dependsOnStepKeys]),
      [['plan', []], ['tb-request', ['plan']], ['sign', ['plan', 'tb-request']]]);
    assert.deepEqual(view.steps[1].pbcDefinition, { objective: 'Year-end trial balance', entityScope: 'Parent company', area: 'General ledger',
      requestedFormat: 'XLSX', controlTotals: null, confidentiality: 'Internal', acceptanceCriteria: 'Agrees to the general ledger.' });
    assert.deepEqual(view.steps[0].evidenceRequirements, [{ requirementKey: 'materiality', kind: 'CURRENT_MATERIALITY_APPROVED' }]);
    assert.equal(view.steps[2].applicabilityCondition, 'Only for listed clients.');
    assert.equal((await workflowTemplateRevision(actor(admin), templateId, draft)).revisionId, draft);
    await assert.rejects(workflowTemplateRevision(actor(fixtureUser, otherFirm), templateId, draft), refused('scope.denied'));
    await failure(await get(`/${randomUUID()}/revisions/${draft}`), 403, 'scope.denied');

    // Editing: only the exact current draft; one open revision at a time.
    await failure(await post(`/${templateId}/revisions/${draft}/edit`, { ...definition('Renamed'), expectedRevision: 9 }), 409, 'revision.stale',
      'The template draft changed; reload it before saving.');
    await failure(await post(`/${templateId}/revisions/${draft}/edit`, definition('Renamed')), 409, 'revision.stale');
    assert.equal(await value(await post(`/${templateId}/revisions/${draft}/edit`, { ...definition('Statutory audit'), expectedRevision: 1 })), true);
    await failure(await post('/drafts', { ...definition(), templateId }), 400, 'protected-state.denied',
      'Finish or supersede the existing draft before creating another template revision.');

    // Review: an independent Partner, the exact revision, unchanged saved content.
    await failure(await post(`/${templateId}/revisions/${draft}/review`, { expectedRevision: 2, rationale: 'ok' }), 400, 'workflow.template-invalid',
      'Review rationale must be 5 to 1,000 characters.');
    await failure(await post(`/${templateId}/revisions/${draft}/review`, { expectedRevision: 2, rationale: 'Checked every step.' }), 400,
      'protected-state.denied', 'A template author or last editor cannot independently review this revision.');
    await assert.rejects(reviewWorkflowTemplate(actor(partner2), templateId, draft, 1, 'Checked every step.'),
      refused('revision.stale', 'The template draft changed; review the current revision.'));
    await assert.rejects(reviewWorkflowTemplate(actor(admin), templateId, draft, 2, 'Checked every step.'), refused('scope.denied'));
    await db.workflowTemplateStep.updateMany({ where: { templateRevisionId: draft, stableKey: 'plan' }, data: { title: 'Altered outside the draft' } });
    await assert.rejects(reviewWorkflowTemplate(actor(partner2), templateId, draft, 2, 'Checked every step.'), refused('workflow.template-invalid',
      'The saved template content is invalid or its digest does not match. Reopen and save the draft.'));
    await db.workflowTemplateStep.updateMany({ where: { templateRevisionId: draft, stableKey: 'plan' }, data: { title: 'Agree the audit plan' } });
    await reviewWorkflowTemplate(actor(partner2), templateId, draft, 2, 'Checked every step.');
    await failure(await post(`/${templateId}/revisions/${draft}/edit`, { ...definition(), expectedRevision: 3 }), 400, 'protected-state.denied',
      'Only a draft template revision can be edited. Create the next revision to change reviewed or published content.');

    // Publication: the exact reviewed revision.
    await failure(await post(`/${templateId}/revisions/${draft}/publish`, { expectedRevision: 2, rationale: 'Ready for engagements.' }), 409, 'revision.stale',
      'Publish requires the exact independently reviewed revision. Reload and review it again if it changed.');
    assert.equal(await value(await post(`/${templateId}/revisions/${draft}/publish`, { expectedRevision: 3, rationale: 'Ready for engagements.' })), true);
    const published = await ok(await get(`/${templateId}/revisions/${draft}`));
    assert.equal(published.status, 'PUBLISHED');
    assert.equal(published.revision, 4);
    const [choice] = await ok(await plan(matching.id));
    assert.deepEqual(choice, {
      templateId, latestRevisionId: draft, version: 1, name: 'Statutory audit', serviceRoute: 'statutory-audit',
      industryKey: 'retail', revisionStatus: 'PUBLISHED', archived: false, createdAt: item.createdAt,
      currentPublishedRevision: { revisionId: draft, version: 1, name: 'Statutory audit', serviceRoute: 'statutory-audit',
        industryKey: 'retail', contentDigest: published.contentDigest },
    });
    assert.deepEqual(await ok(await plan(different.id)), [], 'Service matching is exact and case-sensitive');
    assert.deepEqual(await ok(await plan(unclassified.id)), [], 'Do not infer a historical service route');
    assert.deepEqual(await engagementWorkflowTemplates(actor(scopedOnly), matching.id), [choice]);
    await assert.rejects(engagementWorkflowTemplates(actor(fixtureUser, otherFirm), matching.id), refused('scope.denied'));
    await assert.rejects(engagementWorkflowTemplates(actor(partner2), matching.id), refused('scope.denied'));
    const oneEngagement = await db.roleGrant.create({ data: { userId: scopedOnly, capability: 'ENGAGEMENT_READ', firmId,
      clientId, engagementId: matching.id, grantedBy: fixtureUser, reason: 'one engagement' } });
    await db.roleGrant.updateMany({ where: { userId: scopedOnly, clientId, engagementId: null },
      data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    assert.deepEqual(await engagementWorkflowTemplates(actor(scopedOnly), matching.id), [choice]);
    await assert.rejects(engagementWorkflowTemplates(actor(scopedOnly), different.id), refused('scope.denied'));
    await db.roleGrant.update({ where: { id: oneEngagement.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    await assert.rejects(engagementWorkflowTemplates(actor(scopedOnly), matching.id), refused('scope.denied'));

    // Typed PBC creation requires its own authorization and bindings.
    await failure(await preview(matching.id, { templateRevisionId: draft }), 400, 'workflow.plan-preview-unsupported');
    const basic = definition('Task-only audit checklist');
    const basicId = await value(await post('/drafts', { ...basic, steps: [
      { ...basic.steps[0], evidenceRequirements: [{ requirementKey: 'materiality', kind: 'CURRENT_MATERIALITY_APPROVED' }] }, { ...basic.steps[2], dependsOnStepKeys: ['plan'] },
    ] }));
    const basicRevision = await db.workflowTemplateRevision.findFirstOrThrow({ where: { id: basicId, firmId } });
    await reviewWorkflowTemplate(actor(partner2), basicRevision.templateId, basicId, 1, 'Reviewed task-only template.');
    await publishWorkflowTemplate(actor(partner2), basicRevision.templateId, basicId, 2, 'Published task-only template.');
    const request = { templateRevisionId: basicId };
    await failure(await preview(matching.id, request, false), 403, 'csrf.invalid');
    await failure(await preview(randomUUID(), request), 403, 'scope.denied');
    await failure(await preview(otherEngagement.id, request), 403, 'scope.denied');
    await failure(await preview(different.id, request), 400, 'gate.blocked');
    await failure(await preview(matching.id, request), 400, 'workflow.plan-schedule-required');
    await db.roleGrant.create({ data: { userId: preparer, capability: 'FIELDWORK_WRITE', firmId,
      clientId, engagementId: matching.id, grantedBy: fixtureUser } });
    await db.membership.create({ data: { userId: preparer, firmId, clientId, engagementId: matching.id, role: 'PREPARER' } });
    await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: preparer, grade: 'AUDIT_MANAGER',
      effectiveFrom: new Date('2020-01-01'), assignedBy: fixtureUser } });
    const date = (date: string) => new Date(date);
    const milestone = await db.engagementMilestonePlan.create({ data: {
      id: randomUUID(), firmId, clientId, engagementId: matching.id, scheduledByUserId: fixtureUser, scheduledAt: new Date(), revision: 1n,
      periodEnd: date('2027-12-31'), statutoryFilingCutoff: date('2028-03-01'), fieldworkStartDate: date('2028-01-08'),
      draftReportDate: date('2028-02-03'), finalReportDate: date('2028-02-15'), archiveDeadlineDate: date('2028-04-15'), warnings: [],
    } });
    const before = await db.workflowTaskBinding.count({ where: { firmId, engagementId: matching.id } });
    const previewed = await value(await preview(matching.id, request));
    assert.equal(previewed.previewOnly, false); // The conditional sign-off step becomes a task too (D-P109). It still has no owner.
    assert.equal(previewed.canExecute, false);
    assert.equal(previewed.canCreatePbcDrafts, false);
    assert.equal(previewed.milestonePlanId, milestone.id);
    assert.equal(previewed.scheduleBasisDate, '2028-03-01');
    assert.equal(previewed.steps[0].dueDate, '2028-02-20');
    assert.equal(previewed.steps[0].selectedAssigneeUserId, preparer);
    assert.deepEqual(previewed.steps[0].evidenceRequirements, [{ requirementKey: 'materiality',
      kind: 'CURRENT_MATERIALITY_APPROVED', bindingRequired: false, satisfied: false, sourceId: null, sourceState: 'MISSING',
      message: 'Recalculate or independently approve the current materiality in audit planning.', sourceRevision: null, inputGeneration: 1,
    }]);
    await failure(await preview(matching.id, { ...request, evidenceSelections: [
      { stepKey: 'plan', requirementKey: 'materiality', sourceId: randomUUID() },
    ] }), 400, 'workflow.plan-invalid');
    assert.deepEqual(previewed.steps[1].dependsOnStepKeys, ['plan']);
    assert.equal((await value(await preview(matching.id, request))).previewDigest, previewed.previewDigest);
    await failure(await preview(matching.id, { ...request, owners: [{ stepKey: 'plan', assigneeUserId: admin }] }),
      400, 'workflow.plan-assignee-ineligible');
    await db.roleGrant.updateMany({ where: { userId: preparer, firmId, engagementId: matching.id, capability: 'FIELDWORK_WRITE' },
      data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    const reassessed = await value(await preview(matching.id, request));
    assert.equal(reassessed.steps[0].missingEligibleAssignee, true);
    assert.notEqual(reassessed.previewDigest, previewed.previewDigest);
    assert.equal(await db.workflowTaskBinding.count({ where: { firmId, engagementId: matching.id } }), before);
    await archiveWorkflowTemplate(actor(fixtureUser), basicRevision.templateId, 'Archive the reviewed preview fixture.');

    // A request selected as evidence is not a definition for creating a PBC draft.
    const requirements = [
      { requirementKey: 'bank', kind: 'PBC_ACCEPTED_OR_CLOSED' },
      { requirementKey: 'statement', kind: 'PBC_ACCEPTED_OR_CLOSED' },
      { requirementKey: 'materiality', kind: 'CURRENT_MATERIALITY_APPROVED' },
      { requirementKey: 'testing', kind: 'CURRENT_PROCEDURE_REVIEWED' },
    ];
    const withEvidence = await value(await post('/drafts', { ...definition('Evidence preview'), steps: [
      { ...basic.steps[0], evidenceRequirements: requirements },
      { ...basic.steps[2], dependsOnStepKeys: ['plan'], evidenceRequirements: [requirements[0]] },
    ] }));
    const evidenceTemplate = await db.workflowTemplateRevision.findFirstOrThrow({ where: { id: withEvidence, firmId } });
    await reviewWorkflowTemplate(actor(partner2), evidenceTemplate.templateId, withEvidence, 1, 'Review declared prerequisites.');
    await publishWorkflowTemplate(actor(partner2), evidenceTemplate.templateId, withEvidence, 2, 'Publish exact sources template.');
    const choose = (requirementKey: string, sourceId: string, stepKey = 'plan') => ({ stepKey, requirementKey, sourceId });
    const evidencePlan = (...evidenceSelections: ReturnType<typeof choose>[]) =>
      preview(matching.id, { templateRevisionId: withEvidence, evidenceSelections });
    const initial = await value(await evidencePlan());
    assert.deepEqual(initial.steps[0].evidenceRequirements.map((r: { requirementKey: string; sourceState: string }) =>
      [r.requirementKey, r.sourceState]), [['bank', 'SOURCE_REQUIRED'], ['materiality', 'MISSING'],
      ['statement', 'SOURCE_REQUIRED'], ['testing', 'SOURCE_REQUIRED']]);
    assert.deepEqual(initial.steps[0].evidenceRequirements[0], { requirementKey: 'bank', kind: 'PBC_ACCEPTED_OR_CLOSED',
      sourceId: null, bindingRequired: true, satisfied: false, sourceState: 'SOURCE_REQUIRED',
      message: 'Select the exact PBC request in this engagement.', sourceRevision: null, inputGeneration: null });
    const accepted = randomUUID(), pending = randomUUID(), closed = randomUUID(), elsewhere = randomUUID(), foreign = randomUUID();
    const oversized = randomUUID();
    const pbc = { firmId, clientId, engagementId: matching.id, area: 'Cash', objective: 'Private banking request',
      periodStart: date('2027-01-01'), periodEnd: date('2027-12-31'), dueDate: '2028-01-01',
      clientOwnerUserId: randomUUID(), firmOwnerUserId: preparer, reviewerUserId: partner2, revision: 3n, updatedAt: new Date() };
    await db.retainedPbcRequest.createMany({ data: [
      { ...pbc, id: accepted, state: 'ACCEPTED', acceptedByUserId: partner2, acceptedAt: new Date(), latestAcceptanceReceiptId: randomUUID() },
      { ...pbc, id: pending, state: 'SENT' }, { ...pbc, id: closed, state: 'CLOSED' },
      { ...pbc, id: elsewhere, engagementId: different.id, state: 'CLOSED' },
      { ...pbc, id: foreign, firmId: otherFirm, clientId: otherClient.id, engagementId: otherEngagement.id, state: 'CLOSED' },
      { ...pbc, id: oversized, state: 'CLOSED', revision: 9007199254740993n },
    ] });
    for (const id of [elsewhere, foreign, randomUUID()]) {
      await failure(await evidencePlan(choose('bank', id)), 403, 'scope.denied', 'Access denied.');
    }
    await failure(await evidencePlan(choose('bank', oversized)), 400, 'gate.blocked');
    await failure(await evidencePlan(choose('bank', accepted), choose('bank ', pending)), 400, 'workflow.plan-invalid');
    await failure(await evidencePlan(choose('bank', accepted), choose('statement', accepted.toUpperCase())), 400, 'workflow.plan-invalid');
    await failure(await evidencePlan(choose('bank', accepted, 'PLAN')), 400, 'workflow.plan-invalid');
    await failure(await evidencePlan(choose('testing', accepted, 'sign')), 400, 'workflow.plan-invalid');
    await failure(await evidencePlan(choose('unknown', accepted)), 400, 'workflow.plan-invalid');
    await failure(await evidencePlan(choose('bank', '00000000-0000-0000-0000-000000000000')), 400, 'workflow.plan-invalid');
    await failure(await evidencePlan(choose('bank', 'bad')), 400, 'workflow.plan-invalid');
    await failure(await evidencePlan(choose('testing', accepted)), 403, 'scope.denied');
    const selections = [choose(' bank ', accepted.toUpperCase(), ' plan '), choose('statement', pending), choose('bank', accepted, 'sign')];
    const chosen = await value(await evidencePlan(...selections));
    assert.notEqual(initial.previewDigest, chosen.previewDigest);
    assert.equal((await value(await evidencePlan(...[...selections].reverse()))).previewDigest, chosen.previewDigest);
    assert.equal(chosen.canExecute || chosen.canCreatePbcDrafts, false);
    assert.equal(chosen.previewOnly, true);
    assert.equal(JSON.stringify(chosen).includes(pbc.objective), false);
    assert.equal(JSON.stringify(chosen).includes(pbc.clientOwnerUserId), false);
    assert.deepEqual(chosen.steps[0].evidenceRequirements[0], { requirementKey: 'bank', kind: 'PBC_ACCEPTED_OR_CLOSED',
      sourceId: accepted, bindingRequired: true, satisfied: true, sourceState: 'ACCEPTED',
      message: 'The exact PBC request is accepted or closed.', sourceRevision: 3, inputGeneration: 1 });
    assert.equal(chosen.steps[0].evidenceRequirements[2].satisfied, false);
    assert.equal(chosen.steps[0].evidenceRequirements[2].sourceState, 'SENT');
    assert.equal(chosen.steps[1].evidenceRequirements[0].satisfied, true, 'Distinct steps can select the same PBC.');
    const closedView = await value(await evidencePlan(choose('statement', closed)));
    assert.equal(closedView.steps[0].evidenceRequirements[2].satisfied, true);
    assert.equal(closedView.steps[0].evidenceRequirements[2].sourceState, 'CLOSED');

    // The retained label and a distinct reviewer are not proof of a current independent decision.
    const procedureId = randomUUID(), outsideProcedure = randomUUID(), workpaperId = randomUUID();
    const procedure = { firmId, clientId, engagementId: matching.id, procedureCode: 'BANK-01', status: 'REVIEWED', currentResultRevision: 1 };
    await db.retainedAuditProcedure.createMany({ data: [
      { ...procedure, id: procedureId }, { ...procedure, id: outsideProcedure, engagementId: different.id },
    ] });
    await failure(await evidencePlan(choose('testing', outsideProcedure)), 403, 'scope.denied');
    await failure(await evidencePlan(choose('bank', procedureId)), 403, 'scope.denied');
    const inspect = () => evidencePlan(choose('testing', procedureId)).then(value);
    const unproven = await inspect();
    assert.equal(unproven.steps[0].evidenceRequirements[3].sourceState, 'MISSING_RESULT');
    assert.equal(unproven.steps[0].evidenceRequirements[3].satisfied, false);
    await db.retainedWorkpaper.create({ data: { id: workpaperId, procedureId } });
    const result = { id: randomUUID(), procedureId, workpaperId, revision: 1, status: 'REVIEWED', inputGeneration: 1n,
      preparedByUserId: preparer, reviewedByUserId: partner2, reviewedAt: new Date() };
    await db.retainedProcedureResult.create({ data: result });
    const observed = await inspect();
    assert.notEqual(observed.previewDigest, unproven.previewDigest);
    assert.equal(observed.steps[0].evidenceRequirements[3].sourceState, 'REVIEW_PROVENANCE_UNVERIFIED');
    assert.equal(observed.steps[0].evidenceRequirements[3].satisfied, false);
    assert.equal(JSON.stringify(observed).includes(result.id), false);
    assert.equal(JSON.stringify(observed).includes(partner2), false);
    await db.retainedProcedureResult.create({ data: { ...result, id: randomUUID(), revision: 2 } });
    const newer = await inspect();
    assert.equal(newer.steps[0].evidenceRequirements[3].sourceState, 'STALE_RESULT');
    assert.equal(newer.steps[0].evidenceRequirements[3].satisfied, false);
    assert.notEqual(newer.previewDigest, observed.previewDigest);
    await db.retainedProcedureResult.create({ data: { ...result, id: randomUUID(), revision: 3, inputGeneration: 2n } });
    const outdated = await inspect();
    assert.equal(outdated.steps[0].evidenceRequirements[3].sourceState, 'STALE_GENERATION');
    assert.equal(outdated.steps[0].evidenceRequirements[3].satisfied, false);
    assert.equal(outdated.steps[0].evidenceRequirements[3].inputGeneration, 1, 'Report current generation, not the stale result value.');
    assert.equal(await db.workflowTaskBinding.count({ where: { firmId, engagementId: matching.id } }), before);
    const self = randomUUID(), selfPaper = randomUUID();
    await db.retainedAuditProcedure.create({ data: { ...procedure, id: self, procedureCode: 'BANK-02' } });
    await db.retainedWorkpaper.create({ data: { id: selfPaper, procedureId: self } });
    await db.retainedProcedureResult.create({ data: { ...result, id: randomUUID(), workpaperId: selfPaper,
      procedureId: self, reviewedByUserId: preparer } });
    const selfReview = await value(await evidencePlan(choose('testing', self)));
    assert.equal(selfReview.steps[0].evidenceRequirements[3].sourceState, 'SELF_REVIEW');
    assert.equal(selfReview.steps[0].evidenceRequirements[3].satisfied, false);
    // Run the synthetic native submission under the same real session/scope as any newly retained command.
    const nativeProcedureId=randomUUID(), nativePaperId=randomUUID();
    await db.retainedAuditProcedure.create({data:{...procedure,id:nativeProcedureId,procedureCode:'BANK-NATIVE-03',
      status:'IN_PROGRESS'}});
    await db.retainedWorkpaper.create({data:{id:nativePaperId,procedureId:nativeProcedureId}});
    await db.retainedProcedureResult.create({data:{...result,id:randomUUID(),workpaperId:nativePaperId,
      procedureId:nativeProcedureId,reviewedByUserId:preparer}});
    await db.retainedWorkpaperContent.create({data:{workpaperId:nativePaperId,policyGeneration:1n,record:{status:'WORKING'}}});
    const {sessionToken:nativeToken}=await createStaffSession(preparer);
    const nativeSession=await db.staffSession.findUniqueOrThrow({where:{tokenHash:createHash('sha256').update(nativeToken).digest('hex')}});
    const epoch=await db.identitySessionRevocation.aggregate({where:{userId:preparer},_max:{revokedBefore:true}});
    const priorNativeState=(await db.engagement.findUniqueOrThrow({where:{id:matching.id}})).state;
    const nativeGrant=await db.roleGrant.create({data:{userId:preparer,capability:'FIELDWORK_WRITE',firmId,
      clientId,engagementId:matching.id,grantedBy:fixtureUser}});
    const nativeRead=await db.roleGrant.create({data:{userId:preparer,capability:'ENGAGEMENT_READ',firmId,
      clientId,engagementId:matching.id,grantedBy:fixtureUser}});
    try {
      await db.engagement.update({where:{id:matching.id},data:{state:'PORTAL_ACTIVE_PLANNING'}});
      await db.workpaperCommand.create({data:{workpaperId:nativePaperId,sequence:1n,firmId,actorId:preparer,
        actorSessionId:nativeSession.id,actorEpoch:String(epoch._max.revokedBefore?.getTime()??0),
        requestId:randomUUID(),requestHash:'a'.repeat(64),action:'SUBMIT',draft:{},submission:{revision:'1'},receipt:{}}});
    } finally {
      await db.engagement.update({where:{id:matching.id},data:{state:priorNativeState}});
      await db.roleGrant.updateMany({where:{id:{in:[nativeGrant.id,nativeRead.id]}},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
    }
    const submitted = await value(await evidencePlan(choose('testing', nativeProcedureId)));
    assert.equal(submitted.steps[0].evidenceRequirements[3].sourceState, 'WORKPAPER_SUBMITTED');
    assert.equal(submitted.steps[0].evidenceRequirements[3].satisfied, false);
    assert.notEqual(submitted.previewDigest, selfReview.previewDigest);
    assert.equal(await db.retainedPbcRequest.count({ where: { firmId, engagementId: matching.id } }), 4);
    await archiveWorkflowTemplate(actor(fixtureUser), evidenceTemplate.templateId, 'Archive the evidence preview fixture.');

    // The published content is locked in the database.
    await assert.rejects(db.workflowTemplateStep.updateMany({ where: { templateRevisionId: draft }, data: { title: 'Rewritten' } }), /only change while/);
    await assert.rejects(db.workflowTemplateEvidenceRequirement.deleteMany({ where: { templateRevisionId: draft } }), /immutable/);
    await assert.rejects(db.workflowTemplateRevision.update({ where: { id: draft }, data: { name: 'Rewritten' } }), /invalid workflow template revision transition/);
    await assert.rejects(db.workflowTemplateRevision.delete({ where: { id: draft } }), /retained/);
    await assert.rejects(db.workflowTemplateDecision.deleteMany({ where: { templateId } }), /append-only/);
    await assert.rejects(db.workflowTemplate.delete({ where: { id: templateId } }), /retained/);

    // The next revision supersedes the published one once it is reviewed and published.
    const next = await createWorkflowTemplateDraft(actor(partner2), { ...workflowTemplateDraftInput(definition('Statutory audit v2')), templateId });
    await updateWorkflowTemplateDraft(actor(partner2), templateId, next, { ...workflowTemplateDraftInput(definition('Statutory audit v2')), expectedRevision: 1 });
    assert.equal(await value(await post(`/${templateId}/revisions/${next}/review`, { expectedRevision: 2, rationale: 'Independent review.' })), true);
    await publishWorkflowTemplate(actor(partner2), templateId, next, 3, 'Replaces the first version.');
    const afterPublish = (await ok(await get(''))).find((entry: { templateId: string }) => entry.templateId === templateId);
    assert.equal(afterPublish.version, 2);
    assert.equal(afterPublish.currentPublishedRevision.revisionId, next);
    assert.deepEqual((await ok(await plan(matching.id))).map((option: { latestRevisionId: string }) => option.latestRevisionId), [next]);
    assert.equal((await ok(await get(`/${templateId}/revisions/${draft}`))).status, 'SUPERSEDED');
    const decisions = await db.workflowTemplateDecision.findMany({ where: { templateId }, orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] });
    assert.deepEqual(decisions.map(d => d.kind), ['DRAFT_CREATED', 'DRAFT_EDITED', 'REVIEWED', 'PUBLISHED', 'DRAFT_CREATED', 'DRAFT_EDITED', 'REVIEWED', 'SUPERSEDED', 'PUBLISHED']);
    assert.equal(decisions.find(d => d.kind === 'SUPERSEDED')!.rationale, 'Superseded by revision 2.');

    // Archive: one way, idempotent, and an archived template takes no new revision.
    await failure(await post(`/${templateId}/archive`, { rationale: 'no' }), 400, 'workflow.template-invalid', 'Archive rationale must be 5 to 1,000 characters.');
    await assert.rejects(archiveWorkflowTemplate(actor(admin), templateId, 'Retired checklist.'), refused('scope.denied'));
    assert.equal(await value(await post(`/${templateId}/archive`, { rationale: 'Retired checklist.' })), true);
    assert.equal(await value(await post(`/${templateId}/archive`, { rationale: 'Retired checklist.' })), true);
    assert.equal((await ok(await get(''))).find((entry: { templateId: string }) => entry.templateId === templateId).archived, true);
    assert.deepEqual(await ok(await plan(matching.id)), []);
    await failure(await post('/drafts', { ...definition(), templateId }), 403, 'scope.denied', 'Access denied.');
    await assert.rejects(db.workflowTemplate.update({ where: { id: templateId }, data: { archivedAt: null, archivedByUserId: null } }), /one-way archival/);
    await assert.rejects(archiveWorkflowTemplate(actor(fixtureUser, otherFirm), templateId, 'Elsewhere archive.'), refused('scope.denied'));

    // Execute a separately published revision with only native, non-dependent tasks.
    const executeBase = (id = matching.id) => `${origin}/api/ui/engagements/${id}/task-plan`;
    const execute = (body: object, id = matching.id, csrf = true) => fetch(executeBase(id) + '/execute', {
      method: 'POST', body: JSON.stringify(body), headers: { cookie, 'content-type': 'application/json', ...(csrf ? xsrf : {}) },
    });
    const receipt = (key: string, id = matching.id) => fetch(executeBase(id) + '/receipts/' + key, { headers: { cookie } });
    const scope = { firmId, clientId, engagementId: matching.id };
    // The earlier picker test intentionally compares literal routes. The native progress
    // route requires a canonical financial-statement audit with its exact period.
    await db.engagement.update({ where: { id: matching.id }, data: {
      serviceRoute: 'FinancialStatementAudit', serviceProfileId: 'standard',
      periodStart: date('2027-01-01'), periodEnd: date('2027-12-31'),
    } });
    const configurationGrant = await db.roleGrant.create({ data: { ...scope, userId: fixtureUser,
      capability: 'REVIEW_RESOLVE', grantedBy: fixtureUser } });
    await db.roleGrant.create({ data: { ...scope, userId: fixtureUser, capability: 'FIELDWORK_WRITE', grantedBy: fixtureUser } });
    await db.roleGrant.create({ data: { ...scope, userId: preparer, capability: 'FIELDWORK_WRITE', grantedBy: fixtureUser } });
    if (process.env.RUN_TASK_PLAN_BROWSER === '1') {
      const browserEngagement = await db.engagement.create({ data: {
        firmId, clientId, name: 'Browser task-plan engagement', serviceRoute: 'statutory-audit',
      } });
      const browserScope = { firmId, clientId, engagementId: browserEngagement.id };
      await db.membership.createMany({ data: [
        { ...browserScope, userId: fixtureUser, role: 'APPROVER' },
        { ...browserScope, userId: preparer, role: 'PREPARER' },
      ] });
      await db.roleGrant.createMany({ data: [
        { ...browserScope, userId: fixtureUser, capability: 'REVIEW_RESOLVE', grantedBy: fixtureUser },
        { ...browserScope, userId: fixtureUser, capability: 'FIELDWORK_WRITE', grantedBy: fixtureUser },
        { ...browserScope, userId: preparer, capability: 'FIELDWORK_WRITE', grantedBy: fixtureUser },
      ] });
      await db.engagementMilestonePlan.create({ data: {
        id: randomUUID(), ...browserScope, scheduledByUserId: fixtureUser, scheduledAt: new Date(), revision: 1n,
        periodEnd: milestone.periodEnd, statutoryFilingCutoff: milestone.statutoryFilingCutoff,
        fieldworkStartDate: milestone.fieldworkStartDate, draftReportDate: milestone.draftReportDate,
        finalReportDate: milestone.finalReportDate, archiveDeadlineDate: milestone.archiveDeadlineDate, warnings: [],
      } });
      const browserTemplate = await value(await post('/drafts', { ...definition('Browser task-only plan'), steps: [
        { ...basic.steps[0], evidenceRequirements: [], title: 'Confirm the browser audit scope' },
        { ...basic.steps[0], stableKey: 'confirm', sortOrder: 2, title: 'Review the browser scope',
          dependsOnStepKeys: ['plan'], evidenceRequirements: [{ requirementKey: 'materiality', kind: 'CURRENT_MATERIALITY_APPROVED' }] },
      ] }));
      const browserRevision = await db.workflowTemplateRevision.findFirstOrThrow({ where: { id: browserTemplate, firmId } });
      await reviewWorkflowTemplate(actor(partner2), browserRevision.templateId, browserTemplate, 1, 'Reviewed both browser tasks and their pinned dependency.');
      await publishWorkflowTemplate(actor(partner2), browserRevision.templateId, browserTemplate, 2, 'Published browser tasks with exact pinned ordering.');
      await new Promise<void>((done, reject) => {
        const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
          'scripts/parity/visual.config.ts'], { env: { ...process.env, TASK_PLAN_ORIGIN: origin,
          TASK_PLAN_ENGAGEMENT_ID: browserEngagement.id, TASK_PLAN_TEMPLATE_REVISION_ID: browserTemplate,
          TASK_PLAN_ASSIGNEE_ID: preparer }, stdio: 'inherit' });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? done() : reject(new Error('Task-plan browser verification failed')));
      });
      assert.equal(await db.workflowTaskBinding.count({ where: browserScope }), 2);
      assert.equal(await db.workflowTaskPlanEvidenceRule.count({ where: browserScope }), 1);
      assert.equal(await db.retainedPbcRequest.count({ where: browserScope }), 0);
    }
    // [D33] A step with a condition: its task is cancelled with a reason, and a second manager confirms that it does not apply.
    {
      const engagement = await db.engagement.create({ data: { firmId, clientId, name: 'Conditional tasks', serviceRoute: 'FinancialStatementAudit',
        serviceProfileId: 'standard', periodStart: date('2027-01-01'), periodEnd: date('2027-12-31') } });
      const here = { firmId, clientId, engagementId: engagement.id };
      for (const [userId, role] of [[fixtureUser, 'APPROVER'], [partner2, 'APPROVER'], [preparer, 'PREPARER']] as const) {
        await db.membership.create({ data: { ...here, userId, role } });
        for (const capability of role === 'APPROVER' ? ['REVIEW_RESOLVE', 'FIELDWORK_WRITE', 'ENGAGEMENT_READ'] as const : ['FIELDWORK_WRITE', 'ENGAGEMENT_READ'] as const)
          await db.roleGrant.create({ data: { ...here, userId, capability, grantedBy: fixtureUser } });
      }
      const step = { phase: 'AUDIT_PLANNING', instructions: '', requiredTask: true, suggestedStaffingLevel: 'AUDIT_MANAGER' };
      const revisionId = await value(await post('/drafts', { ...definition('Listed clients'), serviceRoute: 'FinancialStatementAudit', steps: [
        { ...step, stableKey: 'before', title: 'Read the file of last year', sortOrder: 1 },
        { ...step, stableKey: 'listed', title: 'Check the listing rules', sortOrder: 2, applicabilityCondition: 'The client is listed.', dependsOnStepKeys: ['before'] },
        { ...step, stableKey: 'after', title: 'Agree the timetable', sortOrder: 3, dependsOnStepKeys: ['listed'] },
      ] }));
      const { templateId: listed } = await db.workflowTemplateRevision.findFirstOrThrow({ where: { id: revisionId, firmId } });
      await reviewWorkflowTemplate(actor(partner2), listed, revisionId, 1, 'Reviewed the conditional step.');
      await publishWorkflowTemplate(actor(partner2), listed, revisionId, 2, 'Published the conditional step.');
      const chosen = { templateRevisionId: revisionId, pbcOwners: [], evidenceSelections: [],
        owners: ['before', 'listed', 'after'].map(stepKey => ({ stepKey, assigneeUserId: preparer })) };
      const shown = await value(await preview(engagement.id, chosen));
      assert.deepEqual([shown.canExecute, shown.steps[1].applicabilityCondition], [true, 'The client is listed.']);
      const { taskIds } = await value(await execute({ ...chosen, expectedPreviewDigest: shown.previewDigest, idempotencyKey: randomUUID() }, engagement.id));
      const [before, conditional, after] = taskIds as string[];
      const act = (taskId: string, action: string, body: object) => fetch(`${origin}/api/ui/engagements/${engagement.id}/workflow/tasks/${taskId}/${action}`, {
        method: 'POST', body: JSON.stringify(body), headers: { cookie, 'content-type': 'application/json', ...xsrf } });
      const progress = async () => { const p = await ok(await fetch(`${origin}/api/ui/engagements/${engagement.id}/progress`, { headers: { cookie } }));
        return [p.applicableRequired, p.completedRequired, p.notApplicable, p.steps.find((row: { taskId: string }) => row.taskId === conditional).state]; };
      const queue = async () => (await ok(await fetch(`${origin}/api/ui/work/tasks?view=CANCELLED&engagementFilterId=${engagement.id}`, { headers: { cookie } })))
        .tasks.map((row: Record<string, unknown>) => [row.taskId, row.appliesWhen, row.notApplicable, row.canConfirmNotApplicable]);
      const why = { reason: 'The client is not listed.', expectedRevision: 1 };
      assert.deepEqual(await progress(), [3, 0, 0, 'BLOCKED']);
      // Only a cancelled task with a condition can be confirmed.
      await failure(await act(conditional!, 'not-applicable', why), 400, 'protected-state.denied');
      await value(await act(conditional!, 'cancel', why));
      assert.deepEqual(await progress(), [3, 0, 0, 'BLOCKED']);
      // Not by the person who cancelled it: neither the application nor the database accepts that.
      const second = { reason: 'Checked: no listing.', expectedRevision: 2 };
      assert.deepEqual(await queue(), [[conditional, 'The client is listed.', false, false]]);
      await failure(await act(conditional!, 'not-applicable', second), 403, 'scope.denied');
      const binding = await db.workflowTaskBinding.findFirstOrThrow({ where: { ...here, workTaskId: conditional! } });
      await assert.rejects(db.$transaction(async tx => {
        await tx.workflowTaskBinding.update({ where: { id: binding.id }, data: { revision: 3n } });
        await tx.workflowTaskActivity.create({ data: { id: randomUUID(), ...here, workTaskId: conditional!, workflowTaskBindingId: binding.id,
          kind: 'TASK_NOT_APPLICABLE', actorUserId: fixtureUser, taskRevision: 3n, occurredAt: new Date(), reason: 'Myself.' } });
      }), /a second person confirms/);
      await assert.rejects(server.confirmWorkflowTaskNotApplicable(actor(preparer), conditional!, second.reason, 2), refused('scope.denied'));
      // A second manager confirms, twice with the same answer. The task no longer counts and no longer holds up the next one.
      assert.equal(await server.confirmWorkflowTaskNotApplicable(actor(partner2), conditional!, second.reason, 2), true);
      assert.equal(await server.confirmWorkflowTaskNotApplicable(actor(partner2), conditional!, second.reason, 2), true);
      assert.deepEqual(await progress(), [2, 0, 1, 'NOT_APPLICABLE']);
      assert.deepEqual(await queue(), [[conditional, 'The client is listed.', true, false]]);
      await value(await act(after!, 'complete', { expectedRevision: 1 }));
      await value(await act(before!, 'complete', { expectedRevision: 1 }));
      assert.deepEqual(await progress(), [2, 2, 1, 'NOT_APPLICABLE']);
      // Reopened, it counts again.
      await value(await act(conditional!, 'reopen', { reason: 'The client will be listed after all.', expectedRevision: 3 }));
      assert.deepEqual(await progress(), [3, 1, 0, 'PENDING']);
    }
    const executable = await value(await post('/drafts', { ...definition('Native task plan'), serviceRoute: 'FinancialStatementAudit', steps: [
      { ...basic.steps[0], evidenceRequirements: [], title: 'Confirm the audit scope' },
      { stableKey: 'check', phase: 'AUDIT_PLANNING', title: 'Review the timetable', instructions: 'Check dates.',
        requiredTask: false, sortOrder: 17 },
    ] }));
    const executableRevision = await db.workflowTemplateRevision.findFirstOrThrow({ where: { id: executable, firmId } });
    await reviewWorkflowTemplate(actor(partner2), executableRevision.templateId, executable, 1, 'Reviewed independent native tasks.');
    await publishWorkflowTemplate(actor(partner2), executableRevision.templateId, executable, 2, 'Published native task plan.');
    const owners = [{ stepKey: 'plan', assigneeUserId: preparer }, { stepKey: 'check', assigneeUserId: preparer }];
    const planInput = { templateRevisionId: executable, owners, pbcOwners: [], evidenceSelections: [] };
    const initialPreview = await value(await preview(matching.id, planInput));
    assert.equal(initialPreview.canExecute, true);
    assert.equal(initialPreview.milestonePlanId, milestone.id);
    assert.equal(initialPreview.steps[0].selectedAssigneeUserId, preparer);
    assert.equal(initialPreview.steps[0].dueDate, '2028-02-20');
    assert.equal(initialPreview.steps[1].selectedAssigneeUserId, preparer);
    const operation = (expectedPreviewDigest: string, idempotencyKey = randomUUID()) =>
      ({ ...planInput, expectedPreviewDigest, idempotencyKey });
    const initialAttempt = operation(initialPreview.previewDigest);
    await failure(await execute(initialAttempt, matching.id, false), 403, 'csrf.invalid');
    await failure(await execute(initialAttempt, otherEngagement.id), 403, 'scope.denied');
    const selectedEvidence = await execute({ ...initialAttempt, evidenceSelections: [
      { stepKey: 'plan', requirementKey: 'not-declared', sourceId: randomUUID() },
    ] });
    assert.equal(selectedEvidence.status, 400, await selectedEvidence.clone().text());
    await failure(await receipt(initialAttempt.idempotencyKey), 403, 'scope.denied');
    const { sessionToken: preparerToken } = await createStaffSession(preparer);
    const preparerLogin = await fetch(executeBase() + '/execute', {
      method: 'POST', body: JSON.stringify(initialAttempt), headers: {
        cookie: `auditsphere_session=${preparerToken}; XSRF-TOKEN=${server.staffXsrfToken(preparerToken)}`,
        'x-xsrf-token': server.staffXsrfToken(preparerToken), 'content-type': 'application/json',
      },
    });
    await failure(preparerLogin, 403, 'scope.denied');
    const currentGeneration = await db.engagement.update({ where: { id: matching.id }, data: { version: { increment: 1 } } });
    const stale = await execute(initialAttempt);
    assert.equal(stale.status, 409, await stale.clone().text());
    assert.ok(['revision.stale', 'generation.stale'].includes((await stale.json()).code));
    assert.equal(await db.workflowTaskBinding.count({ where: scope }), before, 'Rejected commands wrote no task bindings.');
    const fresh = await value(await preview(matching.id, planInput));
    assert.notEqual(fresh.previewDigest, initialPreview.previewDigest);

    const planCounts = async () => Promise.all([
      db.workTask.count({ where: scope }), db.workflowTaskBinding.count({ where: scope }),
      db.workflowTaskActivity.count({ where: scope }), db.workflowTaskPlanReceipt.count({ where: scope }),
      db.workflowTaskPlanReceiptItem.count({ where: scope }),
    ]);
    const emptyPlan = await planCounts();
    assert.deepEqual(emptyPlan, [0, 0, 0, 0, 0]);
    const hold = await db.engagementHold.create({ data: { ...scope, id: randomUUID(), kind: 'PROFESSIONAL',
      reason: 'Synthetic task plan hold', createdAt: new Date() } });
    const heldKey = operation(fresh.previewDigest);
    await failure(await execute(heldKey), 409, 'revision.stale');
    const heldPreview = await value(await preview(matching.id, planInput));
    assert.notEqual(heldPreview.previewDigest, fresh.previewDigest);
    assert.equal(heldPreview.canExecute, false);
    await failure(await execute(operation(heldPreview.previewDigest)), 400, 'gate.blocked');
    assert.deepEqual(await planCounts(), emptyPlan, 'A held plan must not materialize any rows.');
    await failure(await receipt(heldKey.idempotencyKey), 403, 'scope.denied');
    await db.engagementHold.update({ where: { id: hold.id }, data: { releasedAt: new Date() } });
    const resumedPreview = await value(await preview(matching.id, planInput));
    assert.equal(resumedPreview.canExecute, true);

    // The sequence is deliberately non-transactional so it proves the injected failure
    // ran after the first WorkTask row existed, even though the plan transaction rolled back.
    const failing = operation(resumedPreview.previewDigest);
    await db.$executeRawUnsafe('CREATE SEQUENCE task_plan_rollback_test_hit');
    await db.$executeRawUnsafe('GRANT USAGE ON SEQUENCE task_plan_rollback_test_hit TO PUBLIC');
    try {
      await db.$executeRawUnsafe(`CREATE FUNCTION task_plan_rollback_test_probe() RETURNS trigger LANGUAGE plpgsql AS $probe$
        BEGIN
          IF EXISTS (SELECT 1 FROM "WorkTask" w WHERE w."firmId" = NEW."firmId" AND w."clientId" = NEW."clientId"
            AND w."engagementId" = NEW."engagementId" AND w.title = 'Confirm the audit scope') THEN
            PERFORM nextval('task_plan_rollback_test_hit');
          END IF;
          RAISE EXCEPTION 'synthetic failure during second task insert';
        END;
        $probe$`);
      await db.$executeRawUnsafe(`CREATE TRIGGER task_plan_rollback_test_trigger BEFORE INSERT ON "WorkTask"
        FOR EACH ROW WHEN (NEW.title = 'Review the timetable') EXECUTE FUNCTION task_plan_rollback_test_probe()`);
      await failure(await execute(failing), 500, 'outcome.unknown');
      const hit = await db.$queryRaw<Array<{ isCalled: boolean }>>`SELECT is_called AS "isCalled" FROM task_plan_rollback_test_hit`;
      assert.deepEqual(hit, [{ isCalled: true }], 'The real second insert fault ran after the first task row existed.');
      assert.deepEqual(await planCounts(), emptyPlan, 'The first task, activities, bindings and any receipt all rolled back.');
      await failure(await receipt(failing.idempotencyKey), 403, 'scope.denied');
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS task_plan_rollback_test_trigger ON "WorkTask"');
      await db.$executeRawUnsafe('DROP FUNCTION IF EXISTS task_plan_rollback_test_probe()');
      await db.$executeRawUnsafe('DROP SEQUENCE task_plan_rollback_test_hit');
    }
    const commands = [operation(resumedPreview.previewDigest), operation(resumedPreview.previewDigest)];
    const outcomes = await Promise.all(commands.map(body => execute(body)));
    assert.deepEqual(outcomes.map(response => response.status).sort(), [200, 409]);
    const winningIndex = outcomes.findIndex(response => response.status === 200);
    const winner = commands[winningIndex];
    const loser = (await outcomes[1 - winningIndex].json()).code;
    assert.ok(['idempotency.conflict', 'revision.stale', 'generation.stale'].includes(loser), loser);
    const executed = await value(outcomes[winningIndex]);
    assert.deepEqual(executed, { receiptId: executed.receiptId, engagementId: matching.id,
      templateId: executableRevision.templateId, templateRevisionId: executable, templateVersion: 1,
      requestDigest: resumedPreview.previewDigest, taskCount: 2, replayed: false,
      createdAt: executed.createdAt, taskIds: executed.taskIds, pbcDrafts: [] });
    assert.match(executed.receiptId, /^[0-9a-f-]{36}$/);
    assert.ok(Number.isFinite(Date.parse(executed.createdAt)));
    assert.equal(new Set(executed.taskIds).size, 2);
    assert.deepEqual(await value(await execute(winner)), { ...executed, replayed: true });
    assert.deepEqual(await ok(await receipt(winner.idempotencyKey)), { ...executed, replayed: true });
    await failure(await execute({ ...winner, expectedPreviewDigest: 'f'.repeat(64) }), 409, 'idempotency.conflict');
    await failure(await execute({ ...winner, owners: [{ stepKey: 'plan', assigneeUserId: fixtureUser }, owners[1]] }), 409, 'idempotency.conflict');
    assert.deepEqual(await value(await execute({ ...winner, owners: [...owners].reverse() })), { ...executed, replayed: true });
    await failure(await receipt(winner.idempotencyKey, different.id), 403, 'scope.denied');
    await failure(await receipt(winner.idempotencyKey, otherEngagement.id), 403, 'scope.denied');
    await failure(await receipt(commands[1 - winningIndex].idempotencyKey), 403, 'scope.denied');
    const taskRows = await ok(await fetch(`${origin}/api/ui/engagements/${matching.id}/workflow/tasks`, { headers: { cookie } }));
    assert.deepEqual(taskRows.tasks.map((task: { id: string; title: string; dueDate: string | null; assigneeUserId: string | null }) =>
      [task.id, task.title, task.dueDate, task.assigneeUserId]), [
      [executed.taskIds[0], 'Confirm the audit scope', '2028-02-20', preparer],
      [executed.taskIds[1], 'Review the timetable', null, preparer],
    ]);
    assert.deepEqual(taskRows.tasks.map((task: { templateRevisionId: string }) => task.templateRevisionId), [executable, executable]);
    const instantiated = await value(await preview(matching.id, planInput));
    assert.equal(instantiated.alreadyInstantiated, true);
    assert.equal(instantiated.canExecute, false);
    assert.equal(instantiated.existingTaskCount, 2);
    assert.deepEqual(instantiated.steps.map((step: { existingTaskId: string | null }) => step.existingTaskId), executed.taskIds);
    const storedBindings = await db.workflowTaskBinding.findMany({ where: { ...scope, assignmentSource: 'TEMPLATE' },
      orderBy: { ordinal: 'asc' } });
    assert.deepEqual(storedBindings.map(binding => [binding.workTaskId, binding.ordinal, binding.sourceKey]), [
      [executed.taskIds[0], 1, 'TEMPLATE:' + executable.replaceAll('-', '') + ':plan'],
      [executed.taskIds[1], 17, 'TEMPLATE:' + executable.replaceAll('-', '') + ':check'],
    ]);
    const itemOrder = await db.workflowTaskPlanReceiptItem.findMany({ where: { receiptId: executed.receiptId },
      orderBy: { ordinal: 'asc' }, select: { workTaskId: true, ordinal: true } });
    assert.deepEqual(itemOrder.map(item => [item.workTaskId, item.ordinal]), [[executed.taskIds[0], 1], [executed.taskIds[1], 2]]);
    assert.equal(await db.workflowTaskBinding.count({ where: scope }), before + 2);
    assert.equal((await db.engagement.findUniqueOrThrow({ where: { id: matching.id } })).state, currentGeneration.state);
    assert.equal(await db.retainedPbcRequest.count({ where: { firmId, engagementId: matching.id } }), 4);

    // Exercise the guards as table owner, not a role already blocked by privileges.
    // TRUNCATE the referenced and referencing tables together for the header test,
    // so an ordinary foreign-key refusal cannot masquerade as immutability.
    const immutable = /append.only|immutable/i;
    await assert.rejects(db.$executeRaw`UPDATE "WorkflowTaskPlanReceipt" SET "taskCount" = "taskCount" + 1
      WHERE id = ${executed.receiptId}::uuid`, immutable);
    await assert.rejects(db.$executeRaw`DELETE FROM "WorkflowTaskPlanReceipt" WHERE id = ${executed.receiptId}::uuid`, immutable);
    await assert.rejects(db.$executeRaw`UPDATE "WorkflowTaskPlanReceiptItem" SET ordinal = ordinal + 10
      WHERE "receiptId" = ${executed.receiptId}::uuid`, immutable);
    await assert.rejects(db.$executeRaw`DELETE FROM "WorkflowTaskPlanReceiptItem" WHERE "receiptId" = ${executed.receiptId}::uuid`, immutable);
    // The conditional plan and its event stream reference the item, even when empty.
    // Name the complete graph explicitly: a foreign-key refusal is not trigger proof.
    const itemGraph = [
      '"WorkflowTaskPlanReceiptItem"', '"WorkflowTaskPlanPbcDraftLink"', '"NativePbcDraft"',
      '"NativePbcDraftCommunication"', '"WorkflowTaskPlanDependencyPin"', '"WorkflowTaskPlanEvidenceRule"',
      '"WorkflowTaskEvidenceAmendment"', '"WorkflowTaskEvidenceRequestKey"',
      '"NativeSimulatedConditionalTaskPlan"', '"NativeSimulatedTaskApplicabilityEvent"',
    ].join(', ');
    await assert.rejects(db.$executeRawUnsafe('TRUNCATE TABLE ' + itemGraph), immutable);
    await assert.rejects(db.$executeRawUnsafe('TRUNCATE TABLE "WorkflowTaskPlanReceipt", ' + itemGraph), immutable);
    assert.deepEqual((await planCounts()).slice(3), [1, 2]);
    assert.deepEqual(await ok(await receipt(winner.idempotencyKey)), { ...executed, replayed: true });

    const progress = await ok(await fetch(`${origin}/api/ui/engagements/${matching.id}/progress`, { headers: { cookie } }));
    assert.deepEqual([progress.serviceRoute, progress.percentComplete, progress.applicableRequired, progress.pendingRequired,
      progress.optionalApplicable, progress.nextActionLink],
    ['FinancialStatementAudit', 0, 1, 1, 1, '/app/work?engagementId=' + matching.id + '&taskId=' + executed.taskIds[0]]);
    assert.deepEqual(progress.steps.map((step: { taskId: string; requirement: string; state: string }) =>
      [step.taskId, step.requirement, step.state]), [
      [executed.taskIds[0], 'MANDATORY', 'PENDING'],
      [executed.taskIds[1], 'OPTIONAL', 'PENDING'],
    ]);
    // The published dependency pins are version zero, separate from user amendments.
    const pinEngagement = await db.engagement.create({ data: {
      firmId, clientId, name: 'Native task pin chain', serviceRoute: 'FinancialStatementAudit',
      serviceProfileId: 'standard', periodStart: date('2027-01-01'), periodEnd: date('2027-12-31'),
    } });
    const pinScope = { firmId, clientId, engagementId: pinEngagement.id };
    await db.membership.createMany({ data: [
      { ...pinScope, userId: fixtureUser, role: 'APPROVER' },
      { ...pinScope, userId: preparer, role: 'PREPARER' },
    ] });
    await db.roleGrant.createMany({ data: [
      { ...pinScope, userId: fixtureUser, capability: 'REVIEW_RESOLVE', grantedBy: fixtureUser },
      { ...pinScope, userId: fixtureUser, capability: 'FIELDWORK_WRITE', grantedBy: fixtureUser },
      { ...pinScope, userId: preparer, capability: 'FIELDWORK_WRITE', grantedBy: fixtureUser },
    ] });
    await db.engagementMilestonePlan.create({ data: {
      id: randomUUID(), ...pinScope, scheduledByUserId: fixtureUser, scheduledAt: new Date(), revision: 1n,
      periodEnd: milestone.periodEnd, statutoryFilingCutoff: milestone.statutoryFilingCutoff,
      fieldworkStartDate: milestone.fieldworkStartDate, draftReportDate: milestone.draftReportDate,
      finalReportDate: milestone.finalReportDate, archiveDeadlineDate: milestone.archiveDeadlineDate, warnings: [],
    } });
    const chain = await value(await post('/drafts', { ...definition('Native dependency chain'), serviceRoute: 'FinancialStatementAudit',
      steps: ['first', 'second', 'third'].map((stableKey, index, keys) => ({
        ...basic.steps[0], stableKey, title: `Dependency task ${stableKey}`, sortOrder: index + 1,
        evidenceRequirements: [], dependsOnStepKeys: index ? [keys[index - 1]] : [],
      })),
    }));
    const chainRevision = await db.workflowTemplateRevision.findFirstOrThrow({ where: { id: chain, firmId } });
    await reviewWorkflowTemplate(actor(partner2), chainRevision.templateId, chain, 1, 'Independently reviewed the dependency chain.');
    await publishWorkflowTemplate(actor(partner2), chainRevision.templateId, chain, 2, 'Published the dependency chain.');
    const chainInput = { templateRevisionId: chain, owners: ['first', 'second', 'third'].map(stepKey => ({
      stepKey, assigneeUserId: preparer,
    })), pbcOwners: [], evidenceSelections: [] };
    const chainPreview = await value(await preview(pinEngagement.id, chainInput));
    assert.equal(chainPreview.canExecute, true);
    assert.deepEqual(chainPreview.steps.map((step: { dependsOnStepKeys: string[] }) => step.dependsOnStepKeys),
      [[], ['first'], ['second']]);
    const chainCommand = { ...chainInput, expectedPreviewDigest: chainPreview.previewDigest, idempotencyKey: randomUUID() };
    // Suppress one pin in an isolated transaction. The deferred DB guard must
    // reject the incomplete plan despite all three task writes succeeding.
    await db.$executeRawUnsafe(`CREATE FUNCTION test_skip_chain_pin() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF EXISTS (SELECT 1 FROM "WorkflowTemplateStep" s WHERE s.id = NEW."successorTemplateStepId"
          AND s."stableKey" = 'third' AND s.title = 'Dependency task third') THEN RETURN NULL; END IF;
        RETURN NEW;
      END $$`);
    await db.$executeRawUnsafe(`CREATE TRIGGER test_skip_chain_pin BEFORE INSERT ON "WorkflowTaskPlanDependencyPin"
      FOR EACH ROW EXECUTE FUNCTION test_skip_chain_pin()`);
    try {
      await failure(await execute(chainCommand, pinEngagement.id), 500, 'outcome.unknown');
      await failure(await receipt(chainCommand.idempotencyKey, pinEngagement.id), 403, 'scope.denied');
      assert.equal(await db.workTask.count({ where: pinScope }), 0);
      assert.equal(await db.workflowTaskBinding.count({ where: pinScope }), 0);
      assert.equal(await db.workflowTaskPlanDependencyPin.count({ where: pinScope }), 0);
      assert.equal(await db.workflowTaskPlanReceipt.count({ where: pinScope }), 0);
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER test_skip_chain_pin ON "WorkflowTaskPlanDependencyPin"');
      await db.$executeRawUnsafe('DROP FUNCTION test_skip_chain_pin()');
    }
    const chainReceipt = await value(await execute(chainCommand, pinEngagement.id));
    assert.deepEqual(await value(await execute(chainCommand, pinEngagement.id)), { ...chainReceipt, replayed: true });
    assert.equal(await db.workflowTaskPlanDependencyPin.count({ where: pinScope }), 2);
    const pinId = pinEngagement.id;
    await assert.rejects(db.$executeRaw`UPDATE "WorkflowTaskPlanDependencyPin" SET "createdAt" = now()
      WHERE "engagementId" = ${pinId}::uuid`, immutable);
    await assert.rejects(db.$executeRaw`DELETE FROM "WorkflowTaskPlanDependencyPin" WHERE "engagementId" = ${pinId}::uuid`, immutable);
    await assert.rejects(db.$executeRawUnsafe('TRUNCATE TABLE "WorkflowTaskPlanDependencyPin"'), immutable);
    await assert.rejects(db.$executeRawUnsafe('TRUNCATE TABLE "WorkflowTaskDependencyRevision"'), immutable);
    const chainProgress = async () => {
      const current = await ok(await fetch(`${origin}/api/ui/engagements/${pinId}/progress`, { headers: { cookie } }));
      return [current.applicableRequired, current.completedRequired, current.blockedRequired, current.percentComplete];
    };
    assert.deepEqual(await chainProgress(), [3, 0, 2, 0]);
    assert.equal(chainReceipt.taskCount, 3);
    assert.deepEqual(chainReceipt.pbcDrafts, []);
    const [firstTask, secondTask, thirdTask] = chainReceipt.taskIds as [string, string, string];
    const taskUrl = (id: string, action: string) =>
      `${origin}/api/ui/engagements/${pinEngagement.id}/workflow/tasks/${id}/${action}`;
    const dependency = (id: string) => fetch(taskUrl(id, 'dependencies'), { headers: { cookie } }).then(ok);
    const taskPost = (id: string, action: string, body: object) => fetch(taskUrl(id, action), {
      method: 'POST', body: JSON.stringify(body), headers: { cookie, ...xsrf, 'content-type': 'application/json' },
    });
    const refs = async (id: string) => (await dependency(id)).references;
    assert.deepEqual(await refs(firstTask), []);
    assert.deepEqual(await refs(secondTask), [{
      predecessorTaskId: firstTask, required: true, version: 0, reason: 'Pinned template ordering.',
    }]);
    assert.deepEqual(await refs(thirdTask), [{
      predecessorTaskId: secondTask, required: true, version: 0, reason: 'Pinned template ordering.',
    }]);
    assert.equal(await db.workflowTaskDependencyRevision.count({ where: pinScope }), 0, 'Pin creation does not fabricate amendments.');
    const amendment = async (required: boolean, reason: string) => ({
      predecessorTaskId: firstTask, required, reason, idempotencyKey: randomUUID(),
      expectedRevision: (await dependency(secondTask)).taskRevision,
      expectedPredecessorRevision: (await dependency(firstTask)).taskRevision,
    });
    const amend = (command: Awaited<ReturnType<typeof amendment>>) => taskPost(secondTask, 'dependencies', command).then(value);
    const noEdge = { predecessorTaskId: thirdTask, required: false, reason: 'Review dependency in this chain.',
      idempotencyKey: randomUUID(), expectedRevision: 1, expectedPredecessorRevision: 1 };
    await failure(await taskPost(firstTask, 'dependencies', noEdge), 400, 'protected-state.denied');
    await failure(await taskPost(firstTask, 'dependencies', { ...noEdge, required: true }), 400, 'gate.blocked');
    const withdrawn = 'Withdraw first ordering edge for operational review.';
    const withdrawal = await amendment(false, withdrawn);
    const withdrawnReceipt = await amend(withdrawal);
    assert.deepEqual(await amend(withdrawal), withdrawnReceipt);
    assert.deepEqual(await chainProgress(), [3, 0, 1, 0]);
    assert.deepEqual(await refs(secondTask), [{ predecessorTaskId: firstTask, required: false, version: 1, reason: withdrawn }]);
    const restored = 'Restore independently reviewed operational ordering.';
    await amend(await amendment(true, restored));
    assert.deepEqual(await chainProgress(), [3, 0, 2, 0]);
    assert.deepEqual(await refs(secondTask), [{ predecessorTaskId: firstTask, required: true, version: 2, reason: restored }]);
    assert.equal(await db.workflowTaskDependencyRevision.count({ where: pinScope }), 2);
    assert.equal((await refs(thirdTask))[0].version, 0);
    const completeTask = async (id: string) => taskPost(id, 'complete', { expectedRevision: (await dependency(id)).taskRevision });
    await failure(await completeTask(secondTask), 400, 'gate.blocked');
    await failure(await completeTask(thirdTask), 400, 'gate.blocked');
    await ok(await completeTask(firstTask));
    await failure(await completeTask(thirdTask), 400, 'gate.blocked');
    await ok(await completeTask(secondTask));
    await failure(await taskPost(firstTask, 'reopen', { expectedRevision: (await dependency(firstTask)).taskRevision,
      reason: 'Review earlier completed task.' }), 400, 'gate.blocked');
    await ok(await completeTask(thirdTask));
    // Three operational completions do not unlock the still-open professional gate.
    assert.deepEqual(await chainProgress(), [3, 3, 0, 99]);
    assert.equal((await db.engagement.findUniqueOrThrow({ where: { id: pinEngagement.id } })).state, pinEngagement.state);
    assert.equal(await db.retainedPbcRequest.count({ where: pinScope }), 0);

    // A separate secured listener isolates this scenario from earlier tests' per-IP
    // request quota. Session, database, rate limits and authorization are unchanged.
    await app?.close();
    origin = await listen();
    const materialityEngagement = await db.engagement.create({ data: {
      firmId, clientId, name: 'Native materiality prerequisite', state: 'FIELDWORK_EXECUTION', serviceRoute: 'FinancialStatementAudit',
      serviceProfileId: 'standard', periodStart: date('2027-01-01'), periodEnd: date('2027-12-31'),
    } });
    const materialityScope = { firmId, clientId, engagementId: materialityEngagement.id };
    await db.membership.createMany({ data: [
      { ...materialityScope, userId: fixtureUser, role: 'APPROVER' },
      { ...materialityScope, userId: preparer, role: 'PREPARER' },
    ] });
    await db.roleGrant.createMany({ data: [
      { ...materialityScope, userId: fixtureUser, capability: 'REVIEW_RESOLVE', grantedBy: fixtureUser },
      { ...materialityScope, userId: fixtureUser, capability: 'FIELDWORK_WRITE', grantedBy: fixtureUser },
      { ...materialityScope, userId: preparer, capability: 'FIELDWORK_WRITE', grantedBy: fixtureUser },
    ] });
    await db.engagementMilestonePlan.create({ data: {
      id: randomUUID(), ...materialityScope, scheduledByUserId: fixtureUser, scheduledAt: new Date(), revision: 1n,
      periodEnd: milestone.periodEnd, statutoryFilingCutoff: milestone.statutoryFilingCutoff,
      fieldworkStartDate: milestone.fieldworkStartDate, draftReportDate: milestone.draftReportDate,
      finalReportDate: milestone.finalReportDate, archiveDeadlineDate: milestone.archiveDeadlineDate, warnings: [],
    } });

    {
      const { createTaxonomyVersion, approveTaxonomyVersion, approveImportMapping, publishBalances,
        supersede, calculateMaterialityAssessment, approveMaterialityAssessment } = await import('@auditsphere/server');
      const engagementId = materialityEngagement.id;
      await db.membership.create({ data: { ...materialityScope, userId: partner2, role: 'APPROVER' } });
      for (const capability of ['ENGAGEMENT_READ', 'FIELDWORK_FINALIZE', 'TB_PUBLISH', 'MAPPING_APPROVE',
        'TAXONOMY_MANAGE', 'MATERIALITY_MANAGE', 'MATERIALITY_APPROVE'] as const)
        await db.roleGrant.create({ data: { ...materialityScope, capability, userId: fixtureUser, grantedBy: fixtureUser } });
      for (const capability of ['ENGAGEMENT_READ', 'MATERIALITY_APPROVE'] as const)
        await db.roleGrant.create({ data: { ...materialityScope, capability, userId: partner2, grantedBy: fixtureUser } });
      const templateRevisionId = await value(await post('/drafts', { ...definition('Native contextual materiality'),
        serviceRoute: 'FinancialStatementAudit', steps: [{ ...basic.steps[0], stableKey: 'threshold',
          evidenceRequirements: [{ requirementKey: 'materiality', kind: 'CURRENT_MATERIALITY_APPROVED' }],
          dependsOnStepKeys: [] }, { ...basic.steps[0], stableKey: 'subsequent', sortOrder: 2,
          title: 'Wait for current materiality', evidenceRequirements: [], dependsOnStepKeys: ['threshold'] }] }));
      const revision = await db.workflowTemplateRevision.findFirstOrThrow({ where: { id: templateRevisionId, firmId } });
      await reviewWorkflowTemplate(actor(partner2), revision.templateId, templateRevisionId, 1, 'Review contextual materiality.');
      await publishWorkflowTemplate(actor(partner2), revision.templateId, templateRevisionId, 2, 'Publish contextual materiality.');
      const input = { templateRevisionId, owners: ['threshold', 'subsequent'].map(stepKey => ({ stepKey, assigneeUserId: preparer })),
        pbcOwners: [], evidenceSelections: [] };
      const snap = await value(await preview(engagementId, input));
      assert.equal(snap.canExecute, true);
      assert.equal(snap.steps[0].evidenceRequirements[0].sourceState, 'MISSING');
      const executeInput = { ...input, expectedPreviewDigest: snap.previewDigest, idempotencyKey: randomUUID() };
      const explicit = [{ stepKey: 'threshold', requirementKey: 'materiality', sourceId: randomUUID() }];
      await failure(await preview(engagementId, { ...input, evidenceSelections: explicit }), 400, 'workflow.plan-invalid');
      await failure(await execute({ ...executeInput, evidenceSelections: explicit }, engagementId), 400, 'workflow.plan-invalid');
      // A lost rule cannot turn a declared prerequisite into an unguarded task.
      await db.$executeRawUnsafe(`CREATE FUNCTION test_drop_materiality_origin() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RETURN NULL; END $$`);
      await db.$executeRawUnsafe(`CREATE TRIGGER test_drop_materiality_origin BEFORE INSERT ON "WorkflowTaskPlanEvidenceRule"
        FOR EACH ROW EXECUTE FUNCTION test_drop_materiality_origin()`);
      try {
        await failure(await execute(executeInput, engagementId), 500, 'outcome.unknown');
        assert.equal(await db.workflowTaskActivity.count({ where: materialityScope }), 0);
        assert.equal(await db.workflowTaskPlanReceipt.count({ where: materialityScope }), 0);
        assert.equal(await db.workTask.count({ where: materialityScope }), 0);
      } finally {
        await db.$executeRawUnsafe('DROP TRIGGER test_drop_materiality_origin ON "WorkflowTaskPlanEvidenceRule"');
        await db.$executeRawUnsafe('DROP FUNCTION test_drop_materiality_origin()');
      }
      const result = await value(await execute(executeInput, engagementId));
      assert.deepEqual(await value(await execute(executeInput, engagementId)), { ...result, replayed: true });
      assert.equal(result.taskCount, 2);
      const [taskId, dependentId] = result.taskIds as [string, string];
      const rule = await db.workflowTaskPlanEvidenceRule.findFirstOrThrow({ where: materialityScope });
      assert.equal(await db.workflowTaskPlanEvidenceRule.count({ where: materialityScope }), 1);
      assert.equal(rule.workTaskId, taskId);
      assert.equal(rule.sourceId, '00000000-0000-0000-0000-000000000000');
      assert.equal(rule.taskRevision, 2n);
      const tasksUrl = `${origin}/api/ui/engagements/${engagementId}/workflow/tasks`;
      const fromQueue = async (id: string, view = 'TEAM') => {
        const payload = await ok(await fetch(
          `${origin}/api/ui/work/tasks?view=${view}&engagementFilterId=${engagementId}`, { headers: { cookie } }));
        assert.equal(payload.summary, null);
        const row = payload.tasks.find((entry: { taskId: string }) => entry.taskId === id);
        assert.ok(row);
        assert.equal(row.engagementId, engagementId);
        assert.equal(row.templateRevisionId, rule.templateRevisionId);
        return row;
      };
      const readItem = async (id = taskId) => {
        const payload = await ok(await fetch(tasksUrl + '?taskId=' + id, { headers: { cookie } }));
        assert.equal(payload.tasks.length, 1);
        assert.equal(payload.tasks[0].id, id);
        return payload.tasks[0];
      };
      const evidenceUrl = tasksUrl + '/' + taskId + '/evidence';
      const checkEvidence = async (state: string, evaluatedSourceId: string | null, satisfied = false) => {
        const data = await ok(await fetch(evidenceUrl, { headers: { cookie } }));
        assert.equal(data.engagementId, engagementId);
        assert.equal(data.taskId, taskId);
        assert.equal(data.taskRevision, (await readItem()).revision);
        assert.equal(data.canManage, (await readItem()).status !== 'COMPLETED');
        assert.equal(data.rules.length, 1);
        const [item] = data.rules;
        assert.deepEqual([item.id, item.kind, item.sourceId, item.version, item.state, item.templateRequirementId,
          item.templateRequirementKey, item.evaluatedSourceId, item.sourceState, item.satisfied],
        [rule.id, rule.kind, null, 1, 'REQUIRED', rule.templateRequirementId, 'materiality', evaluatedSourceId, state, satisfied]);
        assert.equal(item.reason, rule.reason);
        assert.equal(item.occurredAt, rule.occurredAt.toISOString());
        assert.ok(item.inputGeneration > 0);
      };
      await checkEvidence('MISSING', null);
      await failure(await fetch(tasksUrl + '/' + firstTask + '/evidence', { headers: { cookie } }), 403, 'scope.denied');
      await failure(await fetch(tasksUrl + '/' + randomUUID() + '/evidence', { headers: { cookie } }), 403, 'scope.denied');
      await failure(await fetch(evidenceUrl.replace(engagementId, otherEngagement.id), { headers: { cookie } }), 403, 'scope.denied');
      const empty = await ok(await fetch(tasksUrl + '/' + dependentId + '/evidence', { headers: { cookie } }));
      assert.deepEqual(empty.rules, []);
      const initialHistory = await db.workflowTaskActivity.findMany({
        where: { ...materialityScope, workTaskId: taskId }, orderBy: [{ taskRevision: 'asc' }, { kind: 'asc' }],
      });
      assert.deepEqual(initialHistory.map(row => [row.kind, row.taskRevision]), [
        ['TASK_ASSIGNED', 1n], ['TASK_CREATED', 1n], ['TASK_EVIDENCE_RULE_CHANGED', 2n],
      ]);
      assert.equal(initialHistory[2].id, rule.activityId);
      await assert.rejects(db.$executeRaw`UPDATE "WorkflowTaskPlanEvidenceRule" SET reason = 'tampered' WHERE id = ${rule.id}::uuid`, immutable);
      await assert.rejects(db.$executeRaw`DELETE FROM "WorkflowTaskPlanEvidenceRule" WHERE id = ${rule.id}::uuid`, immutable);
      await assert.rejects(db.$executeRawUnsafe('TRUNCATE TABLE "WorkflowTaskPlanEvidenceRule", "WorkflowTaskEvidenceAmendment", "WorkflowTaskEvidenceRequestKey"'), immutable);
      const mutateTask = async (action: string, body = {}) => {
        const current = await ok(await fetch(tasksUrl + '/' + taskId + '/dependencies', { headers: { cookie } }));
        return fetch(tasksUrl + '/' + taskId + '/' + action, { method: 'POST',
          headers: { cookie, ...xsrf, 'content-type': 'application/json' }, body: JSON.stringify({ expectedRevision: current.taskRevision, ...body }) });
      };
      const missing = await fromQueue(taskId);
      assert.equal(missing.unmetEvidencePrerequisites, 1);
      assert.equal(missing.templateStepId, rule.templateStepId);
      assert.equal(missing.canComplete, false);
      const blocked = async () => {
        const task = await readItem();
        assert.equal(task.unmetEvidencePrerequisites, 1);
        assert.equal(task.canComplete, false);
        await failure(await mutateTask('complete'), 400, 'gate.blocked');
      };
      await blocked();
      const documentId = randomUUID();
      const imports = new Map<number, string>();
      await db.document.create({ data: { id: documentId, engagementId, key: 'materiality/context.csv', sha256: 'e'.repeat(64), filename: 'context.csv' } });
      const taxonomy = await createTaxonomyVersion(fixtureUser, engagementId, { name: 'CONTEXTUAL-WORKFLOW', lines: [
        { code: 'Revenue', label: 'Revenue', statementSection: 'INCOME', sortOrder: 1 },
        { code: 'Operating expenses', label: 'Operating expenses', statementSection: 'EXPENSE', sortOrder: 2 },
        { code: 'Corporate tax', label: 'Corporate tax', statementSection: 'EXPENSE', sortOrder: 3 },
        { code: 'Cash and equivalents', label: 'Cash and equivalents', statementSection: 'ASSETS', sortOrder: 4 },
        { code: 'Trade payables', label: 'Trade payables', statementSection: 'LIABILITIES', sortOrder: 5 },
      ] }) as { id: string; version: number };
      await approveTaxonomyVersion(fixtureUser, engagementId, taxonomy.id, { expectedVersion: taxonomy.version });

      const makePublished = async (sequence: number, revenue: string, expenses: string, cash: string, payables: string) => {
        const importId = (imports.get(sequence) ?? randomUUID());
        imports.set(sequence, importId);
        await db.tbImport.create({ data: { id: importId, firmId, clientId, engagementId, documentId, sha256: String(sequence + 4).repeat(64).slice(0, 64), status: 'MAPPING_REQUIRED' } });
        await db.tbRow.createMany({ data: [
          { importId, position: 0, code: '4000', name: 'Revenue', fsli: 'Revenue', current: revenue, prior: '0.000000' },
          { importId, position: 1, code: '5000', name: 'Operating expenses', fsli: 'Operating expenses', current: expenses, prior: '0.000000' },
          { importId, position: 2, code: '5100', name: 'Corporate tax', fsli: 'Corporate tax', current: '50000.000000', prior: '0.000000' },
          { importId, position: 3, code: '1000', name: 'Cash', fsli: 'Cash and equivalents', current: cash, prior: '0.000000' },
          { importId, position: 4, code: '2000', name: 'Payables', fsli: 'Trade payables', current: payables, prior: '0.000000' },
        ] });
        const batch = await db.tbImport.findUniqueOrThrow({ where: { id: importId } });
        await approveImportMapping(fixtureUser, engagementId, importId, { expectedVersion: batch.version, idempotencyKey: randomUUID() });
        // D18: one active finalized version; the earlier version is superseded explicitly before the next one is finalized.
        if (sequence > 1) await supersede(engagementId, imports.get(sequence - 1)!, fixtureUser, { expectedVersion: 2, reason: 'Superseded by the next accepted trial balance (DN-06)' });
        await db.tbImport.update({ where: { id: importId }, data: { status: 'FINALIZED', version: 2 } });
        const publication = await publishBalances(engagementId, fixtureUser, { importId, expectedVersion: 2, idempotencyKey: randomUUID() }) as { publicationId: string; sequence: number };
        return publication;
      };
      await makePublished(1, '-2000000', '1450000', '1000000', '-500000');
      const calculated = await calculateMaterialityAssessment(fixtureUser, engagementId, {
        benchmarkKind: 'REVENUE', ratePercent: '1', performancePercent: '75', trivialPercent: '5', idempotencyKey: randomUUID(),
      }) as { assessmentId: string };
      await checkEvidence('DRAFT', calculated.assessmentId);
      await blocked();
      await approveMaterialityAssessment(partner2, engagementId, calculated.assessmentId, { idempotencyKey: randomUUID() });
      await checkEvidence('APPROVED', calculated.assessmentId, true);
      const ready = await readItem();
      assert.equal(ready.unmetEvidencePrerequisites, 0);
      assert.equal(ready.canComplete, true);
      assert.equal((await fromQueue(taskId)).canComplete, true);
      await ok(await mutateTask('complete'));
      assert.equal((await readItem(dependentId)).canComplete, true);
      assert.equal((await fromQueue(dependentId)).canComplete, true);
      assert.equal((await fromQueue(taskId, 'COMPLETED')).unmetEvidencePrerequisites, 0);
      await makePublished(2, '-2100000', '1550000', '1000000', '-500000');
      await checkEvidence('STALE', calculated.assessmentId);
      const dependent = await readItem(dependentId);
      assert.equal((await fromQueue(taskId, 'COMPLETED')).unmetEvidencePrerequisites, 1);
      assert.equal((await fromQueue(dependentId)).unmetTaskDependencies, 1);
      assert.equal(dependent.unmetTaskDependencies, 1);
      assert.equal(dependent.canComplete, false);
      await failure(await fetch(tasksUrl + '/' + dependentId + '/complete', { method: 'POST',
        headers: { cookie, ...xsrf, 'content-type': 'application/json' }, body: JSON.stringify({ expectedRevision: dependent.revision }) }),
      400, 'gate.blocked');
      assert.equal((await readItem()).status, 'COMPLETED');
      await ok(await mutateTask('reopen', { reason: 'Recheck current materiality before operational closure.' }));
      await blocked();
      // A stale contextual prerequisite can be withdrawn operationally, without touching approval history.
      const evidenceGet = async () => ok(await fetch(evidenceUrl, { headers: { cookie } }));
      const receiptUrl = (key: string) => tasksUrl + '/' + taskId + '/evidence/receipts/' + key;
      const receiptGet = (key: string, credentials = cookie) => fetch(receiptUrl(key), { headers: { cookie: credentials } });
      const originalEvidence = await evidenceGet();
      assert.equal(originalEvidence.canManage, true);
      const originalRule = originalEvidence.rules.find((r: { id: string }) => r.id === rule.id);
      assert.ok(originalRule);
      assert.equal(originalRule.state, 'REQUIRED');
      const request = {
        kind: 'CURRENT_MATERIALITY_APPROVED', sourceId: null, required: false,
        reason: 'Withdraw the operational prerequisite after separately reviewing planning.',
        expectedRevision: originalEvidence.taskRevision, idempotencyKey: randomUUID(),
      };
      const sendEvidence = (body: object, credentials = cookie, xsrfToken = xsrf['x-xsrf-token']) =>
        fetch(tasksUrl + '/' + taskId + '/evidence', { method: 'POST', body: JSON.stringify(body), headers: {
          cookie: credentials, 'x-xsrf-token': xsrfToken, 'content-type': 'application/json',
        } });
      const readerX = server.staffXsrfToken(preparerToken);
      const readerCookie = `auditsphere_session=${preparerToken}; XSRF-TOKEN=${readerX}`;
      const readerView = await ok(await fetch(tasksUrl + '/' + taskId + '/evidence', { headers: { cookie: readerCookie } }));
      assert.equal(readerView.canManage, false);
      await failure(await sendEvidence(request, readerCookie, readerX), 403, 'scope.denied');
      await failure(await sendEvidence({ ...request, sourceId: '00000000-0000-0000-0000-000000000000' }), 400, 'request.invalid');
      await failure(await receiptGet(request.idempotencyKey), 400, 'gate.blocked');
      await failure(await sendEvidence({ ...request, idempotencyKey: rule.idempotencyKey }), 409, 'idempotency.conflict');
      await failure(await sendEvidence({ ...request, required: undefined }), 400, 'request.invalid');
      await failure(await sendEvidence({ ...request, kind: 'PBC_ACCEPTED_OR_CLOSED', sourceId: randomUUID() }), 400, 'request.invalid');
      await failure(await sendEvidence({ ...request, kind: 'AUDIT_PROCEDURE_REVIEWED' }), 400, 'request.invalid');
      await failure(await sendEvidence({ ...request, reason: '' }), 400, 'request.invalid');
      await failure(await sendEvidence({ ...request, reason: 'x'.repeat(1001) }), 400, 'request.invalid');
      await failure(await fetch(evidenceUrl, { method: 'POST', headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify(request) }), 403, 'csrf.invalid');
      const [withdrawn, raced] = await Promise.all([sendEvidence(request).then(value), sendEvidence(request).then(value)]);
      assert.deepEqual(raced, withdrawn);
      assert.deepEqual(withdrawn, {
        engagementId, taskId, idempotencyKey: request.idempotencyKey,
        ruleRevisionId: withdrawn.ruleRevisionId, taskRevision: request.expectedRevision + 1,
      });
      assert.notEqual(withdrawn.ruleRevisionId, rule.id);
      assert.deepEqual(await value(await sendEvidence({ ...request, reason: '  ' + request.reason + '  ' })), withdrawn);
      assert.deepEqual(await ok(await receiptGet(request.idempotencyKey)), withdrawn);
      await failure(await receiptGet(request.idempotencyKey, readerCookie), 403, 'scope.denied');
      await failure(await sendEvidence({ ...request, reason: 'Different evidence review.' }), 409, 'idempotency.conflict');
      await failure(await sendEvidence({ ...request, idempotencyKey: randomUUID() }), 409, 'revision.stale');
      await failure(await sendEvidence({ ...request, expectedRevision: withdrawn.taskRevision, idempotencyKey: randomUUID() }), 400, 'protected-state.denied');
      assert.equal((await readItem()).unmetEvidencePrerequisites, 0);
      assert.equal((await readItem()).canComplete, true);
      const latestEvidence = await evidenceGet();
      const withdrawnRule = latestEvidence.rules.find((r: { id: string }) => r.id === withdrawn.ruleRevisionId);
      assert.ok(withdrawnRule);
      assert.equal(withdrawnRule.version, 2);
      assert.equal(withdrawnRule.state, 'WITHDRAWN');
      assert.equal(withdrawnRule.templateRequirementId, originalRule.templateRequirementId);
      assert.equal(withdrawnRule.sourceId, null);
      const restoreRequest = { ...request, required: true, reason: 'Restore the operational prerequisite.',
        expectedRevision: withdrawn.taskRevision, idempotencyKey: randomUUID() };
      const restoreRace = await Promise.all([sendEvidence(restoreRequest),
        sendEvidence({ ...restoreRequest, idempotencyKey: randomUUID() })]);
      assert.deepEqual(restoreRace.map(response => response.status).sort(), [200, 409]);
      await failure(restoreRace.find(response => response.status === 409)!, 409, 'revision.stale');
      const restored = await value(restoreRace.find(response => response.status === 200)!);
      assert.equal(restored.taskRevision, withdrawn.taskRevision + 1);
      assert.deepEqual(await ok(await receiptGet(request.idempotencyKey)), withdrawn);
      await blocked();
      const amendments = await db.workflowTaskEvidenceAmendment.findMany({
        where: { templateOriginId: rule.id }, orderBy: { version: 'asc' },
      });
      assert.deepEqual(amendments.map(r => [r.id, r.ruleKey, r.version, r.state]), [
        [withdrawn.ruleRevisionId, rule.ruleKey, 2, 'WITHDRAWN'],
        [restored.ruleRevisionId, rule.ruleKey, 3, 'REQUIRED'],
      ]);
      assert.equal(await db.workflowTaskEvidenceRequestKey.count({ where: { firmId, actorUserId: fixtureUser,
        idempotencyKey: { in: [rule.idempotencyKey, request.idempotencyKey, restored.idempotencyKey] } } }), 3);
      await assert.rejects(db.$executeRaw`UPDATE "WorkflowTaskEvidenceAmendment" SET reason = 'rewritten'
        WHERE id = ${withdrawn.ruleRevisionId}::uuid`, immutable);
      await assert.rejects(db.$executeRaw`DELETE FROM "WorkflowTaskEvidenceAmendment" WHERE id = ${withdrawn.ruleRevisionId}::uuid`, immutable);
      await assert.rejects(db.$executeRawUnsafe('TRUNCATE TABLE "WorkflowTaskEvidenceAmendment", "WorkflowTaskEvidenceRequestKey"'), immutable);
      await assert.rejects(db.$executeRawUnsafe('TRUNCATE TABLE "WorkflowTaskEvidenceRequestKey"'), immutable);
      const additional = { ...request, expectedRevision: (await readItem(dependentId)).revision, idempotencyKey: randomUUID() };
      const extraUrl = tasksUrl + '/' + dependentId + '/evidence';
      const onSecond = (input: object) => fetch(extraUrl, { method: 'POST',
        headers: { cookie, ...xsrf, 'content-type': 'application/json' }, body: JSON.stringify(input) });
      await failure(await onSecond(additional), 400, 'gate.blocked');
      const secondAdded = await value(await onSecond({ ...additional, required: true }));
      assert.equal(secondAdded.taskRevision, additional.expectedRevision + 1);
      const [secondRule] = (await ok(await fetch(extraUrl, { headers: { cookie } }))).rules;
      assert.deepEqual([secondRule.templateRequirementId, secondRule.templateRequirementKey, secondRule.version, secondRule.state,
        secondRule.sourceState], [null, null, 1, 'REQUIRED', 'STALE']);
      await failure(await receiptGet(additional.idempotencyKey), 400, 'gate.blocked');
      await failure(await sendEvidence({ ...request, idempotencyKey: additional.idempotencyKey }), 409, 'idempotency.conflict');
      assert.equal((await readItem(dependentId)).unmetEvidencePrerequisites, 1);
      await ok(await fetch(tasksUrl + '/' + dependentId + '/cancel', { method: 'POST',
        headers: { cookie, ...xsrf, 'content-type': 'application/json' },
        body: JSON.stringify({ expectedRevision: secondAdded.taskRevision, reason: 'Cancel this redundant review step.' }) }));
      assert.deepEqual(await value(await onSecond({ ...additional, required: true })), secondAdded);
      const closedEvidence = await ok(await fetch(extraUrl, { headers: { cookie } }));
      assert.equal(closedEvidence.canManage, false);
      await failure(await onSecond({ ...additional, idempotencyKey: randomUUID(), expectedRevision: closedEvidence.taskRevision }),
        400, 'protected-state.denied');
      // A published plan can no longer create tasks during an outage. Its earlier receipts remain readable.
      const availablePlan = await value(await preview(engagementId, chainInput));
      assert.equal(availablePlan.canExecute, true);
      const taskCount = await db.workTask.count({ where: materialityScope });
      await overdueArchive(db, materialityScope);
      const expired = await value(await preview(engagementId, chainInput));
      assert.equal(expired.canExecute, false);
      await failure(await execute({ ...chainInput, expectedPreviewDigest: expired.previewDigest,
        idempotencyKey: randomUUID() }, engagementId), 400, 'gate.blocked');
      assert.deepEqual(await value(await execute(executeInput, engagementId)), { ...result, replayed: true });
      assert.equal(await db.workTask.count({ where: materialityScope }), taskCount);
      const overdueEvidence = await evidenceGet();
      assert.equal(overdueEvidence.canManage, false);
      assert.deepEqual(await value(await sendEvidence(request)), withdrawn);
      await failure(await sendEvidence({ ...request, expectedRevision: overdueEvidence.taskRevision, idempotencyKey: randomUUID() }),
        400, 'protected-state.denied');
      assert.deepEqual(await evidenceGet(), overdueEvidence);
      await db.roleGrant.updateMany({ where: { ...materialityScope, userId: fixtureUser, capability: 'REVIEW_RESOLVE' },
        data: { revokedAt: new Date(), revokedBy: fixtureUser } });
      await failure(await sendEvidence(request), 403, 'scope.denied');
      await failure(await receiptGet(request.idempotencyKey), 403, 'scope.denied');
      assert.equal((await evidenceGet()).canManage, false);
      assert.deepEqual(await db.workflowTaskPlanEvidenceRule.findUniqueOrThrow({ where: { id: rule.id } }), rule);
    }

    await db.roleGrant.update({ where: { id: configurationGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    await failure(await execute(winner), 403, 'scope.denied');
    assert.deepEqual(await ok(await receipt(winner.idempotencyKey)), { ...executed, replayed: true });

    // A real prior task-plan receipt, not template publication alone, qualifies annual references.
    const annualUrl = `${origin}/api/ui/clients/${clientId}/annual-engagement/${matching.id}`;
    const annual = () => fetch(annualUrl, { headers: { cookie } });
    await failure(await annual(), 403, 'scope.denied');
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE',
      firmId, clientId, grantedBy: fixtureUser, reason: 'Reviewed annual preparation for this client' } });
    const annualCreation = `${origin}/api/ui/clients/${clientId}/engagement-creation`;
    const annualRead = await ok(await annual());
    assert.deepEqual(annualRead.fields, {
      serviceRoute: 'FinancialStatementAudit', serviceProfile: 'standard', periodStart: '2028-01-01', periodEnd: '2028-12-31',
      annualSourceEngagementId: matching.id, annualTemplateRevisionId: executable,
    });
    const currentTemplate = await db.workflowTemplateRevision.findUniqueOrThrow({ where: { id: executable } });
    assert.deepEqual(annualRead.taskTemplateSuggestions, [{
      templateId: currentTemplate.templateId, revisionId: executable, version: 1, name: currentTemplate.name, contentDigest: currentTemplate.contentDigest,
    }], 'An applied template from another engagement of this client must not be suggested');
    assert.deepEqual(annualRead.copiedReferences.slice(4), [
      `Published task template reference: revision ${executable}, version 1; review again before use`,
      'Prior task-plan schedule basis: 2028-03-01; do not reuse as a current deadline',
    ]);
    assert.ok(annualRead.requiresFreshWork.includes('Reviewed task template and current-period schedule'));
    const createAnnual = (suffix: string, body: object) => fetch(annualCreation + suffix, {
      method: 'POST', body: JSON.stringify(body), headers: { cookie, ...xsrf, 'content-type': 'application/json' },
    });
    const reviewBasis = (await ok(await fetch(annualCreation, { headers: { cookie } }))).reviewBasis;
    const annualRequest = { requestId: randomUUID(), reviewBasis, fields: annualRead.fields };
    const oldPreview = await value(await createAnnual('/preview', annualRequest));
    const appliedRoot = currentTemplate.templateId;
    const newAnnualId = await createWorkflowTemplateDraft(actor(partner2), {
      ...workflowTemplateDraftInput({ ...definition('Independently published annual version'), serviceRoute: 'FinancialStatementAudit' }),
      templateId: appliedRoot,
    });
    await reviewWorkflowTemplate(actor(fixtureUser), appliedRoot, newAnnualId, 1, 'Independent current version review.');
    await publishWorkflowTemplate(actor(fixtureUser), appliedRoot, newAnnualId, 2, 'Publish independent current version.');
    await failure(await createAnnual('', { ...annualRequest, reviewed: true, expectedRequestHash: oldPreview.requestHash }), 409, 'generation.stale');
    assert.equal(await db.engagementCreation.count({ where: { firmId, clientId } }), 0, 'The stale review cannot create a successor');
    const refreshed = await ok(await annual());
    assert.equal(refreshed.fields.annualTemplateRevisionId, newAnnualId);
    assert.deepEqual(refreshed.taskTemplateSuggestions.map((option: { revisionId: string; version: number }) => [option.revisionId, option.version]),
      [[newAnnualId, 2]], 'Suggest the current revision of the previously applied template, not its old revision');
    const freshRequest = { ...annualRequest, requestId: randomUUID(), fields: refreshed.fields };
    const nextPreview = await value(await createAnnual('/preview', freshRequest));
    const nextReceipt = await value(await createAnnual('', { ...freshRequest, reviewed: true, expectedRequestHash: nextPreview.requestHash }));
    assert.equal(nextReceipt.fields.annualTemplateRevisionId, newAnnualId);
    const successor = await db.engagement.findUniqueOrThrow({ where: { id: nextReceipt.engagementId } });
    assert.equal(successor.state, 'LEAD_INGESTION');
    const successorScope = { firmId, clientId, engagementId: successor.id };
    assert.deepEqual(await Promise.all([
      db.workTask.count({ where: successorScope }), db.workflowTaskPlanReceipt.count({ where: successorScope }),
      db.engagementMilestonePlan.count({ where: successorScope }), db.membership.count({ where: successorScope }),
    ]), [0, 0, 0, 0], 'A reference creates no current-year tasks, schedule, or authority');
    await archiveWorkflowTemplate(actor(fixtureUser), appliedRoot, 'Retire the applied template without rewriting history.');
    const archivedAnnual = await ok(await annual());
    assert.deepEqual(archivedAnnual.taskTemplateSuggestions, []);
    assert.equal(archivedAnnual.fields.annualTemplateRevisionId, undefined);
    assert.deepEqual(archivedAnnual.copiedReferences.slice(4), ['Prior task-plan schedule basis: 2028-03-01; do not reuse as a current deadline']);
    const historic = await db.workflowTaskPlanReceipt.findUniqueOrThrow({ where: { id: executed.receiptId } });
    assert.equal(historic.templateRevisionId, executable, 'Renewal preparation does not edit the historical receipt');
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

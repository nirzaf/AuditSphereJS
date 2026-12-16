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

test('workflow templates move from a Partner draft through independent review to a content-locked publication', { timeout: process.platform === 'win32' ? 420_000 : 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_wft').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-wft-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    delete process.env.WORKFLOW_EXPERIENCE_ENABLED;
    const server = await import('@auditsphere/server');
    const {
      db, fixtureUser, EngagementWorkflowPlanUiController, WorkflowTemplatesUiController, StaffSessionController, StaffSignInController, StaffSessionGuard,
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
    const actor = (userId: string, firm = firmId) => ({ sessionId: randomUUID(), userId, firmId: firm, generation: '1', staff: true, displayName: null, email: 'x@example.test' });
    const refused = (code: string, message?: string) => (error: unknown) => {
      assert.equal((error as { code?: string }).code, code, (error as Error).message);
      if (message) assert.equal((error as Error).message, message);
      return true;
    };

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class TemplatesModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, EngagementWorkflowPlanUiController, WorkflowTemplatesUiController], providers: [StaffSessionGuard] })(TemplatesModule);
      return TemplatesModule;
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
    const oneEngagement = await db.roleGrant.create({ data: { userId: scopedOnly, capability: 'ENGAGEMENT_READ', firmId,
      clientId, engagementId: matching.id, grantedBy: fixtureUser, reason: 'one engagement' } });
    await db.roleGrant.updateMany({ where: { userId: scopedOnly, clientId, engagementId: null },
      data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    assert.deepEqual(await engagementWorkflowTemplates(actor(scopedOnly), matching.id), [choice]);
    await assert.rejects(engagementWorkflowTemplates(actor(scopedOnly), different.id), refused('scope.denied'));
    await db.roleGrant.update({ where: { id: oneEngagement.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    await assert.rejects(engagementWorkflowTemplates(actor(scopedOnly), matching.id), refused('scope.denied'));

    // The task-only preview refuses evidence/PBC rather than returning fabricated clearance.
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
    assert.equal(previewed.previewOnly, true);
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
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const DAY = 86_400_000;
const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY;
const isoOf = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);

test('annual engagement preparation suggests the next period and creates it through the reviewed creation', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_annual').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-annual-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController, saveMilestones } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), otherFirm = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Annual firm' } });
    await db.firm.create({ data: { id: otherFirm, name: 'Other firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });
    const alpha = (await db.client.create({ data: { firmId, name: 'Alpha Trading' } })).id;
    const beta = (await db.client.create({ data: { firmId, name: 'Beta Trading' } })).id;
    const foreign = (await db.client.create({ data: { firmId: otherFirm, name: 'Foreign client' } })).id;
    const engagement = async (clientId: string, start: string, end: string, profile: string | null = ' standard ') => {
      const id = (await db.engagement.create({ data: { firmId, clientId, name: `Audit ${start}`, serviceRoute: ' StatutoryAudit ', serviceProfileId: profile, periodStart: new Date(`${start}T00:00:00Z`), periodEnd: new Date(`${end}T00:00:00Z`) } })).id;
      await db.membership.create({ data: { userId: fixtureUser, firmId, clientId, engagementId: id, role: 'APPROVER' } });
      return id;
    };
    const source = await engagement(alpha, '2025-01-01', '2025-12-31');
    const halfYear = await engagement(alpha, '2024-01-01', '2024-06-30');
    const noProfile = await engagement(alpha, '2023-01-01', '2023-12-31', null);
    const betaSource = await engagement(beta, '2025-01-01', '2025-12-31');
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, clientId: alpha, grantedBy: fixtureUser, reason: 'client-wide' } });

    const contact = (name: string, extra: Record<string, unknown> = {}) =>
      db.clientContact.create({ data: { firmId, clientId: alpha, name, email: `${name.toLowerCase().replace(/\W/g, '')}@example.test`, createdBy: fixtureUser, contactRole: 'Contact', ...extra } });
    const primary = await contact('Zara Primary', { clientPrimary: true, contactRole: 'Finance director' });
    const plain = await contact('Adam Plain', { contactRole: null, role: 'CFO_FD' });
    await contact('Inactive Person', { isActive: false });
    await contact('Future Person', { validFrom: new Date('2026-02-01T00:00:00Z') });
    await contact('Former Person', { validTo: new Date('2025-12-31T00:00:00Z') });
    const bounded = await contact('Bounded Person', { validFrom: new Date('2026-01-01T00:00:00Z'), validTo: new Date('2026-01-01T00:00:00Z'), contactRole: 'Liaison' });

    app = await NestFactory.create((() => {
      class AnnualModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(AnnualModule);
      return AnnualModule;
    })(), new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const annualUrl = (clientId: string, sourceId: string) => `${origin}/api/ui/clients/${clientId}/annual-engagement/${sourceId}`;
    const creation = `${origin}/api/ui/clients/${alpha}/engagement-creation`;
    const get = (url: string) => fetch(url, { headers: { cookie } });
    const post = (url: string, body: unknown) => fetch(url, {
      method: 'POST', body: JSON.stringify(body), headers: { cookie, 'content-type': 'application/json', 'x-xsrf-token': jar.get('XSRF-TOKEN')! },
    });

    // Without engagement read or mapping authority, milestones and mappings read as restricted.
    const first = await get(annualUrl(alpha, source));
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('cache-control'), 'no-store');
    const state = await first.json();
    assert.deepEqual(Object.keys(state), ['clientId', 'sourceEngagementId', 'sourcePeriodStart', 'sourcePeriodEnd', 'fields', 'copiedReferences',
      'requiresFreshWork', 'contactSuggestions', 'historicalMappingState', 'historicalMappings', 'taskTemplateSuggestions', 'milestoneSuggestions', 'milestoneSuggestionState']);
    const fields = { serviceRoute: 'StatutoryAudit', serviceProfile: 'standard', periodStart: '2026-01-01', periodEnd: '2026-12-31', annualSourceEngagementId: source };
    assert.deepEqual(state.fields, fields);
    assert.equal(state.clientId, alpha);
    assert.equal(state.sourcePeriodStart, '2025-01-01');
    assert.equal(state.sourcePeriodEnd, '2025-12-31');
    assert.deepEqual(state.copiedReferences, ['Client identity', 'Service route', 'Service profile', 'Prior period calendar reference']);
    assert.equal(state.requiresFreshWork.length, 10);
    assert.equal(state.requiresFreshWork[0], 'Reviewed task template and current-period schedule');
    assert.deepEqual(state.contactSuggestions, [
      { id: primary.id, name: 'Zara Primary', role: 'Finance director', primary: true },
      { id: plain.id, name: 'Adam Plain', role: 'CFO_FD', primary: false },
      { id: bounded.id, name: 'Bounded Person', role: 'Liaison', primary: false },
    ], 'only active contacts effective on the next period start, the client primary first');
    assert.equal(state.historicalMappingState, 'RESTRICTED');
    assert.deepEqual(state.historicalMappings, []);
    assert.deepEqual(state.taskTemplateSuggestions, [], 'no task plan has been applied to the source');
    assert.equal(state.milestoneSuggestionState, 'RESTRICTED');
    assert.deepEqual(state.milestoneSuggestions, []);

    // Engagement read without a plan reads as missing; fieldwork authority makes mapping references available.
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId, clientId: alpha, grantedBy: fixtureUser, reason: 'client read' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'FIELDWORK_WRITE', firmId, clientId: alpha, grantedBy: fixtureUser, reason: 'client fieldwork' } });
    const readable = await (await get(annualUrl(alpha, source))).json();
    assert.equal(readable.milestoneSuggestionState, 'MISSING');
    assert.equal(readable.historicalMappingState, 'AVAILABLE');
    assert.deepEqual(readable.historicalMappings, [], 'no approved mapping exists for the source period');

    // A saved plan projects internal targets by their offset from period end and never reuses the cutoff.
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'REVIEW_RESOLVE', firmId, clientId: alpha, grantedBy: fixtureUser, reason: 'client review' } });
    const plan = await saveMilestones({ userId: fixtureUser, firmId }, source, {
      statutoryFilingCutoff: dayNumber('2026-04-30'), fieldworkStartDate: null, draftReportDate: null, finalReportDate: null,
      adjustmentReason: null, warningOverrideReason: null,
    });
    const planned = await (await get(annualUrl(alpha, source))).json();
    assert.equal(planned.milestoneSuggestionState, 'AVAILABLE');
    assert.deepEqual(planned.milestoneSuggestions.map((m: { kind: string }) => m.kind), ['FIELDWORK_START', 'DRAFT_REPORT', 'FINAL_REPORT', 'STATUTORY_CUTOFF']);
    for (const [kind, date] of [['FIELDWORK_START', plan.fieldworkStartDate], ['DRAFT_REPORT', plan.draftReportDate], ['FINAL_REPORT', plan.finalReportDate]] as const) {
      const suggestion = planned.milestoneSuggestions.find((m: { kind: string }) => m.kind === kind);
      assert.equal(suggestion.sourceDate, date);
      assert.equal(suggestion.offsetDaysFromSourcePeriodEnd, dayNumber(date) - dayNumber('2025-12-31'));
      assert.equal(suggestion.suggestedDate, isoOf(dayNumber(date) + 365));
      assert.equal(suggestion.sourcePlanRevision, 1);
    }
    const cutoff = planned.milestoneSuggestions[3];
    assert.deepEqual(cutoff, { kind: 'STATUTORY_CUTOFF', sourceDate: '2026-04-30', offsetDaysFromSourcePeriodEnd: 120, suggestedDate: null, sourcePlanRevision: 1,
      notice: 'Enter a separately verified current-year statutory cutoff; the previous deadline is not reused.' });

    // An unsupported source, another client's source, an unknown source, an unauthorized client and a malformed id are refused.
    for (const id of [halfYear, noProfile]) {
      const response = await get(annualUrl(alpha, id));
      assert.equal(response.status, 400);
      assert.equal((await response.json()).code, 'annual.period-unsupported');
    }
    for (const id of [betaSource, randomUUID()]) {
      const response = await get(annualUrl(alpha, id));
      assert.equal(response.status, 403);
      assert.deepEqual(await response.json(), { code: 'scope.denied', message: 'Annual preparation unavailable.' });
    }
    for (const clientId of [beta, foreign]) {
      const response = await get(annualUrl(clientId, betaSource));
      assert.equal(response.status, 403);
      assert.deepEqual(await response.json(), { code: 'scope.denied', message: 'This engagement creation workspace is unavailable.' });
    }
    assert.equal((await get(annualUrl(alpha, 'not-a-guid'))).status, 404);

    // The reviewed creation accepts the suggested annual intent and refuses anything else.
    const basis = (await (await get(creation)).json()).reviewBasis;
    const request = { requestId: randomUUID(), reviewBasis: basis, fields, reviewed: false };
    const previewResponse = await post(`${creation}/preview`, request);
    assert.equal(previewResponse.status, 200);
    const { value: preview } = await previewResponse.json();
    assert.deepEqual(preview.fields, fields);
    assert.equal(preview.existingEngagementId, null);
    const refused = async (body: unknown, status: number, code: string, message: string) => {
      const response = await post(`${creation}/preview`, body);
      assert.equal(response.status, status);
      assert.deepEqual(await response.json(), { code, message });
    };
    await refused({ ...request, fields: { ...fields, periodStart: '2026-01-02' } }, 409, 'generation.stale', 'The annual reference or suggested fields changed. Refresh the source and review again.');
    await refused({ ...request, fields: { ...fields, serviceProfile: 'other' } }, 409, 'generation.stale', 'The annual reference or suggested fields changed. Refresh the source and review again.');
    await refused({ ...request, fields: { ...fields, annualSourceEngagementId: randomUUID() } }, 403, 'scope.denied', 'Annual preparation unavailable.');
    await refused({ ...request, fields: { ...fields, annualTemplateRevisionId: randomUUID() } }, 409, 'generation.stale', 'The selected annual template is no longer a current published reference. Refresh and review again.');
    await refused({ ...request, fields: { ...fields, annualSourceEngagementId: halfYear } }, 409, 'generation.stale', 'The annual reference or suggested fields changed. Refresh the source and review again.');

    // Execute locks the source and refuses a template revision whose template root is gone.
    const templatedFields = { ...fields, annualTemplateRevisionId: randomUUID() };
    const templatedId = randomUUID();
    const templatedHash = createHash('sha256').update(JSON.stringify({
      firmId, userId: fixtureUser, generation: '0', clientId: alpha, requestId: templatedId, action: 'BLOCKED_ENGAGEMENT_CREATION', fields: templatedFields,
    })).digest('hex');
    const templated = await post(creation, { requestId: templatedId, reviewBasis: basis, fields: templatedFields, reviewed: true, expectedRequestHash: templatedHash });
    assert.equal(templated.status, 409);
    assert.deepEqual(await templated.json(), { code: 'generation.stale', message: 'The selected annual template changed. Refresh and review again.' });
    assert.equal(await db.engagementCreation.count(), 0, 'nothing was created');

    const executed = await post(creation, { ...request, reviewed: true, expectedRequestHash: preview.requestHash });
    assert.equal(executed.status, 200);
    const { value: receipt } = await executed.json();
    assert.deepEqual(receipt.fields, fields, 'the receipt keeps the annual reference');
    const created = await db.engagement.findUniqueOrThrow({ where: { id: receipt.engagementId } });
    assert.equal(created.periodStart?.toISOString().slice(0, 10), '2026-01-01');
    assert.equal(created.periodEnd?.toISOString().slice(0, 10), '2026-12-31');
    assert.equal(created.serviceProfileId, 'standard');
    assert.equal(await db.engagementMilestonePlan.count({ where: { engagementId: created.id } }), 0, 'no milestone plan is copied');
    const replay = await post(creation, { ...request, reviewed: true, expectedRequestHash: preview.requestHash });
    assert.deepEqual((await replay.json()).value, receipt);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

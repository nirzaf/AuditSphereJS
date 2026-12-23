import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { OperationalMetrics } from '../../../packages/server/src/platform/observability/metrics.js';
import { sampleRepositoryBindings } from '../../../packages/server/src/platform/observability/repository-bindings.js';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const accessToken = (claims: Record<string, unknown>) =>
  `${Buffer.from('{"alg":"RS256","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.c2lnbmF0dXJl`;
const sha = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

type Item = { id: string; name: string; parentId: string; folder: boolean; content?: Buffer };

test('[AC-44] [AC-46] Microsoft 365 folders are provisioned once for each activated engagement and the PBC folder is tested', { timeout: 180_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let issuer: Server | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const tenantId = randomUUID(), runtimeClientId = randomUUID(), runtimeSecret = randomBytes(24).toString('base64url');
    const siteId = `contoso.sharepoint.com,${randomUUID()},${randomUUID()}`, driveId = `b!${randomBytes(12).toString('base64url')}`, rootFolderId = 'ROOT';
    // An in-memory SharePoint library behind the stand-in Microsoft Graph.
    const items = new Map<string, Item>([[rootFolderId, { id: rootFolderId, name: 'AuditSphere', parentId: '', folder: true }]]);
    const graph = { unavailable: false, throttle: 0, retryAfter: null as string | null, throttleAt: null as null | 'token' | 'probe', failUploadUnder: null as string | null, requests: 0, wireRequests: 0, roles: ['Sites.Selected'], siteForbidden: false };
    let leaseHold: { entered: () => void; release: Promise<void> } | null = null;
    const parentName = (id: string) => items.get(items.get(id)?.parentId ?? '')?.name;
    const childOf = (parentId: string, name: string) => [...items.values()].find(item => item.parentId === parentId && item.name === name);
    const view = (item: Item) => ({ id: item.id, name: item.name, size: item.content?.length ?? 0, parentReference: { driveId, id: item.parentId },
      ...(item.folder ? { folder: { childCount: 0 } } : { file: {} }) });
    issuer = createServer(async (request, response) => {
      graph.wireRequests++;
      const url = new URL(request.url ?? '/', 'http://graph');
      const json = (status: number, value: unknown) => response.writeHead(status, { 'content-type': 'application/json', 'request-id': randomUUID() }).end(JSON.stringify(value));
      let body = Buffer.alloc(0);
      for await (const chunk of request) body = Buffer.concat([body, chunk as Buffer]);
      if ((graph.throttleAt === 'token' && url.pathname.endsWith('/token')) ||
          (graph.throttleAt === 'probe' && request.method === 'PUT')) {
        graph.throttleAt = null;
        if (graph.retryAfter) response.setHeader('Retry-After', graph.retryAfter);
        return json(503, {});
      }
      if (leaseHold && request.method === 'POST' && url.pathname === `/${tenantId}/oauth2/v2.0/token`) {
        const hold = leaseHold; leaseHold = null;
        hold.entered();
        await hold.release;
      }
      if (request.method === 'POST' && url.pathname === `/${tenantId}/oauth2/v2.0/token`) {
        const form = new URLSearchParams(body.toString('utf8'));
        if (form.get('client_id') !== runtimeClientId || form.get('client_secret') !== runtimeSecret || form.get('grant_type') !== 'client_credentials') return json(401, {});
        return json(200, { access_token: accessToken({ tid: tenantId, aud: 'https://graph.microsoft.com', appid: runtimeClientId, roles: graph.roles, exp: Math.floor(Date.now() / 1000) + 600 }) });
      }
      if (!url.pathname.startsWith(`/v1.0/drives/${encodeURIComponent(driveId)}/items/`)) return json(404, {});
      if (request.headers.authorization?.startsWith('Bearer ') !== true) return json(401, {});
      if (graph.siteForbidden) return json(403, { error: { code: 'accessDenied' } });
      graph.requests++;
      if (graph.unavailable) return json(500, {});
      if (graph.throttle > 0) {
        graph.throttle--;
        if (graph.retryAfter) response.setHeader('Retry-After', graph.retryAfter);
        return json(429, {});
      }
      const rest = url.pathname.slice(`/v1.0/drives/${encodeURIComponent(driveId)}/items/`.length);
      const byPath = /^([^/:]+):\/([^:]+):(\/content)?$/.exec(rest);
      if (byPath) {
        const parentId = decodeURIComponent(byPath[1]!), name = decodeURIComponent(byPath[2]!);
        const parent = items.get(parentId);
        if (!parent?.folder) return json(404, {});
        if (request.method === 'GET' && !byPath[3]) { const found = childOf(parentId, name); return found ? json(200, view(found)) : json(404, {}); }
        if (request.method === 'PUT' && byPath[3]) {
          if (graph.failUploadUnder !== null && parentName(parentId) === graph.failUploadUnder) return json(500, {});
          const file: Item = { id: randomUUID(), name, parentId, folder: false, content: body };
          items.set(file.id, file);
          return json(201, view(file));
        }
        return json(405, {});
      }
      const children = /^([^/]+)\/children$/.exec(rest);
      if (children && request.method === 'POST') {
        const parentId = decodeURIComponent(children[1]!);
        const input = JSON.parse(body.toString('utf8')) as { name: string; folder: object; '@microsoft.graph.conflictBehavior': string };
        if (!items.get(parentId)?.folder) return json(404, {});
        if (input['@microsoft.graph.conflictBehavior'] !== 'fail' || !input.folder) return json(400, {});
        if (childOf(parentId, input.name)) return json(409, {});
        const folder: Item = { id: randomUUID(), name: input.name, parentId, folder: true };
        items.set(folder.id, folder);
        return json(201, view(folder));
      }
      const content = /^([^/]+)\/content$/.exec(rest);
      if (content && request.method === 'GET') {
        const file = items.get(decodeURIComponent(content[1]!));
        return file?.content ? response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(file.content) : json(404, {});
      }
      const single = /^([^/]+)$/.exec(rest);
      if (single && request.method === 'DELETE') {
        items.delete(decodeURIComponent(single[1]!));
        return response.writeHead(204).end();
      }
      return json(404, {});
    });
    await new Promise<void>(done => issuer!.listen(0, '127.0.0.1', done));
    const address = issuer.address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;

    const uri = container.getConnectionUri();
    const env = {
      ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, NOTIFICATION_PROVIDER: 'disabled',
      M365_TENANT_ID: tenantId, M365_CLIENT_ID: runtimeClientId, M365_CLIENT_SECRET: runtimeSecret, ENTRA_WEB_CLIENT_ID: randomUUID(),
      M365_SELECTED_SITE_NEGATIVE_CONTROL_URL: 'https://contoso.sharepoint.com/sites/Unrelated', M365_GRAPH_ROOT: origin, ENTRA_WEB_AUTHORITY_ROOT: origin,
    };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, WorkspaceProvisioningService, SystemClock, microsoftGraph, folderName, steClientName, steEngagementName, PROVISION_WORKSPACE, workspaceAdministration, reviewWorkspaceTarget,
      provisionWorkspaceTarget, SelectedResourcesUiController, StaffSessionGuard, createStaffSession, staffXsrfToken, operationStatus } = await import('@auditsphere/server');
    const provisioning = (now?: () => Date, transport?: typeof fetch) =>
      new WorkspaceProvisioningService(db, now ? { now } : new SystemClock(), transport ? { fetch: transport } : microsoftGraph);
    const provisionPendingWorkspaces = (environment: NodeJS.ProcessEnv, dependencies: { fetch?: typeof fetch } = {}, now?: () => Date) =>
      provisioning(now, dependencies.fetch).provisionPending(environment);
    disconnect = () => db.$disconnect();

    // Folder names follow the source rules exactly.
    assert.equal(folderName(' Acme: Trading / "Qatar" ', 'ABCDEF12-0000-4000-8000-000000000000'), 'Acme Trading Qatar (abcdef12)');
    assert.equal(folderName('...', randomUUID()).startsWith('Folder ('), true);
    assert.equal(steClientName({ id: randomUUID(), name: 'Plain', legalName: 'Legal Name LLC', commercialName: 'Brand & Co.' }), 'Brand Co');
    const t0 = new Date('2026-01-01T00:00:00Z'), t1 = new Date('2026-02-01T00:00:00Z');
    const first = { id: randomUUID(), serviceRoute: 'Statutory audit', periodEnd: new Date('2026-12-31'), createdAt: t0 };
    const later = { id: randomUUID(), serviceRoute: 'Tax review', periodEnd: new Date('2026-12-31'), createdAt: t1 };
    const sameRoute = { id: 'ffffffff-0000-4000-8000-000000000000', serviceRoute: 'statutory AUDIT', periodEnd: new Date('2026-06-30'), createdAt: t1 };
    assert.equal(steEngagementName(first, [later, sameRoute]), '2026');
    assert.equal(steEngagementName(later, [first, sameRoute]), '2026 - Tax review');
    assert.equal(steEngagementName(sameRoute, [first, later]), '2026 - statutory AUDIT (ffffffff)');
    assert.equal(steEngagementName({ ...first, periodEnd: null }, [first]), 'Engagement');

    // Nothing runs until the selected-site check is configured.
    assert.deepEqual(await provisionPendingWorkspaces({ ...env, M365_SELECTED_SITE_NEGATIVE_CONTROL_URL: '' }), { queued: 0, completed: 0, failed: 0, retried: 0 });

    const firmId = randomUUID(), partnerId = randomUUID(), adminId = randomUUID(), now = new Date('2026-12-16T08:00:00Z');
    await db.firm.create({ data: { id: firmId, name: 'Provisioning Firm' } });
    await db.user.createMany({ data: [
      { id: partnerId, email: `partner-${partnerId}@example.test`, role: 'APPROVER' },
      { id: adminId, email: `admin-${adminId}@example.test`, role: 'ADMIN' },
    ] });
    // Activation authority is rechecked by the automatic provisioning worker before it publishes.
    await db.roleGrant.createMany({ data: ['RISK_PARTNER_CLEAR', 'LIFECYCLE_COMMAND'].map(capability => ({
      userId: partnerId, capability, firmId, grantedBy: adminId, grantedAt: now, reason: 'Partner activation authority fixture' })) });
    const seedClient = async (name: string, decision = 'Accepted') => {
      const clientId = randomUUID(), decisionId = randomUUID();
      await db.client.create({ data: { id: clientId, firmId, name, legalName: name } });
      await db.clientAcceptanceDecision.create({ data: { id: decisionId, firmId, clientId, decision, serviceRoute: 'Statutory audit', generation: 1n,
        path: 'NEW_CLIENT', decidedByUserId: partnerId, decidedAt: now } });
      await db.clientWorkspace.create({ data: { id: randomUUID(), firmId, clientId, acceptanceDecisionId: decisionId, purpose: 'PRIMARY',
        logicalKey: `client-workspace/${firmId}/${clientId}`, createdAt: now } });
      return { clientId, decisionId };
    };
    const seedEngagement = async (owner: { clientId: string; decisionId: string }, serviceRoute: string, createdAt: Date, activate = true, actorId = partnerId) => {
      const engagementId = randomUUID();
      await db.engagement.create({ data: { id: engagementId, firmId, clientId: owner.clientId, name: `${serviceRoute} 2026`, serviceRoute,
        periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), createdAt, state: 'PORTAL_ACTIVE_PLANNING' } });
      if (!activate) return engagementId;
      await db.engagementActivation.create({ data: { id: randomUUID(), firmId, clientId: owner.clientId, engagementId, actorId, actorGeneration: '0',
        requestId: randomUUID(), requestHash: sha(engagementId), reviewBasis: sha(`basis-${engagementId}`), acceptanceDecisionId: owner.decisionId,
        acceptancePath: 'NEW_CLIENT', clientGeneration: 1n, engagementGeneration: 1, resultGeneration: 2, activatedAt: createdAt, evidence: {} } });
      await db.membership.create({ data: { userId: actorId, firmId, clientId: owner.clientId, engagementId, role: 'APPROVER' } });
      return engagementId;
    };
    const acme = await seedClient('Acme Trading W.L.L.');
    const audit = await seedEngagement(acme, 'Statutory audit', t0);

    // Activated, but no working site yet: nothing is queued.
    assert.equal((await provisionPendingWorkspaces(env)).queued, 0);

    const connectionId = randomUUID(), clientTemplateId = randomUUID(), engagementTemplateId = randomUUID();
    await db.m365ConnectionRevision.create({ data: { id: connectionId, firmId, revision: 1n, tenantId, loginClientIdReference: 'configuration:ENTRA_WEB_CLIENT_ID',
      runtimeCredentialReference: 'configuration:M365_CLIENT_ID', state: 'ACTIVE', consentState: 'VERIFIED', createdByUserId: adminId, approvedByUserId: adminId,
      createdAt: now, verifiedAt: now, activatedAt: now } });
    const steClient = '{"nodes":[]}';
    const steEngagement = '{"nodes":[{"key":"admin","name":"01_Administration & Planning"},{"key":"pbc","name":"02_Trial Balance & Schedules"},{"key":"fieldwork","name":"03_Fieldwork & Testing"},{"key":"drafts","name":"04_Drafts & Deliverables"},{"key":"archive","name":"05_Final Signed Archive"}]}';
    await db.m365FolderTemplateVersion.createMany({ data: [
      { id: clientTemplateId, firmId, purpose: 'CLIENT_WORKSPACE', version: 1n, manifestJson: steClient, manifestDigest: sha(steClient), createdByUserId: adminId, createdAt: now, approvedByUserId: adminId, approvedAt: now },
      { id: engagementTemplateId, firmId, purpose: 'ENGAGEMENT_WORKSPACE', version: 1n, manifestJson: steEngagement, manifestDigest: sha(steEngagement), createdByUserId: adminId, createdAt: now, approvedByUserId: adminId, approvedAt: now },
    ] });
    await db.m365FirmWorkspaceConfiguration.create({ data: { id: randomUUID(), firmId, connectionRevisionId: connectionId, tenantId, siteId, driveId, rootFolderId,
      displayUrl: 'https://contoso.sharepoint.com/sites/Audit', accessProfile: 'APP_MEDIATED', folderTemplateVersionId: clientTemplateId, defaultForFutureClients: true, createdAt: now } });

    // A provider can defer retry beyond our five-minute claim lease.
    const { summary } = await import('../../../packages/server/src/modules/microsoft365/operation-discovery.js');
    let clock = new Date('2026-12-16T09:00:00Z');
    graph.throttle = 1;
    graph.retryAfter = '900';
    assert.deepEqual(await provisionPendingWorkspaces(env, {}, () => clock), { queued: 1, completed: 0, failed: 0, retried: 1 });
    assert.deepEqual(await provisionPendingWorkspaces(env, {}, () => clock), { queued: 0, completed: 0, failed: 0, retried: 0 });
    graph.retryAfter = null;
    const currentOperation = () => db.backgroundOperation.findFirstOrThrow({ where: { firmId, engagementId: audit, type: PROVISION_WORKSPACE } });
    const waiting = await currentOperation();
    assert.equal(summary(waiting).nextAttemptAt?.toISOString(), '2026-12-16T09:15:00.000Z');
    assert.equal(waiting.updatedAt.toISOString(), '2026-12-16T09:00:00.000Z');
    const wiresBeforeWait = graph.wireRequests;
    clock = new Date('2026-12-16T09:14:59.999Z');
    assert.deepEqual(await provisionPendingWorkspaces(env, {}, () => clock), { queued: 0, completed: 0, failed: 0, retried: 0 });
    assert.equal(graph.wireRequests, wiresBeforeWait);
    clock = new Date('2026-12-16T09:15:00Z');
    graph.throttleAt = 'token';
    graph.retryAfter = new Date('2026-12-16T09:25:00Z').toUTCString();
    assert.deepEqual(await provisionPendingWorkspaces(env, {}, () => clock), { queued: 0, completed: 0, failed: 0, retried: 1 });
    assert.equal(summary(await currentOperation()).nextAttemptAt?.toISOString(), '2026-12-16T09:25:00.000Z');
    assert.equal(graph.wireRequests, wiresBeforeWait + 1);
    clock = new Date('2026-12-16T09:25:00Z');
    graph.throttleAt = 'probe';
    graph.retryAfter = '1';
    assert.deepEqual(await provisionPendingWorkspaces(env, {}, () => clock), { queued: 0, completed: 0, failed: 0, retried: 1 });
    assert.equal(summary(await currentOperation()).nextAttemptAt?.toISOString(), '2026-12-16T09:30:00.000Z');
    assert.equal(await db.m365RepositoryBinding.count({ where: { firmId, engagementId: audit } }), 0);
    const beforeRecovery = items.size;
    graph.retryAfter = null;
    clock = new Date('2026-12-16T09:30:00Z');
    assert.deepEqual(await provisionPendingWorkspaces(env, {}, () => clock), { queued: 0, completed: 1, failed: 0, retried: 0 });

    const clientFolder = childOf(rootFolderId, 'Acme Trading W.L.L');
    assert.ok(clientFolder?.folder);
    const yearFolder = childOf(clientFolder.id, '2026');
    assert.ok(yearFolder?.folder);
    assert.deepEqual([...items.values()].filter(item => item.parentId === yearFolder.id).map(item => item.name).sort(),
      ['01_Administration & Planning', '02_Trial Balance & Schedules', '03_Fieldwork & Testing', '04_Drafts & Deliverables', '05_Final Signed Archive']);
    assert.equal([...items.values()].filter(item => !item.folder).length, 0, 'the disposable probe file is deleted');
    const pbcFolder = childOf(yearFolder.id, '02_Trial Balance & Schedules')!;

    const workspace = await db.clientWorkspace.findFirstOrThrow({ where: { firmId, clientId: acme.clientId } });
    assert.equal(workspace.state, 'READY');
    assert.equal(workspace.remoteItemId, clientFolder.id);
    assert.equal(workspace.driveId, driveId);
    assert.equal(workspace.connectionRevisionId, connectionId);
    assert.equal(workspace.revision, 2n);
    const binding = await db.m365RepositoryBinding.findFirstOrThrow({ where: { firmId, engagementId: audit } });
    assert.equal(binding.rootFolderId, pbcFolder.id);
    assert.equal(binding.engagementFolderId, yearFolder.id);
    assert.equal(binding.healthStatus, 'VERIFIED');
    assert.equal(binding.observedAccess, 'read-write');
    const checkBindings = async (client: Parameters<typeof sampleRepositoryBindings>[0], total: number, failed: number, drifted: number) => {
      const registry = new OperationalMetrics(false);
      const requests = graph.wireRequests;
      try {
        await sampleRepositoryBindings(client, registry);
        const text = registry.render();
        assert.equal(graph.wireRequests, requests);
        for (const value of [tenantId, firmId, driveId, siteId, audit, binding.id, pbcFolder.id, 'probe-upload-500'])
          assert.ok(!text.includes(value), 'Metrics must not expose repository or provider identifiers');
        assert.deepEqual(text.split('\n').filter(line => line.startsWith('auditsphere_repository_bindings{')), [
          `auditsphere_repository_bindings{condition="total"} ${total}`,
          `auditsphere_repository_bindings{condition="failed"} ${failed}`,
          `auditsphere_repository_bindings{condition="drifted"} ${drifted}`,
          'auditsphere_repository_bindings{condition="future_test"} 0',
        ]);
        assert.ok(text.includes(`auditsphere_binding_oldest_verified_timestamp_seconds ${binding.testedAt.getTime() / 1000}\n`));
      } finally { registry.close(); }
    };
    await checkBindings(db, 1, 0, 0);
    const permissions = binding.testedPermissions as { operations: string[]; diagnostic: string; bindingSha256: string };
    assert.deepEqual(permissions.operations, ['PBC_UPLOAD', 'PBC_READBACK']);
    assert.equal(permissions.diagnostic, 'upload-readback-delete-succeeded');
    assert.match(permissions.bindingSha256, /^[0-9a-f]{64}$/);
    const operation = await db.backgroundOperation.findFirstOrThrow({ where: { firmId, engagementId: audit, type: PROVISION_WORKSPACE } });
    assert.equal(operation.state, 'COMPLETED');
    assert.equal(operation.attemptCount, 4);
    assert.equal(operation.id, waiting.id);
    assert.equal(operation.providerRetryAt, null);
    assert.equal(items.size, beforeRecovery, 'recovery reuses the remote folders created before the probe throttle');
    const events = await db.m365AdministrationEvent.findMany({ where: { firmId }, orderBy: { createdAt: 'asc' } });
    assert.deepEqual(events.map(event => [event.operation, event.actorUserId, event.newState]),
      [['CLIENT_WORKSPACE_PROVISIONED', partnerId, 'READY'], ['PBC_REPOSITORY_VERIFIED', partnerId, 'VERIFIED']]);

    // A second engagement of the same year gets its route; its PBC test fails, which is recorded rather than hidden.
    const tax = await seedEngagement(acme, 'Tax review', t1);
    const folderCount = items.size;
    const before = graph.requests;
    graph.failUploadUnder = '2026 - Tax review';
    assert.deepEqual(await provisionPendingWorkspaces(env, {}, () => clock), { queued: 1, completed: 1, failed: 0, retried: 0 });
    assert.ok(graph.requests > before);
    assert.equal(items.size, folderCount + 6, 'the client folder is reused and only the new engagement tree is created');
    const taxBinding = await db.m365RepositoryBinding.findFirstOrThrow({ where: { firmId, engagementId: tax } });
    assert.equal(taxBinding.healthStatus, 'FAILED');
    await checkBindings(db, 2, 1, 0);
    // Only the current active revision counts. Roll back the synthetic rotation.
    const rollback = new Error('End binding observation');
    await assert.rejects(db.$transaction(async tx => {
      const original = await tx.m365ConnectionRevision.findUniqueOrThrow({ where: { id: connectionId } });
      await tx.m365ConnectionRevision.create({ data: { ...original, id: randomUUID(), revision: 2n, state: 'DRAFT' } });
      await checkBindings(tx, 2, 1, 0);
      await tx.m365ConnectionRevision.create({ data: { ...original, id: randomUUID(), revision: 3n } });
      await checkBindings(tx, 2, 1, 2);
      throw rollback;
    }), error => error === rollback);
    await checkBindings(db, 2, 1, 0);
    assert.equal(taxBinding.observedAccess, 'none');
    assert.deepEqual((taxBinding.testedPermissions as { operations: string[] }).operations, []);
    assert.equal((taxBinding.testedPermissions as { diagnostic: string }).diagnostic, 'probe-upload-500');
    assert.equal((await db.m365AdministrationEvent.count({ where: { firmId, operation: 'CLIENT_WORKSPACE_PROVISIONED' } })), 1, 'the ready workspace is not provisioned again');
    assert.equal((await db.m365AdministrationEvent.count({ where: { firmId, operation: 'PBC_REPOSITORY_TEST_FAILED' } })), 1);
    graph.failUploadUnder = null;

    // Another client with the same display name never shares the first client's folder.
    const twin = await seedClient('Acme Trading W.L.L.');
    await seedEngagement(twin, 'Statutory audit', t1);
    assert.deepEqual(await provisionPendingWorkspaces(env, {}, () => clock), { queued: 1, completed: 1, failed: 0, retried: 0 });
    const twinWorkspace = await db.clientWorkspace.findFirstOrThrow({ where: { firmId, clientId: twin.clientId } });
    assert.equal(items.get(twinWorkspace.remoteItemId!)!.name, `Acme Trading W.L.L (${twin.clientId.replaceAll('-', '').slice(0, 8)})`);
    assert.notEqual(twinWorkspace.remoteItemId, clientFolder.id);

    // A client whose recorded decision is not an acceptance is refused for good, and the reason is kept on its workspace.
    const declined = await seedClient('Declined Holdings', 'Declined');
    await seedEngagement(declined, 'Statutory audit', t1);
    const foldersBefore = items.size;
    assert.deepEqual(await provisionPendingWorkspaces(env, {}, () => clock), { queued: 1, completed: 0, failed: 1, retried: 0 });
    assert.equal(items.size, foldersBefore, 'nothing is created in Microsoft for a refused client');
    const declinedWorkspace = await db.clientWorkspace.findFirstOrThrow({ where: { firmId, clientId: declined.clientId } });
    assert.equal(declinedWorkspace.state, 'WAITING_FOR_INTEGRATION');
    assert.equal(declinedWorkspace.lastErrorCode, 'client-not-accepted');
    const declinedOperation = await db.backgroundOperation.findFirstOrThrow({ where: { firmId, clientId: declined.clientId, type: PROVISION_WORKSPACE } });
    assert.equal(declinedOperation.state, 'FAILED');
    assert.equal(declinedOperation.errorCode, 'client-not-accepted');

    // A later pass queues nothing new and creates no second tree.
    const settled = items.size;
    clock = new Date(clock.getTime() + 60 * 60 * 1000);
    assert.deepEqual(await provisionPendingWorkspaces(env, {}, () => clock), { queued: 0, completed: 0, failed: 0, retried: 0 });
    assert.equal(items.size, settled);

    // The tested target and the binding are retained as recorded.
    await assert.rejects(db.m365RepositoryBinding.update({ where: { id: binding.id }, data: { rootFolderId: 'ELSEWHERE' } }));
    await assert.rejects(db.m365RepositoryBinding.delete({ where: { id: binding.id } }));
    await assert.rejects(db.clientWorkspace.update({ where: { id: workspace.id }, data: { remoteItemId: null } }), 'a ready workspace keeps its folder');
    await assert.rejects(db.clientWorkspace.update({ where: { id: twinWorkspace.id }, data: { remoteItemId: clientFolder.id } }), 'one folder belongs to one client');

    // The administrator's workspace page: only the firm-wide Administrator reads it, and each target is reviewed before provisioning.
    await db.roleGrant.create({ data: { userId: adminId, capability: 'PRACTICE_MANAGE', firmId, grantedBy: adminId, reason: 'test' } });
    const admin = { userId: adminId, firmId, generation: '0' }, partner = { userId: partnerId, firmId, generation: '0' };
    const refusedWith = async (work: Promise<unknown>, code: string, message?: string) => {
      const error = await work.then(() => null, (caught: unknown) => caught as { code?: string; message?: string });
      assert.equal(error?.code, code, `expected ${code}, got ${error?.code}: ${error?.message}`);
      if (message) assert.equal(error?.message, message);
    };
    await refusedWith(workspaceAdministration(partner, 0, env), 'scope.denied');
    await refusedWith(reviewWorkspaceTarget(partner, acme.clientId, false), 'scope.denied');
    await refusedWith(workspaceAdministration(admin, -1, env), 'request.invalid');
    const listed = await workspaceAdministration(admin, 0, env);
    assert.equal(listed.providerConfigured, true);
    assert.equal(listed.workspace.hasMore, false);
    assert.equal(listed.workspace.clients.length, 3);
    const acmeRow = listed.workspace.clients.find(row => row.clientId === acme.clientId)!;
    assert.equal(acmeRow.workspaceState, 'READY');
    assert.deepEqual(acmeRow.engagements.map(row => [row.engagementId, row.label, row.bindingState]),
      [[audit, 'Statutory audit 2026-12-31', 'VERIFIED'], [tax, 'Tax review 2026-12-31', 'FAILED']]);
    assert.equal(listed.workspace.clients.find(row => row.clientId === declined.clientId)!.lastErrorCode, 'client-not-accepted');
    assert.equal((await workspaceAdministration(admin, 0, { ...env, M365_SELECTED_SITE_NEGATIVE_CONTROL_URL: '' })).providerConfigured, false);

    const declinedReview = await reviewWorkspaceTarget(admin, declined.clientId, false);
    assert.equal(declinedReview.eligible, false);
    assert.equal(declinedReview.requiredAction, 'Complete an Accepted client decision before provisioning.');

    const beacon = await seedClient('Beacon Logistics');
    const beaconAudit = await seedEngagement(beacon, 'Statutory audit', t1, false);
    const early = await reviewWorkspaceTarget(admin, beaconAudit, true);
    assert.equal(early.eligible, false);
    assert.equal(early.requiredAction, 'Provision the client workspace first.');
    assert.equal(early.currentState, 'NOT_PROVISIONED');
    assert.equal(early.name, 'Beacon Logistics · Statutory audit · 2026-12-31');
    await refusedWith(provisionWorkspaceTarget(admin, { targetId: beaconAudit, engagement: true, reviewToken: early.reviewToken, reason: 'Set up' }, env),
      'gate.blocked', 'Provision the client workspace first.');

    let clientReview = await reviewWorkspaceTarget(admin, beacon.clientId, false);
    assert.deepEqual([clientReview.kind, clientReview.name, clientReview.currentState, clientReview.eligible, clientReview.driveId, clientReview.clientTemplateId],
      ['CLIENT', 'Beacon Logistics', 'WAITING_FOR_INTEGRATION', true, driveId, clientTemplateId]);
    await refusedWith(provisionWorkspaceTarget(admin, { targetId: beacon.clientId, engagement: false, reviewToken: clientReview.reviewToken, reason: '  ' }, env), 'review.required');
    await refusedWith(provisionWorkspaceTarget(admin, { targetId: beacon.clientId, engagement: false, reviewToken: sha('other'), reason: 'Set up' }, env), 'revision.stale');
    await refusedWith(provisionWorkspaceTarget(partner, { targetId: beacon.clientId, engagement: false, reviewToken: clientReview.reviewToken, reason: 'Set up' }, env), 'scope.denied');
    await refusedWith(provisionWorkspaceTarget(admin, { targetId: beacon.clientId, engagement: false, reviewToken: clientReview.reviewToken, reason: 'Set up' },
      { ...env, M365_SELECTED_SITE_NEGATIVE_CONTROL_URL: '' }), 'gate.blocked', 'The selected-site credential is not configured on this server.');

    // A Microsoft refusal is recorded on the workspace and the next review sees the change.
    graph.unavailable = true;
    await refusedWith(provisionWorkspaceTarget(admin, { targetId: beacon.clientId, engagement: false, reviewToken: clientReview.reviewToken, reason: 'Set up' }, env),
      'gate.blocked', 'SharePoint did not accept the client workspace. Check the selected-site grant and try again.');
    graph.unavailable = false;
    const blocked = await db.clientWorkspace.findFirstOrThrow({ where: { firmId, clientId: beacon.clientId } });
    assert.deepEqual([blocked.state, blocked.lastErrorCode], ['BLOCKED_CONFIGURATION', 'provider-request-failed']);
    await refusedWith(provisionWorkspaceTarget(admin, { targetId: beacon.clientId, engagement: false, reviewToken: clientReview.reviewToken, reason: 'Set up' }, env), 'revision.stale');

    clientReview = await reviewWorkspaceTarget(admin, beacon.clientId, false);
    assert.equal(clientReview.currentState, 'BLOCKED_CONFIGURATION');
    const createdClient = await provisionWorkspaceTarget(admin, { targetId: beacon.clientId, engagement: false, reviewToken: clientReview.reviewToken, reason: 'Set up' }, env);
    assert.deepEqual([createdClient.state, createdClient.message], ['READY', 'Client workspace created in the approved SharePoint site.']);
    const beaconFolder = childOf(rootFolderId, 'Beacon Logistics')!;
    const beaconWorkspace = await db.clientWorkspace.findFirstOrThrow({ where: { firmId, clientId: beacon.clientId } });
    assert.deepEqual([beaconWorkspace.state, beaconWorkspace.remoteItemId, beaconWorkspace.lastErrorCode], ['READY', beaconFolder.id, null]);
    clientReview = await reviewWorkspaceTarget(admin, beacon.clientId, false);
    assert.equal((await provisionWorkspaceTarget(admin, { targetId: beacon.clientId, engagement: false, reviewToken: clientReview.reviewToken, reason: 'Again' }, env)).message,
      'The client workspace is already provisioned.');

    const beforeArchive = await reviewWorkspaceTarget(admin, beaconAudit, true);
    const wireBeforeArchive = graph.wireRequests;
    await db.client.update({ where: { id: beacon.clientId }, data: { status: 'ARCHIVED',
      lifecycleEvents: { create: { revision: 1n, eventKind: 'ARCHIVED', actorId: adminId, occurredAt: clock } } } });
    for (const prior of [clientReview, beforeArchive]) {
      const engagement = prior.kind === 'ENGAGEMENT';
      const targetId = prior.targetId;
      const blocked = await reviewWorkspaceTarget(admin, targetId, engagement);
      assert.equal(blocked.eligible, false);
      assert.match(blocked.requiredAction, /archived/i);
      const confirm = (reviewToken: string) => provisionWorkspaceTarget(admin, { targetId, engagement, reviewToken, reason: 'Review' }, env);
      await refusedWith(confirm(prior.reviewToken), 'revision.stale');
      await refusedWith(confirm(blocked.reviewToken), 'gate.blocked');
    }
    await db.client.update({ where: { id: beacon.clientId }, data: { status: 'ACTIVE',
      lifecycleEvents: { create: { revision: 2n, eventKind: 'RESTORED', actorId: adminId, occurredAt: clock } } } });
    await refusedWith(provisionWorkspaceTarget(admin, { targetId: beaconAudit, engagement: true,
      reviewToken: beforeArchive.reviewToken, reason: 'Review' }, env), 'revision.stale');
    assert.equal(graph.wireRequests, wireBeforeArchive);
    const engagementReview = await reviewWorkspaceTarget(admin, beaconAudit, true);
    assert.deepEqual([engagementReview.eligible, engagementReview.engagementTemplateId], [true, engagementTemplateId]);
    const verified = await provisionWorkspaceTarget(admin, { targetId: beaconAudit, engagement: true, reviewToken: engagementReview.reviewToken, reason: 'PBC intake' }, env);
    assert.deepEqual([verified.state, verified.message, verified.diagnosticCode],
      ['VERIFIED', 'Engagement PBC repository created and verified with a disposable upload and exact read-back.', null]);
    const beaconBinding = await db.m365RepositoryBinding.findFirstOrThrow({ where: { firmId, engagementId: beaconAudit } });
    assert.equal(beaconBinding.id, verified.workspaceOrBindingId);
    assert.equal(beaconBinding.rootFolderId, childOf(childOf(beaconFolder.id, '2026')!.id, '02_Trial Balance & Schedules')!.id);
    assert.equal((await reviewWorkspaceTarget(admin, beaconAudit, true)).currentState, 'VERIFIED');
    assert.equal([...items.values()].filter(item => !item.folder).length, 0, 'the disposable probe file is deleted');
    const adminEvents = await db.m365AdministrationEvent.findMany({ where: { firmId, actorUserId: adminId }, orderBy: { createdAt: 'asc' } });
    assert.deepEqual(adminEvents.map(event => [event.operation, event.newState, event.reason]), [
      ['CLIENT_WORKSPACE_PROVISION_FAILED', 'BLOCKED_CONFIGURATION', 'Set up'], ['CLIENT_WORKSPACE_PROVISIONED', 'READY', 'Set up'],
      ['PBC_REPOSITORY_VERIFIED', 'VERIFIED', 'PBC intake'],
    ]);

    // A site that the selected-site grant does not cover is refused without creating a folder or binding.
    const unassigned = await seedClient('Unassigned Site Client');
    const unassignedAudit = await seedEngagement(unassigned, 'Statutory audit', t1);
    graph.siteForbidden = true;
    assert.deepEqual(await provisionPendingWorkspaces(env, {}, () => clock), { queued: 1, completed: 0, failed: 1, retried: 0 });
    const unassignedOp = await db.backgroundOperation.findFirstOrThrow({ where: { firmId, engagementId: unassignedAudit, type: PROVISION_WORKSPACE } });
    assert.deepEqual([unassignedOp.state, unassignedOp.errorCode], ['FAILED', 'selected-site-access-denied']);
    assert.equal(await db.m365RepositoryBinding.count({ where: { firmId, engagementId: unassignedAudit } }), 0);
    const unassignedWorkspace = await db.clientWorkspace.findFirstOrThrow({ where: { firmId, clientId: unassigned.clientId } });
    assert.deepEqual([unassignedWorkspace.state, unassignedWorkspace.remoteItemId, unassignedWorkspace.lastErrorCode],
      ['WAITING_FOR_INTEGRATION', null, 'selected-site-access-denied']);
    assert.equal(childOf(rootFolderId, 'Unassigned Site Client'), undefined);
    const unassignedReview = await reviewWorkspaceTarget(admin, unassigned.clientId, false);
    assert.equal(unassignedReview.eligible, true);
    await refusedWith(provisionWorkspaceTarget(admin, { targetId: unassigned.clientId, engagement: false, reviewToken: unassignedReview.reviewToken,
      reason: 'Unassigned site refusal' }, env), 'gate.blocked', 'SharePoint did not accept the client workspace. Check the selected-site grant and try again.');
    const unassignedBlocked = await db.clientWorkspace.findFirstOrThrow({ where: { firmId, clientId: unassigned.clientId } });
    assert.deepEqual([unassignedBlocked.state, unassignedBlocked.remoteItemId, unassignedBlocked.lastErrorCode],
      ['BLOCKED_CONFIGURATION', null, 'selected-site-access-denied']);
    assert.equal(childOf(rootFolderId, 'Unassigned Site Client'), undefined);
    graph.siteForbidden = false;

    // Exercise the four literal HTTP route identities through a real staff session and loopback Graph.
    const provisionHttpClient = await seedClient('Fictional HTTP Route Fixture');
    const provisionHttpEngagement = await seedEngagement(provisionHttpClient, 'Statutory audit', t1, false);
    const { sessionToken } = await createStaffSession(adminId);
    const xsrf = staffXsrfToken(sessionToken);
    const headers = { cookie: 'auditsphere_session=' + sessionToken + '; XSRF-TOKEN=' + xsrf, 'x-xsrf-token': xsrf };
    class ProvisioningHttpModule {}
    const { StaffSessionController, StaffSignInController, InstallationSetupController, PortfolioUiController,
      AdministrationController, TenantAdministrationUiController, TenantConsentCallbackController } = await import('@auditsphere/server');
    Module({ controllers: [SelectedResourcesUiController, StaffSessionController, StaffSignInController, InstallationSetupController,
      PortfolioUiController, AdministrationController, TenantAdministrationUiController, TenantConsentCallbackController],
      providers: [StaffSessionGuard] })(ProvisioningHttpModule);
    const api = await NestFactory.create<NestFastifyApplication>(ProvisioningHttpModule, createFastifyAdapter(), { logger: false });
    try {
      await configureHttpSecurity(api, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
      await api.listen(0, '127.0.0.1');
      const bound = api.getHttpServer().address();
      assert.ok(bound && typeof bound === 'object');
      const endpoint = 'http://127.0.0.1:' + bound.port + '/api/ui/administration/microsoft365/workspaces';
      const get = (path: string, auth: Record<string, string> = headers) => fetch(endpoint + path, { headers: auth });
      const post = (path: string, body: object, auth: Record<string, string> = headers) =>
        fetch(endpoint + path, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const okay = async (response: Response) => {
        assert.equal(response.status, 200, await response.clone().text());
        assert.equal(response.headers.get('cache-control'), 'no-store');
        return response.json();
      };
      const rejected = async (response: Response, status: number, code?: string) => {
        assert.equal(response.status, status, await response.clone().text());
        if (code) assert.equal((await response.json()).code, code);
      };
      const clientReviewPath = '/clients/' + provisionHttpClient.clientId + '/review';
      const engagementReviewPath = '/engagements/' + provisionHttpEngagement + '/review';
      const body = (targetId: string, reviewToken: string) => ({ targetId, reviewToken, reviewed: true, reason: 'Synthetic exact reviewed HTTP workspace' });
      const noProviderCalls = graph.wireRequests;
      // One client's early history used to exhaust the entire 2,500-row scan.
      const history = await seedClient('Early history');
      await db.client.update({ where: { id: history.clientId }, data: { status: 'ARCHIVED' } });
      const ids = Array.from({ length: 2501 }, () => randomUUID()).sort();
      await db.engagement.createMany({ data: ids.map(id => ({ id, firmId, clientId: history.clientId,
        name: 'Historical engagement', serviceRoute: 'Historical review', createdAt: new Date('2020-01-01') })) });
      const overview: Awaited<ReturnType<typeof workspaceAdministration>> = await okay(await get('?page=0'));
      const firstPage = overview.workspace.clients.find(c => c.clientId === history.clientId)!;
      assert.equal(firstPage.hasMoreEngagements, true);
      assert.deepEqual(firstPage.engagements.map(row => row.engagementId), ids.slice(0, 25));
      assert.equal(overview.workspace.clients.find(c => c.clientId === acme.clientId)?.engagements[0]?.engagementId, audit);
      const historyPath = '?clientId=' + history.clientId + '&page=';
      for (const page of [1, 100, 101]) {
        const result: typeof overview = await okay(await get(historyPath + page));
        assert.equal(result.workspace.page, page);
        assert.equal(result.workspace.hasMore, page === 1);
        assert.deepEqual(result.workspace.clients.map(c => c.clientId), [history.clientId]);
        assert.deepEqual(result.workspace.clients[0]!.engagements.map(row => row.engagementId), ids.slice(page * 25, (page + 1) * 25));
      }
      await rejected(await get(historyPath + '1', {}), 401);
      await rejected(await get(historyPath + '-1'), 400);
      await rejected(await get('?clientId=bad'), 400);
      await rejected(await get('?clientId=' + randomUUID()), 403);
      await refusedWith(workspaceAdministration(partner, 1, env, history.clientId), 'scope.denied');
      if (process.env['RUN_WORKSPACE_PAGES_BROWSER'] === '1') {
        const ready = overview.workspace.clients.filter(client => client.workspaceState === 'READY').length;
        assert.equal(overview.workspace.hasMore, false);
        const child = await promisify(execFile)(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
          'scripts/parity/admin-project-progress.config.ts', '--grep', 'Workspace engagement pages', '--output', 'dist/parity-workspace-pages'],
          { timeout: 75000, env: { ...process.env, ADMIN_PROJECT_PROGRESS_ORIGIN: new URL(endpoint).origin,
            ADMIN_PROJECT_PROGRESS_ADMIN_COOKIE: 'auditsphere_session=' + sessionToken, WORKSPACE_PAGE_TARGET: ids[25],
            WORKSPACE_READY: String(ready), WORKSPACE_BLOCKED: String(overview.workspace.clients.length - ready) } });
        console.log(child.stdout);
      }
      assert.equal(graph.wireRequests, noProviderCalls);
      await rejected(await get(clientReviewPath, {}), 401, 'session.unavailable');
      await rejected(await get('/unknown/' + provisionHttpClient.clientId + '/review'), 404);
      await rejected(await post('/unknown/provision', {}), 404);
      const httpClientReview = await okay(await get(clientReviewPath));
      assert.deepEqual([httpClientReview.targetId, httpClientReview.kind, httpClientReview.eligible, httpClientReview.driveId,
        httpClientReview.clientTemplateId], [provisionHttpClient.clientId, 'CLIENT', true, driveId, clientTemplateId]);
      const httpEngagementBeforeClient = await okay(await get(engagementReviewPath));
      assert.deepEqual([httpEngagementBeforeClient.targetId, httpEngagementBeforeClient.kind, httpEngagementBeforeClient.eligible],
        [provisionHttpEngagement, 'ENGAGEMENT', false]);
      await rejected(await post('/clients/provision', body(provisionHttpClient.clientId, httpClientReview.reviewToken),
        { cookie: headers.cookie }), 403, 'csrf.invalid');
      await rejected(await post('/clients/provision', body(provisionHttpClient.clientId, httpEngagementBeforeClient.reviewToken)), 409, 'revision.stale');
      await rejected(await post('/engagements/provision', body(provisionHttpEngagement, httpClientReview.reviewToken)), 409, 'revision.stale');
      assert.equal(graph.wireRequests, noProviderCalls, 'review and route/token refusals never contact even the loopback provider');
      const httpClientCreated = (await okay(await post('/clients/provision', body(provisionHttpClient.clientId, httpClientReview.reviewToken)))).value;
      assert.equal(httpClientCreated.state, 'READY');
      assert.ok(graph.wireRequests > noProviderCalls);
      const clientItem = childOf(rootFolderId, 'Fictional HTTP Route Fixture')!;
      assert.ok(clientItem.folder);
      assert.equal((await db.clientWorkspace.findFirstOrThrow({ where: { firmId, clientId: provisionHttpClient.clientId } })).remoteItemId, clientItem.id);
      const httpEngagementReview = await okay(await get(engagementReviewPath));
      assert.deepEqual([httpEngagementReview.targetId, httpEngagementReview.kind, httpEngagementReview.eligible, httpEngagementReview.engagementTemplateId],
        [provisionHttpEngagement, 'ENGAGEMENT', true, engagementTemplateId]);
      const beforeEngagementProvision = graph.wireRequests;
      await rejected(await post('/engagements/provision', body(provisionHttpEngagement, httpClientReview.reviewToken)), 409, 'revision.stale');
      assert.equal(graph.wireRequests, beforeEngagementProvision);
      const httpEngagementCreated = (await okay(await post('/engagements/provision', body(provisionHttpEngagement, httpEngagementReview.reviewToken)))).value;
      assert.deepEqual([httpEngagementCreated.state, httpEngagementCreated.diagnosticCode], ['VERIFIED', null]);
      assert.ok(graph.wireRequests > beforeEngagementProvision);
      const persisted = await db.m365RepositoryBinding.findFirstOrThrow({ where: { firmId, engagementId: provisionHttpEngagement } });
      assert.equal(persisted.id, httpEngagementCreated.workspaceOrBindingId);
      assert.equal(persisted.rootFolderId, childOf(childOf(clientItem.id, '2026')!.id, '02_Trial Balance & Schedules')!.id);
      const verifiedReview = await okay(await get(engagementReviewPath));
      assert.equal(verifiedReview.currentState, 'VERIFIED');
      graph.throttleAt = 'token';
      graph.retryAfter = '900';
      const started = Date.now();
      await rejected(await post('/engagements/provision', body(provisionHttpEngagement, verifiedReview.reviewToken)), 400, 'gate.blocked');
      graph.retryAfter = null;
      const held = await okay(await get(engagementReviewPath));
      const deferred = await db.clientWorkspace.findUniqueOrThrow({ where: { id: persisted.clientWorkspaceId } });
      assert.ok(deferred.manualRetryAt && deferred.manualRetryAt.getTime() >= started + 900_000);
      assert.deepEqual([held.eligible, held.currentState, held.requiredAction],
        [false, 'VERIFIED', `Wait until ${deferred.manualRetryAt.toISOString()} before retrying SharePoint provisioning.`]);
      const afterThrottle = graph.wireRequests;
      await rejected(await post('/engagements/provision', body(provisionHttpEngagement, held.reviewToken)), 400, 'gate.blocked');
      assert.equal(graph.wireRequests, afterThrottle);
      assert.equal([...items.values()].filter(item => !item.folder).length, 0, 'the synthetic read-back probe is deleted');
    } finally {
      await api.close();
    }

    // AC-44: revoking the activation actor's grants after queueing stops the real worker before any Microsoft call.
    const discoverPendingWorkspaces = (now: Date) => provisioning().discover(now);
    const archivedClient = await seedClient('Archived before dispatch');
    const archivedEngagement = await seedEngagement(archivedClient, 'Statutory audit', t1);
    assert.equal(await discoverPendingWorkspaces(clock), 1);
    await db.client.update({ where: { id: archivedClient.clientId }, data: { status: 'ARCHIVED' } });
    const archivedWire = graph.wireRequests;
    assert.deepEqual(await provisionPendingWorkspaces(env, {}, () => clock), { queued: 0, completed: 0, failed: 1, retried: 0 });
    assert.equal(graph.wireRequests, archivedWire);
    const archivedOperation = await db.backgroundOperation.findFirstOrThrow({ where: { firmId, engagementId: archivedEngagement, type: PROVISION_WORKSPACE } });
    assert.deepEqual([archivedOperation.state, archivedOperation.errorCode, archivedOperation.result], ['FAILED', 'workspace-provisioning-authority-changed', null]);

    const revokedPartnerId = randomUUID();
    await db.user.create({ data: { id: revokedPartnerId, email: `revoked-partner-${revokedPartnerId}@example.test`, role: 'APPROVER' } });
    const revokedClient = await seedClient('Revoked Authority Client');
    const revokedEngagement = await seedEngagement(revokedClient, 'Statutory audit', t1, true, revokedPartnerId);
    const revokedGrants = await Promise.all(['RISK_PARTNER_CLEAR', 'LIFECYCLE_COMMAND'].map(capability =>
      db.roleGrant.create({ data: { userId: revokedPartnerId, capability, firmId, clientId: revokedClient.clientId, engagementId: revokedEngagement,
        grantedBy: adminId, grantedAt: now, reason: 'Revocation fixture' } })));
    assert.equal(await discoverPendingWorkspaces(clock), 1);
    await db.roleGrant.updateMany({ where: { id: { in: revokedGrants.map(grant => grant.id) } }, data: { revokedAt: clock, revokedBy: adminId } });
    const revokedWire = graph.wireRequests;
    assert.deepEqual(await provisionPendingWorkspaces(env, {}, () => clock), { queued: 0, completed: 0, failed: 1, retried: 0 });
    assert.equal(graph.wireRequests, revokedWire, 'a revoked activation authority makes no Microsoft call');
    const revokedOperation = await db.backgroundOperation.findFirstOrThrow({ where: { firmId, engagementId: revokedEngagement, type: PROVISION_WORKSPACE } });
    assert.deepEqual([revokedOperation.state, revokedOperation.errorCode, revokedOperation.result], ['FAILED', 'workspace-provisioning-authority-changed', null]);
    assert.equal(operationStatus(revokedOperation), 'AUTHORIZATION_BLOCKED', 'the operator view shows the revoked-authority failure as an authorization block');
    assert.equal(childOf(rootFolderId, 'Revoked Authority Client'), undefined);
    assert.equal(await db.m365RepositoryBinding.count({ where: { firmId, engagementId: revokedEngagement } }), 0);
    const revokedWorkspace = await db.clientWorkspace.findFirstOrThrow({ where: { firmId, clientId: revokedClient.clientId } });
    assert.deepEqual([revokedWorkspace.state, revokedWorkspace.lastErrorCode, revokedWorkspace.remoteItemId], ['WAITING_FOR_INTEGRATION', 'workspace-provisioning-authority-changed', null]);

    // A disabled identity is refused by the same recheck after its operation was queued.
    const disabledClient = await seedClient('Disabled Identity Client');
    const disabledEngagement = await seedEngagement(disabledClient, 'Statutory audit', t1, true, revokedPartnerId);
    await db.roleGrant.createMany({ data: ['RISK_PARTNER_CLEAR', 'LIFECYCLE_COMMAND'].map(capability => ({
      userId: revokedPartnerId, capability, firmId, clientId: disabledClient.clientId, engagementId: disabledEngagement,
      grantedBy: adminId, grantedAt: now, reason: 'Disabled identity fixture' })) });
    assert.equal(await discoverPendingWorkspaces(clock), 1);
    await db.user.update({ where: { id: revokedPartnerId }, data: { active: false } });
    assert.deepEqual(await provisionPendingWorkspaces(env, {}, () => clock), { queued: 0, completed: 0, failed: 1, retried: 0 });
    const disabledOperation = await db.backgroundOperation.findFirstOrThrow({ where: { firmId, engagementId: disabledEngagement, type: PROVISION_WORKSPACE } });
    assert.deepEqual([disabledOperation.state, disabledOperation.errorCode], ['FAILED', 'workspace-provisioning-authority-changed']);
    assert.equal(childOf(rootFolderId, 'Disabled Identity Client'), undefined);

    // AC-44: authority revoked while the provider work is in flight blocks publication; the Microsoft
    // folders already created stay for the administrator's reconciliation.
    const midPartnerId = randomUUID();
    await db.user.create({ data: { id: midPartnerId, email: `mid-partner-${midPartnerId}@example.test`, role: 'APPROVER' } });
    const midClient = await seedClient('Mid-flight Revocation Client');
    const midEngagement = await seedEngagement(midClient, 'Statutory audit', t1, true, midPartnerId);
    const midGrants = await Promise.all(['RISK_PARTNER_CLEAR', 'LIFECYCLE_COMMAND'].map(capability =>
      db.roleGrant.create({ data: { userId: midPartnerId, capability, firmId, clientId: midClient.clientId, engagementId: midEngagement,
        grantedBy: adminId, grantedAt: now, reason: 'Revocation during work fixture' } })));
    let midEnteredResolve!: () => void;
    const midEntered = new Promise<void>(resolve => { midEnteredResolve = resolve; });
    let midReleaseResolve!: () => void;
    const midRelease = new Promise<void>(resolve => { midReleaseResolve = resolve; });
    leaseHold = { entered: midEnteredResolve, release: midRelease };
    const midWorker = provisionPendingWorkspaces(env, {}, () => clock);
    await midEntered;
    await db.roleGrant.updateMany({ where: { id: { in: midGrants.map(grant => grant.id) } }, data: { revokedAt: clock, revokedBy: adminId } });
    midReleaseResolve();
    assert.deepEqual(await midWorker, { queued: 1, completed: 0, failed: 1, retried: 0 });
    const midOperation = await db.backgroundOperation.findFirstOrThrow({ where: { firmId, engagementId: midEngagement, type: PROVISION_WORKSPACE } });
    assert.deepEqual([midOperation.state, midOperation.errorCode, midOperation.result], ['FAILED', 'workspace-provisioning-authority-changed', null]);
    const midFolder = childOf(rootFolderId, 'Mid-flight Revocation Client');
    assert.ok(midFolder?.folder, 'the remote folder created before revocation is retained for reconciliation');
    assert.ok(childOf(midFolder!.id, '2026')?.folder, 'the engagement tree created before revocation is retained for reconciliation');
    const midWorkspace = await db.clientWorkspace.findFirstOrThrow({ where: { firmId, clientId: midClient.clientId } });
    assert.deepEqual([midWorkspace.state, midWorkspace.lastErrorCode, midWorkspace.remoteItemId], ['WAITING_FOR_INTEGRATION', 'workspace-provisioning-authority-changed', null]);
    assert.equal(await db.m365RepositoryBinding.count({ where: { firmId, engagementId: midEngagement } }), 0, 'no repository binding is published after revocation');

    const closingClient = await seedClient('Archived during provisioning');
    const closingEngagement = await seedEngagement(closingClient, 'Statutory audit', t1);
    let notifyStarted!: () => void;
    const started = new Promise<void>(resolve => { notifyStarted = resolve; });
    let resume!: () => void;
    const release = new Promise<void>(resolve => { resume = resolve; });
    leaseHold = { entered: notifyStarted, release };
    const closingWorker = provisionPendingWorkspaces(env, {}, () => clock);
    await started;
    try {
      await db.client.update({ where: { id: closingClient.clientId }, data: { status: 'ARCHIVED' } });
    } finally {
      resume();
    }
    assert.deepEqual(await closingWorker, { queued: 1, completed: 0, failed: 1, retried: 0 });
    assert.equal(await db.m365RepositoryBinding.count({ where: { firmId, engagementId: closingEngagement } }), 0);
    const closingWorkspace = await db.clientWorkspace.findFirstOrThrow({ where: { firmId, clientId: closingClient.clientId } });
    assert.equal(closingWorkspace.remoteItemId, null);
    assert.equal(closingWorkspace.lastErrorCode, 'workspace-provisioning-authority-changed');

    // AC-44: an old worker whose lease expired resumes after a successor published; its late result cannot overwrite the successor.
    const leaseClient = await seedClient('Lease Race Client');
    const leaseEngagement = await seedEngagement(leaseClient, 'Statutory audit', t1);
    let enteredResolve!: () => void;
    const leaseEntered = new Promise<void>(resolve => { enteredResolve = resolve; });
    let releaseResolve!: () => void;
    const leaseRelease = new Promise<void>(resolve => { releaseResolve = resolve; });
    leaseHold = { entered: enteredResolve, release: leaseRelease };
    const oldWorker = provisionPendingWorkspaces(env, {}, () => clock);
    await leaseEntered;
    const claimedLease = await db.backgroundOperation.findFirstOrThrow({ where: { firmId, engagementId: leaseEngagement, type: PROVISION_WORKSPACE } });
    assert.deepEqual([claimedLease.state, claimedLease.attemptCount], ['QUEUED', 1], 'the first worker holds the claim');
    clock = new Date(clock.getTime() + 6 * 60 * 1000);
    assert.deepEqual(await provisionPendingWorkspaces(env, {}, () => clock), { queued: 0, completed: 1, failed: 0, retried: 0 });
    const afterSuccessor = await db.backgroundOperation.findUniqueOrThrow({ where: { id: claimedLease.id } });
    assert.deepEqual([afterSuccessor.state, afterSuccessor.attemptCount], ['COMPLETED', 2]);
    const leaseWorkspace = await db.clientWorkspace.findFirstOrThrow({ where: { firmId, clientId: leaseClient.clientId } });
    assert.equal(leaseWorkspace.state, 'READY');
    const leaseFolder = childOf(rootFolderId, 'Lease Race Client');
    assert.equal(leaseWorkspace.remoteItemId, leaseFolder?.id);
    const leaseBinding = await db.m365RepositoryBinding.findFirstOrThrow({ where: { firmId, engagementId: leaseEngagement } });
    assert.equal(leaseBinding.healthStatus, 'VERIFIED');
    assert.equal(await db.m365AdministrationEvent.count({ where: { firmId, operation: 'CLIENT_WORKSPACE_PROVISIONED', targetObjectId: leaseWorkspace.id } }), 1);
    releaseResolve();
    assert.deepEqual(await oldWorker, { queued: 1, completed: 0, failed: 0, retried: 0 }, 'the expired worker cannot publish or complete again');
    const afterLease = await db.backgroundOperation.findUniqueOrThrow({ where: { id: claimedLease.id } });
    assert.deepEqual([afterLease.state, afterLease.attemptCount], ['COMPLETED', 2]);
    assert.equal(await db.m365AdministrationEvent.count({ where: { firmId, operation: 'CLIENT_WORKSPACE_PROVISIONED', targetObjectId: leaseWorkspace.id } }), 1);
    assert.equal(await db.m365RepositoryBinding.count({ where: { firmId, engagementId: leaseEngagement } }), 1);
    assert.equal(childOf(rootFolderId, 'Lease Race Client')?.id, leaseFolder?.id);
    assert.equal([...items.values()].filter(item => !item.folder).length, 0, 'the resumed worker cleans its probe file and leaves no duplicate tree');
    assert.equal((await db.m365RepositoryBinding.findUniqueOrThrow({ where: { id: leaseBinding.id } })).rootFolderId, leaseBinding.rootFolderId, 'the successor binding is unchanged by the resumed attempt');

    // A manual throttle precedes discovery. Neither another administrator
    // request nor the worker may contact this workspace during the wait.
    const manual = await seedClient('Manual throttle');
    const manualAudit = await seedEngagement(manual, 'Statutory audit', t0);
    const manualStart = new Date(Date.now() + 60_000);
    const allowed = new Date(manualStart.getTime() + 900_000);
    const manualInput = { targetId: manual.clientId, engagement: false, reason: 'Provision reviewed workspace',
      reviewToken: (await reviewWorkspaceTarget(admin, manual.clientId, false)).reviewToken };
    graph.throttle = 1;
    graph.retryAfter = '900';
    await refusedWith(provisionWorkspaceTarget(admin, manualInput, env, {}, manualStart), 'gate.blocked');
    const paused = await reviewWorkspaceTarget(admin, manual.clientId, false);
    assert.equal(paused.eligible, false, 'manual throttling must survive a new review');
    assert.equal(paused.requiredAction, `Wait until ${allowed.toISOString()} before retrying SharePoint provisioning.`);
    assert.equal(paused.currentState, 'WAITING_FOR_INTEGRATION');
    const beforeRetry = graph.wireRequests;
    await refusedWith(provisionWorkspaceTarget(admin, manualInput, env, {}, allowed), 'revision.stale');
    const earlyRetry = new Date(allowed.getTime() - 1);
    await refusedWith(provisionWorkspaceTarget(admin, { ...manualInput, reviewToken: paused.reviewToken }, env, {}, earlyRetry),
      'gate.blocked', paused.requiredAction);
    await provisionPendingWorkspaces(env, {}, () => earlyRetry);
    assert.equal(graph.wireRequests, beforeRetry);
    assert.equal((await reviewWorkspaceTarget(admin, beacon.clientId, false)).eligible, true);
    graph.retryAfter = null;
    assert.equal((await provisionPendingWorkspaces(env, {}, () => allowed)).completed, 1);
    const savedBinding = await db.m365RepositoryBinding.findFirstOrThrow({ where: { firmId, engagementId: manualAudit } });
    const repository = await reviewWorkspaceTarget(admin, manualAudit, true, allowed);
    assert.equal(repository.eligible, true);
    graph.throttleAt = 'probe';
    const recheck = { targetId: manualAudit, engagement: true, reason: 'Recheck repository', reviewToken: repository.reviewToken };
    const resumeAt = new Date(allowed.getTime() + 300_000);
    await refusedWith(provisionWorkspaceTarget(admin, recheck, env, {}, allowed), 'gate.blocked',
      `Wait until ${resumeAt.toISOString()} before retrying SharePoint provisioning.`);
    const heldReview = await reviewWorkspaceTarget(admin, manualAudit, true);
    assert.equal(heldReview.eligible, false);
    assert.equal(heldReview.currentState, 'VERIFIED');
    assert.deepEqual(await db.m365RepositoryBinding.findUniqueOrThrow({ where: { id: savedBinding.id } }), savedBinding);
    const deferredEvents = await db.m365AdministrationEvent.findMany({ where: { firmId, actorUserId: adminId,
      operation: 'WORKSPACE_PROVISION_DEFERRED', targetObjectId: { in: [savedBinding.clientWorkspaceId, manualAudit] } }, orderBy: { createdAt: 'asc' } });
    assert.deepEqual(deferredEvents.map(event => [event.targetObjectId, event.reason, event.result]), [
      [savedBinding.clientWorkspaceId, manualInput.reason, allowed.toISOString()],
      [manualAudit, recheck.reason, resumeAt.toISOString()],
    ]);
    const resumed = await provisionWorkspaceTarget(admin, { ...recheck, reviewToken: heldReview.reviewToken }, env, {}, resumeAt);
    assert.deepEqual([resumed.state, resumed.workspaceOrBindingId], ['VERIFIED', savedBinding.id]);

    // Exhaustion retains the last deadline. A reviewed administrator action
    // cannot shortcut the provider delay, even with the pre-throttle review.
    const exhausted = await seedClient('Deferred workspace');
    const deferredId = await seedEngagement(exhausted, 'Statutory audit', t0);
    const prior = await reviewWorkspaceTarget(admin, exhausted.clientId, false);
    assert.equal(prior.eligible, true);
    graph.throttle = 10;
    graph.retryAfter = '600';
    for (let attempt = 1; attempt <= 10; attempt++) {
      const pass = await provisionPendingWorkspaces(env, {}, () => clock);
      assert.equal(pass.retried, attempt < 10 ? 1 : 0);
      assert.equal(pass.failed, attempt === 10 ? 1 : 0);
      if (attempt < 10) clock = new Date(clock.getTime() + 600_000);
    }
    const final = await db.backgroundOperation.findFirstOrThrow({ where: { firmId, engagementId: deferredId, type: PROVISION_WORKSPACE } });
    assert.deepEqual([final.state, final.attemptCount, final.errorCode], ['FAILED', 10, 'workspace-provisioning-retries-exhausted']);
    assert.equal(final.providerRetryAt?.getTime(), clock.getTime() + 600_000);
    const beforeManual = graph.wireRequests;
    await refusedWith(provisionWorkspaceTarget(admin, { targetId: exhausted.clientId, engagement: false,
      reviewToken: prior.reviewToken, reason: 'Check deferred workspace' }, env, {}, clock), 'gate.blocked',
      `Wait until ${final.providerRetryAt!.toISOString()} before retrying SharePoint provisioning.`);
    assert.equal(graph.wireRequests, beforeManual);

    // The owner creates fixtures only. Restricted services use separate logins
    // against this container and the same loopback Microsoft endpoint.
    const roleDir = mkdtempSync(resolve(tmpdir(), 'workspace-roles-'));
    try {
      const api = new URL(uri), worker = new URL(uri);
      assert.ok(['localhost', '127.0.0.1'].includes(api.hostname));
      api.username = 'auditsphere_api';
      worker.username = 'auditsphere_worker';
      api.password = randomBytes(24).toString('hex');
      worker.password = randomBytes(24).toString('hex');
      writeFileSync(resolve(roleDir, '.env'), '', { mode: 0o600 });
      execFileSync(process.execPath, ['--no-env-file', resolve('packages/server/scripts/provision-local-roles.ts')], {
        cwd: roleDir, timeout: 45_000, stdio: 'ignore',
        env: { PATH: process.env.PATH, MIGRATION_DATABASE_URL: uri, DATABASE_URL: api.href, WORKER_DATABASE_URL: worker.href },
      });
      const run = async (action: 'worker' | 'throttle' | 'client' | 'verify' | 'rearm', target: string, at: Date) => {
        const { stdout } = await promisify(execFile)(process.execPath, ['--no-env-file', resolve('apps/api/tests/m365-workspace-role.ts'),
          action, firmId, adminId, target, at.toISOString()], { cwd: roleDir, timeout: 30_000, env: {
          PATH: process.env.PATH, NODE_ENV: 'test', DOTENV_CONFIG_PATH: resolve(roleDir, 'empty.env'),
          DATABASE_URL: action === 'worker' ? worker.href : api.href,
          M365_TENANT_ID: tenantId, M365_CLIENT_ID: runtimeClientId, M365_CLIENT_SECRET: runtimeSecret,
          M365_SELECTED_SITE_NEGATIVE_CONTROL_URL: env.M365_SELECTED_SITE_NEGATIVE_CONTROL_URL,
          M365_GRAPH_ROOT: origin, ENTRA_WEB_AUTHORITY_ROOT: origin, ENTRA_WEB_CLIENT_ID: env.ENTRA_WEB_CLIENT_ID,
        } });
        return action === 'worker' ? JSON.parse(stdout.trim()) : null;
      };
      const restricted = await seedClient('Restricted worker');
      const restrictedAudit = await seedEngagement(restricted, 'Statutory audit', t0);
      graph.throttle = 1;
      graph.retryAfter = '900';
      await run('throttle', restricted.clientId, clock);
      const requests = graph.wireRequests;
      assert.deepEqual(await run('worker', restrictedAudit, clock), { queued: 1, completed: 0, failed: 0, retried: 0 });
      assert.equal(graph.wireRequests, requests);
      clock = new Date(clock.getTime() + 900_000);
      graph.throttle = 1;
      assert.deepEqual(await run('worker', restrictedAudit, clock), { queued: 0, completed: 0, failed: 0, retried: 1 });
      clock = new Date(clock.getTime() + 900_000);
      assert.deepEqual(await run('worker', restrictedAudit, clock), { queued: 0, completed: 1, failed: 0, retried: 0 });
      await run('verify', restrictedAudit, clock);
      const other = await seedClient('Restricted API');
      const otherAudit = await seedEngagement(other, 'Statutory audit', t1, false);
      await run('client', other.clientId, clock);
      await run('verify', otherAudit, clock);
      assert.equal(await db.m365RepositoryBinding.count({ where: { firmId, engagementId: { in: [restrictedAudit, otherAudit] }, healthStatus: 'VERIFIED' } }), 2);
      await run('rearm', final.id, clock);
      const rearmed = await db.backgroundOperation.findUniqueOrThrow({ where: { id: final.id } });
      assert.deepEqual([rearmed.state, rearmed.attemptCount, rearmed.operatorRevision], ['QUEUED', 0, final.operatorRevision + 1n]);

      // Same library and folder IDs, different active connection. A fresh client
      // review cannot transfer an engagement's original capability evidence.
      const priorBinding = await db.m365RepositoryBinding.findFirstOrThrow({ where: { firmId, engagementId: restrictedAudit } });
      const connection = await db.m365ConnectionRevision.findUniqueOrThrow({ where: { id: connectionId } });
      const config = await db.m365FirmWorkspaceConfiguration.findUniqueOrThrow({ where: { connectionRevisionId: connectionId } });
      const { overview: adminOverview } = await import('../../../packages/server/dist/modules/microsoft365/administration.js');
      const checkCurrent = async (workspaceState: string, bindingState: string) => {
        const calls = graph.wireRequests;
        const list = await workspaceAdministration(admin, 0, env);
        assert.equal(list.workspace.hasMore, false);
        const ready = list.workspace.clients.filter(client => client.workspaceState === 'READY').length;
        const { sharePoint } = await adminOverview(admin);
        assert.equal(sharePoint.readyClientWorkspaces, ready);
        assert.equal(sharePoint.blockedClientWorkspaces, list.workspace.clients.length - ready);
        const row = list.workspace.clients.find(client => client.clientId === restricted.clientId);
        const entry = row?.engagements.find(item => item.engagementId === restrictedAudit);
        assert.equal(row?.workspaceState, workspaceState);
        assert.equal(entry?.bindingState, bindingState);
        assert.deepEqual(entry?.testedAt, priorBinding.testedAt);
        assert.equal((await reviewWorkspaceTarget(admin, restricted.clientId, false, clock)).currentState, workspaceState);
        assert.equal((await reviewWorkspaceTarget(admin, restrictedAudit, true, clock)).currentState, bindingState);
        assert.equal(graph.wireRequests, calls);
      };
      await checkCurrent('READY', 'VERIFIED');
      // A stored target can drift even when its revision and the remote item ID are unchanged.
      const reviewedClient = await reviewWorkspaceTarget(admin, restricted.clientId, false, clock);
      const location = { id: priorBinding.clientWorkspaceId };
      const callsBeforeDrift = graph.wireRequests;
      await db.clientWorkspace.update({ where: location, data: { rootFolderId: 'different-root' } });
      await checkCurrent('STALE', 'STALE');
      assert.equal((await reviewWorkspaceTarget(admin, restrictedAudit, true, clock)).eligible, false);
      await refusedWith(provisionWorkspaceTarget(admin, { targetId: restricted.clientId, engagement: false,
        reviewToken: reviewedClient.reviewToken, reason: 'Review before root change' }, env, {}, clock), 'revision.stale');
      assert.equal(graph.wireRequests, callsBeforeDrift);
      await db.clientWorkspace.update({ where: location, data: { rootFolderId } });
      await checkCurrent('READY', 'VERIFIED');
      const replacement = randomUUID();
      await db.m365ConnectionRevision.create({ data: { ...connection, id: replacement, revision: 2n } });
      await checkCurrent('STALE', 'STALE');
      await db.m365FirmWorkspaceConfiguration.create({ data: { ...config, id: randomUUID(), defaultForFutureClients: false, connectionRevisionId: replacement } });
      await checkCurrent('STALE', 'STALE');
      await run('client', restricted.clientId, clock);
      await checkCurrent('READY', 'STALE');
      const beforeRecheck = graph.wireRequests;
      const eventsBefore = await db.m365AdministrationEvent.count({ where: { firmId, targetObjectId: restrictedAudit } });
      const conflict = await reviewWorkspaceTarget(admin, restrictedAudit, true, clock);
      assert.equal(conflict.eligible, false, 'a replacement connection cannot refresh an older binding');
      assert.match(conflict.requiredAction, /different working repository binding/i);
      await refusedWith(provisionWorkspaceTarget(admin, { targetId: restrictedAudit, engagement: true,
        reviewToken: conflict.reviewToken, reason: 'Recheck after connection change' }, env, {}, clock), 'gate.blocked');
      const { applyEngagementBinding } = await import('../../../packages/server/dist/modules/microsoft365/workspace-provisioning.js');
      const { selectedSiteConfig } = await import('../../../packages/server/dist/platform/selected-site-config.js');
      await assert.rejects(provisioning().folders(firmId, restrictedAudit, selectedSiteConfig(env)!), { code: 'pbc.binding-conflict' });
      assert.equal(graph.wireRequests, beforeRecheck);
      const input = { firmId, clientId: restricted.clientId, engagementId: restrictedAudit, workspaceId: priorBinding.clientWorkspaceId,
        connectionId, tenantId, siteId, driveId, engagementFolderId: priorBinding.engagementFolderId, pbcFolderId: priorBinding.rootFolderId,
        passed: false, diagnostic: 'probe-upload-500', correlationId: null, reason: 'Late probe', now: clock };
      for (const changed of [{ connectionId: replacement }, { tenantId: randomUUID() }, { siteId: 'another-site' },
        { workspaceId: workspace.id }, { engagementFolderId: 'another-parent' }, { pbcFolderId: 'another-folder' }, { driveId: 'another-drive' }]) {
        await assert.rejects(db.$transaction(tx => applyEngagementBinding(tx, admin, { ...input, ...changed })),
          { code: 'pbc.binding-conflict' });
      }
      assert.deepEqual(await db.m365RepositoryBinding.findUniqueOrThrow({ where: { id: priorBinding.id } }), priorBinding);
      assert.equal(await db.m365AdministrationEvent.count({ where: { firmId, targetObjectId: restrictedAudit } }), eventsBefore);
    } finally { rmSync(roleDir, { recursive: true, force: true }); }
  } finally {
    await disconnect?.();
    await new Promise<void>(done => issuer ? issuer.close(() => done()) : done());
    await container.stop();
  }
});

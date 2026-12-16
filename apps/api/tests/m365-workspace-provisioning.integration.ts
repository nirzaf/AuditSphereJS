import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const accessToken = (claims: Record<string, unknown>) =>
  `${Buffer.from('{"alg":"RS256","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.c2lnbmF0dXJl`;
const sha = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

type Item = { id: string; name: string; parentId: string; folder: boolean; content?: Buffer };

test('Microsoft 365 folders are provisioned once for each activated engagement and the PBC folder is tested', { timeout: 180_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_m365_provisioning').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let issuer: Server | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const tenantId = randomUUID(), runtimeClientId = randomUUID(), runtimeSecret = randomBytes(24).toString('base64url');
    const siteId = `contoso.sharepoint.com,${randomUUID()},${randomUUID()}`, driveId = `b!${randomBytes(12).toString('base64url')}`, rootFolderId = 'ROOT';
    // An in-memory SharePoint library behind the stand-in Microsoft Graph.
    const items = new Map<string, Item>([[rootFolderId, { id: rootFolderId, name: 'AuditSphere', parentId: '', folder: true }]]);
    const graph = { throttle: 0, failUploadUnder: null as string | null, requests: 0, roles: ['Sites.Selected'] };
    const parentName = (id: string) => items.get(items.get(id)?.parentId ?? '')?.name;
    const childOf = (parentId: string, name: string) => [...items.values()].find(item => item.parentId === parentId && item.name === name);
    const view = (item: Item) => ({ id: item.id, name: item.name, size: item.content?.length ?? 0, parentReference: { driveId, id: item.parentId },
      ...(item.folder ? { folder: { childCount: 0 } } : { file: {} }) });
    issuer = createServer(async (request, response) => {
      const url = new URL(request.url ?? '/', 'http://graph');
      const json = (status: number, value: unknown) => response.writeHead(status, { 'content-type': 'application/json', 'request-id': randomUUID() }).end(JSON.stringify(value));
      let body = Buffer.alloc(0);
      for await (const chunk of request) body = Buffer.concat([body, chunk as Buffer]);
      if (request.method === 'POST' && url.pathname === `/${tenantId}/oauth2/v2.0/token`) {
        const form = new URLSearchParams(body.toString('utf8'));
        if (form.get('client_id') !== runtimeClientId || form.get('client_secret') !== runtimeSecret || form.get('grant_type') !== 'client_credentials') return json(401, {});
        return json(200, { access_token: accessToken({ tid: tenantId, aud: 'https://graph.microsoft.com', appid: runtimeClientId, roles: graph.roles, exp: Math.floor(Date.now() / 1000) + 600 }) });
      }
      if (!url.pathname.startsWith(`/v1.0/drives/${encodeURIComponent(driveId)}/items/`)) return json(404, {});
      if (request.headers.authorization?.startsWith('Bearer ') !== true) return json(401, {});
      graph.requests++;
      if (graph.throttle > 0) { graph.throttle--; return json(429, {}); }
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
    const { db, provisionPendingWorkspaces, folderName, steClientName, steEngagementName, PROVISION_WORKSPACE } = await import('@auditsphere/server');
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
    const seedClient = async (name: string, decision = 'Accepted') => {
      const clientId = randomUUID(), decisionId = randomUUID();
      await db.client.create({ data: { id: clientId, firmId, name, legalName: name } });
      await db.clientAcceptanceDecision.create({ data: { id: decisionId, firmId, clientId, decision, serviceRoute: 'Statutory audit', generation: 1n,
        path: 'NEW_CLIENT', decidedByUserId: partnerId, decidedAt: now } });
      await db.clientWorkspace.create({ data: { id: randomUUID(), firmId, clientId, acceptanceDecisionId: decisionId, purpose: 'PRIMARY',
        logicalKey: `client-workspace/${firmId}/${clientId}`, createdAt: now } });
      return { clientId, decisionId };
    };
    const seedEngagement = async (owner: { clientId: string; decisionId: string }, serviceRoute: string, createdAt: Date) => {
      const engagementId = randomUUID();
      await db.engagement.create({ data: { id: engagementId, firmId, clientId: owner.clientId, name: `${serviceRoute} 2026`, serviceRoute,
        periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), createdAt, state: 'PORTAL_ACTIVE_PLANNING' } });
      await db.engagementActivation.create({ data: { id: randomUUID(), firmId, clientId: owner.clientId, engagementId, actorId: partnerId, actorGeneration: '0',
        requestId: randomUUID(), requestHash: sha(engagementId), reviewBasis: sha(`basis-${engagementId}`), acceptanceDecisionId: owner.decisionId,
        acceptancePath: 'NEW_CLIENT', clientGeneration: 1n, engagementGeneration: 1, resultGeneration: 2, activatedAt: createdAt, evidence: {} } });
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

    // Microsoft limits the first attempt: the operation waits for its lease, then completes.
    let clock = new Date('2026-12-16T09:00:00Z');
    graph.throttle = 1;
    assert.deepEqual(await provisionPendingWorkspaces(env, {}, () => clock), { queued: 1, completed: 0, failed: 0, retried: 1 });
    assert.deepEqual(await provisionPendingWorkspaces(env, {}, () => clock), { queued: 0, completed: 0, failed: 0, retried: 0 });
    clock = new Date(clock.getTime() + 6 * 60 * 1000);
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
    const permissions = binding.testedPermissions as { operations: string[]; diagnostic: string; bindingSha256: string };
    assert.deepEqual(permissions.operations, ['PBC_UPLOAD', 'PBC_READBACK']);
    assert.equal(permissions.diagnostic, 'upload-readback-delete-succeeded');
    assert.match(permissions.bindingSha256, /^[0-9a-f]{64}$/);
    const operation = await db.backgroundOperation.findFirstOrThrow({ where: { firmId, engagementId: audit, type: PROVISION_WORKSPACE } });
    assert.equal(operation.state, 'COMPLETED');
    assert.equal(operation.attemptCount, 2);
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
  } finally {
    await disconnect?.();
    await new Promise<void>(done => issuer ? issuer.close(() => done()) : done());
    await container.stop();
  }
});

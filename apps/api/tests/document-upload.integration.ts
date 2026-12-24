import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer, type Server } from 'node:net';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const firmId = 'a1000000-0000-4000-8000-000000000001';
const clientId = 'a2000000-0000-4000-8000-000000000002';
const engagementId = 'a3000000-0000-4000-8000-000000000003';
const otherClientId = 'a4000000-0000-4000-8000-000000000004';
const otherEngagementId = 'a5000000-0000-4000-8000-000000000005';
const actorId = 'a6000000-0000-4000-8000-000000000006';
const otherActorId = 'a7000000-0000-4000-8000-000000000007';
const localFixtureId = '00000000-0000-4000-8000-000000000001';
const testTenant = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function syntheticPdf(catalogEntries = '', pageEntries = '') {
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R ${catalogEntries} >>`,
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Contents 4 0 R ${pageEntries} >>`,
    '<< /Length 0 >>\nstream\n\nendstream',
  ];
  if (pageEntries) objects.push('<< /Type /Annot /Subtype /Link /Rect [0 0 10 10] /A << /S /URI /URI (https://example.test) >> >>');
  const parts = ['%PDF-1.7\n'];
  const offsets = [0];
  let length = Buffer.byteLength(parts[0]);
  for (let index = 0; index < objects.length; index++) {
    offsets.push(length);
    const object = `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
    parts.push(object);
    length += Buffer.byteLength(object);
  }
  const xrefOffset = length;
  const xref = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n'];
  for (const offset of offsets.slice(1)) xref.push(`${offset.toString().padStart(10, '0')} 00000 n \n`);
  parts.push(...xref, `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  return Buffer.from(parts.join(''), 'ascii');
}

async function startTestMalwareScanner() {
  const server: Server = createServer(socket => {
    let input = Buffer.alloc(0);
    let commandSeen = false;
    let fileBytes = Buffer.alloc(0);
    socket.on('data', chunk => {
      input = Buffer.concat([input, chunk]);
      if (!commandSeen) {
        const end = input.indexOf(0);
        if (end < 0) return;
        assert.equal(input.subarray(0, end).toString('ascii'), 'zINSTREAM');
        input = input.subarray(end + 1);
        commandSeen = true;
      }
      while (input.length >= 4) {
        const length = input.readUInt32BE(0);
        if (input.length < 4 + length) return;
        input = input.subarray(4);
        if (length === 0) {
          const infected = fileBytes.includes(Buffer.from('EICAR-STANDARD-ANTIVIRUS-TEST-FILE'));
          socket.end(Buffer.from(infected ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0'));
          return;
        }
        fileBytes = Buffer.concat([fileBytes, input.subarray(0, length)]);
        input = input.subarray(length);
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test malware scanner failed to bind');
  return { server, port: address.port };
}

/** Until another session of this database waits for a row lock. */
async function waitForLock(tx: { $queryRawUnsafe: (sql: string) => Promise<unknown> }) {
  for (let tries = 0; tries < 200; tries++) {
    const waiting = await tx.$queryRawUnsafe("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'") as unknown[];
    if (waiting.length) return;
    await new Promise(done => setTimeout(done, 20));
  }
  throw new Error('The upload did not wait for the change of the stage.');
}

test('[AC-47] document upload sessions validate bytes and recheck authorization/workflow before attachment', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_document_uploads').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  const originalFetch = globalThis.fetch;
  const originalEnv = new Map(['AUTH_PROVIDER', 'DEV_AUTH_ENABLED', 'DEV_AUTH_TOKEN', 'CLAMAV_HOST', 'CLAMAV_PORT'].map(name => [name, process.env[name]]));
  let scanner: Server | undefined;
  const objects = new Map<string, Buffer>();
  const recycledItemIds: string[] = [];
  let objectNumber = 0;
  let failNextProviderUpload = false;
  globalThis.fetch = (async (input, init) => {
    const target = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (target.hostname === '127.0.0.1' || target.hostname === 'localhost') return originalFetch(input, init);
    if (target.hostname === 'login.microsoftonline.com') return Response.json({ access_token: 'synthetic-graph-token', expires_in: 3600 });
    if (init?.method === 'DELETE') {
      const itemId = decodeURIComponent(target.pathname.split('/items/')[1]?.split('/')[0] ?? '');
      recycledItemIds.push(itemId);
      objects.delete(itemId);
      return new Response(null, { status: 204 });
    }
    if (init?.method === 'PUT') {
      if (failNextProviderUpload) {
        failNextProviderUpload = false;
        return Response.json({ error: 'synthetic provider outage' }, { status: 503 });
      }
      const itemId = `upload-item-${++objectNumber}`;
      const body = init.body;
      objects.set(itemId, body instanceof ReadableStream
        ? Buffer.from(await new Response(body).arrayBuffer())
        : Buffer.from(body as Uint8Array));
      return Response.json({ id: itemId, eTag: `etag-${objectNumber}` });
    }
    const itemId = decodeURIComponent(target.pathname.split('/items/')[1]?.split('/')[0] ?? '');
    const bytes = objects.get(itemId);
    if (target.pathname.endsWith('/versions')) return bytes ? Response.json({ value: [{ id: '1.0', size: bytes.byteLength }] }) : Response.json({ error: 'missing' }, { status: 404 });
    if (target.pathname.endsWith('/versions/1.0')) return bytes ? Response.json({ id: '1.0', size: bytes.byteLength }) : Response.json({ error: 'missing' }, { status: 404 });
    if (target.pathname.endsWith('/versions/1.0/content')) return bytes ? new Response(new Uint8Array(bytes)) : Response.json({ error: 'missing' }, { status: 404 });
    throw new Error(`Unexpected synthetic Graph request: ${target.pathname}`);
  }) as typeof fetch;

  try {
    const testScanner = await startTestMalwareScanner();
    scanner = testScanner.server;
    const uri = container.getConnectionUri();
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env: { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri }, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, { NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, STORAGE_PROVIDER: 'graph', M365_TENANT_ID: testTenant, M365_CLIENT_ID: 'synthetic-client', M365_CLIENT_SECRET: 'synthetic-secret', AUTH_PROVIDER: 'development', DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'document-upload-integration-token', CLAMAV_HOST: '127.0.0.1', CLAMAV_PORT: String(testScanner.port) });
    const { db, matchesFieldworkReceipt, initiateDocumentUpload, receiveDocumentUpload, finalizeDocumentUpload, UploadSweepService, SystemClock, documentStorage, decodeGraphReference, DocumentUploadsController, InternalIdentityGuard } = await import('@auditsphere/server');
    try {
      await db.firm.create({ data: { id: firmId, name: 'Upload session firm' } });
      await db.client.createMany({ data: [{ id: clientId, firmId, name: 'Upload client' }, { id: otherClientId, firmId, name: 'Other client' }] });
      await db.engagement.createMany({ data: [
        { id: engagementId, firmId, clientId, name: 'Upload engagement', state: 'FIELDWORK_EXECUTION' },
        { id: otherEngagementId, firmId, clientId: otherClientId, name: 'Other client engagement', state: 'FIELDWORK_EXECUTION' },
      ] });
      await db.user.createMany({ data: [
        { id: actorId, email: 'upload-user@example.test', role: 'PREPARER' },
        { id: otherActorId, email: 'other-upload-user@example.test', role: 'PREPARER' },
      ] });
      await db.user.create({ data: { id: localFixtureId, email: 'local-upload-fixture@example.test', role: 'PREPARER' } });
      await db.membership.create({ data: { userId: actorId, firmId, clientId, engagementId, role: 'PREPARER' } });
      await db.membership.create({ data: { userId: localFixtureId, firmId, clientId, engagementId, role: 'PREPARER' } });
      for (const capability of ['ENGAGEMENT_READ', 'FIELDWORK_WRITE'] as const) await db.roleGrant.create({ data: { userId: actorId, capability, firmId, clientId, engagementId, grantedBy: actorId, reason: 'synthetic upload-session acceptance' } });
      for (const capability of ['ENGAGEMENT_READ', 'FIELDWORK_WRITE'] as const) await db.roleGrant.create({ data: { userId: localFixtureId, capability, firmId, clientId, engagementId, grantedBy: localFixtureId, reason: 'synthetic API upload-session acceptance' } });
      await db.clientRepository.create({ data: { firmId, clientId, purpose: 'evidence', provider: 'graph', driveId: 'upload-drive', folderId: 'upload-evidence-folder' } });

      await assert.rejects(initiateDocumentUpload(otherActorId, { engagementId, category: '03_Fieldwork & Testing', filename: 'blocked.pdf', contentType: 'application/pdf', sizeBytes: 12 }), /not granted|authorization/);
      await assert.rejects(initiateDocumentUpload(actorId, { engagementId, category: '03_Fieldwork & Testing', filename: 'macro-enabled.xlsm', contentType: 'application/vnd.ms-excel.sheet.macroEnabled.12', sizeBytes: 128 }), /Bad Request Exception/, 'macro-enabled workbooks are rejected before an upload session is created');
      assert.equal(await db.documentUploadSession.count({ where: { engagementId, originalFilename: 'macro-enabled.xlsm' } }), 0, 'unsupported workbook MIME cannot create an upload session');

      const interrupted = await initiateDocumentUpload(actorId, { engagementId, category: '03_Fieldwork & Testing', filename: 'interrupted.pdf', contentType: 'application/pdf', sizeBytes: 12 }) as { id: string };
      assert.equal(await db.document.count({ where: { engagementId } }), 0, 'an initiated but interrupted transfer creates no document');
      assert.equal((await db.documentUploadSession.findUniqueOrThrow({ where: { id: interrupted.id } })).status, 'INITIATED');
      const unauthorizedBytes = Buffer.from('%PDF-1.7\nforeign');
      await assert.rejects(receiveDocumentUpload(otherActorId, interrupted.id, { filename: 'interrupted.pdf', mimetype: 'application/pdf', file: (async function* () { yield unauthorizedBytes; })() }), /Upload session not found/);
      await assert.rejects(finalizeDocumentUpload(otherActorId, interrupted.id), /Upload session not found/);

      const spoofed = await initiateDocumentUpload(actorId, { engagementId, category: '03_Fieldwork & Testing', filename: 'spoofed.pdf', contentType: 'application/pdf', sizeBytes: 9 }) as { id: string };
      const csvBytes = Buffer.from('code,name');
      await assert.rejects(receiveDocumentUpload(actorId, spoofed.id, { filename: 'spoofed.pdf', mimetype: 'application/pdf', file: (async function* () { yield csvBytes; })() }), /content does not match/);
      assert.equal(await db.document.count({ where: { engagementId } }), 0, 'MIME spoofing cannot create an attached document');

      const mismatchedSize = await initiateDocumentUpload(actorId, { engagementId, category: '03_Fieldwork & Testing', filename: 'mismatched.pdf', contentType: 'application/pdf', sizeBytes: 17 }) as { id: string };
      const mismatchedBytes = Buffer.from('%PDF-1.7\nsmall');
      await assert.rejects(receiveDocumentUpload(actorId, mismatchedSize.id, { filename: 'mismatched.pdf', mimetype: 'application/pdf', file: (async function* () { yield mismatchedBytes; })() }), /size does not match/);
      assert.equal(await db.document.count({ where: { engagementId } }), 0, 'declared and observed sizes must match before bytes are attached');

      const eicarBytes = Buffer.from('%PDF-1.7\nEICAR-STANDARD-ANTIVIRUS-TEST-FILE\n');
      const infected = await initiateDocumentUpload(actorId, { engagementId, category: '03_Fieldwork & Testing', filename: 'infected.pdf', contentType: 'application/pdf', sizeBytes: eicarBytes.byteLength }) as { id: string };
      const storedBeforeScan = await db.storedObject.count({ where: { engagementId } });
      await assert.rejects(receiveDocumentUpload(actorId, infected.id, { filename: 'infected.pdf', mimetype: 'application/pdf', file: (async function* () { yield eicarBytes; })() }), /security scanning/);
      assert.equal((await db.documentUploadSession.findUniqueOrThrow({ where: { id: infected.id } })).status, 'FAILED', 'a positive malware result permanently fails the initiated session');
      assert.equal(await db.storedObject.count({ where: { engagementId } }), storedBeforeScan, 'malware is rejected before a storage record or provider write is created');
      assert.equal(await db.document.count({ where: { engagementId } }), 0);
      assert.equal(await db.documentVersion.count({ where: { engagementId } }), 0);
      assert.equal(objects.size, 0, 'infected bytes never reach Graph');

      for (const [filename, activePdf] of [
        ['javascript-action.pdf', syntheticPdf('/OpenAction << /S /JavaScript /JS (app.alert\\(1\\)) >>')],
        ['external-link.pdf', syntheticPdf('', '/Annots [5 0 R]')],
      ] as const) {
        const unsafe = await initiateDocumentUpload(actorId, { engagementId, category: '03_Fieldwork & Testing', filename, contentType: 'application/pdf', sizeBytes: activePdf.byteLength }) as { id: string };
        const objectsBeforeInspection = await db.storedObject.count({ where: { engagementId } });
        await assert.rejects(receiveDocumentUpload(actorId, unsafe.id, { filename, mimetype: 'application/pdf', file: (async function* () { yield activePdf; })() }), /PDF is encrypted, contains prohibited active content/);
        assert.equal((await db.documentUploadSession.findUniqueOrThrow({ where: { id: unsafe.id } })).status, 'FAILED', 'a PDF with active content permanently fails its session');
        assert.equal(await db.storedObject.count({ where: { engagementId } }), objectsBeforeInspection, 'active PDF content is rejected before storage metadata is created');
        assert.equal(objects.size, 0, 'active PDF content never reaches Graph');
      }

      const offlineBytes = Buffer.from('%PDF-1.7\nscanner-offline');
      const unavailable = await initiateDocumentUpload(actorId, { engagementId, category: '03_Fieldwork & Testing', filename: 'scanner-offline.pdf', contentType: 'application/pdf', sizeBytes: offlineBytes.byteLength }) as { id: string };
      const scannerPort = process.env.CLAMAV_PORT;
      process.env.CLAMAV_PORT = '1';
      try {
        await assert.rejects(receiveDocumentUpload(actorId, unavailable.id, { filename: 'scanner-offline.pdf', mimetype: 'application/pdf', file: (async function* () { yield offlineBytes; })() }), /Security scanning is unavailable/);
      } finally { process.env.CLAMAV_PORT = scannerPort ?? String(testScanner.port); }
      assert.equal((await db.documentUploadSession.findUniqueOrThrow({ where: { id: unavailable.id } })).status, 'FAILED', 'scanner outages fail closed and cannot be retried as an active upload');
      assert.equal(await db.storedObject.count({ where: { engagementId } }), storedBeforeScan, 'scanner outages are detected before creating storage metadata');
      assert.equal(objects.size, 0, 'scanner outages never trigger Graph writes');

      const failedProviderBytes = syntheticPdf();
      const failedProvider = await initiateDocumentUpload(actorId, { engagementId, category: '03_Fieldwork & Testing', filename: 'provider-failure.pdf', contentType: 'application/pdf', sizeBytes: failedProviderBytes.byteLength }) as { id: string };
      failNextProviderUpload = true;
      await assert.rejects(receiveDocumentUpload(actorId, failedProvider.id, { filename: 'provider-failure.pdf', mimetype: 'application/pdf', file: (async function* () { yield failedProviderBytes; })() }), /Graph upload failed \(503\)/);
      assert.equal((await db.documentUploadSession.findUniqueOrThrow({ where: { id: failedProvider.id } })).status, 'FAILED', 'provider rejection never leaves a session that can be finalized');
      assert.equal(await db.document.count({ where: { engagementId } }), 0, 'provider failure cannot attach partial evidence');
      assert.equal(await db.documentVersion.count({ where: { engagementId } }), 0, 'provider failure cannot create immutable version metadata');
      assert.equal((await db.storedObject.findFirstOrThrow({ where: { engagementId, status: 'UPLOADING', sha256: createHash('sha256').update(failedProviderBytes).digest('hex') } })).status, 'UPLOADING', 'unknown provider outcome remains tracked for the grace-period cleanup/reconciliation path');

      const pdfBytes = syntheticPdf();
      const frozen = await initiateDocumentUpload(actorId, { engagementId, category: '03_Fieldwork & Testing', filename: 'frozen.pdf', contentType: 'application/pdf', sizeBytes: pdfBytes.byteLength, expectedSha256: createHash('sha256').update(pdfBytes).digest('hex') }) as { id: string };
      await receiveDocumentUpload(actorId, frozen.id, { filename: 'frozen.pdf', mimetype: 'application/pdf', file: (async function* () { yield pdfBytes.subarray(0, 5); yield pdfBytes.subarray(5); })() });
      await db.engagement.update({ where: { id: engagementId }, data: { state: 'DELIVERABLE_RELEASE' } });
      await assert.rejects(finalizeDocumentUpload(actorId, frozen.id), /does not permit uploads/);
      assert.equal(await db.document.count({ where: { engagementId } }), 0, 'a workflow freeze after transfer prevents attachment');
      await db.engagement.update({ where: { id: engagementId }, data: { state: 'FIELDWORK_EXECUTION' } });
      // Both at once: the upload starts while the stage changes. It waits for that change, reads the new stage and files nothing.
      let late: Promise<unknown> | undefined;
      await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${engagementId}::uuid FOR UPDATE`;
        late = finalizeDocumentUpload(actorId, frozen.id).then(() => 'filed', (error: Error) => error.message);
        await waitForLock(tx);
        await tx.engagement.update({ where: { id: engagementId }, data: { state: 'MANAGERIAL_REVIEW' } });
      });
      assert.match(String(await late), /does not permit uploads/);
      assert.equal((await db.documentUploadSession.findUniqueOrThrow({ where: { id: frozen.id } })).documentId, null);
      await db.engagement.update({ where: { id: engagementId }, data: { state: 'FIELDWORK_EXECUTION' } });
      const finalized = await finalizeDocumentUpload(actorId, frozen.id) as { documentId: string; documentVersionId: string; sha256: string; sizeBytes: number };
      const document = await db.document.findFirstOrThrow({ where: { id: finalized.documentId, engagementId } });
      const version = await db.documentVersion.findFirstOrThrow({ where: { id: finalized.documentVersionId, engagementId, documentId: document.id } });
      assert.equal(finalized.sha256, createHash('sha256').update(pdfBytes).digest('hex'));
      assert.equal(finalized.sizeBytes, pdfBytes.byteLength);
      const scope = { firmId, clientId, engagementId };
      assert.equal(await matchesFieldworkReceipt(db, scope, actorId, finalized), true);
      assert.equal(await matchesFieldworkReceipt(db, scope, otherActorId, finalized), false);
      assert.equal(await matchesFieldworkReceipt(db, { firmId, clientId: otherClientId, engagementId: otherEngagementId }, actorId, finalized), false);
      assert.equal(await matchesFieldworkReceipt(db, scope, actorId, { ...finalized, sha256: '0'.repeat(64) }), false);
      assert.equal(version.storageReference.startsWith('graph:'), true);
      assert.equal((await db.documentUploadSession.findUniqueOrThrow({ where: { id: frozen.id } })).status, 'FINALIZED');
      assert.deepEqual(await finalizeDocumentUpload(actorId, frozen.id), finalized, 'a same-actor retry returns the immutable finalized result');
      assert.equal(await db.document.count({ where: { engagementId } }), 1, 'finalize replay never duplicates a document');
      assert.equal(await db.storedObject.count({ where: { engagementId, documentId: document.id, status: 'REFERENCED' } }), 1);
      await assert.rejects(db.$executeRaw`UPDATE "DocumentUploadSession" SET status = 'STORED', version = version + 1 WHERE id = ${frozen.id}::uuid`, /invalid state transition|check constraint/i);

      const abandonedBytes = syntheticPdf();
      const abandoned = await initiateDocumentUpload(actorId, { engagementId, category: '03_Fieldwork & Testing', filename: 'abandoned.pdf', contentType: 'application/pdf', sizeBytes: abandonedBytes.byteLength }) as { id: string };
      await receiveDocumentUpload(actorId, abandoned.id, { filename: 'abandoned.pdf', mimetype: 'application/pdf', file: (async function* () { yield abandonedBytes; })() });
      const abandonedRow = await db.storedObject.findFirstOrThrow({ where: { engagementId, status: 'PENDING', documentId: null, sha256: createHash('sha256').update(abandonedBytes).digest('hex') } });
      await db.$executeRaw`UPDATE "StoredObject" SET "createdAt" = now() - interval '2 hours' WHERE id = ${abandonedRow.id}::uuid`;
      const sweep = await new UploadSweepService(db, new SystemClock(), documentStorage).sweep({ olderThanMinutes: 60 });
      assert.equal(sweep.cleaned, 1, 'an expired, unreferenced Graph stage is recycled');
      assert.deepEqual(recycledItemIds, [decodeGraphReference(abandonedRow.reference!).itemId]);
      assert.equal((await db.storedObject.findUniqueOrThrow({ where: { id: abandonedRow.id } })).status, 'CLEANED');
      await assert.rejects(finalizeDocumentUpload(actorId, abandoned.id), /no longer matches|not ready/);

      @Module({ controllers: [DocumentUploadsController], providers: [InternalIdentityGuard] })
      class UploadApiModule {}
      const app = await NestFactory.create<NestFastifyApplication>(UploadApiModule, createFastifyAdapter(), { logger: false });
      try {
        await configureHttpSecurity(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
        app.setGlobalPrefix('api/v1');
        await app.listen(0, '127.0.0.1');
        const address = app.getHttpServer().address();
        assert.ok(address && typeof address === 'object');
        const origin = `http://127.0.0.1:${address.port}`;
        const apiHeaders = { authorization: 'Bearer document-upload-integration-token' };
        const oversizedInit = await fetch(`${origin}/api/v1/documents/uploads`, { method: 'POST', headers: { ...apiHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ engagementId, category: '03_Fieldwork & Testing', filename: 'oversized.pdf', contentType: 'application/pdf', sizeBytes: 15_000_001 }) });
        assert.equal(oversizedInit.status, 400, 'the shared contract rejects declared sizes above 15 MB before a session is persisted');
        const apiPdf = syntheticPdf();
        const create = await fetch(`${origin}/api/v1/documents/uploads`, { method: 'POST', headers: { ...apiHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ engagementId, category: '03_Fieldwork & Testing', filename: 'api-evidence.pdf', contentType: 'application/pdf', sizeBytes: apiPdf.byteLength }) });
        assert.equal(create.status, 201);
        const created = await create.json() as { id: string; status: string };
        assert.equal(created.status, 'INITIATED');
        const unauthorized = await fetch(`${origin}/api/v1/documents/uploads/${created.id}/content`, { method: 'PUT', body: new FormData() });
        assert.equal(unauthorized.status, 401, 'multipart transport still passes through the staff identity guard');
        const form = new FormData();
        form.append('file', new Blob([apiPdf], { type: 'application/pdf' }), 'api-evidence.pdf');
        const uploaded = await fetch(`${origin}/api/v1/documents/uploads/${created.id}/content`, { method: 'PUT', headers: apiHeaders, body: form });
        assert.equal(uploaded.status, 200);
        assert.equal((await uploaded.json() as { status: string }).status, 'STORED');
        const finalizedApi = await fetch(`${origin}/api/v1/documents/uploads/${created.id}/finalize`, { method: 'POST', headers: apiHeaders });
        assert.equal(finalizedApi.status, 201);
        const finalizedBody = await finalizedApi.json() as { documentId: string; sizeBytes: number };
        assert.equal(finalizedBody.sizeBytes, apiPdf.byteLength);
        const rejectedPath = await fetch(`${origin}/api/v1/documents/uploads`, { method: 'PUT', headers: { ...apiHeaders, 'content-type': 'multipart/form-data; boundary=bad' }, body: 'raw' });
        assert.equal(rejectedPath.status, 415, 'multipart is rejected on every route except the UUID-bound upload content endpoint');
      } finally { await app.close(); }
      console.log('upload sessions bind actor and scope, verify PDF bytes/hash, reject workflow freeze, and attach immutable provider version only after finalization');
    } finally { await db.$disconnect(); }
  } finally {
    globalThis.fetch = originalFetch;
    for (const [name, value] of originalEnv) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    if (scanner) await new Promise<void>(resolve => scanner!.close(() => resolve()));
    await container.stop();
  }
});

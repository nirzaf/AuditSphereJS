import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

type State = {
  clientId: string; operationKind: string; clientName: string; safetyGeneration: string; reviewBasis: string;
  profile: Record<string, string | null>; contactId: null; contact: null; currentPrimary: unknown[];
};

test('client profile maintenance is reviewed, generation-fenced and keeps immutable receipts', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_profile').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-profile-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), otherFirm = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Profile firm' } });
    await db.firm.create({ data: { id: otherFirm, name: 'Other firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });
    const alpha = (await db.client.create({ data: { firmId, name: 'Alpha', legalName: 'Alpha Trading WLL', taxId: 'TAX-100', legalForm: 'WLL' } })).id;
    const beta = (await db.client.create({ data: { firmId, name: 'Beta Engagement Only' } })).id;
    const foreign = (await db.client.create({ data: { firmId: otherFirm, name: 'Foreign client' } })).id;
    const existing = async (clientId: string) => {
      const id = (await db.engagement.create({ data: { firmId, clientId, name: 'Audit', serviceRoute: 'StatutoryAudit', serviceProfileId: 'standard', periodStart: new Date('2025-01-01T00:00:00Z'), periodEnd: new Date('2025-12-31T00:00:00Z') } })).id;
      await db.membership.create({ data: { userId: fixtureUser, firmId, clientId, engagementId: id, role: 'APPROVER' } });
      return id;
    };
    await existing(alpha);
    const betaAudit = await existing(beta);
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId, clientId: alpha, grantedBy: fixtureUser, reason: 'client read' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, clientId: alpha, grantedBy: fixtureUser, reason: 'client-wide' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, clientId: beta, engagementId: betaAudit, grantedBy: fixtureUser, reason: 'one engagement' } });

    app = await NestFactory.create((() => {
      class ProfileModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(ProfileModule);
      return ProfileModule;
    })(), new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const base = (clientId: string) => `${origin}/api/ui/clients/${clientId}/profile-maintenance`;
    const get = (url: string) => fetch(url, { headers: { cookie } });
    const post = (url: string, body: unknown, xsrf = true) => fetch(url, {
      method: 'POST', body: JSON.stringify(body),
      headers: { cookie, 'content-type': 'application/json', ...(xsrf ? { 'x-xsrf-token': jar.get('XSRF-TOKEN')! } : {}) },
    });
    const denied = { code: 'scope.denied', message: 'This client maintenance workspace is unavailable.' };
    const readState = async (): Promise<State> => {
      const response = await get(base(alpha));
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json() as Promise<State>;
    };

    // State: the exact profile in the source shape, mapped from this application's client columns.
    const state = await readState();
    assert.deepEqual(Object.keys(state), ['clientId', 'operationKind', 'clientName', 'safetyGeneration', 'reviewBasis', 'profile', 'contactId', 'contact', 'currentPrimary']);
    assert.deepEqual({ ...state, reviewBasis: 'x' }, {
      clientId: alpha, operationKind: 'PROFILE', clientName: 'Alpha', safetyGeneration: '1', reviewBasis: 'x',
      profile: { legalName: 'Alpha Trading WLL', commercialName: null, registrationNumber: null, taxRegistrationNumber: 'TAX-100', entityType: 'WLL', jurisdiction: null, restrictedProfile: null },
      contactId: null, contact: null, currentPrimary: [],
    });
    assert.match(state.reviewBasis, /^[0-9a-f]{64}$/);
    for (const clientId of [beta, foreign, randomUUID()]) {
      const response = await get(base(clientId));
      assert.equal(response.status, 403, 'an engagement-scoped grant, another firm or an unknown client is unavailable');
      assert.deepEqual(await response.json(), denied);
    }
    assert.equal((await get(`${origin}/api/ui/clients/not-a-guid/profile-maintenance`)).status, 404);

    // Preview: trimmed fields, blanks become null, limits as the source.
    const profile = {
      legalName: '  Alpha Trading Holdings WLL ', commercialName: ' Alpha ', registrationNumber: ' CR-12345 ', taxRegistrationNumber: ' TAX-200 ',
      entityType: ' WLL ', jurisdiction: ' Qatar ', restrictedProfile: '   ',
    };
    const canonical = { legalName: 'Alpha Trading Holdings WLL', commercialName: 'Alpha', registrationNumber: 'CR-12345', taxRegistrationNumber: 'TAX-200', entityType: 'WLL', jurisdiction: 'Qatar', restrictedProfile: null };
    const invalid = { code: 'crm.invalid', message: 'Enter valid client details before review.' };
    const requestId = randomUUID();
    for (const bad of [
      { ...profile, legalName: '   ' }, { ...profile, taxRegistrationNumber: 'x'.repeat(65) }, { ...profile, entityType: 'x'.repeat(65) },
      { ...profile, legalName: 7 }, { ...profile, jurisdiction: 'Qa\u0000tar' }, { ...profile, extra: 'field' },
    ]) {
      const response = await post(`${base(alpha)}/preview`, { requestId, reviewBasis: state.reviewBasis, profile: bad });
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), invalid);
    }
    const contactToo = await post(`${base(alpha)}/preview`, { requestId, reviewBasis: state.reviewBasis, profile, contact: {} });
    assert.equal(contactToo.status, 400, 'a profile request cannot carry a contact');
    assert.equal((await post(`${base(alpha)}/preview`, { requestId, reviewBasis: state.reviewBasis, profile }, false)).status, 403, 'unsafe methods need the XSRF token');
    const stale = await post(`${base(alpha)}/preview`, { requestId, reviewBasis: 'a'.repeat(64), profile });
    assert.equal(stale.status, 409);
    assert.deepEqual(await stale.json(), { code: 'generation.stale', message: 'Client context changed. Refresh and review again.' });
    const deniedPreview = await post(`${base(beta)}/preview`, { requestId, reviewBasis: state.reviewBasis, profile });
    assert.equal(deniedPreview.status, 403);

    const previewResponse = await post(`${base(alpha)}/preview`, { requestId, reviewBasis: state.reviewBasis, profile });
    assert.equal(previewResponse.status, 200);
    const preview = (await previewResponse.json()).value;
    assert.deepEqual({ ...preview, requestHash: 'h' }, {
      clientId: alpha, operationKind: 'PROFILE', contactId: null, requestId, reviewBasis: state.reviewBasis, requestHash: 'h',
      beforeJson: JSON.stringify({ Profile: { LegalName: 'Alpha Trading WLL', CommercialName: null, RegistrationNumber: null, TaxRegistrationNumber: 'TAX-100', EntityType: 'WLL', Jurisdiction: null, RestrictedProfile: null }, Contact: null, Primary: [] }),
      afterJson: JSON.stringify({ Profile: { LegalName: canonical.legalName, CommercialName: 'Alpha', RegistrationNumber: 'CR-12345', TaxRegistrationNumber: 'TAX-200', EntityType: 'WLL', Jurisdiction: 'Qatar', RestrictedProfile: null }, Contact: null, Primary: [] }),
      replacedPrimary: [], resultPrimary: [],
    });
    assert.equal((await readState()).safetyGeneration, '1', 'a preview changes nothing');

    // Execute needs the reviewed flag and the exact request hash.
    const confirm = { code: 'crm.invalid', message: 'Preview and explicitly confirm the exact client maintenance intent.' };
    const intent = { requestId, reviewBasis: state.reviewBasis, profile, reviewed: true, expectedRequestHash: preview.requestHash };
    for (const bad of [{ ...intent, reviewed: false }, { ...intent, expectedRequestHash: 'b'.repeat(64) }, { ...intent, profile: { ...profile, jurisdiction: 'Bahrain' } }]) {
      const response = await post(base(alpha), bad);
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), confirm);
    }
    const executed = await post(base(alpha), intent);
    assert.equal(executed.status, 200);
    const receipt = (await executed.json()).value;
    assert.deepEqual(Object.keys(receipt), ['id', 'clientId', 'contactId', 'operationKind', 'actorId', 'actorEpoch', 'requestId', 'requestHash', 'reviewBasis', 'previousGeneration', 'resultGeneration', 'beforeJson', 'afterJson', 'createdAt']);
    assert.equal(receipt.clientId, alpha);
    assert.equal(receipt.contactId, null);
    assert.equal(receipt.operationKind, 'PROFILE');
    assert.equal(receipt.actorId, fixtureUser);
    assert.equal(typeof receipt.actorEpoch, 'number');
    assert.equal(receipt.requestHash, preview.requestHash);
    assert.equal(receipt.previousGeneration, '1');
    assert.equal(receipt.resultGeneration, '2');
    assert.equal(receipt.beforeJson, preview.beforeJson);
    assert.equal(receipt.afterJson, preview.afterJson);
    const saved = await db.client.findUniqueOrThrow({ where: { id: alpha } });
    assert.deepEqual(
      { name: saved.name, legalName: saved.legalName, commercialName: saved.commercialName, registrationNumber: saved.registrationNumber, taxId: saved.taxId, legalForm: saved.legalForm, jurisdiction: saved.jurisdiction, restrictedProfile: saved.restrictedProfile, inputGeneration: saved.inputGeneration },
      { name: canonical.legalName, legalName: canonical.legalName, commercialName: 'Alpha', registrationNumber: 'CR-12345', taxId: 'TAX-200', legalForm: 'WLL', jurisdiction: 'Qatar', restrictedProfile: null, inputGeneration: 2n },
    );
    const retry = await post(base(alpha), intent);
    assert.equal(retry.status, 200);
    assert.deepEqual((await retry.json()).value, receipt, 'a retry returns the committed receipt');
    assert.equal((await db.client.findUniqueOrThrow({ where: { id: alpha } })).inputGeneration, 2n, 'a retry changes nothing');
    const staleExecute = await post(base(alpha), { ...intent, requestId: randomUUID(), expectedRequestHash: undefined });
    assert.equal(staleExecute.status, 400);

    // A new request on the old basis is stale.
    const secondId = randomUUID();
    const secondPreview = await post(`${base(alpha)}/preview`, { requestId: secondId, reviewBasis: state.reviewBasis, profile });
    assert.equal(secondPreview.status, 409);

    // The client page shows the maintained profile and the new generation.
    const page = await (await get(`${origin}/api/ui/clients/${alpha}`)).json();
    assert.equal(page.name, canonical.legalName);
    assert.equal(page.commercialName, 'Alpha');
    assert.equal(page.registrationNumber, 'CR-12345');
    assert.equal(page.jurisdiction, 'Qatar');
    assert.equal(page.safetyGeneration, '2');

    // Receipt lookup is actor-owned and bound to the exact intent.
    const lookup = await get(`${base(alpha)}/receipts/${requestId}?requestHash=${preview.requestHash}`);
    assert.equal(lookup.status, 200);
    assert.deepEqual(await lookup.json(), { found: true, receipt });
    const missing = await get(`${base(alpha)}/receipts/${randomUUID()}?requestHash=${preview.requestHash}`);
    assert.deepEqual(await missing.json(), { found: false, receipt: null });
    const mismatch = await get(`${base(alpha)}/receipts/${requestId}?requestHash=${'c'.repeat(64)}`);
    assert.equal(mismatch.status, 409);
    assert.deepEqual(await mismatch.json(), { code: 'idempotency.conflict', message: 'This reference belongs to a different exact client maintenance intent.' });
    const badHash = await get(`${base(alpha)}/receipts/${requestId}?requestHash=nothex`);
    assert.equal(badHash.status, 403);
    assert.deepEqual(await badHash.json(), { code: 'scope.denied', message: 'The retained client maintenance request is unavailable.' });

    // A request identity cannot be reused for a different intent.
    const fresh = await readState();
    const reuse = { requestId, reviewBasis: fresh.reviewBasis, profile: { ...profile, jurisdiction: 'Bahrain' }, reviewed: true };
    const reusePreview = (await (await post(`${base(alpha)}/preview`, reuse)).json()).value;
    const conflict = await post(base(alpha), { ...reuse, expectedRequestHash: reusePreview.requestHash });
    assert.equal(conflict.status, 409);
    assert.deepEqual(await conflict.json(), { code: 'idempotency.conflict', message: 'A changed client maintenance intent cannot reuse this request identity.' });

    // Receipts are append-only.
    await assert.rejects(db.clientMaintenanceReceipt.update({ where: { id: receipt.id }, data: { afterJson: '{}' } }), /append-only/);
    await assert.rejects(db.clientMaintenanceReceipt.delete({ where: { id: receipt.id } }), /append-only/);

    // Losing preparation authority closes the workspace, its commands and its receipts.
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', clientId: alpha, engagementId: null }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    assert.equal((await get(base(alpha))).status, 403);
    assert.equal((await post(base(alpha), intent)).status, 403);
    assert.equal((await get(`${base(alpha)}/receipts/${requestId}?requestHash=${preview.requestHash}`)).status, 403);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

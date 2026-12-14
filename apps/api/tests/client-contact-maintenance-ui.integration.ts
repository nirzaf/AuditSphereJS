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

type Contact = {
  fullName: string; email: string; role: string; phone: string | null; title: string | null; signatoryAuthority: string | null;
  approvedScope: string | null; validFrom: string | null; validTo: string | null; primary: boolean; isActive: boolean;
};
type State = {
  clientId: string; operationKind: string; clientName: string; safetyGeneration: string; reviewBasis: string;
  profile: Record<string, string | null>; contactId: string; contact: Contact; currentPrimary: { id: string; name: string }[];
};

test('client contact maintenance is reviewed, generation-fenced and keeps immutable receipts', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_contact_maint').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-contact-maint-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController, resolveRecipient } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Contact firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });
    const alpha = (await db.client.create({ data: { firmId, name: 'Alpha', legalName: 'Alpha Trading WLL' } })).id;
    const beta = (await db.client.create({ data: { firmId, name: 'Beta' } })).id;
    const engagement = (await db.engagement.create({ data: { firmId, clientId: alpha, name: 'Audit', serviceRoute: 'StatutoryAudit', serviceProfileId: 'standard', periodStart: new Date('2025-01-01T00:00:00Z'), periodEnd: new Date('2025-12-31T00:00:00Z') } })).id;
    await db.membership.create({ data: { userId: fixtureUser, firmId, clientId: alpha, engagementId: engagement, role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', firmId, clientId: alpha, grantedBy: fixtureUser, reason: 'client-wide' } });
    const contact = (data: Record<string, unknown>, clientId = alpha) =>
      db.clientContact.create({ data: { firmId, clientId, createdBy: fixtureUser, name: 'x', email: 'x@example.test', ...data } as never });
    const plain = (await contact({ name: 'Mona Saleh', email: 'Mona@Alpha.example', contactRole: 'Finance Director' })).id;
    const current = (await contact({ name: 'Omar Haddad', email: 'omar@alpha.example', contactRole: 'Owner', clientPrimary: true })).id;
    const dispatch = (await contact({ name: 'Layla Nasser', email: 'layla@alpha.example', role: 'CFO_FD', isPrimary: true })).id;
    const elsewhere = (await contact({ name: 'Beta contact', email: 'b@beta.example', contactRole: 'Owner' }, beta)).id;

    app = await NestFactory.create((() => {
      class ContactModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(ContactModule);
      return ContactModule;
    })(), new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const base = (contactId: string, clientId = alpha) => `${origin}/api/ui/clients/${clientId}/contacts/${contactId}/maintenance`;
    const get = (url: string) => fetch(url, { headers: { cookie } });
    const post = (url: string, body: unknown, xsrf = true) => fetch(url, {
      method: 'POST', body: JSON.stringify(body),
      headers: { cookie, 'content-type': 'application/json', ...(xsrf ? { 'x-xsrf-token': jar.get('XSRF-TOKEN')! } : {}) },
    });
    const readState = async (contactId: string): Promise<State> => {
      const response = await get(base(contactId));
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json() as Promise<State>;
    };

    // State: the client profile, the exact contact and the client's primary contact set.
    const state = await readState(plain);
    assert.deepEqual({ ...state, reviewBasis: 'x' }, {
      clientId: alpha, operationKind: 'CONTACT', clientName: 'Alpha', safetyGeneration: '1', reviewBasis: 'x',
      profile: { legalName: 'Alpha Trading WLL', commercialName: null, registrationNumber: null, taxRegistrationNumber: null, entityType: null, jurisdiction: null, restrictedProfile: null },
      contactId: plain,
      contact: { fullName: 'Mona Saleh', email: 'Mona@Alpha.example', role: 'Finance Director', phone: null, title: null, signatoryAuthority: null, approvedScope: null, validFrom: null, validTo: null, primary: false, isActive: true },
      currentPrimary: [{ id: current, name: 'Omar Haddad' }],
    });
    for (const url of [base(elsewhere), base(elsewhere, beta), base(randomUUID())]) {
      const response = await get(url);
      assert.equal(response.status, 403, 'another client\'s contact, an unscoped client or an unknown contact is unavailable');
      assert.deepEqual(await response.json(), { code: 'scope.denied', message: 'This client maintenance workspace is unavailable.' });
    }
    assert.equal((await get(`${origin}/api/ui/clients/${alpha}/contacts/not-a-guid/maintenance`)).status, 404);
    const empty = await get(base('00000000-0000-0000-0000-000000000000'));
    assert.equal(empty.status, 400);
    assert.deepEqual(await empty.json(), { code: 'request.invalid', message: 'A valid client maintenance context is required.' });

    // Preview: trimmed, lower-cased email, blanks are null, instants are canonical UTC.
    const edit = {
      fullName: '  Mona Saleh Al-Kuwari ', email: ' Mona.Saleh@Alpha.Example ', role: ' Chief Financial Officer ', phone: ' +974 4000 0000 ',
      title: ' CFO ', signatoryAuthority: '  ', approvedScope: ' Statutory audit correspondence ', validFrom: '2026-01-01T03:00:00+03:00',
      validTo: '2026-12-31T00:00:00Z', primary: true, isActive: true,
    };
    const canonical: Contact = {
      fullName: 'Mona Saleh Al-Kuwari', email: 'mona.saleh@alpha.example', role: 'Chief Financial Officer', phone: '+974 4000 0000', title: 'CFO',
      signatoryAuthority: null, approvedScope: 'Statutory audit correspondence', validFrom: '2026-01-01T00:00:00.000Z', validTo: '2026-12-31T00:00:00.000Z',
      primary: true, isActive: true,
    };
    const invalid = { code: 'crm.invalid', message: 'Enter valid client details before review.' };
    const requestId = randomUUID();
    for (const bad of [
      { ...edit, fullName: ' ' }, { ...edit, email: 'not-an-email' }, { ...edit, email: 'a@b@c' }, { ...edit, role: '' },
      { ...edit, phone: 'x'.repeat(33) }, { ...edit, title: 'x'.repeat(101) }, { ...edit, signatoryAuthority: 'x'.repeat(65) },
      { ...edit, validFrom: '2027-01-01T00:00:00Z' }, { ...edit, validTo: 'tomorrow' }, { ...edit, primary: 'yes' },
      { ...edit, isActive: undefined }, { ...edit, extra: 'field' }, { ...edit, fullName: 'x'.repeat(201) },
    ]) {
      const response = await post(`${base(plain)}/preview`, { requestId, reviewBasis: state.reviewBasis, contact: bad });
      assert.equal(response.status, 400, JSON.stringify(bad).slice(0, 80));
      assert.deepEqual(await response.json(), invalid);
    }
    assert.equal((await post(`${base(plain)}/preview`, { requestId, reviewBasis: state.reviewBasis, contact: edit, profile: {} })).status, 400, 'a contact request cannot carry a profile');
    assert.equal((await post(`${base(plain)}/preview`, { requestId, reviewBasis: state.reviewBasis, contact: edit }, false)).status, 403);
    const stale = await post(`${base(plain)}/preview`, { requestId, reviewBasis: 'a'.repeat(64), contact: edit });
    assert.equal(stale.status, 409);
    assert.deepEqual(await stale.json(), { code: 'generation.stale', message: 'Client context changed. Refresh and review again.' });

    const previewResponse = await post(`${base(plain)}/preview`, { requestId, reviewBasis: state.reviewBasis, contact: edit });
    assert.equal(previewResponse.status, 200);
    const preview = (await previewResponse.json()).value;
    assert.deepEqual(Object.keys(preview), ['clientId', 'operationKind', 'contactId', 'requestId', 'reviewBasis', 'requestHash', 'beforeJson', 'afterJson', 'replacedPrimary', 'resultPrimary']);
    assert.equal(preview.operationKind, 'CONTACT');
    assert.equal(preview.contactId, plain);
    assert.deepEqual(preview.replacedPrimary, [{ id: current, name: 'Omar Haddad' }]);
    assert.deepEqual(preview.resultPrimary, [{ id: plain, name: 'Mona Saleh Al-Kuwari' }]);
    const before = JSON.parse(preview.beforeJson), after = JSON.parse(preview.afterJson);
    assert.equal(before.Profile.LegalName, 'Alpha Trading WLL');
    assert.deepEqual(before.Contact, { FullName: 'Mona Saleh', Email: 'Mona@Alpha.example', Role: 'Finance Director', Phone: null, Title: null, SignatoryAuthority: null, ApprovedScope: null, ValidFrom: null, ValidTo: null, Primary: false, IsActive: true });
    assert.deepEqual(before.Primary, [{ Id: current, Name: 'Omar Haddad' }]);
    assert.equal(after.Profile, null, 'as in the source, a contact change carries no profile after-document');
    assert.deepEqual(after.Contact, { FullName: canonical.fullName, Email: canonical.email, Role: canonical.role, Phone: canonical.phone, Title: canonical.title, SignatoryAuthority: null, ApprovedScope: canonical.approvedScope, ValidFrom: canonical.validFrom, ValidTo: canonical.validTo, Primary: true, IsActive: true });
    assert.deepEqual(after.Primary, [{ Id: plain, Name: 'Mona Saleh Al-Kuwari' }]);

    // Execute: an exact confirmation is required.
    const confirm = { requestId, reviewBasis: state.reviewBasis, contact: edit, reviewed: true, expectedRequestHash: preview.requestHash };
    const confirmMessage = { code: 'crm.invalid', message: 'Preview and explicitly confirm the exact client maintenance intent.' };
    for (const bad of [{ ...confirm, reviewed: false }, { ...confirm, expectedRequestHash: 'b'.repeat(64) }, { ...confirm, contact: { ...edit, title: 'CEO' } }]) {
      const response = await post(base(plain), bad);
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), confirmMessage);
    }
    const executed = await post(base(plain), confirm);
    assert.equal(executed.status, 200);
    const receipt = (await executed.json()).value;
    assert.equal(receipt.contactId, plain);
    assert.equal(receipt.operationKind, 'CONTACT');
    assert.equal(receipt.previousGeneration, '1');
    assert.equal(receipt.resultGeneration, '2');
    assert.equal(receipt.beforeJson, preview.beforeJson);
    assert.equal(receipt.afterJson, preview.afterJson);
    const saved = await db.clientContact.findUniqueOrThrow({ where: { id: plain } });
    assert.equal(saved.name, canonical.fullName);
    assert.equal(saved.email, canonical.email);
    assert.equal(saved.contactRole, canonical.role);
    assert.equal(saved.role, null, 'the dispatch routing role is never set here');
    assert.equal(saved.phone, canonical.phone);
    assert.equal(saved.approvedScope, canonical.approvedScope);
    assert.equal(saved.validFrom?.toISOString(), canonical.validFrom);
    assert.equal(saved.clientPrimary, true);
    assert.equal((await db.clientContact.findUniqueOrThrow({ where: { id: current } })).clientPrimary, false, 'the earlier primary is replaced');
    assert.equal((await db.client.findUniqueOrThrow({ where: { id: alpha } })).inputGeneration, 2n);

    const retry = await post(base(plain), confirm);
    assert.equal(retry.status, 200);
    assert.deepEqual((await retry.json()).value, receipt, 'a retry returns the same receipt');
    assert.equal((await post(`${base(plain)}/preview`, { requestId, reviewBasis: state.reviewBasis, contact: edit })).status, 409, 'the old review is stale');

    const lookup = await get(`${base(plain)}/receipts/${requestId}?requestHash=${preview.requestHash}`);
    assert.equal(lookup.status, 200);
    assert.deepEqual(await lookup.json(), { found: true, receipt });
    const wrongContact = await get(`${base(current)}/receipts/${requestId}?requestHash=${preview.requestHash}`);
    assert.equal(wrongContact.status, 409, 'the reference belongs to another contact');
    const unknown = await get(`${base(plain)}/receipts/${randomUUID()}?requestHash=${preview.requestHash}`);
    assert.deepEqual(await unknown.json(), { found: false, receipt: null });
    const reuse = await post(base(current), { ...confirm, reviewBasis: (await readState(current)).reviewBasis });
    assert.equal(reuse.status, 400, 'a request hash for another contact is not a confirmation');

    // Clearing primary keeps the other contacts as they are.
    const second = await readState(plain);
    assert.deepEqual(second.currentPrimary, [{ id: plain, name: 'Mona Saleh Al-Kuwari' }]);
    const unset = { ...edit, primary: false };
    const secondId = randomUUID();
    const secondPreview = (await (await post(`${base(plain)}/preview`, { requestId: secondId, reviewBasis: second.reviewBasis, contact: unset })).json()).value;
    assert.deepEqual(secondPreview.replacedPrimary, []);
    assert.deepEqual(secondPreview.resultPrimary, []);

    // A dispatch recipient keeps its stricter rules, and stops receiving once inactive.
    const routed = await readState(dispatch);
    assert.equal(routed.contact.role, 'CFO_FD');
    for (const bad of [{ fullName: 'L' }, { email: 'layla@localhost' }]) {
      const response = await post(`${base(dispatch)}/preview`, {
        requestId: randomUUID(), reviewBasis: routed.reviewBasis, contact: { ...routed.contact, ...bad },
      });
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), invalid);
    }
    assert.equal((await resolveRecipient(engagement, 'INVOICE')).contactId, dispatch);
    const deactivate = { ...routed.contact, role: 'Finance lead', isActive: false };
    const deactivateId = randomUUID();
    const deactivatePreview = (await (await post(`${base(dispatch)}/preview`, { requestId: deactivateId, reviewBasis: routed.reviewBasis, contact: deactivate })).json()).value;
    const deactivated = await post(base(dispatch), { requestId: deactivateId, reviewBasis: routed.reviewBasis, contact: deactivate, reviewed: true, expectedRequestHash: deactivatePreview.requestHash });
    assert.equal(deactivated.status, 200);
    const routedRow = await db.clientContact.findUniqueOrThrow({ where: { id: dispatch } });
    assert.equal(routedRow.role, 'CFO_FD', 'the routing role is unchanged');
    assert.equal(routedRow.isPrimary, true, 'the routing primary is unchanged');
    assert.equal(routedRow.contactRole, 'Finance lead');
    await assert.rejects(resolveRecipient(engagement, 'INVOICE'), /no primary CFO_FD contact/, 'an inactive contact receives no dispatch');
    await db.clientContact.update({ where: { id: dispatch }, data: { isActive: true, validTo: new Date(Date.now() - 60_000) } });
    await assert.rejects(resolveRecipient(engagement, 'INVOICE'), /no primary CFO_FD contact/, 'a contact past its window receives no dispatch');
    await db.clientContact.update({ where: { id: dispatch }, data: { validTo: null } });
    assert.equal((await resolveRecipient(engagement, 'INVOICE')).contactId, dispatch);

    // Receipts are append-only and the database refuses an inverted window.
    await assert.rejects(db.clientMaintenanceReceipt.update({ where: { id: receipt.id }, data: { afterJson: '{}' } }));
    await assert.rejects(db.clientMaintenanceReceipt.delete({ where: { id: receipt.id } }));
    await assert.rejects(db.clientContact.update({ where: { id: plain }, data: { validFrom: new Date('2027-01-01T00:00:00Z'), validTo: new Date('2026-01-01T00:00:00Z') } }));

    // Revoking the client-wide grant closes the workspace.
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE' }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    assert.equal((await get(base(plain))).status, 403);
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

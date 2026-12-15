import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

const sha256 = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
/** A minimal valid RGBA PNG; `corrupt` breaks the image data checksum. */
function png(width: number, height: number, corrupt = false): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (bytes: Buffer) => { let c = 0xffffffff; for (const b of bytes) c = table[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(body.length, 0); head.write(type, 4, 'ascii');
    const sum = Buffer.alloc(4); sum.writeUInt32BE((crc(Buffer.concat([head.subarray(4), body])) ^ (corrupt && type === 'IDAT' ? 1 : 0)) >>> 0, 0);
    return Buffer.concat([head, body, sum]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc(height * (1 + width * 4), 0x7f); for (let r = 0; r < height; r++) raw[r * (1 + width * 4)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('commercial settings keep versioned firm profiles and a reviewed approval matrix', { timeout: 180_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_commercial_settings').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-commercial-settings-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Settings firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', displayName: 'Pat Partner', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });

    app = await NestFactory.create((() => {
      class SettingsModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(SettingsModule);
      return SettingsModule;
    })(), new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const get = (path: string) => fetch(`${origin}/api/ui/${path}`, { headers: { cookie } });
    const post = (path: string, body?: unknown, xsrf = true) => fetch(`${origin}/api/ui/${path}`, {
      method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(xsrf ? { 'x-xsrf-token': jar.get('XSRF-TOKEN')! } : {}) },
    });
    const refused = async (response: Response, status: number, code: string, message?: string) => {
      assert.equal(response.status, status, await response.clone().text());
      const value = await response.json();
      if (message === undefined) assert.deepEqual(value, { code });
      else assert.deepEqual(value, { code, message });
    };
    const grant = (capability: string, clientId: string | null = null) =>
      db.roleGrant.create({ data: { userId: fixtureUser, capability, firmId, clientId, grantedBy: fixtureUser, reason: 'settings' } });
    const settings = async () => {
      const response = await get('commercial-settings');
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json();
    };
    const profile = (overrides: Record<string, unknown> = {}) => ({
      version: '0', legalName: '  Harbour Audit LLP ', address: 'West Bay, Doha', email: 'office@harbour.test', phone: '+974 4000 0000',
      accent: '#1a2b3c', closing: 'Yours faithfully', history: 'Founded 2001.', credentials: 'Registered auditors.', methodology: 'Risk-based.',
      reviewed: true, ...overrides,
    });
    const saveProfile = (body: unknown) => post('commercial-settings/profile', body);

    // Reading and editing need a firm-wide commercial grant; a client grant is not enough.
    await refused(await get('commercial-settings'), 403, 'scope.denied');
    const client = (await db.client.create({ data: { firmId, name: 'Doha Marine WLL' } })).id;
    await grant('COMMERCIAL_MANAGE', client);
    await refused(await get('commercial-settings'), 403, 'scope.denied');
    await refused(await saveProfile(profile()), 403, 'scope.denied', 'Access denied.');
    await refused(await post('commercial-settings/rules', { rulesRevision: sha256(''), kind: 'NON_STANDARD_TERMS', role: 'Partner', reviewed: true }), 403, 'scope.denied');
    await grant('COMMERCIAL_MANAGE');
    assert.deepEqual(await settings(), {
      canEdit: true, profile: null, rulesRevision: sha256(''), defaultDiscountThreshold: '10', defaultRole: 'Partner',
      approverRoles: ['Partner', 'Manager', 'Administrator'], rules: [],
    });

    // Profile: the endpoint's shape checks, then the source's field rules with their messages.
    for (const body of [profile({ reviewed: false }), profile({ version: 0 }), profile({ version: '-1' }), profile({ version: ' 1' }), profile({ legalName: 7 }), profile({ removeLogo: 'yes' }), []])
      await refused(await saveProfile(body), 400, 'request.invalid');
    const logo = png(64, 32);
    for (const [body, code, message] of [
      [profile({ legalName: ' A ' }), 'commercial.invalid', "Enter the firm's legal name (2 to 200 characters)."],
      [profile({ legalName: undefined }), 'commercial.invalid', "Enter the firm's legal name (2 to 200 characters)."],
      [profile({ accent: 'blue' }), 'commercial.invalid', 'The accent colour must be a #RRGGBB value.'],
      [profile({ address: 'x'.repeat(501) }), 'commercial.invalid', 'A profile field is too long.'],
      [profile({ phone: 'x'.repeat(61) }), 'commercial.invalid', 'A profile field is too long.'],
      [profile({ methodology: 'x'.repeat(16001) }), 'commercial.invalid', 'Tender profile chapters must each be at most 16,000 characters.'],
      [profile({ logoPngBase64: logo.toString('base64'), removeLogo: true }), 'commercial.logo-invalid', 'Choose either a replacement PNG or Remove logo, not both.'],
      [profile({ logoPngBase64: 'not base64!' }), 'commercial.logo-invalid', 'Upload a PNG logo of at most 128 KiB.'],
      [profile({ logoPngBase64: '' }), 'commercial.logo-invalid', 'Upload a PNG logo of at most 128 KiB.'],
      [profile({ logoPngBase64: Buffer.from('GIF89a not a png at all, padded to length').toString('base64') }), 'commercial.logo-invalid', 'The logo must be a readable PNG between 16x16 and 1024x512 pixels.'],
      [profile({ logoPngBase64: png(15, 15).toString('base64') }), 'commercial.logo-invalid', 'The logo must be a readable PNG between 16x16 and 1024x512 pixels.'],
      [profile({ logoPngBase64: png(64, 513).toString('base64') }), 'commercial.logo-invalid', 'The logo must be a readable PNG between 16x16 and 1024x512 pixels.'],
      [profile({ logoPngBase64: png(64, 32, true).toString('base64') }), 'commercial.logo-invalid', 'The logo must be a readable PNG between 16x16 and 1024x512 pixels.'],
      [profile({ logoPngBase64: logo.subarray(0, logo.length - 20).toString('base64') }), 'commercial.logo-invalid', 'The logo must be a readable PNG between 16x16 and 1024x512 pixels.'],
      [profile({ version: '1' }), 'revision.stale', 'Commercial profile changed; review its current version.'],
    ] as const) await refused(await saveProfile(body), code === 'revision.stale' ? 409 : 400, code, message);

    // A saved version is trimmed, upper-cases the accent, keeps the logo by its digest and repeats when unchanged.
    const saved = await saveProfile(profile({ logoPngBase64: logo.toString('base64') }));
    assert.equal(saved.status, 200, await saved.clone().text());
    const first = (await saved.json()).id;
    assert.deepEqual(await (await saveProfile(profile({ accent: '#1A2B3C', legalName: 'Harbour Audit LLP', version: '7' }))).json(), { id: first });
    let view = await settings();
    assert.deepEqual(view.profile, {
      version: '1', legalName: 'Harbour Audit LLP', address: 'West Bay, Doha', email: 'office@harbour.test', phone: '+974 4000 0000',
      accent: '#1A2B3C', closing: 'Yours faithfully', history: 'Founded 2001.', credentials: 'Registered auditors.', methodology: 'Risk-based.',
      hasLogo: true, logoSha256Hex: sha256(logo),
    });
    await refused(await saveProfile(profile({ closing: 'Kind regards' })), 409, 'revision.stale', 'Commercial profile changed; review its current version.');
    const second = (await (await saveProfile(profile({ closing: 'Kind regards', version: '1' }))).json()).id;
    assert.notEqual(second, first);
    view = await settings();
    assert.deepEqual([view.profile.version, view.profile.closing, view.profile.hasLogo], ['2', 'Kind regards', true]);
    const third = await saveProfile(profile({ closing: 'Kind regards', version: '2', removeLogo: true }));
    assert.equal(third.status, 200, await third.clone().text());
    view = await settings();
    assert.deepEqual([view.profile.version, view.profile.hasLogo, view.profile.logoSha256Hex], ['3', false, null]);
    await assert.rejects(db.firmCommercialProfile.update({ where: { id: first }, data: { legalName: 'Changed LLP' } }));
    await assert.rejects(db.firmCommercialProfile.delete({ where: { id: first } }));

    // Rules: the endpoint's shape checks, then the source's threshold rule and the revision proof.
    const rule = (overrides: Record<string, unknown> = {}) => ({ rulesRevision: view.rulesRevision, kind: 'DISCOUNT_OVER_PERCENT', threshold: '15', role: 'Manager', reviewed: true, ...overrides });
    const saveRule = async (body: unknown) => {
      const response = await post('commercial-settings/rules', body);
      assert.equal(response.status, 200, await response.clone().text());
      const id = (await response.json()).id as string;
      view = await settings();
      return id;
    };
    for (const body of [
      rule({ reviewed: false }), rule({ rulesRevision: 'A'.repeat(64) }), rule({ role: 'partner' }), rule({ role: 'RelationshipManager' }),
      rule({ threshold: null }), rule({ threshold: '' }), rule({ threshold: '-5' }), rule({ threshold: 15 }), rule({ kind: 'NON_STANDARD_TERMS' }),
      rule({ kind: 'OTHER' }), {},
    ]) await refused(await post('commercial-settings/rules', body), 400, 'request.invalid');
    for (const threshold of ['100', '10.12345']) await refused(await post('commercial-settings/rules', rule({ threshold })), 400, 'quotation.invalid');
    await refused(await post('commercial-settings/rules', rule({ rulesRevision: 'a'.repeat(64) })), 400, 'revision.stale');

    // A band is versioned per threshold and replaces its predecessor; a terms rule repeats per role.
    const staleProof = view.rulesRevision;
    const band = await saveRule(rule());
    await refused(await post('commercial-settings/rules', rule({ rulesRevision: staleProof, role: 'Partner' })), 400, 'revision.stale');
    const band2 = await saveRule(rule({ threshold: '15.00', role: 'Partner' }));
    const terms = await saveRule(rule({ kind: 'NON_STANDARD_TERMS', threshold: undefined, role: 'Partner' }));
    assert.equal(await saveRule(rule({ kind: 'NON_STANDARD_TERMS', threshold: null, role: 'Partner' })), terms);
    const terms2 = await saveRule(rule({ kind: 'NON_STANDARD_TERMS', threshold: undefined, role: 'Administrator' }));
    const low = await saveRule(rule({ threshold: '5.5', role: 'Partner' }));
    assert.deepEqual(view.rules.map((r: Record<string, unknown>) => [r.id, r.kind, r.threshold, r.role, r.version]), [
      [low, 'DISCOUNT_OVER_PERCENT', '5.5000', 'Partner', '1'],
      [band2, 'DISCOUNT_OVER_PERCENT', '15.0000', 'Partner', '2'],
      ...[[terms, 'Partner', '1'], [terms2, 'Administrator', '2']].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([id, role, version]) => [id, 'NON_STANDARD_TERMS', null, role, version]),
    ]);
    assert.equal((await db.commercialApprovalRule.findUniqueOrThrow({ where: { id: band } })).active, false);
    const proof = sha256(view.rules.map((r: Record<string, unknown>) => `${r.id}:${r.version}:${r.kind}:${r.role}:${r.threshold ?? ''}`)
      .sort().join('|'));
    assert.equal(view.rulesRevision, proof);

    // Deactivation needs the current proof; a foreign rule reads as denied.
    const deactivate = (id: string, body: unknown, xsrf = true) => post(`commercial-settings/rules/${id}/deactivate`, body, xsrf);
    await refused(await deactivate(terms, { rulesRevision: staleProof, reviewed: true }), 400, 'revision.stale');
    await refused(await deactivate(terms, { rulesRevision: view.rulesRevision }), 400, 'request.invalid');
    await refused(await deactivate(randomUUID(), { rulesRevision: view.rulesRevision, reviewed: true }), 403, 'scope.denied');
    assert.equal((await deactivate('not-a-guid', { rulesRevision: view.rulesRevision, reviewed: true })).status, 404);
    assert.equal((await deactivate(terms, { rulesRevision: view.rulesRevision, reviewed: true })).status, 204);
    view = await settings();
    assert.deepEqual(view.rules.map((r: Record<string, unknown>) => r.id).includes(terms), false);
    await assert.rejects(db.commercialApprovalRule.update({ where: { id: terms }, data: { active: true } }));
    await assert.rejects(db.commercialApprovalRule.update({ where: { id: band2 }, data: { requiredRole: 'Manager' } }));
    await assert.rejects(db.commercialApprovalRule.delete({ where: { id: band } }));

    // Writes need the anti-forgery token, and losing firm-wide authority closes the page.
    await refused(await deactivate(terms2, { rulesRevision: view.rulesRevision, reviewed: true }, false), 403, 'csrf.invalid');
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, capability: 'COMMERCIAL_MANAGE', clientId: null }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    await refused(await get('commercial-settings'), 403, 'scope.denied');
    await refused(await saveProfile(profile({ version: '3' })), 403, 'scope.denied', 'Access denied.');
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

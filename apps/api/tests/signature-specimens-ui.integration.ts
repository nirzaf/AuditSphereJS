import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const sha256 = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');

/** A minimal valid RGBA PNG; `corrupt` breaks the image data checksum; `shade` changes the pixels. */
function png(width: number, height: number, { corrupt = false, shade = 0x7f } = {}): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (bytes: Buffer) => { let c = 0xffffffff; for (const b of bytes) c = table[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(body.length, 0); head.write(type, 4, 'ascii');
    const sum = Buffer.alloc(4); sum.writeUInt32BE((crc(Buffer.concat([head.subarray(4), body])) ^ (corrupt && type === 'IDAT' ? 1 : 0)) >>> 0, 0);
    return Buffer.concat([head, body, sum]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc(height * (1 + width * 4), shade); for (let r = 0; r < height; r++) raw[r * (1 + width * 4)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('a Partner registers PNG signature specimens and the firm seal through the multipart UI routes', { timeout: 180_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_ui_signatures').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: NestFastifyApplication | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-signature-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db, fixtureUser, StaffSessionController, StaffSignInController, StaffSessionGuard, WorkspaceUiController } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), clientId = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Signature firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@example.test', displayName: 'Pat Partner', role: 'APPROVER' } });
    await db.client.create({ data: { id: clientId, firmId, name: 'Gulf Trading WLL' } });
    const firmGrant = await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'session firm' } });

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class SignatureModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, WorkspaceUiController], providers: [StaffSessionGuard] })(SignatureModule);
      return SignatureModule;
    })(), createFastifyAdapter(), { logger: false });
    await configureHttpSecurity(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    const signIn = await fetch(`${origin}/auth/sign-in`, { redirect: 'manual' });
    const jar = new Map(signIn.headers.getSetCookie().map(line => line.split(';')[0].split('=') as [string, string]));
    const cookie = `auditsphere_session=${jar.get('auditsphere_session')}; XSRF-TOKEN=${jar.get('XSRF-TOKEN')}`;
    const upload = (path: 'signatures' | 'firm-seal', bytes: Buffer | null, { field = 'file', xsrf = true } = {}) => {
      const form = new FormData();
      if (bytes) form.append(field, new Blob([new Uint8Array(bytes)], { type: 'image/png' }), 'signature.png');
      return fetch(`${origin}/api/ui/${path}`, { method: 'POST', body: form, headers: { cookie, ...(xsrf ? { 'x-xsrf-token': jar.get('XSRF-TOKEN')! } : {}) } });
    };
    const failure = async (response: Response, status: number, code: string, message?: string) => {
      assert.equal(response.status, status, await response.clone().text());
      const body = await response.json();
      assert.equal(body.code, code);
      if (message !== undefined) assert.equal(body.message, message);
    };
    const ok = async (response: Response) => {
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const body = await response.json() as { value: string };
      assert.deepEqual(Object.keys(body), ['value']);
      return body.value;
    };

    // The envelope admits only multipart bodies on these two routes, and the session's XSRF token is required.
    const json = await fetch(`${origin}/api/ui/signatures`, { method: 'POST', body: '{}', headers: { cookie, 'content-type': 'application/json', 'x-xsrf-token': jar.get('XSRF-TOKEN')! } });
    await failure(json, 400, 'request.invalid', 'Upload a PNG of at most 512 KB.');
    await failure(await upload('signatures', png(200, 60), { xsrf: false }), 403, 'csrf.invalid');
    await failure(await upload('signatures', png(200, 60), { field: 'image' }), 400, 'request.invalid', 'Upload a PNG of at most 512 KB.');
    await failure(await upload('signatures', Buffer.alloc(512 * 1024 + 1, 1)), 400, 'request.invalid', 'Upload a PNG of at most 512 KB.');
    await failure(await upload('signatures', null), 400, 'request.invalid');

    // The file is judged before the Partner, as in the source.
    const notUsable = 'The file is not a PNG image of a usable signature size.';
    await failure(await upload('signatures', Buffer.from('not a png at all, just text')), 400, 'audit-planning.invalid', notUsable);
    await failure(await upload('signatures', png(40, 40)), 400, 'audit-planning.invalid', notUsable);
    await failure(await upload('signatures', png(120, 40, { corrupt: true })), 400, 'audit-planning.invalid', notUsable);
    await db.user.update({ where: { id: fixtureUser }, data: { role: 'ADMIN' } });
    await failure(await upload('signatures', png(200, 60)), 403, 'scope.denied');
    await db.user.update({ where: { id: fixtureUser }, data: { role: 'APPROVER' } });

    const first = png(200, 60);
    const firstId = await ok(await upload('signatures', first));
    const stored = await db.signatureSpecimen.findUniqueOrThrow({ where: { id: firstId } });
    assert.equal(stored.firmId, firmId);
    assert.equal(stored.userId, fixtureUser);
    assert.equal(stored.sha256, sha256(first));
    assert.deepEqual([stored.widthPixels, stored.heightPixels, stored.revokedAt], [200, 60, null]);
    assert.ok(Buffer.from(stored.pngContent).equals(first));

    // A new specimen retires the current one; only one is ever current.
    const secondId = await ok(await upload('signatures', png(300, 80, { shade: 0x10 })));
    assert.notEqual(secondId, firstId);
    const specimens = await db.signatureSpecimen.findMany({ where: { userId: fixtureUser }, orderBy: { registeredAt: 'asc' } });
    assert.equal(specimens.length, 2);
    assert.ok(specimens.find(x => x.id === firstId)!.revokedAt);
    assert.equal(specimens.find(x => x.id === secondId)!.revokedAt, null);

    // The seal needs a firm-wide Partner, and that is checked before the file.
    await db.roleGrant.update({ where: { id: firmGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    const clientGrant = await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, clientId, grantedBy: fixtureUser, reason: 'one client' } });
    await failure(await upload('firm-seal', png(40, 40)), 403, 'scope.denied');
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'PRACTICE_READ', firmId, grantedBy: fixtureUser, reason: 'firm-wide again' } });
    await db.roleGrant.update({ where: { id: clientGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    await failure(await upload('firm-seal', null), 400, 'request.invalid', 'Seal PNG must be at most 512 KB.');
    await failure(await upload('firm-seal', png(40, 40)), 400, 'audit-planning.invalid', 'Upload the approved firm seal as a usable PNG of at most 512 KB.');

    const seal = png(120, 120, { shade: 0x30 });
    const sealId = await ok(await upload('firm-seal', seal));
    assert.equal(await ok(await upload('firm-seal', seal)), sealId, 'the same image is the latest seal, not a new version');
    const nextSealId = await ok(await upload('firm-seal', png(120, 120, { shade: 0x31 })));
    const seals = await db.firmSealSpecimen.findMany({ where: { firmId }, orderBy: { version: 'asc' } });
    assert.deepEqual(seals.map(x => [x.id, x.version, x.registeredByUserId]), [[sealId, 1n, fixtureUser], [nextSealId, 2n, fixtureUser]]);
    assert.equal(seals[0].sha256, sha256(seal));

    // The database keeps both images unchanged and permanent.
    await assert.rejects(db.signatureSpecimen.update({ where: { id: secondId }, data: { pngContent: new Uint8Array(first) } }));
    await assert.rejects(db.signatureSpecimen.update({ where: { id: firstId }, data: { revokedAt: new Date() } }));
    await assert.rejects(db.signatureSpecimen.delete({ where: { id: firstId } }));
    await assert.rejects(db.signatureSpecimen.create({ data: {
      id: randomUUID(), firmId, userId: fixtureUser, pngContent: new Uint8Array(first), sha256: sha256(first), widthPixels: 200, heightPixels: 60, registeredAt: new Date(),
    } }), 'a second current specimen is refused');
    await assert.rejects(db.firmSealSpecimen.update({ where: { id: sealId }, data: { sha256: 'f'.repeat(64) } }));
    await assert.rejects(db.firmSealSpecimen.delete({ where: { id: sealId } }));

    // An inactive Partner is refused, and revoking every grant ends the staff session itself.
    await db.user.update({ where: { id: fixtureUser }, data: { active: false } });
    await failure(await upload('signatures', png(200, 60)), 401, 'session.unavailable');
    await db.user.update({ where: { id: fixtureUser }, data: { active: true } });
    await db.roleGrant.updateMany({ where: { userId: fixtureUser, revokedAt: null }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    await failure(await upload('signatures', png(200, 60)), 401, 'session.unavailable');
    assert.equal(await db.signatureSpecimen.count({ where: { userId: fixtureUser } }), 2, 'no refused upload stored a specimen');
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

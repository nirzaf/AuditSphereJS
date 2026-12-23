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
import { runAsApiLogin } from './restricted-api-login.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('the technical library keeps versioned entries per audience, published by a second approver and retained', { timeout: process.platform === 'win32' ? 420_000 : 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'ui-library-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: process.platform === 'win32' ? 180_000 : 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server');
    const {
      db, fixtureUser, createStaffSession, staffXsrfToken, TechnicalLibraryUiController, UiAccountController, PortfolioUiController, StaffSessionController, StaffSignInController, StaffSessionGuard,
      createLibraryEntry, draftLibraryVersion, publishLibraryVersion, libraryCatalogue, openLibraryEntry, searchLibrary,
    } = server;
    disconnect = () => db.$disconnect();

    // Mia (signed in) is a REVIEWER, the source Manager: she curates and reads both audiences. Cal and Pia are APPROVERs,
    // the source Partners who publish. Sam is a PREPARER who reads staff guidance; Ada is the ADMIN, who reads both
    // audiences but curates nothing (D-P10); Bea in billing and Rex, whose only grant is revoked, read nothing (D-P52).
    const firmId = randomUUID(), clientId = randomUUID(), otherFirm = randomUUID();
    const cal = randomUUID(), pia = randomUUID(), sam = randomUUID(), ada = randomUUID(), bea = randomUUID(), rex = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Library firm' } });
    await db.firm.create({ data: { id: otherFirm, name: 'Other firm' } });
    await db.client.create({ data: { id: clientId, firmId, name: 'Client one' } as never });
    await db.user.create({ data: { id: fixtureUser, email: 'mia@example.test', displayName: 'Mia Manager', role: 'REVIEWER' } });
    await db.user.create({ data: { id: cal, email: 'cal@example.test', displayName: 'Cal Partner', role: 'APPROVER' } });
    await db.user.create({ data: { id: pia, email: 'pia@example.test', displayName: 'Pia Partner', role: 'APPROVER' } });
    await db.user.create({ data: { id: sam, email: 'sam@example.test', displayName: 'Sam Staff', role: 'PREPARER' } });
    await db.user.create({ data: { id: ada, email: 'ada@example.test', displayName: 'Ada Admin', role: 'ADMIN' } });
    await db.user.create({ data: { id: bea, email: 'bea@example.test', displayName: 'Bea Billing', role: 'BILLING' } });
    await db.user.create({ data: { id: rex, email: 'rex@example.test', displayName: 'Rex Revoked', role: 'APPROVER' } });
    const grant = (userId: string, scope: Record<string, unknown> = {}, firm = firmId) =>
      db.roleGrant.create({ data: { userId, capability: 'ENGAGEMENT_READ', firmId: firm, grantedBy: fixtureUser, reason: 'staffing', ...scope } as never });
    for (const user of [fixtureUser, cal, pia, ada, bea]) await grant(user);
    await grant(sam, { clientId });
    await grant(rex, { revokedAt: new Date(), revokedBy: fixtureUser });
    await grant(pia, {}, otherFirm);
    const actor = (userId: string, firm = firmId) => ({ userId, firmId: firm });
    const refused = (code: string, message?: string) => (error: unknown) => {
      assert.equal((error as { code?: string }).code, code, (error as Error).message);
      if (message) assert.equal((error as Error).message, message);
      return true;
    };

    app = await NestFactory.create<NestFastifyApplication>((() => {
      class LibraryModule {}
      Module({ controllers: [StaffSessionController, StaffSignInController, TechnicalLibraryUiController, UiAccountController, ...(process.env['RUN_TECH_LIBRARY_BROWSER'] === '1' ? [PortfolioUiController] : [])], providers: [StaffSessionGuard] })(LibraryModule);
      return LibraryModule;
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
    const get = (path: string) => fetch(`${origin}/api/ui/library${path}`, { headers: { cookie } });
    const getGlobal = (term: string, session = cookie) => fetch(
      `${origin}/api/ui/search?${new URLSearchParams({ term })}`, { headers: { cookie: session } });
    const post = (path: string, body: unknown, withXsrf = true) => fetch(`${origin}/api/ui/library${path}`, {
      method: 'POST', body: JSON.stringify(body), headers: { cookie, 'content-type': 'application/json', ...(withXsrf ? xsrf : {}) },
    });
    const failure = async (response: Response, status: number, code: string, message?: string) => {
      assert.equal(response.status, status, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const body = await response.json();
      assert.equal(body.code, code);
      if (message) assert.equal(body.message, message);
      return body;
    };
    const ok = async (response: Response) => {
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json();
    };
    const value = async (response: Response) => (await ok(response)).value;
    const today = new Date().toISOString().slice(0, 10);
    const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
    const entry = (overrides: Record<string, unknown> = {}) => ({
      code: ' isa-315 ', title: ' Identifying risks ', category: ' isa ', audience: 'all_staff', body: '  Understand the entity and its environment.  ',
      sourceReference: ' ISA 315 (Revised 2019) ', ...overrides,
    });

    // Creation: the input is checked first, then the curator; the code is trimmed, upper-cased and unique in the firm.
    await failure(await post('', entry(), false), 403, 'csrf.invalid');
    for (const bad of [{ code: '  ' }, { code: 'x'.repeat(41) }, { title: null }, { category: 'GAAP' }, { audience: 'EVERYONE' }, { code: 7 }])
      await failure(await post('', entry(bad)), 400, 'library.invalid', 'A code, title, category (IFRS, ISA or firm guidance) and audience are required.');
    for (const bad of [{ body: ' ' }, { body: 'x'.repeat(200_001) }, { sourceReference: '' }, { sourceReference: null }])
      await failure(await post('', entry(bad)), 400, 'library.invalid', 'The content and its authoritative source reference are required.');
    assert.equal(await db.technicalLibraryDocument.count(), 0);
    await assert.rejects(createLibraryEntry(actor(ada), entry()), refused('scope.denied', 'Access denied.'));
    await assert.rejects(createLibraryEntry(actor(sam), entry()), refused('scope.denied'));
    const isa = await value(await post('', entry()));
    await failure(await post('', entry({ code: 'ISA-315', title: 'Again' })), 409, 'library.duplicate-code',
      'That library code already exists. Choose another code or open the entry to prepare a new version.');
    assert.ok(await createLibraryEntry(actor(pia, otherFirm), entry()));
    const leases = await value(await post('', entry({ code: 'ifrs-16', title: 'Leases', category: 'IFRS', audience: 'PARTNERS_MANAGERS', body: 'Lease LIABILITY measurement for lessees.', sourceReference: 'IFRS 16' })));
    const first = await db.technicalLibraryVersion.findFirstOrThrow({ where: { documentId: isa } });
    assert.deepEqual({ ...first, effectiveFrom: first.effectiveFrom.toISOString().slice(0, 10) }, {
      id: first.id, firmId, documentId: isa, version: 1, body: 'Understand the entity and its environment.', sourceReference: 'ISA 315 (Revised 2019)',
      effectiveFrom: today, status: 'DRAFT', contentSha256: sha('Understand the entity and its environment.'), preparedByUserId: fixtureUser,
      preparedAt: first.preparedAt, approvedByUserId: null, publishedAt: null,
    });

    // Reading before publication: curators see drafts; staff see neither the draft nor the senior audience.
    assert.deepEqual(await ok(await get('')), [
      { id: leases, code: 'IFRS-16', title: 'Leases', category: 'IFRS', audience: 'PARTNERS_MANAGERS', publishedVersion: null, hasDraft: true },
      { id: isa, code: 'ISA-315', title: 'Identifying risks', category: 'ISA', audience: 'ALL_STAFF', publishedVersion: null, hasDraft: true },
    ]);
    assert.deepEqual((await libraryCatalogue(actor(sam))).map(item => item.code), ['ISA-315']);
    assert.deepEqual((await libraryCatalogue(actor(ada))).map(item => item.code), ['IFRS-16', 'ISA-315']);
    for (const outsider of [bea, rex]) assert.deepEqual(await libraryCatalogue(actor(outsider)), []);
    await assert.rejects(openLibraryEntry(actor(sam), isa, null), refused('gate.blocked', 'No readable version exists yet.'));
    await assert.rejects(openLibraryEntry(actor(sam), leases, null), refused('scope.denied', 'Access denied.'));
    await assert.rejects(openLibraryEntry(actor(bea), isa, null), refused('scope.denied'));
    const draftView = await ok(await get(`/${isa}`));
    assert.equal(draftView.version.status, 'DRAFT');
    assert.equal(draftView.version.body, 'Understand the entity and its environment.');
    assert.equal(draftView.history[0].body, null);

    // Publication: an APPROVER other than the preparer; the source answers an already published version as done.
    await failure(await post(`/versions/${first.id}/publish`, {}), 403, 'scope.denied', 'Access denied.');
    await assert.rejects(publishLibraryVersion(actor(ada), first.id), refused('scope.denied'));
    await assert.rejects(publishLibraryVersion(actor(pia, otherFirm), first.id), refused('scope.denied', 'Access denied.'));
    assert.equal(await publishLibraryVersion(actor(cal), first.id), true);
    assert.equal(await publishLibraryVersion(actor(pia), first.id), true);
    const published = await db.technicalLibraryVersion.findUniqueOrThrow({ where: { id: first.id } });
    assert.equal(published.approvedByUserId, cal);

    // A new version: one draft at a time, never published by its preparer; publishing supersedes the previous one.
    await failure(await post(`/${isa}/versions`, { body: 'v2', sourceReference: 'ISA 315', effectiveFrom: '2027-02-30' }), 400, 'request.invalid', 'Choose an effective date.');
    await failure(await post(`/${isa}/versions`, { body: '', sourceReference: 'ISA 315', effectiveFrom: '2027-01-01' }), 400, 'library.invalid');
    await failure(await post(`/${randomUUID()}/versions`, { body: 'v2', sourceReference: 'ISA 315', effectiveFrom: '2027-01-01' }), 403, 'scope.denied', 'Access denied.');
    await assert.rejects(draftLibraryVersion(actor(sam), isa, { body: 'v2', sourceReference: 'x' }, '2027-01-01'), refused('scope.denied'));
    const second = await draftLibraryVersion(actor(cal), isa, { body: ' Revised guidance on controls. ', sourceReference: 'ISA 315' }, '2027-01-01');
    await failure(await post(`/${isa}/versions`, { body: 'v3', sourceReference: 'ISA 315', effectiveFrom: '2027-01-01' }), 400, 'protected-state.denied',
      'A draft version is already awaiting publication.');
    await assert.rejects(publishLibraryVersion(actor(cal), second), refused('scope.denied', 'Another Partner or administrator must publish what you prepared.'));
    await assert.rejects(publishLibraryVersion(actor(pia), randomUUID()), refused('scope.denied', 'Access denied.'));
    assert.equal(await publishLibraryVersion(actor(pia), second), true);
    await assert.rejects(publishLibraryVersion(actor(cal), first.id), refused('protected-state.denied', 'Only a draft can be published.'));
    const third = await value(await post(`/${isa}/versions`, { body: 'Third draft', sourceReference: 'ISA 315', effectiveFrom: '2028-01-01' }));

    // Opening: the published version by default, any visible version on request, drafts in history for curators only.
    const current = await ok(await get(`/${isa}`));
    assert.deepEqual(current, {
      id: isa, code: 'ISA-315', title: 'Identifying risks', category: 'ISA',
      version: { id: second, version: 2, status: 'PUBLISHED', effectiveFrom: '2027-01-01', sourceReference: 'ISA 315', contentSha256: sha('Revised guidance on controls.'), body: 'Revised guidance on controls.' },
      history: [
        { id: third, version: 3, status: 'DRAFT', effectiveFrom: '2028-01-01', sourceReference: 'ISA 315', contentSha256: sha('Third draft'), body: null },
        { id: second, version: 2, status: 'PUBLISHED', effectiveFrom: '2027-01-01', sourceReference: 'ISA 315', contentSha256: sha('Revised guidance on controls.'), body: null },
        { id: first.id, version: 1, status: 'SUPERSEDED', effectiveFrom: today, sourceReference: 'ISA 315 (Revised 2019)', contentSha256: sha('Understand the entity and its environment.'), body: null },
      ],
    });
    assert.equal((await ok(await get(`/${isa}?v=1`))).version.body, 'Understand the entity and its environment.');
    assert.equal((await ok(await get(`/${isa}?v=3`))).version.status, 'DRAFT');
    await failure(await get(`/${isa}?v=9`), 400, 'gate.blocked', 'No readable version exists yet.');
    await failure(await get(`/${isa}?v=one`), 400, 'request.invalid');
    await failure(await get('/not-a-guid'), 404, 'not.found');
    const staffView = await openLibraryEntry(actor(sam), isa, null);
    assert.deepEqual(staffView.history.map(version => version.version), [2, 1]);
    await assert.rejects(openLibraryEntry(actor(sam), isa, 3), refused('gate.blocked'));
    assert.deepEqual((await ok(await get(''))).find((item: { id: string }) => item.id === isa), {
      id: isa, code: 'ISA-315', title: 'Identifying risks', category: 'ISA', audience: 'ALL_STAFF', publishedVersion: 2, hasDraft: true,
    });

    // Search: published versions in the actor's audience, by code, naming the matched version with a snippet.
    await publishLibraryVersion(actor(cal), (await db.technicalLibraryVersion.findFirstOrThrow({ where: { documentId: leases } })).id);
    assert.deepEqual(await ok(await get('/search?term=%20liability%20')), [
      { documentId: leases, code: 'IFRS-16', title: 'Leases', category: 'IFRS', version: 1, effectiveFrom: today, snippet: 'Lease LIABILITY measurement for lessees.' },
    ]);
    assert.deepEqual((await ok(await get('/search?term=isa-3'))).map((hit: { code: string; version: number }) => [hit.code, hit.version]), [['ISA-315', 2]]);
    assert.deepEqual((await ok(await get('/search?term=Third'))), []);
    assert.deepEqual(await ok(await get('/search?term=l')), []);
    await failure(await get(`/search?term=${'x'.repeat(101)}`), 400, 'request.invalid', 'Search terms are limited to 100 characters.');
    await failure(await get('/search'), 400, 'request.invalid');
    // Both actors have current library authority but no engagement seats to rely on.
    const staffSession = await createStaffSession(sam);
    const staffCookie = 'auditsphere_session=' + staffSession.sessionToken;
    assert.equal(await db.membership.count({ where: { firmId, userId: { in: [fixtureUser, sam] } } }), 0);
    assert.deepEqual(await ok(await getGlobal(' liability ')), { term: 'liability', hits: [{
      kind: 'Technical library', title: 'IFRS-16 — Leases',
      detail: 'IFRS · v1 · Lease LIABILITY measurement for lessees.', href: '/app/library/' + leases,
    }], truncated: false });
    assert.deepEqual(await ok(await getGlobal('liability', staffCookie)), { term: 'liability', hits: [], truncated: false });
    const publishedForStaff = await ok(await getGlobal('isa-3', staffCookie));
    assert.equal(publishedForStaff.hits.length, 1);
    assert.deepEqual([publishedForStaff.hits[0].title, publishedForStaff.hits[0].href, publishedForStaff.truncated],
      ['ISA-315 — Identifying risks', '/app/library/' + isa, false]);
    assert.match(publishedForStaff.hits[0].detail, /^ISA · v2 · /);
    assert.deepEqual(await ok(await getGlobal('Third')), { term: 'Third', hits: [], truncated: false });
    assert.deepEqual(await searchLibrary(actor(sam), 'liability'), []);
    assert.deepEqual((await searchLibrary(actor(ada), 'liability')).map(hit => hit.code), ['IFRS-16']);
    assert.deepEqual(await searchLibrary(actor(bea), 'guidance'), []);

    // Literal search and the source's first-20 limit, through the real route. Codes are
    // deliberately seeded in reverse order, and only one public title contains both symbols.
    const publishFixtureEntry = async (data: Parameters<typeof entry>[0]) => {
      const id = await value(await post('', entry(data)));
      const draft = await db.technicalLibraryVersion.findFirstOrThrow({ where: { documentId: id, status: 'DRAFT' } });
      assert.equal(await publishLibraryVersion(actor(cal), draft.id), true);
    };
    for (let n = 21; n >= 1; n--) {
      await publishFixtureEntry({ code: 'LITERAL-' + String(n).padStart(2, '0'),
        title: n === 21 ? 'Fictional %_ marker' : 'Fictional marker', category: 'FIRM_GUIDANCE',
        body: 'Fictional sample family Zephyr.', sourceReference: 'Synthetic only' });
    }
    const publicLiteral = await ok(await get('/search?term=' + encodeURIComponent(' %_ ')));
    assert.deepEqual(publicLiteral.map((hit: { code: string; version: number }) => [hit.code, hit.version]), [['LITERAL-21', 1]]);
    assert.deepEqual(await ok(await get('/search?term=' + encodeURIComponent('%\\'))), []);
    const first20 = await ok(await get('/search?term=ZePhYr'));
    assert.deepEqual(first20.map((hit: { code: string }) => hit.code),
      Array.from({ length: 20 }, (_, i) => 'LITERAL-' + String(i + 1).padStart(2, '0')));
    const globalFirstSix = await ok(await getGlobal('ZePhYr', staffCookie));
    assert.equal(globalFirstSix.truncated, true);
    assert.deepEqual(globalFirstSix.hits, first20.slice(0, 6).map((hit: { documentId: string; code: string; title: string }) => ({
      kind: 'Technical library', title: hit.code + ' — ' + hit.title,
      detail: 'FIRM_GUIDANCE · v1 · Fictional sample family Zephyr.', href: '/app/library/' + hit.documentId,
    })));
    await publishFixtureEntry({ code: 'LITERAL-PRIVATE', audience: 'PARTNERS_MANAGERS', title: 'Fictional %_ private',
      category: 'FIRM_GUIDANCE', body: 'Synthetic restricted match', sourceReference: 'Synthetic only' });
    assert.deepEqual((await searchLibrary(actor(sam), '%_')).map(hit => hit.code), ['LITERAL-21']);
    assert.deepEqual(await searchLibrary(actor(pia, otherFirm), '%_'), []);

    // A published mixed-case match after the first 160 UTF-16 units must appear in the reader's snippet.
    await publishFixtureEntry({ code: 'UNICODE-SNIPPET', title: 'Synthetic multilingual example', category: 'FIRM_GUIDANCE',
      body: `${'a'.repeat(170)}𐐀${'b'.repeat(100)}`, sourceReference: 'Synthetic only' });
    const unicodeHits = await ok(await get('/search?term=' + encodeURIComponent('𐐨')));
    assert.deepEqual(unicodeHits.map((hit: { code: string; version: number; snippet: string }) => [hit.code, hit.version, hit.snippet]),
      [['UNICODE-SNIPPET', 1, `…${'a'.repeat(60)}𐐀${'b'.repeat(98)}…`]]);

    // The database keeps entries unchanged and versions retained, published once and then superseded.
    const rejects = (work: Promise<unknown>) => assert.rejects(work, (error: unknown) => /retained|only published once|next draft/.test(String((error as Error).message)) || (console.error(error), false));
    await rejects(db.technicalLibraryDocument.update({ where: { id: isa }, data: { title: 'Renamed' } }));
    await rejects(db.technicalLibraryDocument.delete({ where: { id: leases } }));
    await rejects(db.technicalLibraryVersion.delete({ where: { id: third } }));
    await rejects(db.technicalLibraryVersion.update({ where: { id: second }, data: { body: 'Rewritten' } }));
    await rejects(db.technicalLibraryVersion.update({ where: { id: first.id }, data: { status: 'PUBLISHED' } }));
    await rejects(db.technicalLibraryVersion.update({ where: { id: third }, data: { body: 'Edited draft' } }));
    await rejects(db.technicalLibraryVersion.create({ data: {
      id: randomUUID(), firmId, documentId: leases, version: 2, body: 'Tampered', sourceReference: 'IFRS 16', effectiveFrom: new Date(), status: 'DRAFT',
      contentSha256: sha('Other text'), preparedByUserId: fixtureUser, preparedAt: new Date(),
    } }));
    await rejects(db.technicalLibraryVersion.create({ data: {
      id: randomUUID(), firmId, documentId: leases, version: 5, body: 'Skipped', sourceReference: 'IFRS 16', effectiveFrom: new Date(), status: 'DRAFT',
      contentSha256: sha('Skipped'), preparedByUserId: fixtureUser, preparedAt: new Date(),
    } }));
    await assert.rejects(db.technicalLibraryVersion.update({ where: { id: third }, data: { status: 'PUBLISHED', approvedByUserId: fixtureUser, publishedAt: new Date() } }));

    if (process.env['RUN_TECH_LIBRARY_BROWSER'] === '1') {
      // Use the existing disposable database and Nest server; no mocks and no separate DB startup.
      const author = randomUUID(), publisher = randomUUID(), reader = randomUUID(), foreign = randomUUID();
      const browserEnv: NodeJS.ProcessEnv = { ...process.env, TECH_LIBRARY_ORIGIN: origin };
      for (const [label, userId, role, firm] of [
        ['AUTHOR',author,'APPROVER',firmId], ['PUBLISHER',publisher,'APPROVER',firmId],
        ['READER',reader,'PREPARER',firmId], ['FOREIGN',foreign,'APPROVER',otherFirm],
      ] as const) {
        await db.user.create({ data: { id: userId, email: userId + '@example.invalid', role } });
        await grant(userId, {}, firm);
        const { sessionToken } = await createStaffSession(userId);
        browserEnv['TECH_LIBRARY_' + label + '_ID'] = userId;
        browserEnv['TECH_LIBRARY_' + label + '_TOKEN'] = sessionToken;
        browserEnv['TECH_LIBRARY_' + label + '_XSRF'] = staffXsrfToken(sessionToken);
      }
      await new Promise<void>((done, reject) => {
        const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
          'scripts/parity/technical-library.config.ts'], { env: browserEnv, stdio: 'inherit' });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? done() : reject(new Error('Technical Library Chromium verification failed.')));
      });
    }

    // Deliberately long history within the regular supported version/body bounds.
    // The same fixture exercises both the old reader and the narrower selection.
    const publishedCount = 24, bodyBytes = 160_000;
    const historyBody = (revision: number) => String(revision).padStart(4, '0') + 'z'.repeat(bodyBytes - 4);
    const references = (revision: number) => 'Synthetic retained reference ' + revision;
    const longEntry = await createLibraryEntry(actor(fixtureUser), entry({ code: 'LARGE-HISTORY-01',
      title: 'Synthetic library history', body: historyBody(1), sourceReference: references(1) }));
    const initial = await openLibraryEntry(actor(fixtureUser), longEntry, null);
    await publishLibraryVersion(actor(cal), initial.version.id);
    for (let revision = 2; revision <= publishedCount; revision++) {
      const versionId = await draftLibraryVersion(actor(fixtureUser), longEntry, {
        body: historyBody(revision), sourceReference: references(revision),
      }, today);
      await publishLibraryVersion(actor(cal), versionId);
    }
    await draftLibraryVersion(actor(fixtureUser), longEntry, {
      body: historyBody(publishedCount + 1), sourceReference: references(publishedCount + 1),
    }, today);
    const readerCookie = 'auditsphere_session=' + (await createStaffSession(sam)).sessionToken;
    const openAsReader = async (revision: number | null) => {
      const path = '/api/ui/library/' + longEntry + (revision === null ? '' : '?v=' + revision);
      const started = performance.now();
      const view = await ok(await fetch(origin + path, { headers: { cookie: readerCookie } }));
      const elapsedMs = performance.now() - started;
      const expectedVersion = revision ?? publishedCount;
      assert.deepEqual([view.version.version, view.version.status, view.version.body, view.version.contentSha256],
        [expectedVersion, revision === null ? 'PUBLISHED' : 'SUPERSEDED', historyBody(expectedVersion), sha(historyBody(expectedVersion))]);
      assert.deepEqual(view.history.map((row: {version: number; body: string | null; sourceReference: string; contentSha256: string}) =>
        [row.version, row.body, row.sourceReference, row.contentSha256]),
      Array.from({length: publishedCount}, (_, i) => {
        const n = publishedCount - i;
        return [n, null, references(n), sha(historyBody(n))];
      }));
      return elapsedMs;
    };
    await openAsReader(null);
    await openAsReader(1);
    await failure(await fetch(origin + '/api/ui/library/' + longEntry + '?v=' + (publishedCount + 1),
      { headers: { cookie: readerCookie } }), 400, 'gate.blocked', 'No readable version exists yet.');
    const curatorView = await openLibraryEntry(actor(fixtureUser), longEntry, publishedCount + 1);
    assert.equal(curatorView.history.length, publishedCount + 1);
    assert.equal(curatorView.history[0].body, null);
    assert.equal(curatorView.version.body, historyBody(publishedCount + 1));
    assert.deepEqual((await libraryCatalogue(actor(sam))).find(entry => entry.id === longEntry),
      { id: longEntry, code: 'LARGE-HISTORY-01', title: 'Synthetic library history', category: 'ISA',
        audience: 'ALL_STAFF', publishedVersion: publishedCount, hasDraft: true });

    if (process.env.MEASURE_LIBRARY_HISTORY === '1') {
      const ms: number[] = [];
      for (let i = 0; i < 11; i++) {
        const elapsedMs = await openAsReader(i % 2 === 0 ? null : 1);
        if (i > 0) ms.push(elapsedMs);
      }
      ms.sort((a, b) => a - b);
      console.log(JSON.stringify({ sample: 'library-history-loopback', publishedCount, bodyBytes,
        samples: ms.length, medianMs: (ms[4] + ms[5]) / 2, maximumMs: ms[ms.length - 1] }));
    }

    // The same work must succeed under the provisioned API login, not only as the owner.
    assert.deepEqual(await runAsApiLogin(uri, 'apps/api/tests/practice-records-role.ts', ['library', firmId, fixtureUser, cal]), { ok: true });
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});

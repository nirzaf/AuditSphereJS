import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { consolidationFixture } from './consolidation-fixture.js';

test('[AC-38] advanced execution binds approved components, exact method journal and independent reviews without mutating component books', async () => {
  const { maker, peer, foreign, db, firmId, clientId, fixtureUser, member, assign, origin, close } = await consolidationFixture();
  try {
    const { createGroupProfile, acceptGroupProfile } = await import('@auditsphere/server');
    const groupId = (await maker.ok('/groups', { code: 'ADV', name: 'Advanced group' })).value;
    const membership = { effectiveFrom: '2026-01-01', controlMethod: 'CONTROLLED', ownershipPercent: '100',
      economicInterestPercent: '100', evidenceReference: 'Control' };
    const members = '/groups/' + groupId + '/members';
    await maker.ok(members, { ...membership, clientId });
    const grant = { firmId, groupId, role: 'MANAGE', grantedByUserId: maker.id };
    await db.consolidationGrant.create({ data: { ...grant, userId: peer.id } });
    const period = await db.clientReportingPeriod.create({ data: { firmId, clientId, periodCode: 'H1', basis: 'IFRS', currency: 'QAR',
      startDate: new Date('2026-01-01'), endDate: new Date('2026-06-30'), createdAt: new Date(), createdByUserId: maker.id } });
    const method = 'ASSET_TRANSFER_ELIMINATION_V1';
    const review = { reviewed: true, expectedGroupRevision: 2 };
    const scopeId = (await maker.ok('/scopes', { groupId, periodId: period.id, method, reportingCurrency: 'QAR',
      openingBasis: 'INITIAL_CONSOLIDATION', expectedGroupRevision: 2 })).value;
    const scope = '/scopes/' + scopeId, advanced = '/advanced/' + scopeId;
    const schedules = advanced + '/schedules', executions = advanced + '/executions';
    const approve = (id: string) => '/schedules/' + id + '/approve';
    const sign = (id: string) => '/executions/' + id + '/approve';
    const status = async () => (await maker.ok('')).groups[0].scopes[0].advancedScheduleStatus;
    assert.equal(await status(), 'REQUIRED');
    assert.equal((await foreign.request(advanced)).status, 403);
    assert.equal((await maker.request(executions, {})).status, 400);
    assert.equal((await maker.ok(scope)).latestReport.value.state, 'ADVANCED_PROFILE');
    const engagement = await db.engagement.create({ data: { clientId, firmId, name: 'H1', serviceRoute: 'AUDIT',
      periodStart: period.startDate, periodEnd: period.endDate } });
    await assign(engagement);
    const sha = (s: string) => createHash('sha256').update(s).digest('hex');
    async function prepare(scope: string, method: string) {
      const lines = [{ taxonomyCode: 'AR', amount: '0.000000', currency: 'QAR', sourceLineReference: 'ROW' }];
      const packs = scope + '/external-packs';
      const packId = (await maker.ok(packs, { ...review, clientId, engagementId: engagement.id, lines,
        periodStart: '2026-01-01', periodEnd: '2026-06-30', framework: 'IFRS', reportingCurrency: 'QAR', periodBasis: 'H1',
        taxonomyVersion: 'T1', mappingVersion: 'M1', sourceReference: 'Fixture', rawSourceHash: sha(JSON.stringify({ lines })),
        declaredSignedTotal: '0', normalizedSourceDigest: sha('AR|0.000000|QAR|ROW') })).value;
      await peer.ok(packs + '/' + packId + '/reconcile', { ...review, evidenceReference: 'Tie out' });
      await peer.ok(packs + '/' + packId + '/approve', review);
      const pin = await maker.ok(scope + '/external-components', { ...review, externalComponentPackId: packId,
        ownershipPercent: '100', controlMethod: 'CONTROLLED' });
      await peer.ok('/components/' + pin.value + '/approve', {});
      assert.equal((await peer.request(scope + '/approve', {})).status, 400);
      const profileId = await createGroupProfile(maker.actor, { groupId, method, currency: 'QAR', framework: 'IFRS',
        edition: '2026', periodRule: 'HALF_YEAR', accountingMethod: 'STATUTORY', reviewHierarchy: 'PARTNER', templateFamily: 'GROUP' });
      await acceptGroupProfile(peer.actor, { profileId, stage: 'METHOD_OWNER_APPROVAL', evidence: 'Fixture only' });
      await peer.ok(scope + '/approve', {});
      return packId;
    }
    const packId = await prepare(scope, method);
    // [AC-38] Capture component-book baseline before consolidation journals and runs
    const snapshotComponentBooks = async () => ({
      tbImports: await db.tbImport.count({ where: { clientId } }),
      adjustments: await db.adjustmentJournal.count({ where: { clientId } }),
      externalPack: await db.externalPack.findUniqueOrThrow({
        where: { id: packId },
        select: { rawSourceHash: true, normalizedSourceDigest: true, packDigest: true, lines: true },
      }),
    });
    const componentBaseline = await snapshotComponentBooks();
    const journal = await maker.ok(scope + '/journals', { journalNumber: 'ADV-1', journalType: 'ASSET_TRANSFER_ELIMINATION',
      currency: 'QAR', evidenceReference: 'Transfer', lines: [
        { taxonomyCode: 'ASSET_TRANSFER_ELIMINATION', debit: 0, credit: 18, description: 'Transfer' },
        { taxonomyCode: 'EQUITY', debit: 18, credit: 0, description: 'Offset' }] });
    assert.equal((await maker.ok(advanced)).scope.approvedReviewedJournalCount, 0);
    await peer.ok('/journals/' + journal.value + '/approve', {});
    const workspace = await maker.ok(advanced);
    const sourceManifestJson = workspace.suggestedSourceManifestJson;
    assert.equal(JSON.parse(sourceManifestJson).sources[0].id, packId);
    assert.equal(JSON.parse(sourceManifestJson).reviewedJournals[0].id, journal.value);
    const inputSnapshotJson = JSON.stringify({ unrealizedProfit: 30, postTransferDepreciation: 6, taxRate: 0.25,
      statementLines: [{ code: 'ASSET_TRANSFER_ELIMINATION', comparativeAmount: 0, currentAmount: -18 },
        { code: 'EQUITY', comparativeAmount: 0, currentAmount: 18 }] });
    const body = { sourceManifestJson, inputSnapshotJson };
    assert.equal((await maker.request(schedules, body, false)).status, 403);
    for (const bad of ['{}', 'null', '{"sources":[]}', '{']) assert.equal((await maker.request(schedules,
      { ...body, sourceManifestJson: bad })).status, 400);
    const [first, retry] = await Promise.all([maker.ok(schedules, body), maker.ok(schedules, { ...body,
      sourceManifestJson: JSON.stringify(JSON.parse(sourceManifestJson)) })]);
    assert.equal(first.value, retry.value);
    assert.equal(await status(), 'REVIEW_REQUIRED');
    assert.equal((await maker.request(approve(first.value), {})).status, 400);
    assert.equal((await foreign.request(approve(first.value), {})).status, 403);
    await assert.rejects(db.scheduleReview.create({ data: { scheduleId: first.value, actorId: maker.id } }), /Independent/);
    if (process.env['RUN_ADVANCED_BROWSER'] === '1') {
      await member('APPROVER', firmId, false, fixtureUser);
      await db.consolidationGrant.create({ data: { ...grant, userId: fixtureUser } });
      await new Promise<void>((resolve, reject) => {
        const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts',
          '--grep', 'Compare advanced consolidation', '--output', 'dist/parity-advanced'], {
          env: { ...process.env, INTAKE_FIXTURE_ORIGIN: origin, INTAKE_FIXTURE_ID: scopeId }, stdio: 'inherit' });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? resolve() : reject(new Error('Advanced browser check failed')));
      });
    } else {
      await peer.ok(approve(first.value), {});
      assert.equal(await status(), 'EXECUTION_REQUIRED');
    }
    const execute = (await maker.ok(executions, {})).value;
    assert.equal((await maker.ok(executions, {})).value, execute);
    assert.equal(await status(), 'EXECUTION_REVIEW_REQUIRED');
    const row = (await peer.ok(advanced)).executions[0];
    assert.equal(row.outputDigest, 'a3f9a418fc8b6f16bf6b01b4e971e55ac03dbdb3f9fbfb94d52aaea516f99365');
    assert.equal((await foreign.request(sign(execute), {})).status, 403);
    const creator = row.createdByUserId === maker.id ? maker : peer;
    if (row.createdByUserId === maker.id) assert.equal((await maker.request(sign(execute), {})).status, 400);
    const reviewer = creator === maker ? peer : maker;
    const race = await Promise.all([reviewer.request(sign(execute), {}), reviewer.request(sign(execute), {})]);
    assert.deepEqual(race.map(r => r.status).sort(), [200, 400]);
    assert.equal(await status(), 'APPROVED');
    await assert.rejects(db.advancedExecution.delete({ where: { id: execute } }));
    for (const patch of [{ sourceManifestJson: sourceManifestJson.replace(packId, randomUUID()) },
      { sourceManifestJson: sourceManifestJson.replace(journal.value, randomUUID()) },
      { inputSnapshotJson: inputSnapshotJson.replace('30', '31') }]) {
      const bad = await maker.ok(schedules, { ...body, ...patch });
      assert.equal((await peer.request(approve(bad.value), {})).status, 400);
    }
    const unbalanced = await maker.ok(schedules, { ...body, inputSnapshotJson: inputSnapshotJson.replace(':18}', ':17}') });
    await peer.ok(approve(unbalanced.value), {});
    assert.equal((await maker.request(executions, {})).status, 400);
    assert.equal(await db.advancedExecution.count(), 1);
    async function next(method: string) {
      const id = (await maker.ok('/scopes', { groupId, periodId: period.id, method, reportingCurrency: 'QAR',
        openingBasis: 'INITIAL_CONSOLIDATION', expectedGroupRevision: 2 })).value;
      await prepare('/scopes/' + id, method);
      return id;
    }
    const statement = (code: string, currentAmount: number) => ({ code, comparativeAmount: 0, currentAmount });
    const journalLine = (taxonomyCode: string, debit: number, credit: number) => ({ taxonomyCode, debit, credit, description: 'Fixture' });
    for (const example of [
      { method: 'ACQUISITION_NCI_V1', lines: [journalLine('BARGAIN_PURCHASE', 0, 20), journalLine('NET_ASSETS', 20, 0)],
        snapshot: { acquisitionDate: '2026-01-01', controlDate: '2026-01-15', consideration: 70, nciAtAcquisition: 10,
          fairValueNetAssets: 100, openingReserves: 8, fairValueAdjustments: 0, nciOpening: 0, nciProfit: 4,
          nciOci: 0, nciDistributions: 0, statementLines: [statement('BARGAIN_PURCHASE', 20), statement('NCI', -4), statement('EQUITY', -16)] } },
      { method: 'OWNERSHIP_CHANGE_V1', lines: [journalLine('NCI_MOVEMENT', 0, 20), journalLine('OWNERSHIP_CHANGE_GAIN_LOSS', 20, 0)],
        snapshot: { effectiveDate: '2026-06-30', previousOwnershipPercent: 80, newOwnershipPercent: 10, consideration: 130,
          fairValueRetainedInterest: 10, carryingNetAssets: 100, carryingNci: 20, controlLost: true,
          statementLines: [statement('NCI_MOVEMENT', -20), statement('OWNERSHIP_CHANGE_GAIN_LOSS', 20)] } },
    ]) {
      const id = await next(example.method);
      const entry = await maker.ok('/scopes/' + id + '/journals', { journalNumber: 'J1', journalType: example.method.slice(0, -3),
        currency: 'QAR', evidenceReference: 'Controlled test', lines: example.lines });
      await peer.ok('/journals/' + entry.value + '/approve', {});
      const base = '/advanced/' + id;
      const submitted = await maker.ok(base + '/schedules', { sourceManifestJson: (await maker.ok(base)).suggestedSourceManifestJson,
        inputSnapshotJson: JSON.stringify(example.snapshot) });
      await peer.ok(approve(submitted.value), {});
      const executionId = (await maker.ok(base + '/executions', {})).value;
      await peer.ok(sign(executionId), {});
      const retained = await db.advancedExecution.findUniqueOrThrow({ where: { id: executionId } });
      const ordered = [...example.snapshot.statementLines].sort((a, b) => a.code.localeCompare(b.code));
      assert.equal(retained.currentStatementJson, JSON.stringify(ordered.map(line => ({ code: line.code, amount: line.currentAmount }))));
      assert.equal(retained.comparativeStatementJson, JSON.stringify(ordered.map(line => ({ code: line.code, amount: line.comparativeAmount }))));
      assert.equal((await maker.ok(base)).executions[0].status, 'APPROVED');
    }
    const source = await next('FULLY_OWNED_SAME_CURRENCY');
    const runId = (await maker.ok('/scopes/' + source + '/run', {})).value;
    await peer.ok('/runs/' + runId + '/approve', {});
    const runHash = (await maker.ok('/scopes/' + source)).latestReport.value.runHash;
    const nested = '/advanced/' + await next('NESTED_GROUP_V1');
    const suggested = JSON.parse((await maker.ok(nested)).suggestedSourceManifestJson);
    const nest = (hash: string) => maker.ok(nested + '/schedules', {
      sourceManifestJson: JSON.stringify({ ...suggested, nestedScopes: [{ scopeVersionId: source, runId, runHash: hash }] }),
      inputSnapshotJson: JSON.stringify({ components: [{ economicEntityKey: 'SUB', sourceScopeVersionId: source, includedDirectly: false }],
        statementLines: [statement('GROUP_BALANCE', 0)] }) });
    assert.equal((await peer.request(approve((await nest('a'.repeat(64))).value), {})).status, 400);
    await peer.ok(approve((await nest(runHash)).value), {});
    await peer.ok(sign((await maker.ok(nested + '/executions', {})).value), {});
    assert.equal((await maker.ok(nested)).executions[0].status, 'APPROVED');
    // [AC-38] Verify consolidation produced zero component-ledger mutation
    assert.deepEqual(await snapshotComponentBooks(), componentBaseline);
    const later = await db.client.create({ data: { firmId, name: 'New member' } });
    await maker.ok(members, { ...membership, clientId: later.id });
    assert.equal((await maker.request(executions, {})).status, 409);
    assert.equal((await maker.request(schedules, body)).status, 409);
  } finally { await close(); }
}, 120_000);

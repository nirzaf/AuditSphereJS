import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { consolidationFixture } from './consolidation-fixture.js';

test('[AC-36] incompatible component periods are refused at pin and at run with a precise run-screen blocker', async () => {
  const { db, firmId, clientId, maker, peer, close } = await consolidationFixture();
  try {
    const groupId = (await maker.ok('/groups', { code: 'AC36P', name: 'Period alignment group' })).value;
    const memberInput = { clientId, effectiveFrom: '2026-01-01', controlMethod: 'CONTROLLED', ownershipPercent: '100',
      economicInterestPercent: '100', evidenceReference: 'Control agreement' };
    await maker.ok('/groups/' + groupId + '/members', memberInput);
    await db.consolidationGrant.create({ data: { firmId, groupId, userId: peer.id, role: 'MANAGE', grantedByUserId: maker.id } });
    const period = await db.clientReportingPeriod.create({ data: { firmId, clientId, periodCode: 'H1-PERIOD', basis: 'IFRS', currency: 'QAR',
      startDate: new Date('2026-01-01'), endDate: new Date('2026-06-30'), createdAt: new Date(), createdByUserId: maker.id } });
    const review = { reviewed: true, expectedGroupRevision: 2 };
    const scopeId = (await maker.ok('/scopes', { groupId, periodId: period.id, method: 'FULLY_OWNED_SAME_CURRENCY', reportingCurrency: 'QAR',
      openingBasis: 'INITIAL_CONSOLIDATION', expectedGroupRevision: 2 })).value;
    const scope = '/scopes/' + scopeId;
    const engagement = await db.engagement.create({ data: { firmId, clientId, name: 'AC-36 component', serviceRoute: 'AUDIT',
      periodStart: period.startDate, periodEnd: period.endDate } });
    const sha = (s: string) => createHash('sha256').update(s).digest('hex');
    const lines = [{ taxonomyCode: 'CASH', amount: '10.000000', currency: 'QAR', sourceLineReference: 'ROW-1' }];
    const pack = { ...review, clientId, engagementId: engagement.id, lines, periodStart: '2026-07-01', periodEnd: '2026-12-31',
      framework: 'IFRS', reportingCurrency: 'QAR', periodBasis: 'H2', taxonomyVersion: 'T1', mappingVersion: 'M1',
      sourceReference: 'Period alignment fixture', rawSourceHash: sha(JSON.stringify({ lines })), declaredSignedTotal: '10.000000',
      normalizedSourceDigest: sha('CASH|10.000000|QAR|ROW-1') };
    const packs = scope + '/external-packs';
    const h2Pack = (await maker.ok(packs, pack)).value;
    await peer.ok(packs + '/' + h2Pack + '/reconcile', { ...review, evidenceReference: 'Tie out' });
    await peer.ok(packs + '/' + h2Pack + '/approve', review);
    // [AC-36] an external component whose period is not the scope period is refused, not consolidated.
    const pinRefusal = await maker.request(scope + '/external-components', { ...review, externalComponentPackId: h2Pack,
      ownershipPercent: '100.000000', controlMethod: 'CONTROLLED' });
    assert.equal(pinRefusal.status, 400);
    const refusal = await pinRefusal.json();
    assert.equal(refusal.code, 'gate.blocked');
    assert.match(refusal.message, /Component "Restricted client" has an incompatible reporting period/);
    assert.match(refusal.message, /2026-07-01 to 2026-12-31 instead of 2026-01-01 to 2026-06-30/);
    assert.match(refusal.message, /No professionally approved alignment evidence is recorded/);
    assert.equal(await db.componentPin.count({ where: { scopeId } }), 0);
    const approvedH2 = (await maker.ok(packs + '/' + h2Pack)).pack;
    await assert.rejects(db.componentPin.create({ data: { scopeId, clientId, packId: h2Pack, packageHash: approvedH2.packDigest,
      submittedByUserId: maker.id } }), /Incompatible component period/);
    // Simulate a component pin recorded before the period preflight: the run preflight must still refuse
    // it with a precise input reason (never a late internal failure), and the database must agree.
    await db.$executeRawUnsafe('ALTER TABLE "ComponentPin" DISABLE TRIGGER USER');
    await db.$executeRawUnsafe('ALTER TABLE "PinApproval" DISABLE TRIGGER USER');
    try {
      const legacyPin = await db.componentPin.create({ data: { scopeId, clientId, packId: h2Pack,
        packageHash: approvedH2.packDigest, submittedByUserId: maker.id } });
      await db.pinApproval.create({ data: { componentId: legacyPin.id, actorId: peer.id } });
    } finally {
      await db.$executeRawUnsafe('ALTER TABLE "ComponentPin" ENABLE TRIGGER USER');
      await db.$executeRawUnsafe('ALTER TABLE "PinApproval" ENABLE TRIGGER USER');
    }
    const { createGroupProfile, acceptGroupProfile } = await import('@auditsphere/server');
    const profileId = await createGroupProfile(maker.actor, { groupId, method: 'FULLY_OWNED_SAME_CURRENCY', currency: 'QAR',
      framework: 'IFRS', edition: '2026', periodRule: 'HALF_YEAR', accountingMethod: 'STATUTORY', reviewHierarchy: 'PARTNER',
      templateFamily: 'GROUP' });
    await acceptGroupProfile(peer.actor, { profileId, stage: 'METHOD_OWNER_APPROVAL', evidence: 'AC-36 fixture only' });
    const approved = await peer.request(scope + '/approve', {});
    assert.equal(approved.status, 200, await approved.clone().text());
    const workspace = await maker.ok(scope);
    assert.match(workspace.runBlocker, /incompatible reporting period/);
    assert.match(workspace.runBlocker, /2026-07-01 to 2026-12-31 instead of 2026-01-01 to 2026-06-30/);
    assert.equal(workspace.componentReadiness.value[0].currencyCompatible, false);
    assert.match(workspace.componentReadiness.value[0].mismatchReason, /incompatible reporting period/);
    const run = await maker.request(scope + '/run', {});
    assert.equal(run.status, 400);
    const runBody = await run.json();
    assert.equal(runBody.code, 'gate.blocked');
    assert.equal(runBody.message, workspace.runBlocker);
    assert.equal(await db.consolidationRun.count({ where: { scopeId } }), 0);
    const inputManifest = 'ac36-period-misaligned-run';
    await assert.rejects(db.consolidationRun.create({ data: { scopeId, engineVersion: 'auditsphere.consolidation-engine.v1',
      runHash: sha(inputManifest), inputManifest, lines: [{ amount: '0.000000', taxonomyCode: 'CASH' }], signedTotal: '0',
      createdByUserId: maker.id } }), /Incompatible component period/);
    // [AC-36] the same alignment check compares the accounting basis/framework, not only the dates.
    const basisGroupId = (await maker.ok('/groups', { code: 'AC36B', name: 'Basis alignment group' })).value;
    await maker.ok('/groups/' + basisGroupId + '/members', memberInput);
    await db.consolidationGrant.create({ data: { firmId, groupId: basisGroupId, userId: peer.id, role: 'MANAGE', grantedByUserId: maker.id } });
    const basisScope = '/scopes/' + (await maker.ok('/scopes', { groupId: basisGroupId, periodId: period.id,
      method: 'FULLY_OWNED_SAME_CURRENCY', reportingCurrency: 'QAR', openingBasis: 'INITIAL_CONSOLIDATION', expectedGroupRevision: 2 })).value;
    const basisPacks = basisScope + '/external-packs';
    const basisPackId = (await maker.ok(basisPacks, { ...pack, framework: 'US_GAAP', periodStart: '2026-01-01',
      periodEnd: '2026-06-30', periodBasis: 'H1' })).value;
    await peer.ok(basisPacks + '/' + basisPackId + '/reconcile', { ...review, evidenceReference: 'Tie out' });
    await peer.ok(basisPacks + '/' + basisPackId + '/approve', review);
    const basisRefusal = await maker.request(basisScope + '/external-components', { ...review,
      externalComponentPackId: basisPackId, ownershipPercent: '100.000000', controlMethod: 'CONTROLLED' });
    assert.equal(basisRefusal.status, 400);
    assert.match((await basisRefusal.json()).message, /accounting basis "US_GAAP" instead of "IFRS"/);
  } finally {
    await close();
  }
}, 180_000);

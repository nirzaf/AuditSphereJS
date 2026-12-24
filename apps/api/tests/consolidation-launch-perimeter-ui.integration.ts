import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { consolidationFixture } from './consolidation-fixture.js';

const sha = (value: string) => createHash('sha256').update(value).digest('hex');

test('[R23-D10] only wholly owned, full-period subsidiaries enter the launch method and other methods need partner acceptance', async () => {
  const { db, firmId, clientId, member, maker, peer, assign, close } = await consolidationFixture();
  try {
    const { createGroupProfile, acceptGroupProfile } = await import('@auditsphere/server');
    const period = await db.clientReportingPeriod.create({ data: { firmId, clientId, periodCode: 'H1', basis: 'IFRS', currency: 'QAR',
      startDate: new Date('2026-01-01'), endDate: new Date('2026-06-30'), createdByUserId: maker.id, createdAt: new Date() } });
    const engagement = await db.engagement.create({ data: { firmId, clientId, name: 'Component source', serviceRoute: 'AUDIT',
      periodStart: period.startDate, periodEnd: period.endDate } });
    await assign(engagement);
    const review = { reviewed: true, expectedGroupRevision: 2 };
    const profile = { currency: 'QAR', framework: 'IFRS', edition: '2026', periodRule: 'HALF_YEAR',
      accountingMethod: 'STATUTORY', reviewHierarchy: 'PARTNER', templateFamily: 'GROUP' };

    /** A same-currency group with one approved, reconciled external component and an accepted method. */
    async function readyScope(code: string, membership: Record<string, string>) {
      const groupId: string = (await maker.ok('/groups', { code, name: code + ' group' })).value;
      await maker.ok('/groups/' + groupId + '/members', { clientId, effectiveFrom: '2026-01-01', controlMethod: 'CONTROLLED',
        ownershipPercent: '100', economicInterestPercent: '100', evidenceReference: 'Synthetic control agreement', ...membership });
      await db.consolidationGrant.create({ data: { firmId, groupId, userId: peer.id, role: 'MANAGE', grantedByUserId: maker.id } });
      const scopeId: string = (await maker.ok('/scopes', { groupId, periodId: period.id, method: 'FULLY_OWNED_SAME_CURRENCY',
        reportingCurrency: 'QAR', openingBasis: 'INITIAL_CONSOLIDATION', expectedGroupRevision: 2 })).value;
      const lines = [{ taxonomyCode: 'AR', amount: '0.000000', currency: 'QAR', sourceLineReference: 'ROW' }];
      const packs = '/scopes/' + scopeId + '/external-packs';
      const packId: string = (await maker.ok(packs, { ...review, clientId, engagementId: engagement.id, lines,
        periodStart: '2026-01-01', periodEnd: '2026-06-30', framework: 'IFRS', reportingCurrency: 'QAR', periodBasis: 'H1',
        taxonomyVersion: 'T1', mappingVersion: 'M1', sourceReference: 'Fixture', rawSourceHash: sha(JSON.stringify({ lines })),
        declaredSignedTotal: '0', normalizedSourceDigest: sha('AR|0.000000|QAR|ROW') })).value;
      await peer.ok(packs + '/' + packId + '/reconcile', { ...review, evidenceReference: 'Tie out' });
      await peer.ok(packs + '/' + packId + '/approve', review);
      const pin: string = (await maker.ok('/scopes/' + scopeId + '/external-components', { ...review, externalComponentPackId: packId,
        ownershipPercent: '100', controlMethod: 'CONTROLLED' })).value;
      await peer.ok('/components/' + pin + '/approve', {});
      const profileId = await createGroupProfile(maker.actor, { ...profile, groupId, method: 'FULLY_OWNED_SAME_CURRENCY' });
      const acceptanceId = await acceptGroupProfile(peer.actor, { profileId, stage: 'METHOD_OWNER_APPROVAL', evidence: 'Launch method' });
      return { groupId, scopeId, acceptanceId };
    }

    for (const [code, membership] of [
      ['PARTIAL', { ownershipPercent: '75', economicInterestPercent: '75' }],
      ['INTEREST', { economicInterestPercent: '99.999999' }],
      ['JOINT', { controlMethod: 'JOINT_CONTROL' }],
      ['ACQUIRED', { effectiveFrom: '2026-02-01' }],
      ['DISPOSED', { effectiveTo: '2026-05-31' }],
    ] as const) {
      const { scopeId, acceptanceId } = await readyScope(code, membership);
      const path = '/scopes/' + scopeId;
      const workspace = await peer.ok(path);
      assert.equal(workspace.canApproveScope, false, code);
      assert.match(workspace.scopeApprovalBlocker, /^Fully owned consolidation requires .*100% ownership and economic interest for the entire period/, code);
      const refused = await peer.request(path + '/approve', {});
      assert.equal(refused.status, 400, code);
      await assert.rejects(db.perimeterApproval.create({ data: { scopeId, acceptanceId, actorId: peer.id } }),
        /Wholly owned full-period members required/, code);
      assert.equal(await db.perimeterApproval.count({ where: { scopeId } }), 0, code);
      assert.equal((await maker.request(path + '/run', {})).status, 400, code);
    }

    const launch = await readyScope('WHOLLY', {});
    assert.equal((await peer.ok('/scopes/' + launch.scopeId)).canApproveScope, true);
    await peer.ok('/scopes/' + launch.scopeId + '/approve', {});
    assert.equal(await db.perimeterApproval.count({ where: { scopeId: launch.scopeId } }), 1);

    // Later cases stay closed until a partner accepts a worked example; a reviewing manager cannot open them.
    const manager = await member('REVIEWER');
    await db.consolidationGrant.create({ data: { firmId, groupId: launch.groupId, userId: manager.id, role: 'MANAGE', grantedByUserId: maker.id } });
    for (const method of ['ACQUISITION_NCI_V1', 'OWNERSHIP_CHANGE_V1', 'NESTED_GROUP_V1'] as const) {
      const profileId = await createGroupProfile(maker.actor, { ...profile, groupId: launch.groupId, method });
      const acceptance = { profileId, stage: 'METHOD_OWNER_APPROVAL', evidence: 'Worked example WE-1' };
      await assert.rejects(acceptGroupProfile(manager.actor, acceptance), /partner must accept a worked example/i, method);
      assert.equal(await db.groupAcceptance.count({ where: { profileId } }), 0);
      await acceptGroupProfile(peer.actor, acceptance);
      assert.equal(await db.groupAcceptance.count({ where: { profileId, stage: 'METHOD_OWNER_APPROVAL', actorId: peer.id } }), 1);
    }
    // A wholly owned foreign operation is a launch case, so independent acceptance is enough.
    const translated = await createGroupProfile(maker.actor, { ...profile, groupId: launch.groupId, method: 'CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1' });
    await acceptGroupProfile(manager.actor, { profileId: translated, stage: 'METHOD_OWNER_APPROVAL', evidence: 'Launch method' });
  } finally {
    await close();
  }
}, 180_000);

import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { consolidationFixture } from './consolidation-fixture.js';

test('a domestic component correction keeps exact original lineage and opens a fresh unapproved scope', async () => {
  const { db, firmId, clientId, maker, peer, close } = await consolidationFixture();
  try {
    const groupId = (await maker.ok('/groups', { code: 'CORRECTION', name: 'Synthetic correction group' })).value;
    const group = '/groups/' + groupId;
    await maker.ok(group + '/members', { clientId, effectiveFrom: '2026-01-01', controlMethod: 'CONTROLLED',
      ownershipPercent: '100', economicInterestPercent: '100', evidenceReference: 'Synthetic control agreement' });
    await db.consolidationGrant.create({ data: { firmId, groupId, userId: peer.id, role: 'MANAGE', grantedByUserId: maker.id } });
    const period = async (periodCode: string, start: string, end: string) => db.clientReportingPeriod.create({
      data: { firmId, clientId, periodCode, basis: 'IFRS', currency: 'QAR', startDate: new Date(start), endDate: new Date(end),
        createdByUserId: maker.id, createdAt: new Date() },
    });
    const originalPeriod = await period('H1-CORRECTION', '2026-01-01', '2026-06-30');
    const otherPeriod = await period('H2-CORRECTION', '2026-07-01', '2026-12-31');
    const base = { groupId, periodId: originalPeriod.id, method: 'FULLY_OWNED_SAME_CURRENCY', reportingCurrency: 'QAR',
      openingBasis: 'INITIAL_CONSOLIDATION', expectedGroupRevision: 2 };
    const originalId = (await maker.ok('/scopes', base)).value;
    const otherId = (await maker.ok('/scopes', base)).value;
    const original = '/scopes/' + originalId;
    const engagement = await db.engagement.create({ data: { firmId, clientId, name: 'Synthetic source component',
      serviceRoute: 'AUDIT', periodStart: originalPeriod.startDate, periodEnd: originalPeriod.endDate } });
    const lines = [
      { taxonomyCode: 'ASSETS', amount: '10.000000', currency: 'QAR', sourceLineReference: 'ROW-1' },
      { taxonomyCode: 'EQUITY', amount: '-10.000000', currency: 'QAR', sourceLineReference: 'ROW-2' },
    ];
    const sha = (value: string) => createHash('sha256').update(value).digest('hex');
    const review = { reviewed: true, expectedGroupRevision: 2 };
    const pack = (await maker.ok(original + '/external-packs', { ...review, clientId, engagementId: engagement.id, lines,
      periodStart: '2026-01-01', periodEnd: '2026-06-30', periodBasis: 'H1', framework: 'IFRS', reportingCurrency: 'QAR',
      taxonomyVersion: 'T1', mappingVersion: 'M1', sourceReference: 'Synthetic original package', rawSourceHash: sha(JSON.stringify(lines)),
      declaredSignedTotal: '0.000000',
      normalizedSourceDigest: sha(lines.map(l => [l.taxonomyCode, l.amount, l.currency, l.sourceLineReference].join('|')).join('\n')) })).value;
    const packPath = original + '/external-packs/' + pack;
    await peer.ok(packPath + '/reconcile', { ...review, evidenceReference: 'Synthetic reconciliation' });
    await peer.ok(packPath + '/approve', review);
    const componentId = (await maker.ok(original + '/external-components', { ...review, externalComponentPackId: pack,
      ownershipPercent: '100', controlMethod: 'CONTROLLED' })).value;
    const correction = { ...base, supersedesScopeVersionId: originalId, supersedesComponentId: componentId };
    assert.equal((await maker.request('/scopes', correction)).status, 400, 'a draft component is not eligible in the bounded flow');
    await peer.ok('/components/' + componentId + '/approve', {});
    const before = await db.consolidationScope.findUniqueOrThrow({ where: { id: originalId },
      include: { componentPins: { include: { approval: true, pack: { include: { decisions: true } } } }, approval: true } });
    for (const patch of [{ supersedesScopeVersionId: null }, { supersedesComponentId: null },
      { supersedesScopeVersionId: otherId }, { periodId: otherPeriod.id }, { reportingCurrency: 'USD' }])
      assert.equal((await maker.request('/scopes', { ...correction, ...patch })).status, 400);
    assert.equal(await db.consolidationScope.count({ where: { groupId } }), 2);

    const createdId = (await maker.ok('/scopes', correction)).value;
    const path = '/scopes/' + createdId;
    const draft = await maker.ok(path);
    assert.deepEqual([draft.scope.version, draft.scope.status, draft.scope.supersedesScopeVersionId, draft.scope.supersedesComponentId],
      [3, 'DRAFT', originalId, componentId]);
    assert.deepEqual(draft.components, []);
    assert.equal(draft.canApproveScope, false);
    assert.equal(draft.latestReport.value.state, 'NO_RUN');
    assert.equal((await maker.request(path + '/run', {})).status, 400);
    const options = (await maker.ok(group + '/scope-options')).existingScopes;
    assert.deepEqual(options.map((s: { id: string; supersedesScopeVersionId: string | null; supersedesComponentId: string | null }) =>
      [s.id, s.supersedesScopeVersionId, s.supersedesComponentId]), [[createdId, originalId, componentId], [otherId, null, null], [originalId, null, null]]);
    const receipt = await db.securityEvent.findFirstOrThrow({ where: { action: 'consolidation.scope.created',
      detail: { path: ['scopeId'], equals: createdId } } });
    assert.equal(receipt.actorId, maker.id);
    assert.deepEqual(receipt.detail, { firmId, groupId, periodId: originalPeriod.id, scopeId: createdId,
      groupRevision: 2, version: 3, supersedesScopeVersionId: originalId, supersedesComponentId: componentId });
    const stored = await db.consolidationScope.findUniqueOrThrow({ where: { id: createdId } });
    await assert.rejects(db.consolidationScope.create({ data: { ...stored, id: randomUUID(), version: 4, supersedesScopeVersionId: otherId } }),
      /Invalid consolidation correction source/);
    await assert.rejects(db.consolidationScope.update({ where: { id: createdId }, data: { supersedesComponentId: null } }), /append.only|immutable/i);
    assert.deepEqual(await db.consolidationScope.findUniqueOrThrow({ where: { id: originalId },
      include: { componentPins: { include: { approval: true, pack: { include: { decisions: true } } } }, approval: true } }), before);
  } finally { await close(); }
}, 180_000);

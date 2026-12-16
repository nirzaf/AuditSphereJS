import { spawn } from 'node:child_process';
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { consolidationFixture } from './consolidation-fixture.js';

test('intercompany matches preserve signed differences, gross exposure and independent review', async () => {
  const { db, firmId, other, clientId, maker, peer, foreign, fixtureUser, member, origin, close } = await consolidationFixture();
  try {
    const groupId = (await maker.ok('/groups', { code: 'IC', name: 'Intercompany' })).value;
    const buyer = await db.client.create({ data: { firmId, name: 'Subsidiary' } });
    const related = await db.client.create({ data: { firmId, name: 'Related party' } });
    const cross = await db.client.create({ data: { firmId: other, name: 'Foreign' } });
    const membership = { effectiveFrom: '2026-01-01', controlMethod: 'CONTROLLED', ownershipPercent: '100',
      economicInterestPercent: '100', evidenceReference: 'Control' };
    const members = '/groups/' + groupId + '/members';
    for (const id of [clientId, buyer.id]) await maker.ok(members, { ...membership, clientId: id });
    await maker.ok(members, { ...membership, clientId: related.id, effectiveFrom: '2027-01-01' });
    const period = await db.clientReportingPeriod.create({ data: { firmId, clientId, periodCode: 'H1', basis: 'IFRS', currency: 'QAR',
      startDate: new Date('2026-01-01'), endDate: new Date('2026-06-30'), createdAt: new Date(), createdByUserId: maker.id } });
    const review = { reviewed: true, expectedGroupRevision: 4 };
    const scopeId = (await maker.ok('/scopes', { groupId, periodId: period.id, method: 'FULLY_OWNED_SAME_CURRENCY',
      reportingCurrency: 'QAR', openingBasis: 'INITIAL_CONSOLIDATION', expectedGroupRevision: 4 })).value;
    const scope = '/scopes/' + scopeId;
    const matches = scope + '/intercompany-matches';
    const approve = (id: string) => '/intercompany-matches/' + id + '/approve';
    const body = { ...review, sellerClientId: clientId, buyerClientId: related.id, accountNature: 'RECEIVABLE_PAYABLE',
      periodCode: 'H1', currency: 'QAR', transactionReference: 'IC-1', sellerAmount: '1200.123456', buyerAmount: '-1200',
      matchedAmount: '1200', evidenceReference: 'Tie out', sellerTaxonomyCode: 'assets.ic_ar', buyerTaxonomyCode: 'liabilities.ic_ap',
      matchMode: 'ONE_TO_ONE', outsidePerimeterReview: true, differenceReason: 'Timing' };
    for (const actor of [foreign, peer]) assert.equal((await actor.request(matches, body)).status, 403);
    await db.consolidationGrant.create({ data: { firmId, groupId, userId: peer.id, role: 'MANAGE', grantedByUserId: maker.id } });
    assert.equal((await maker.request(matches, body, false)).status, 403);
    assert.equal((await maker.request(matches, { ...body, buyerClientId: cross.id })).status, 403);
    const internal = { ...body, buyerClientId: buyer.id, outsidePerimeterReview: false };
    for (const patch of [{ buyerClientId: buyer.id }, internal, { outsidePerimeterReview: false }, { differenceReason: '' },
      { currency: 'USD' }, { sellerAmount: '1200.1234567' }, { buyerAmount: -1200 }, { matchedAmount: '-1' },
      { matchedAmount: '1200.000001' }, { reviewed: false }, { buyerClientId: clientId }, { matchMode: 'GROUPED' },
      { sellerAmount: '1200', matchedAmount: '1199', differenceReason: ' ' }])
      assert.equal((await maker.request(matches, { ...body, ...patch })).status, 400);
    const first = (await maker.ok(matches, body)).value;
    assert.equal((await maker.request(approve(first), review)).status, 400);
    assert.equal((await foreign.request(approve(first), review)).status, 403);
    await assert.rejects(db.matchApproval.create({ data: { matchId: first, actorId: maker.id } }), /independent review/);
    const race = await Promise.all([peer.request(approve(first), review), peer.request(approve(first), review)]);
    assert.deepEqual(race.map(r => r.status).sort(), [200, 400]);
    assert.equal((await maker.ok(matches + '?unresolvedOnly=true')).totalCount, 0);
    const row = (await maker.ok(matches)).items[0];
    assert.equal(row.matchId, first);
    assert.equal(row.reviewedByUserId, peer.id);
    assert.equal(row.sellerTaxonomyCode, 'ASSETS.IC_AR');
    assert.equal(row.buyerAmount, '-1200.000000');
    assert.equal(row.difference, '0.123456');
    assert.equal(row.unmatchedResidual, '0.123456');
    await assert.rejects(db.intercompanyMatch.delete({ where: { id: first } }));
    await assert.rejects(db.matchApproval.delete({ where: { matchId: first } }));

    for (const [id, code] of [[clientId, 'AR'], [buyer.id, 'AP']] as const) {
      const engagement = await db.engagement.create({ data: { clientId: id, firmId, name: 'H1', serviceRoute: 'AUDIT',
        periodStart: period.startDate, periodEnd: period.endDate } });
      const sha = (s: string) => createHash('sha256').update(s).digest('hex');
      const lines = [{ taxonomyCode: code, amount: '1200.000000', currency: 'QAR', sourceLineReference: 'ROW' }];
      const packs = scope + '/external-packs';
      const packId = (await maker.ok(packs, { ...review, clientId: id, engagementId: engagement.id, lines,
        periodStart: '2026-01-01', periodEnd: '2026-06-30', framework: 'IFRS', reportingCurrency: 'QAR', periodBasis: 'H1',
        taxonomyVersion: 'T1', mappingVersion: 'M1', sourceReference: 'Fixture', rawSourceHash: sha(JSON.stringify({ lines })),
        declaredSignedTotal: '1200', normalizedSourceDigest: sha(code + '|1200.000000|QAR|ROW') })).value;
      await peer.ok(packs + '/' + packId + '/reconcile', { ...review, evidenceReference: 'Tie out' });
      await peer.ok(packs + '/' + packId + '/approve', review);
      const pin = await maker.ok(scope + '/external-components', { ...review, externalComponentPackId: packId,
        ownershipPercent: '100', controlMethod: 'CONTROLLED' });
      await peer.ok('/components/' + pin.value + '/approve', {});
    }
    assert.deepEqual((await maker.ok(scope + '/intercompany-match-options')).taxonomyCodes, ['AP', 'AR']);
    const grouped = { ...internal, matchMode: 'GROUPED', matchGroupReference: 'G1', sellerTaxonomyCode: 'AR', buyerTaxonomyCode: 'AP' };
    const second = (await maker.ok(matches, { ...grouped, transactionReference: 'IC-2' })).value;
    assert.equal((await peer.request(approve(second), review)).status, 400);
    await maker.ok(matches, { ...grouped, transactionReference: 'IC-3', sellerAmount: '1200', buyerAmount: '-1200.123456' });
    const page = await maker.ok(matches + '?unresolvedOnly=true&page=2&pageSize=1');
    assert.equal(page.totalCount, 2);
    assert.equal(page.items.length, 1);
    assert.equal(page.totalUnmatchedDifference, '0.000000');
    assert.equal(page.totalGrossUnmatchedExposure, '0.246912');
    await peer.ok(approve(second), review);
    const overview = (await maker.ok('')).groups[0].scopes[0];
    assert.deepEqual([overview.groupedMatches, overview.outsideReviews, overview.openMatchCount], [2, 1, 1]);
    assert.equal((await maker.ok(scope)).intercompanyExceptions.value.totalCount, 3);
    if (process.env['RUN_MATCH_BROWSER'] === '1') {
      await member('APPROVER', firmId, false, fixtureUser);
      await db.consolidationGrant.create({ data: { firmId, groupId, userId: fixtureUser, role: 'MANAGE', grantedByUserId: maker.id } });
      await new Promise<void>((done, reject) => {
        const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts',
          '--grep', 'Compare intercompany history', '--output', 'dist/parity-matches'], {
          env: { ...process.env, INTAKE_FIXTURE_ORIGIN: origin, INTAKE_FIXTURE_ID: scopeId }, stdio: 'inherit',
        });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? done() : reject(new Error('Match browser verification failed')));
      });
      assert.equal((await maker.ok(matches + '?unresolvedOnly=true')).totalCount, 1);
    }
    const remaining = (await peer.ok(matches + '?unresolvedOnly=true')).items[0];
    const later = await db.client.create({ data: { firmId, name: 'Later' } });
    await maker.ok(members, { ...membership, clientId: later.id });
    assert.equal((await peer.request(approve(remaining.matchId), review)).status, 409);
    assert.equal((await maker.request(matches, body)).status, 409);
    assert.equal(await db.securityEvent.count({ where: { action: 'consolidation.match.approved' } }), process.env['RUN_MATCH_BROWSER'] === '1' ? 3 : 2);
    assert.equal(await db.intercompanyMatch.count(), process.env['RUN_MATCH_BROWSER'] === '1' ? 4 : 3);
  } finally {
    await close();
  }
}, 120_000);

import { setTimeout as delay } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { consolidationFixture } from './consolidation-fixture.js';

test('[AC-37][AC-38] intercompany matches preserve signed differences, gross exposure and independent review', async () => {
  const { db, firmId, other, clientId, maker, peer, foreign, fixtureUser, member, assign, origin, close } = await consolidationFixture();
  const tempDirs: string[] = [];
  try {
    const buyer = await db.client.create({ data: { firmId, name: 'Subsidiary' } });
    const related = await db.client.create({ data: { firmId, name: 'Related party' } });
    const cross = await db.client.create({ data: { firmId: other, name: 'Foreign' } });
    const period = await db.clientReportingPeriod.create({ data: { firmId, clientId, periodCode: 'H1', basis: 'IFRS', currency: 'QAR',
      startDate: new Date('2026-01-01'), endDate: new Date('2026-06-30'), createdAt: new Date(), createdByUserId: maker.id } });
    const sha = (s: string) => createHash('sha256').update(s).digest('hex');
    const components: { id: string; code: string; engagementId: string; signed: string }[] = [];
    for (const [id, code] of [[clientId, 'AR'], [buyer.id, 'AP']] as const) {
      const engagement = await db.engagement.create({ data: { clientId: id, firmId, name: 'H1', serviceRoute: 'AUDIT',
        periodStart: period.startDate, periodEnd: period.endDate } });
      await assign(engagement);
      const signed = code === 'AR' ? '1200.000000' : '-1200.000000';
      const offset = code === 'AR' ? '-1200.000000' : '1200.000000';
      const sha256 = sha(code + ',' + signed + '\nOFFSET,' + offset);
      const document = await db.document.create({ data: { engagementId: engagement.id,
        key: 'component/' + code + '.csv', filename: code + '.csv', sha256 } });
      await db.tbImport.create({ data: { firmId, clientId: id, engagementId: engagement.id,
        documentId: document.id, sha256, status: 'MAPPING_REQUIRED', rowCount: 2, rows: { create: [
          { code, name: code, position: 1, current: signed, prior: '0' },
          { code: 'OFFSET', name: 'Offset', position: 2, current: offset, prior: '0' },
        ] } } });
      await db.adjustmentJournal.create({ data: { firmId, clientId: id, engagementId: engagement.id,
        reference: 'LOCAL-1', memo: 'Component draft', createdBy: maker.id, lines: { create: [
          { position: 1, accountCode: code, debit: '0.000001' },
          { position: 2, accountCode: 'OFFSET', credit: '0.000001' },
        ] } } });
      components.push({ id, code, engagementId: engagement.id, signed });
    }
    // Hash every version and its ordered rows, including new journals outside the original engagement.
    const snapshot = async () => db.$transaction(async tx => {
      const result = [];
      const orderBy = { id: 'asc' } as const;
      for (const { id, code } of components) {
        const where = { firmId, clientId: id };
        const imports = await tx.tbImport.findMany({ where, orderBy, include: { rows: { orderBy } } });
        const adjustments = await tx.adjustmentJournal.findMany({ where, orderBy, include: { lines: { orderBy } } });
        const batches = await tx.clientLedgerBatch.findMany({ where, orderBy,
          include: { journals: { orderBy, include: { lines: { orderBy } } } } });
        result.push({ code, versions: imports.map(i => [i.version, ...i.rows.map(row => row.version)]),
          adjustments: adjustments.map(j => j.version), batches: batches.length,
          sha256: sha(JSON.stringify({ imports, adjustments, batches })) });
      }
      return result;
    }, { isolationLevel: 'RepeatableRead' });
    const before = await snapshot();
    assert.deepEqual(before.map(book => book.versions), [[[1, 1, 1]], [[1, 1, 1]]]);
    assert.deepEqual(before.map(book => book.adjustments), [[1], [1]]);
    const groupId = (await maker.ok('/groups', { code: 'IC', name: 'Intercompany' })).value;
    const membership = { effectiveFrom: '2026-01-01', controlMethod: 'CONTROLLED', ownershipPercent: '100',
      economicInterestPercent: '100', evidenceReference: 'Control' };
    const members = '/groups/' + groupId + '/members';
    for (const id of [clientId, buyer.id]) await maker.ok(members, { ...membership, clientId: id });
    await maker.ok(members, { ...membership, clientId: related.id, effectiveFrom: '2027-01-01' });
    const review = { reviewed: true, expectedGroupRevision: 4 };
    const scopeId = (await maker.ok('/scopes', { groupId, periodId: period.id, method: 'FULLY_OWNED_SAME_CURRENCY',
      reportingCurrency: 'QAR', openingBasis: 'INITIAL_CONSOLIDATION', expectedGroupRevision: 4 })).value;
    const scope = '/scopes/' + scopeId;
    const run = scope + '/run';
    assert.equal((await maker.request(run, {})).status, 400);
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

    const submitComponents = async (path: string, periodStart: string, periodEnd: string, periodBasis: string) => {
      for (const { id, code, engagementId, signed } of components) {
        const lines = [{ taxonomyCode: code, amount: signed, currency: 'QAR', sourceLineReference: 'ROW' }];
        const packs = path + '/external-packs';
        const packId = (await maker.ok(packs, { ...review, clientId: id, engagementId, lines,
          periodStart, periodEnd, framework: 'IFRS', reportingCurrency: 'QAR', periodBasis,
          taxonomyVersion: 'T1', mappingVersion: 'M1', sourceReference: 'Fixture', rawSourceHash: sha(JSON.stringify({ lines })),
          declaredSignedTotal: signed, normalizedSourceDigest: sha(code + '|' + signed + '|QAR|ROW') })).value;
        await peer.ok(packs + '/' + packId + '/reconcile', { ...review, evidenceReference: 'Tie out' });
        await peer.ok(packs + '/' + packId + '/approve', review);
        const pin = await maker.ok(path + '/external-components', { ...review, externalComponentPackId: packId,
          ownershipPercent: '100', controlMethod: 'CONTROLLED' });
        await peer.ok('/components/' + pin.value + '/approve', {});
      }
    };
    await submitComponents(scope, '2026-01-01', '2026-06-30', 'H1');
    assert.deepEqual((await maker.ok(scope + '/intercompany-match-options')).taxonomyCodes, ['AP', 'AR']);
    const packs = () => db.externalPack.findMany({ where: { scopeId }, orderBy: { id: 'asc' } });
    const approvedPacks = await packs();
    assert.equal(approvedPacks.length, 2);
    assert.deepEqual(await snapshot(), before);
    const grouped = { ...internal, matchMode: 'GROUPED', matchGroupReference: 'G1', sellerTaxonomyCode: 'AR', buyerTaxonomyCode: 'AP' };
    const second = (await maker.ok(matches, { ...grouped, transactionReference: 'IC-2' })).value;
    assert.equal((await peer.request(approve(second), review)).status, 400);
    await maker.ok(matches, { ...grouped, transactionReference: 'IC-3', sellerAmount: '1200', buyerAmount: '-1200.123456' });
    const page = await maker.ok(matches + '?unresolvedOnly=true&page=2&pageSize=1');
    assert.equal(page.totalCount, 2);
    assert.equal(page.items.length, 1);
    assert.equal(page.totalUnmatchedDifference, '0.000000');
    assert.equal(page.totalGrossUnmatchedExposure, '0.246912');
    // Opposite signed differences must not clear the remaining exposure on either row.
    assert.deepEqual([page.items[0].transactionReference, page.items[0].difference, page.items[0].unmatchedResidual],
      ['IC-3', '-0.123456', '0.123456']);
    await peer.ok(approve(second), review);
    const overview = (await maker.ok('')).groups[0].scopes[0];
    assert.deepEqual([overview.groupedMatches, overview.outsideReviews, overview.openMatchCount], [2, 1, 1]);
    assert.equal((await maker.ok(scope)).intercompanyExceptions.value.totalCount, 3);
    const { createGroupProfile, acceptGroupProfile } = await import('@auditsphere/server');
    const journals = scope + '/journals';
    const journal = { journalNumber: 'EJ-001', journalType: 'INTERCOMPANY_ELIMINATION', currency: 'QAR',
      evidenceReference: 'Reconciled balances', lines: [
        { taxonomyCode: 'AR', debit: 100, credit: 0, description: 'Dr cash' },
        { taxonomyCode: 'AP', debit: 0, credit: 100, description: 'Cr payables' },
      ] };
    assert.equal((await maker.request(journals, journal)).status, 400);
    assert.equal((await peer.request(scope + '/approve', {})).status, 400);
    const profileId = await createGroupProfile(maker.actor, { groupId, method: 'FULLY_OWNED_SAME_CURRENCY',
      currency: 'QAR', framework: 'IFRS', edition: '2026', periodRule: 'HALF_YEAR', accountingMethod: 'STATUTORY',
      reviewHierarchy: 'PARTNER', templateFamily: 'GROUP' });
    const acceptance = { profileId, stage: 'METHOD_OWNER_APPROVAL', evidence: 'Synthetic method evidence' };
    await acceptGroupProfile(maker.actor, { ...acceptance, stage: 'LOCAL_CONSTRUCTION' });
    assert.equal((await peer.ok(scope)).canApproveScope, false);
    await assert.rejects(acceptGroupProfile(maker.actor, acceptance));
    await assert.rejects(acceptGroupProfile(foreign.actor, acceptance));
    await acceptGroupProfile(peer.actor, acceptance);
    await assert.rejects(acceptGroupProfile(peer.actor, acceptance));
    assert.equal((await peer.ok(scope)).canApproveScope, true);
    assert.equal((await maker.request(scope + '/approve', {})).status, 400);
    const perimeter = await Promise.all([peer.request(scope + '/approve', {}), peer.request(scope + '/approve', {})]);
    assert.deepEqual(perimeter.map(r => r.status).sort(), [200, 400]);
    assert.equal((await peer.ok(scope)).scope.status, 'APPROVED');
    assert.equal((await maker.ok(scope + '/external-packs')).canSubmitPack, false);
    assert.equal((await maker.ok(scope + '/ownership-interests')).canAddOwnership, false);
    assert.equal((await foreign.request(journals, journal)).status, 403);
    assert.equal((await maker.request(journals, journal, false)).status, 403);
    for (const patch of [{ currency: 'EUR' }, { lines: [] }, { evidenceReference: '' },
      ...[{ credit: 1 }, { debit: '99.999999' }, { debit: '100.0000001' }, { debit: '0' },
        { intercompanyMatchId: first }].map(delta => ({ lines: [{ ...journal.lines[0], ...delta }, journal.lines[1]] }))])
      assert.equal((await maker.request(journals, { ...journal, ...patch })).status, 400);
    const entry = (await maker.ok(journals, journal)).value;
    assert.equal((await maker.request(journals, journal)).status, 409);
    const item = '/journals/' + entry;
    assert.equal((await maker.request(item + '/approve', {})).status, 400);
    assert.equal((await maker.request(item + '/return', { reason: 'Own' })).status, 403);
    assert.equal((await peer.request(item + '/return', { reason: ' ' })).status, 400);
    await peer.ok(item + '/return', { reason: 'Attach statement' });
    const returned = (await maker.ok(scope)).journals.items[0];
    assert.equal(returned.status, 'Returned');
    assert.equal(returned.returnReason, 'Attach statement');
    assert.equal((await peer.request(item + '/approve', {})).status, 400);
    await maker.ok(item + '/resubmit', {});
    await peer.ok(item + '/approve', {});
    const approved = (await maker.ok(scope)).journals.items[0];
    assert.equal(approved.status, 'APPROVED');
    assert.equal(approved.returnReason, null);
    assert.equal(approved.approvedByUserId, peer.id);
    assert.deepEqual(approved.lines, returned.lines);
    assert.equal(approved.totalDebits, '100.000000');
    await assert.rejects(db.groupJournal.delete({ where: { id: entry } }));
    // A balanced journal can still exceed one approved source across multiple lines.
    const split = (amount: string) => [
      { ...journal.lines[0], debit: '600', intercompanyMatchId: second },
      { ...journal.lines[0], debit: amount, intercompanyMatchId: second },
      { ...journal.lines[1], credit: '600', intercompanyMatchId: second },
      { ...journal.lines[1], credit: amount, intercompanyMatchId: second },
    ];
    for (const side of ['debit', 'credit'] as const) {
      const lines = split('600.000001').map(line => line[side] === 0 ? { ...line, intercompanyMatchId: null } : line);
      const over = await maker.request(journals, { ...journal, journalNumber: 'EXCESS', lines });
      assert.equal(over.status, 400, side);
    }
    const source = { ...internal, transactionReference: 'IC-5' };
    const submissions = await Promise.all([maker.request(matches, source), maker.request(matches, source)]);
    assert.deepEqual(submissions.map(r => r.status).sort(), [200, 409]);
    assert.equal(await db.groupJournal.count({ where: { scopeId, journalNumber: 'EXCESS' } }), 0);
    const extra = (await submissions.find(r => r.status === 200)!.json()).value;
    assert.equal((await maker.request(matches, { ...source, matchedAmount: '500', matchMode: 'GROUPED',
      matchGroupReference: 'REPLAY', evidenceReference: 'Different note' })).status, 409);
    await maker.ok(journals, { ...journal, journalNumber: 'AT-LIMIT', lines: split('600') });
    await peer.ok(approve(extra), review);
    const linked = async (number: string, left: string, right: string) => (await maker.ok(journals, { ...journal,
      journalNumber: number, lines: [{ ...journal.lines[0], debit: '0.000001', intercompanyMatchId: left },
        { ...journal.lines[1], credit: '0.000001', intercompanyMatchId: right }] })).value;
    await assert.rejects(db.matchReservation.create({ data: { matchId: second, journalId: entry } }), /linked approved journal/);
    const one = await linked('EJ-002', second, second);
    const two = await linked('EJ-003', second, second);
    const both = await linked('EJ-004', extra, second);
    const approveEntry = (id: string) => peer.request('/journals/' + id + '/approve', {});
    const competing = await Promise.all([approveEntry(one), approveEntry(two)]);
    assert.deepEqual(competing.map(r => r.status).sort(), [200, 409]);
    assert.equal((await approveEntry(both)).status, 409);
    assert.equal(await db.matchReservation.count(), 1);
    assert.equal(await db.groupReview.count({ where: { journalId: both } }), 0);
    await assert.rejects(db.groupReview.create({ data: { journalId: both, actorId: peer.id, sequence: 1, action: 'APPROVE' } }));
    assert.equal(await db.matchReservation.count(), 1);
    assert.equal(await db.groupReview.count({ where: { journalId: both } }), 0);
    assert.equal((await approveEntry(await linked('EJ-005', extra, extra))).status, 200);
    assert.equal(await db.matchReservation.count(), 2);
    const summary = (await maker.ok('')).groups[0].scopes[0];
    assert.deepEqual([summary.status, summary.eliminationJournalCount, summary.approvedEliminationJournalCount], ['APPROVED', 6, 3]);
    assert.deepEqual((await maker.ok(scope + '?journalsPage=2')).journals.items, []);
    assert.equal((await maker.request(run, {})).status, 400);
    const browser = process.env['RUN_MATCH_BROWSER'] === '1';
    const checkBrowser = (runs: boolean) => new Promise<void>((done, reject) => {
      const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts',
        '--grep', 'Compare intercompany history', '--output', runs ? 'dist/parity-runs' : 'dist/parity-matches'], {
        env: { ...process.env, REVIEW_RUN: runs ? '1' : '0', INTAKE_FIXTURE_ORIGIN: origin, INTAKE_FIXTURE_ID: scopeId }, stdio: 'inherit',
      });
      child.once('error', reject);
      child.once('exit', code => code === 0 ? done() : reject(new Error('Match browser verification failed')));
    });
    if (browser) {
      await maker.ok(journals, { ...journal, journalNumber: 'EJ-006' });
      await member('APPROVER', firmId, false, fixtureUser);
      await db.consolidationGrant.create({ data: { firmId, groupId, userId: fixtureUser, role: 'MANAGE', grantedByUserId: maker.id } });
      await checkBrowser(false);
      assert.equal((await maker.ok(matches + '?unresolvedOnly=true')).totalCount, 1);
    } else {
      const pending = (await peer.ok(matches + '?unresolvedOnly=true')).items[0];
      await peer.ok(approve(pending.matchId), review);
      await maker.ok(matches, { ...internal, transactionReference: 'IC-4', sellerTaxonomyCode: 'AR', buyerTaxonomyCode: 'AP' });
    }
    assert.deepEqual(await snapshot(), before);
    const reviewRun = (id: string) => '/runs/' + id + '/approve';
    const report = async () => (await maker.ok(scope)).latestReport.value;
    const [a, b] = await Promise.all([maker.ok(run, {}), maker.ok(run, {})]);
    assert.equal(a.value, b.value);
    assert.equal(await db.consolidationRun.count(), 1);
    assert.equal((await report()).state, 'REVIEW_REQUIRED');
    assert.deepEqual((await report()).lines, []);
    const path = reviewRun(a.value);
    assert.equal((await maker.request(path, {})).status, 400);
    assert.equal((await peer.request(path, {}, false)).status, 403);
    assert.equal((await foreign.request(path, {})).status, 403);
    await assert.rejects(db.runApproval.create({ data: { runId: a.value, actorId: maker.id } }), /Independent run approval/);
    if (browser) {
      // The two full browser sessions and API setup share one loopback rate limit.
      await delay(61_000);
      await checkBrowser(true);
    } else await peer.ok(path, {});
    const current = await report();
    assert.equal(current.state, 'CURRENT_APPROVED');
    const amount = browser ? '999.999998' : '1099.999998';
    assert.deepEqual(current.lines.filter((l: { component: string }) => l.component === 'Group-only adjustment')
      .map((l: { eliminationAmount: string }) => l.eliminationAmount), [amount, '-' + amount]);
    assert.deepEqual(current.lines.filter((l: { component: string }) => l.component !== 'Group-only adjustment')
      .map((l: { taxonomyCode: string; componentAmount: string; consolidatedAmount: string }) =>
        [l.taxonomyCode, l.componentAmount, l.consolidatedAmount]).sort(),
    [['AP', '-1200.000000', '-1200.000000'], ['AR', '1200.000000', '1200.000000']]);
    assert.deepEqual(await snapshot(), before);
    assert.equal((await maker.ok('')).groups[0].scopes[0].report.runHash, current.runHash);
    assert.deepEqual((await maker.ok(scope + '?runsPage=2')).runs.items, []);
    await assert.rejects(db.consolidationRun.delete({ where: { id: a.value } }));
    const deliveries = scope + '/deliverables';
    const buildPath = deliveries + '/build';
    const build = { runId: a.value, expectedRunHash: current.runHash, expectedGroupRevision: 4, requestKey: randomUUID() };
    assert.equal((await maker.request(buildPath, { ...build, requestKey: 'bad' })).status, 400);
    assert.equal((await maker.request(buildPath, build, false)).status, 403);
    assert.equal((await foreign.request(buildPath, build)).status, 403);
    assert.equal((await maker.request(buildPath, { ...build, expectedGroupRevision: 5 })).status, 409);
    const [firstBuild, replay] = await Promise.all([maker.ok(buildPath, build), maker.ok(buildPath, build)]);
    assert.deepEqual(replay, firstBuild);
    assert.equal((await peer.request(buildPath, build)).status, 409);
    const built = firstBuild.value;
    const artifactPath = deliveries + '/' + built.deliverableId;
    assert.equal(built.status, 'BUILT');
    assert.equal(built.inputManifestDigest, current.runHash);
    assert.equal(createHash('sha256').update(built.deliverableJson).digest('hex'), built.deliverableSha256);
    const payload = JSON.parse(built.deliverableJson);
    assert.equal(payload.components.length, 2);
    assert.equal(payload.lines.length, 4);
    assert.ok(built.deliverableJson.includes('"eliminationAmount":-' + amount + ','));
    assert.deepEqual(await maker.ok(artifactPath), built);
    assert.equal((await foreign.request(artifactPath + '/download')).status, 403);
    const issue = { expectedDeliverableRevision: 1, expectedGroupRevision: 4, expectedDeliverableSha256: built.deliverableSha256,
      authorizedReleaseKey: 'Fixture review', requestKey: randomUUID() };
    const archive = { expectedDeliverableRevision: 2, expectedDeliverableSha256: built.deliverableSha256,
      reason: 'Synthetic close', requestKey: randomUUID() };
    assert.equal((await maker.request(artifactPath + '/issue', issue)).status, 403);
    assert.equal((await peer.request(artifactPath + '/archive', archive)).status, 409);
    assert.equal((await peer.request(artifactPath + '/issue', { ...issue, expectedDeliverableSha256: '0'.repeat(64) })).status, 409);
    await assert.rejects(db.groupDeliveryAction.create({ data: { scopeId, deliverableId: built.deliverableId,
      action: 'ISSUE', requestKey: randomUUID(), actorId: maker.id, detail: 'Denied' } }), /Independent issuer/);
    const issued = await peer.ok(artifactPath + '/issue', issue);
    assert.equal(issued.value.status, 'ISSUED');
    assert.deepEqual(await peer.ok(deliveries + '/issued'), issued.value);
    assert.equal((await peer.request(artifactPath + '/issue', { ...issue, authorizedReleaseKey: 'Changed' })).status, 409);
    const pendingDelivery = (await maker.ok(buildPath, { ...build, requestKey: randomUUID() })).value;
    assert.equal((await maker.ok(deliveries + '?page=2&pageSize=1')).items.length, 1);
    await assert.rejects(db.groupDeliverable.delete({ where: { id: pendingDelivery.deliverableId } }));
    const change = async (journalNumber: string) => {
      const entry = await maker.ok(journals, { ...journal, journalNumber });
      assert.equal((await approveEntry(entry.value)).status, 200);
    };
    const next = await db.clientReportingPeriod.create({ data: { firmId, clientId, periodCode: 'H2', basis: 'IFRS', currency: 'QAR',
      startDate: new Date('2026-07-01'), endDate: new Date('2026-12-31'), createdAt: new Date(), createdByUserId: maker.id } });
    const opening = { groupId, periodId: next.id, method: 'FULLY_OWNED_SAME_CURRENCY', reportingCurrency: 'QAR',
      openingBasis: 'APPROVED_PRIOR_SCOPE', priorScopeVersionId: scopeId, expectedOpeningRunHash: current.runHash, expectedGroupRevision: 4 };
    const optionsPath = '/groups/' + groupId + '/scope-options';
    const options = await maker.ok(optionsPath);
    assert.deepEqual(options.approvedPriorScopes.map((p: { id: string; approvedRun: string; nextPeriodId: string }) =>
      [p.id, p.approvedRun, p.nextPeriodId]), [[scopeId, current.runHash, next.id]]);
    assert.equal((await foreign.request('/scopes', opening)).status, 403);
    assert.equal((await maker.request('/scopes', opening, false)).status, 403);
    assert.equal((await maker.request('/scopes', { ...opening, periodId: period.id })).status, 409);
    assert.equal((await maker.request('/scopes', { ...opening, expectedOpeningRunHash: 'a'.repeat(64) })).status, 409);
    assert.equal((await maker.request('/scopes', { ...opening, openingBasis: 'INITIAL_CONSOLIDATION' })).status, 400);
    await change('EJ-008');
    assert.equal((await maker.request('/scopes', opening)).status, 409);
    assert.equal((await maker.request(buildPath, { ...build, requestKey: randomUUID() })).status, 409);
    assert.equal((await peer.request(deliveries + '/' + pendingDelivery.deliverableId + '/issue', { ...issue,
      expectedDeliverableSha256: pendingDelivery.deliverableSha256, requestKey: randomUUID() })).status, 409);
    assert.equal((await report()).state, 'STALE');
    assert.deepEqual((await report()).lines, []);
    assert.deepEqual((await maker.ok('')).groups[0].scopes[0].report.lines, []);
    const staleRun = (await maker.ok(run, {})).value;
    await change('EJ-009');
    assert.equal((await peer.request(reviewRun(staleRun), {})).status, 409);
    const peerRun = (await peer.ok(run, {})).value;
    await maker.ok(reviewRun(peerRun), {});
    const finalReport = await report();
    assert.equal(finalReport.state, 'CURRENT_APPROVED');
    assert.equal((await maker.request('/scopes', opening)).status, 409);
    const fresh = { ...opening, expectedOpeningRunHash: finalReport.runHash };
    if (browser) {
      await new Promise<void>((done, reject) => {
        const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts',
          '--grep', 'Roll forward a reviewed group', '--output', 'dist/parity-opening'], {
          env: { ...process.env, INTAKE_FIXTURE_ORIGIN: origin, INTAKE_FIXTURE_ID: groupId, PRIOR_SCOPE_ID: scopeId,
            NEXT_PERIOD_ID: next.id, OPENING_HASH: finalReport.runHash }, stdio: 'inherit',
        });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? done() : reject(new Error('Opening browser verification failed')));
      });
    } else await maker.ok('/scopes', fresh);
    const successor = await db.consolidationScope.findFirstOrThrow({ where: { periodId: next.id, groupId },
      include: { approval: true, journals: true, componentPins: true } });
    assert.equal(successor.openingRunHash, finalReport.runHash);
    assert.equal(successor.priorScopeVersionId, scopeId);
    assert.equal(successor.approval, null);
    assert.deepEqual(successor.journals, []);
    assert.deepEqual(successor.componentPins, []);
    const savedScope = (await maker.ok(optionsPath)).existingScopes.find((s: { id: string }) => s.id === successor.id);
    assert.equal(savedScope.openingRunHash, finalReport.runHash);
    assert.equal(savedScope.priorScopeVersionId, scopeId);
    assert.equal((await maker.request('/scopes/' + successor.id + '/run', {})).status, 400);
    await assert.rejects(db.consolidationScope.create({ data: { firmId, groupId, clientId, periodId: next.id,
      method: opening.method, reportingCurrency: 'QAR', groupRevision: 4, version: 2, openingBasis: opening.openingBasis,
      priorScopeVersionId: scopeId, openingRunHash: current.runHash, createdByUserId: maker.id, translationRateType: '' } }),
      /approved adjacent domestic opening/);
    const independentBuild = (await maker.ok(buildPath, { ...build, runId: peerRun, expectedRunHash: finalReport.runHash,
      requestKey: randomUUID() })).value;
    if (browser) {
      // The browser fixture has a fresh request window for the second full period.
      const path = '/scopes/' + successor.id;
      await submitComponents(path, '2026-07-01', '2026-12-31', 'H2');
      await maker.ok(path + '/approve', {});
      const nextRun = (await maker.ok(path + '/run', {})).value;
      await peer.ok('/runs/' + nextRun + '/approve', {});
      const stored = await db.consolidationRun.findUniqueOrThrow({ where: { id: nextRun } });
      assert.equal(stored.inputManifest.split('\n')[5], 'PRIOR|' + scopeId + '|' + finalReport.runHash);
      const nextReport = (await maker.ok(path)).latestReport.value;
      assert.equal(nextReport.state, 'CURRENT_APPROVED');
      assert.equal(nextReport.lines.length, 2);
      assert.ok(nextReport.lines.every((l: { eliminationAmount: string }) => l.eliminationAmount === '0.000000'));
      assert.deepEqual(await report(), finalReport);
      const second = (await maker.ok(path + '/deliverables/build', { runId: nextRun, expectedRunHash: stored.runHash,
        expectedGroupRevision: 4, requestKey: randomUUID() })).value;
      const { verifyAndRestoreGroupHistory } = await import('@auditsphere/server');
      const historyDir = mkdtempSync(join(tmpdir(), 'auditsphere-group-history-'));
      tempDirs.push(historyDir);
      const retained = (scopeVersionId: string, artifact: { deliverableJson: string; deliverableSha256: string }) =>
        ({ scopeVersionId, expectedSha256: artifact.deliverableSha256, bytes: Buffer.from(artifact.deliverableJson) });
      const laterReport = retained(successor.id, second);
      // The originally issued H1 report is valid in isolation but H2 uses its reviewed successor.
      assert.throws(() => verifyAndRestoreGroupHistory({ firmId, groupId },
        [retained(scopeId, built), laterReport], historyDir), /retained opening/);
      assert.deepEqual(readdirSync(historyDir), []);
      const chain = [retained(scopeId, independentBuild), laterReport];
      const receipt = verifyAndRestoreGroupHistory({ firmId, groupId }, chain, historyDir);
      assert.deepEqual(receipt.periods.map(p => p.runHash), [finalReport.runHash, stored.runHash]);
      assert.deepEqual(receipt.periods[1]!.opening, { scopeVersionId: scopeId, runHash: finalReport.runHash });
      for (const [index, period] of receipt.periods.entries())
        assert.deepEqual(readFileSync(join(historyDir, period.file)), chain[index]!.bytes);
      assert.deepEqual(JSON.parse(readFileSync(join(historyDir, 'retention-history.json'), 'utf8')), receipt);
    }
    assert.equal((await peer.request(deliveries + '/' + independentBuild.deliverableId + '/issue', { ...issue,
      expectedDeliverableSha256: independentBuild.deliverableSha256, requestKey: randomUUID() })).status, 400);
    await assert.rejects(db.groupDeliverable.create({ data: { scopeId, runId: peerRun, runHash: finalReport.runHash,
      createdAt: new Date(), createdByUserId: maker.id, requestKey: randomUUID(), deliverableSha256: independentBuild.deliverableSha256,
      deliverableJson: independentBuild.deliverableJson + ' ' } }), /valid_payload/);
    const remaining = (await peer.ok(matches + '?unresolvedOnly=true')).items[0];
    const later = await db.client.create({ data: { firmId, name: 'Later' } });
    await maker.ok(members, { ...membership, clientId: later.id });
    const archived = await peer.ok(artifactPath + '/archive', archive);
    assert.equal(archived.value.status, 'ARCHIVED');
    assert.deepEqual(await peer.ok(artifactPath + '/archive', archive), archived);
    assert.deepEqual(await peer.ok(artifactPath + '/issue', issue), issued);
    assert.deepEqual(await maker.ok(buildPath, build), firstBuild);
    assert.deepEqual(await maker.ok(deliveries + '/issued'), archived.value);
    for (const path of [artifactPath, deliveries + '/issued']) {
      const file = await maker.request(path + '/download');
      assert.equal(file.status, 200);
      assert.equal(file.headers.get('cache-control'), 'no-store');
      assert.equal(file.headers.get('etag'), '"' + built.deliverableSha256 + '"');
      assert.match(file.headers.get('content-disposition') ?? '', /^attachment; filename="group-deliverable-/);
      assert.equal(await file.text(), built.deliverableJson);
    }
    const { verifyAndRestoreGroupDeliverable } = await import('@auditsphere/server');
    const archivedBytes = new Uint8Array(await (await maker.request(deliveries + '/issued/download')).arrayBuffer());
    const restoreDir = mkdtempSync(join(tmpdir(), 'auditsphere-group-restore-ok-'));
    tempDirs.push(restoreDir);
    const restoredGroup = verifyAndRestoreGroupDeliverable(archivedBytes, {
      firmId, groupId, scopeVersionId: scopeId, expectedSha256: built.deliverableSha256,
    }, restoreDir);
    assert.equal(restoredGroup.deliverableSha256, built.deliverableSha256);
    assert.equal(restoredGroup.componentCount, 2);
    assert.equal(restoredGroup.lineCount, 4);
    assert.equal(createHash('sha256').update(readFileSync(join(restoreDir, 'group-deliverable.json'))).digest('hex'), built.deliverableSha256);
    const badGroupDir = mkdtempSync(join(tmpdir(), 'auditsphere-group-restore-bad-'));
    tempDirs.push(badGroupDir);
    assert.throws(() => verifyAndRestoreGroupDeliverable(archivedBytes, {
      firmId: other, groupId, scopeVersionId: scopeId, expectedSha256: built.deliverableSha256,
    }, badGroupDir), /identity mismatch/);
    assert.throws(() => verifyAndRestoreGroupDeliverable(Buffer.from(built.deliverableJson + ' '), {
      firmId, groupId, scopeVersionId: scopeId, expectedSha256: built.deliverableSha256,
    }, badGroupDir), /SHA-256 verification failed/);
    // A matching file digest cannot establish agreement with the approved run by itself.
    const altered = [
      built.deliverableJson.replace('"componentAmount":1200.000000', '"componentAmount":1200.000001'),
      built.deliverableJson.replace(payload.components[0].packageHash + '","currency"', '0'.repeat(64) + '","currency"'),
      built.deliverableJson.replace('"groupRevision":4', '"groupRevision":5'),
      built.deliverableJson.slice(0, built.deliverableJson.lastIndexOf('"lines":')) + '"lines":[]}',
    ];
    for (const json of altered) {
      assert.notEqual(json, built.deliverableJson);
      assert.throws(() => verifyAndRestoreGroupDeliverable(Buffer.from(json), {
        firmId, groupId, scopeVersionId: scopeId, expectedSha256: createHash('sha256').update(json).digest('hex'),
      }, badGroupDir), /evidence|manifest|report/);
    }
    assert.deepEqual(verifyAndRestoreGroupDeliverable(archivedBytes, {
      firmId, groupId, scopeVersionId: scopeId, expectedSha256: built.deliverableSha256,
    }, restoreDir), restoredGroup);
    assert.equal(readdirSync(badGroupDir).length, 0);
    assert.equal((await approveEntry(both)).status, 409);
    assert.equal((await maker.request(journals, { ...journal, journalNumber: 'STALE' })).status, 409);
    assert.equal((await peer.request(approve(remaining.matchId), review)).status, 409);
    assert.equal((await maker.request(matches, body)).status, 409);
    assert.equal((await maker.request(run, {})).status, 409);
    assert.equal((await report()).state, 'STALE');
    assert.deepEqual((await report()).lines, []);
    assert.equal(await db.securityEvent.count({ where: { action: 'consolidation.match.approved' } }), 4);
    assert.equal(await db.intercompanyMatch.count(), 5);
    const after = await snapshot();
    assert.deepEqual(after, before);
    assert.deepEqual(await packs(), approvedPacks);
    console.info('AC-38 component evidence', JSON.stringify({ before, after }));
  } finally {
    for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
    await close();
  }
}, process.env['RUN_MATCH_BROWSER'] === '1' ? 180_000 : 120_000);

import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { consolidationFixture } from './consolidation-fixture.js';

test('[AC-36][AC-38] component periods and translated scopes require aligned evidence at pin and run', async () => {
  const { db, firmId, clientId, maker, peer, foreign, member, close } = await consolidationFixture();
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

    // A second approved set has only the inverse pair. Neither it nor a different
    // date or purpose can supply the direct closing observation on the scope.
    const configuration = { firmId, createdByUserId: maker.id };
    const policy = await db.currencyConfiguration.create({ data: { ...configuration, kind: 'POLICY', code: 'USD',
      functionalCurrency: 'QAR', presentationCurrency: 'USD' } });
    const set = await db.currencyConfiguration.create({ data: { ...configuration, kind: 'SET', code: 'BANK', version: 1,
      effectiveFrom: new Date('2025-11-01'), effectiveTo: new Date('2026-06-30'), source: 'Fixture' } });
    const fx = { groupId, periodId: period.id, openingBasis: 'INITIAL_CONSOLIDATION', expectedGroupRevision: 2,
      reportingCurrency: 'USD', method: 'CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1',
      translationRateDate: '2026-06-30', translationRateType: 'CLOSING', exchangeRateSetVersionId: set.id,
      translationPolicyVersionId: policy.id };
    const closing = await db.currencyObservation.create({ data: { configurationId: set.id, createdByUserId: maker.id, rateType: 'CLOSING',
      rateDate: new Date(fx.translationRateDate), rate: '0.274725', fromCurrency: 'QAR', toCurrency: 'USD' } });
    const rateBasis = { configurationId: set.id, createdByUserId: maker.id, fromCurrency: 'QAR', toCurrency: 'USD' };
    const historical = await db.currencyObservation.create({ data: { ...rateBasis, rateType: 'HISTORICAL',
      rateDate: new Date('2025-11-01'), rate: '0.250000' } });
    const average = await db.currencyObservation.create({ data: { ...rateBasis, rateType: 'AVERAGE',
      rateDate: new Date('2026-03-31'), rate: '0.260000' } });
    await db.currencyApproval.createMany({ data: [policy, set].map(c => ({ configurationId: c.id,
      approvedByUserId: peer.id, revision: 'a'.repeat(64) })) });
    const inverse = await db.currencyConfiguration.create({ data: { ...configuration, kind: 'SET', code: 'REVERSE',
      version: 1, source: 'Inverse only' } });
    await db.currencyObservation.create({ data: { configurationId: inverse.id, createdByUserId: maker.id, rateType: 'CLOSING',
      rateDate: closing.rateDate, rate: '3.640000', fromCurrency: 'USD', toCurrency: 'QAR' } });
    await db.currencyApproval.create({ data: { configurationId: inverse.id, approvedByUserId: peer.id, revision: 'b'.repeat(64) } });
    for (const patch of [{ translationRateType: 'AVERAGE' }, { translationRateType: 'HISTORICAL' },
      { translationRateDate: '2026-06-29' }, { exchangeRateSetVersionId: inverse.id },
      { method: 'FOREIGN_CURRENCY_RESERVE_V1', translationRateType: 'AVERAGE' }]) {
      const missing = await maker.request('/scopes', { ...fx, ...patch });
      assert.equal(missing.status, 400, JSON.stringify(patch));
      const error = await missing.json();
      assert.equal(error.code, 'gate.blocked');
      assert.ok(error.message.includes(`direct ${patch.translationRateType ?? 'CLOSING'} rate from QAR to USD on ${patch.translationRateDate ?? fx.translationRateDate}`));
    }
    const translated = (await maker.ok('/scopes', fx)).value;
    const { runBlocker } = await maker.ok('/scopes/' + translated);
    assert.match(runBlocker, /reviewed component translation results/);
    // [AC-38] Translate an approved pack without accepting user-supplied amounts, sections or rates.
    const taxonomy = await db.taxonomyVersion.create({ data: { firmId, name: 'Group', version: 1, createdBy: maker.id,
      lines: { create: [
        { code: 'CASH', label: 'Cash', statementSection: 'ASSETS', sortOrder: 1 },
        { code: 'CAP', label: 'Capital', statementSection: 'EQUITY', sortOrder: 2 },
        { code: 'SALES', label: 'Sales', statementSection: 'INCOME', sortOrder: 3 },
      ] } } });
    await db.taxonomyVersion.update({ where: { id: taxonomy.id }, data: { status: 'APPROVED', approvedBy: peer.id, approvedAt: new Date() } });
    const fxLines = [lines[0]!, { ...lines[0]!, taxonomyCode: 'CAP', amount: '-6.000000', sourceLineReference: 'ROW-2' },
      { ...lines[0]!, taxonomyCode: 'SALES', amount: '-4.000000', sourceLineReference: 'ROW-3' }];
    const fxScope = '/scopes/' + translated;
    const fxPacks = fxScope + '/external-packs';
    const fxPack = (await maker.ok(fxPacks, { ...pack, periodStart: '2026-01-01', periodEnd: '2026-06-30',
      periodBasis: 'H1', taxonomyVersion: taxonomy.id, lines: fxLines, declaredSignedTotal: '0.000000',
      rawSourceHash: sha(JSON.stringify(fxLines)),
      normalizedSourceDigest: sha('CASH|10.000000|QAR|ROW-1\nCAP|-6.000000|QAR|ROW-2\nSALES|-4.000000|QAR|ROW-3') })).value;
    const path = fxPacks + '/' + fxPack;
    await peer.ok(path + '/reconcile', { ...review, evidenceReference: 'Tie out' });
    await peer.ok(path + '/approve', review);
    const component = (await maker.ok(fxScope + '/external-components', { ...review, externalComponentPackId: fxPack,
      ownershipPercent: '100', controlMethod: 'CONTROLLED' })).value;
    const detail = await maker.ok(path);
    const preview = fxScope + '/components/' + component + '/translation/preview';
    const capital = { lineId: detail.lines[1].id, rateDate: '2025-11-01', evidence: 'Share issue date' };
    const income = { lineId: detail.lines[2].id, rateDate: '2026-03-31', evidence: 'Policy permits average for uniform H1 sales' };
    const input = { expectedGroupRevision: 2, expectedPackDigest: detail.pack.packDigest, selections: [capital, income] };
    assert.equal((await maker.request(preview, input)).status, 400);
    await peer.ok('/components/' + component + '/approve', {});
    assert.equal((await foreign.request(preview, input)).status, 403);
    const unassigned = await member('APPROVER');
    assert.equal((await unassigned.request(preview, input)).status, 403);
    assert.equal((await maker.request(scope + '/components/' + component + '/translation/preview', input)).status, 403);
    assert.equal((await maker.request(preview, input, false)).status, 403);
    assert.equal((await maker.request(preview, { ...input, expectedPackDigest: '0'.repeat(64) })).status, 409);
    assert.equal((await maker.request(preview, { ...input, expectedGroupRevision: 3 })).status, 409);
    for (const selections of [[capital], [capital, income, capital], [income, { ...capital, rateDate: income.rateDate }],
      [capital, { ...income, evidence: ' ' }], [capital, { ...income, rate: '1' }],
      [capital, income, { ...capital, lineId: detail.lines[0].id }]])
      assert.equal((await maker.request(preview, { ...input, selections })).status, 400);
    const receipt = await maker.ok(preview, input);
    assert.equal(receipt.status, 'PREVIEW');
    assert.equal(receipt.digest, sha(JSON.stringify(receipt.result)));
    assert.deepEqual(await peer.ok(preview, { ...input, selections: [income, capital] }), receipt);
    assert.deepEqual(receipt.result.lines.map((l: { observationId: string; translated: string; difference: string }) =>
      [l.observationId, l.translated, l.difference]), [[closing.id, '2.747250', '0.000000'],
      [historical.id, '-1.500000', '-0.148350'], [average.id, '-1.040000', '-0.058900']]);
    assert.equal(receipt.result.closingReserve, '-0.207250');
    assert.equal(receipt.result.translatedTotal, '0.000000');
    assert.equal(await db.perimeterApproval.count({ where: { scopeId: translated } }), 0);
    const translation = fxScope + '/components/' + component + '/translation';
    const approve = translation + '/approve';
    const decision = { expectedDigest: receipt.digest, reviewed: true };
    const submission = { ...input, ...decision };
    const stale = { expectedDigest: '0'.repeat(64), reviewed: true };
    assert.equal((await foreign.request(translation, submission)).status, 403);
    assert.equal((await maker.request(translation, submission, false)).status, 403);
    assert.equal((await maker.request(translation, { ...submission, ...stale })).status, 409);
    assert.equal((await maker.request(translation, { ...submission, result: receipt.result })).status, 400);
    assert.equal(await db.componentTranslation.count(), 0);
    const stored = { componentId: component, createdByUserId: maker.id, resultJson: JSON.stringify(receipt.result), digest: receipt.digest };
    await assert.rejects(db.componentTranslation.create({ data: { ...stored, digest: stale.expectedDigest } }), /check constraint/i);
    const otherScope = JSON.stringify({ ...receipt.result, scopeId });
    await assert.rejects(db.componentTranslation.create({ data: { ...stored, resultJson: otherScope, digest: sha(otherScope) } }),
      /authorized component/);
    const replays = await Promise.all([maker.ok(translation, submission), maker.ok(translation, submission)]);
    assert.deepEqual(replays, [{ value: receipt.digest }, { value: receipt.digest }]);
    assert.equal((await peer.request(translation, submission)).status, 409);
    const changed = { ...input, selections: [capital, { ...income, evidence: 'Different basis' }] };
    const replacement = await maker.ok(preview, changed);
    assert.notEqual(replacement.digest, receipt.digest);
    assert.equal((await maker.request(translation, { ...changed, reviewed: true, expectedDigest: replacement.digest })).status, 409);
    assert.equal((await foreign.request(translation)).status, 403);
    assert.equal((await unassigned.request(translation)).status, 403);
    const submitted = await peer.ok(translation);
    assert.equal(submitted.status, 'SUBMITTED');
    assert.equal(submitted.createdByUserId, maker.id);
    assert.equal(submitted.canApprove, true);
    assert.deepEqual(submitted.result, receipt.result);
    assert.equal((await maker.ok(translation)).canApprove, false);
    assert.equal((await maker.request(approve, decision)).status, 400);
    assert.equal((await peer.request(approve, stale)).status, 409);
    assert.equal((await peer.request(approve, { ...decision, reviewed: false })).status, 400);
    assert.equal((await peer.request(approve, decision, false)).status, 403);
    assert.equal((await foreign.request(approve, decision)).status, 403);
    const limited = await member('PREPARER');
    await db.consolidationGrant.create({ data: { firmId, groupId, userId: limited.id, role: 'PREPARE', grantedByUserId: maker.id } });
    assert.equal((await limited.request(approve, decision)).status, 403);
    const reviewRow = { componentId: component, actorId: peer.id, digest: receipt.digest };
    await assert.rejects(db.translationReview.create({ data: { ...reviewRow, actorId: maker.id } }), /Independent review/);
    await assert.rejects(db.translationReview.create({ data: { ...reviewRow, actorId: limited.id } }), /authorized component/);
    await assert.rejects(db.translationReview.create({ data: { ...reviewRow, digest: stale.expectedDigest } }), /Independent review/);
    assert.equal(await db.translationReview.count(), 0);
    assert.equal((await maker.ok(fxScope)).runBlocker, runBlocker);
    const approvals = await Promise.all([peer.request(approve, decision), peer.request(approve, decision)]);
    assert.deepEqual(approvals.map(r => r.status).sort(), [200, 400]);
    const reviewedTranslation = await maker.ok(translation);
    assert.equal(reviewedTranslation.status, 'APPROVED');
    assert.equal(reviewedTranslation.digest, receipt.digest);
    assert.equal(reviewedTranslation.approvedByUserId, peer.id);
    assert.equal(reviewedTranslation.canApprove, false);
    assert.deepEqual(reviewedTranslation.result, receipt.result);
    assert.equal(await db.componentTranslation.count(), 1);
    assert.equal(await db.translationReview.count(), 1);
    for (const action of ['consolidation.translation.submitted', 'consolidation.translation.approved'])
      assert.equal(await db.securityEvent.count({ where: { action } }), 1);
    await assert.rejects(db.componentTranslation.update({ where: { componentId: component }, data: { resultJson: '{}' } }));
    await assert.rejects(db.translationReview.delete({ where: { componentId: component } }));
    const reviewedBlocker = (await maker.ok(fxScope)).runBlocker;
    assert.match(reviewedBlocker, /Translated perimeter and run reconciliation/);
    const translatedRun = await maker.request('/scopes/' + translated + '/run', {});
    assert.equal(translatedRun.status, 400);
    assert.equal((await translatedRun.json()).message, reviewedBlocker);
    assert.equal(await db.consolidationRun.count({ where: { scopeId: translated } }), 0);
    const later = await db.client.create({ data: { firmId, name: 'Later member' } });
    await maker.ok('/groups/' + groupId + '/members', { ...memberInput, clientId: later.id });
    assert.equal((await maker.request(translation, submission)).status, 409);
    assert.deepEqual(await maker.ok(translation), reviewedTranslation);
    assert.match((await maker.ok(fxScope)).runBlocker, /perimeter changed/);
  } finally {
    await close();
  }
}, 180_000);

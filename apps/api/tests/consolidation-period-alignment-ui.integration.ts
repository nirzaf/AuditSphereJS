import { setTimeout as delay } from 'node:timers/promises';
import { RATE_LIMIT_WINDOW_MS } from '../src/security-controls.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { consolidationFixture } from './consolidation-fixture.js';

test('[AC-36][AC-38] component periods and translated scopes require aligned evidence at pin and run', async () => {
  const browser = process.env['RUN_TRANSLATION_BROWSER'];
  if (browser !== undefined && browser !== 'maker' && browser !== 'peer') throw new Error('Invalid translation fixture role');
  const { origin, db, firmId, clientId, maker, peer, foreign, member, assign, close } = await consolidationFixture(browser);
  try {
    const groupId = (await maker.ok('/groups', { code: 'AC36P', name: 'Period alignment group' })).value;
    const nextWindow = performance.now() + RATE_LIMIT_WINDOW_MS;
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
    await assign(engagement);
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
    const registeredName = 'Joint registered test entity';
    await db.client.update({ where: { id: clientId }, data: { legalName: registeredName } });
    const domestic = await db.client.create({ data: { firmId, name: 'USD parent', legalName: registeredName } });
    await maker.ok('/groups/' + groupId + '/members', { ...memberInput, clientId: domestic.id });
    const fxReview = { reviewed: true, expectedGroupRevision: 3 };
    const fx = { groupId, periodId: period.id, openingBasis: 'INITIAL_CONSOLIDATION', expectedGroupRevision: 3,
      reportingCurrency: 'USD', method: 'CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1',
      translationRateDate: '2026-06-30', translationRateType: 'CLOSING', exchangeRateSetVersionId: set.id,
      translationPolicyVersionId: policy.id };
    const closing = await db.currencyObservation.create({ data: { configurationId: set.id, createdByUserId: maker.id, rateType: 'CLOSING',
      rateDate: new Date(fx.translationRateDate), rate: '0.274725', fromCurrency: 'QAR', toCurrency: 'USD' } });
    const rateBasis = { configurationId: set.id, createdByUserId: maker.id, fromCurrency: 'QAR', toCurrency: 'USD' };
    const nextSet = await db.currencyConfiguration.create({ data: { ...configuration, kind: 'SET', code: 'SECOND', version: 1,
      effectiveFrom: new Date('2026-07-01'), effectiveTo: new Date('2026-12-31'), source: 'Second half' } });
    await db.currencyObservation.create({ data: { ...rateBasis, configurationId: nextSet.id, rateType: 'CLOSING',
      rateDate: new Date('2026-12-31'), rate: '0.275000' } });
    const historical = await db.currencyObservation.create({ data: { ...rateBasis, rateType: 'HISTORICAL',
      rateDate: new Date('2025-11-01'), rate: '0.250000' } });
    const average = await db.currencyObservation.create({ data: { ...rateBasis, rateType: 'AVERAGE',
      rateDate: new Date('2026-03-31'), rate: '0.260000' } });
    const transaction = await db.currencyObservation.create({ data: { ...rateBasis, rateType: 'TRANSACTION',
      rateDate: average.rateDate, rate: '0.270000' } });
    await db.currencyApproval.createMany({ data: [policy, set, nextSet].map(c => ({ configurationId: c.id,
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
        { code: 'AP', label: 'Payable', statementSection: 'LIABILITIES', sortOrder: 4 },
        { code: 'SALES', label: 'Sales', statementSection: 'INCOME', sortOrder: 3 },
      ] } } });
    await db.taxonomyVersion.update({ where: { id: taxonomy.id }, data: { status: 'APPROVED', approvedBy: peer.id, approvedAt: new Date() } });
    const fxLines = [lines[0]!, { ...lines[0]!, taxonomyCode: 'CAP', amount: '-6.000000', sourceLineReference: 'ROW-2' },
      { ...lines[0]!, taxonomyCode: 'SALES', amount: '-4.000000', sourceLineReference: 'ROW-3' }];
    const fxScope = '/scopes/' + translated;
    const fxPacks = fxScope + '/external-packs';
    const parentEngagement = await db.engagement.create({ data: { firmId, clientId: domestic.id, name: 'Parent',
      serviceRoute: 'AUDIT', periodStart: period.startDate, periodEnd: period.endDate } });
    await assign(parentEngagement);
    const parentLines = [{ taxonomyCode: 'CASH', amount: '12.000000', currency: 'USD', sourceLineReference: 'ROW-1' },
      { taxonomyCode: 'CAP', amount: '-12.000000', currency: 'USD', sourceLineReference: 'ROW-2' }];
    const parentPack = (await maker.ok(fxPacks, { ...pack, ...fxReview, clientId: domestic.id, engagementId: parentEngagement.id,
      periodStart: '2026-01-01', periodEnd: '2026-06-30', periodBasis: 'H1', taxonomyVersion: taxonomy.id, reportingCurrency: 'USD',
      lines: parentLines, declaredSignedTotal: '0.000000', rawSourceHash: sha(JSON.stringify(parentLines)),
      normalizedSourceDigest: sha('CASH|12.000000|USD|ROW-1\nCAP|-12.000000|USD|ROW-2') })).value;
    await peer.ok(fxPacks + '/' + parentPack + '/reconcile', { ...fxReview, evidenceReference: 'Parent tie out' });
    await peer.ok(fxPacks + '/' + parentPack + '/approve', fxReview);
    const parentPin = (await maker.ok(fxScope + '/external-components', { ...fxReview, externalComponentPackId: parentPack,
      ownershipPercent: '100', controlMethod: 'CONTROLLED' })).value;
    await peer.ok('/components/' + parentPin + '/approve', {});
    const fxPack = (await maker.ok(fxPacks, { ...pack, ...fxReview, periodStart: '2026-01-01', periodEnd: '2026-06-30',
      periodBasis: 'H1', taxonomyVersion: taxonomy.id, lines: fxLines, declaredSignedTotal: '0.000000',
      rawSourceHash: sha(JSON.stringify(fxLines)),
      normalizedSourceDigest: sha('CASH|10.000000|QAR|ROW-1\nCAP|-6.000000|QAR|ROW-2\nSALES|-4.000000|QAR|ROW-3') })).value;
    const path = fxPacks + '/' + fxPack;
    await peer.ok(path + '/reconcile', { ...fxReview, evidenceReference: 'Tie out' });
    await peer.ok(path + '/approve', fxReview);
    const component = (await maker.ok(fxScope + '/external-components', { ...fxReview, externalComponentPackId: fxPack,
      ownershipPercent: '100', controlMethod: 'CONTROLLED' })).value;
    const detail = await maker.ok(path);
    const translation = fxScope + '/components/' + component + '/translation';
    const preview = translation + '/preview', translationWorkspace = translation + '/workspace';
    assert.equal((await maker.request(translationWorkspace)).status, 400);
    const capital = { lineId: detail.lines[1].id, rateDate: '2025-11-01', evidence: 'Share issue date' };
    const useTransaction = browser !== 'peer';
    const sales = useTransaction ? '-1.080000' : '-1.040000';
    const reserve = useTransaction ? '-0.167250' : '-0.207250';
    const observation = useTransaction ? transaction : average;
    const averaged = { lineId: detail.lines[2].id, rateDate: '2026-03-31', evidence: 'Policy permits average for uniform H1 sales' };
    const dated = { ...averaged, purpose: 'TRANSACTION', evidence: 'Invoice issued on 31 March' };
    const income = useTransaction ? dated : averaged;
    const input = { expectedGroupRevision: 3, expectedPackDigest: detail.pack.packDigest, selections: [capital, income] };
    assert.equal((await maker.request(preview, input)).status, 400);
    await peer.ok('/components/' + component + '/approve', {});
    assert.equal((await foreign.request(translationWorkspace)).status, 403);
    assert.equal((await maker.request(scope + '/components/' + component + '/translation/workspace')).status, 403);
    const draft = await maker.ok(translationWorkspace);
    assert.equal(draft.status, 'DRAFT');
    assert.equal(draft.packDigest, input.expectedPackDigest);
    assert.deepEqual(draft.lines.map((line: { id: string; purpose: string }) => [line.id, line.purpose]),
      [[detail.lines[0].id, 'CLOSING'], [capital.lineId, 'HISTORICAL'], [income.lineId, 'AVERAGE']]);
    assert.deepEqual(draft.rates, [
      { purpose: 'CLOSING', rateDate: fx.translationRateDate, rate: '0.274725' },
      { purpose: 'AVERAGE', rateDate: income.rateDate, rate: '0.260000' },
      { purpose: 'TRANSACTION', rateDate: income.rateDate, rate: '0.270000' },
      { purpose: 'HISTORICAL', rateDate: capital.rateDate, rate: '0.250000' },
    ]);
    assert.equal((await foreign.request(preview, input)).status, 403);
    const unassigned = await member('APPROVER');
    assert.equal((await unassigned.request(preview, input)).status, 403);
    assert.equal((await maker.request(scope + '/components/' + component + '/translation/preview', input)).status, 403);
    assert.equal((await maker.request(preview, input, false)).status, 403);
    assert.equal((await maker.request(preview, { ...input, expectedPackDigest: '0'.repeat(64) })).status, 409);
    assert.equal((await maker.request(preview, { ...input, expectedGroupRevision: 4 })).status, 409);
    for (const selections of [[capital], [capital, income, capital], [income, { ...capital, rateDate: income.rateDate }],
      [{ ...capital, purpose: 'TRANSACTION' }, income], [capital, { ...dated, rateDate: capital.rateDate }],
      [capital, { ...income, evidence: ' ' }], [capital, { ...income, rate: '1' }],
      [capital, income, { ...capital, lineId: detail.lines[0].id }]])
      assert.equal((await maker.request(preview, { ...input, selections })).status, 400);
    const receipt = await maker.ok(preview, input);
    const alternate = await maker.ok(preview, { ...input, selections: [capital, useTransaction ? averaged : dated] });
    assert.notEqual(receipt.digest, alternate.digest);
    assert.equal(alternate.result.lines[2].observationId, useTransaction ? average.id : transaction.id);
    assert.equal(receipt.status, 'PREVIEW');
    assert.equal(receipt.digest, sha(JSON.stringify(receipt.result)));
    assert.deepEqual(await peer.ok(preview, { ...input, selections: [income, capital] }), receipt);
    assert.deepEqual(receipt.result.lines.map((l: { observationId: string; translated: string; difference: string }) =>
      [l.observationId, l.translated, l.difference]), [[closing.id, '2.747250', '0.000000'],
      [historical.id, '-1.500000', '-0.148350'], [observation.id, sales, useTransaction ? '-0.018900' : '-0.058900']]);
    assert.equal(receipt.result.closingReserve, reserve);
    assert.equal(receipt.result.translatedTotal, '0.000000');
    assert.equal(await db.perimeterApproval.count({ where: { scopeId: translated } }), 0);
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
    let predecessor: { scopeId: string; componentId: string; digest: string; closingReserve: string } | undefined;
    const runBrowser = (reviewRunId = '', target = translated, opening = '') => new Promise<void>((done, reject) => {
      const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts',
        '--grep', 'Translate an approved component', '--output', 'dist/parity-translation-' + browser], {
        env: { ...process.env, INTAKE_FIXTURE_ORIGIN: origin, INTAKE_FIXTURE_ID: target, TRANSLATION_OPENING: opening,
          TRANSLATION_SOURCE: opening ? predecessor?.digest : '', TRANSLATED_RUN_ID: reviewRunId,
          TRANSLATION_GROUP_ID: groupId, TRANSLATION_POLICY_ID: policy.id, TRANSLATION_SET_ID: nextSet.id }, stdio: 'inherit',
      });
      child.once('error', reject);
      child.once('exit', code => code === 0 ? done() : reject(new Error('Translation browser verification failed')));
    });
    if (browser === 'maker') await runBrowser();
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
    assert.deepEqual(await peer.ok(translationWorkspace), submitted);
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
    const wrongFramework = await createGroupProfile(maker.actor, { groupId, method: fx.method, currency: 'USD',
      framework: 'US_GAAP', edition: '2026', periodRule: 'HALF_YEAR', accountingMethod: 'STATUTORY', reviewHierarchy: 'PARTNER',
      templateFamily: 'GROUP' });
    await acceptGroupProfile(peer.actor, { profileId: wrongFramework, stage: 'METHOD_OWNER_APPROVAL', evidence: 'Other framework' });
    assert.match((await peer.ok(fxScope)).scopeApprovalBlocker, /independently accepted group capability/);
    const fxProfile = await createGroupProfile(maker.actor, { groupId, method: fx.method, currency: 'USD',
      framework: 'IFRS', edition: '2026', periodRule: 'HALF_YEAR', accountingMethod: 'STATUTORY', reviewHierarchy: 'PARTNER',
      templateFamily: 'GROUP' });
    const acceptanceId = await acceptGroupProfile(peer.actor, { profileId: fxProfile, stage: 'METHOD_OWNER_APPROVAL',
      evidence: 'Wholly owned foreign operation fixture with initial and zero openings' });
    assert.equal((await peer.request(fxScope + '/approve', {})).status, 400);
    assert.equal((await peer.ok(fxScope)).componentReadiness.value
      .find((r: { clientId: string }) => r.clientId === clientId).currencyCompatible, false);
    await assert.rejects(db.perimeterApproval.create({ data: { scopeId: translated, acceptanceId, actorId: peer.id } }),
      /reviewed translations required/);
    if (browser === 'peer') await runBrowser();
    const approvals = await Promise.all([peer.request(approve, decision), peer.request(approve, decision)]);
    assert.deepEqual(approvals.map(r => r.status).sort(), browser === 'peer' ? [400, 400] : [200, 400]);
    const correction = { ...fx, supersedesScopeVersionId: translated, supersedesComponentId: component };
    assert.equal((await maker.request('/scopes', correction)).status, 400, 'original translated perimeter still awaits approval');
    const reviewedTranslation = await maker.ok(translation);
    assert.deepEqual(await maker.ok(translationWorkspace), reviewedTranslation);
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
    assert.match(reviewedBlocker, /approved translated perimeter/);
    const translatedRun = await maker.request('/scopes/' + translated + '/run', {});
    assert.equal(translatedRun.status, 400);
    assert.equal((await translatedRun.json()).message, reviewedBlocker);
    assert.equal(await db.consolidationRun.count({ where: { scopeId: translated } }), 0);
    const books = async () => {
      const packs = await db.externalPack.findMany({ where: { scopeId: translated }, orderBy: { id: 'asc' } });
      return { versions: packs.map(p => p.version), hash: sha(JSON.stringify(packs)) };
    };
    const baseline = await books();
    assert.deepEqual(baseline.versions, [1, 1]);
    const before = await db.externalPack.findUniqueOrThrow({ where: { id: fxPack } });
    assert.equal((await maker.request(fxScope + '/approve', {})).status, 400);
    assert.equal((await foreign.request(fxScope + '/approve', {})).status, 403);
    const ready = await peer.ok(fxScope);
    assert.deepEqual(ready.componentReadiness.value.map((r: { currencyCompatible: boolean }) => r.currencyCompatible), [true, true]);
    assert.equal(ready.canApproveScope, true, ready.scopeApprovalBlocker);
    await peer.ok(fxScope + '/approve', {});
    assert.equal((await maker.ok(fxScope)).runBlocker, null);
    const calculate = () => maker.ok(fxScope + '/run', {});
    const calculated = await calculate();
    assert.deepEqual(await calculate(), calculated);
    const runId = calculated.value;
    const fxRecord = await db.consolidationRun.findUniqueOrThrow({ where: { id: runId } });
    assert.equal(fxRecord.runHash, sha(fxRecord.inputManifest));
    for (const value of [receipt.digest, before.packDigest, historical.id, closing.id, observation.id, 'CTA_RESERVE'])
      assert.ok(fxRecord.inputManifest.includes(value));
    const substituted = JSON.parse(JSON.stringify(fxRecord.lines).replaceAll(historical.id, closing.id));
    const changedManifest = fxRecord.inputManifest.replaceAll(historical.id, closing.id);
    assert.notEqual(changedManifest, fxRecord.inputManifest);
    await assert.rejects(db.consolidationRun.create({ data: { ...fxRecord, id: randomUUID(), lines: substituted,
      inputManifest: changedManifest, runHash: sha(changedManifest) } }), /match the reviewed translation/);
    const reviewRun = '/runs/' + runId + '/approve';
    assert.deepEqual((await maker.ok(fxScope)).latestReport.value.lines, []);
    assert.equal((await maker.request(reviewRun, {})).status, 400);
    assert.equal((await foreign.request(reviewRun, {})).status, 403);
    await peer.ok(reviewRun, {});
    const report = (await maker.ok(fxScope)).latestReport.value;
    assert.equal(report.state, 'CURRENT_APPROVED');
    assert.equal(report.runHash, fxRecord.runHash);
    type Line = { component: string; taxonomyCode: string; consolidatedAmount: string; currency: string };
    assert.equal(report.lines.length, 6);
    const componentLabel = (id: string) => `${registeredName} [component ${id}]`;
    const reportLinesFor = (id: string) => report.lines.filter((line: Line) => line.component === componentLabel(id))
      .map((line: Line) => [line.taxonomyCode, line.consolidatedAmount, line.currency]);
    assert.deepEqual(reportLinesFor(component), [['CAP', '-1.500000', 'USD'], ['CASH', '2.747250', 'USD'],
      ['CTA_RESERVE', reserve, 'USD'], ['SALES', sales, 'USD']]);
    assert.deepEqual(reportLinesFor(parentPin), [['CAP', '-12.000000', 'USD'], ['CASH', '12.000000', 'USD']]);
    const build = { runId, expectedRunHash: report.runHash, expectedGroupRevision: 3, requestKey: randomUUID() };
    const artifact = (await maker.ok(fxScope + '/deliverables/build', build)).value;
    const payload = JSON.parse(artifact.deliverableJson);
    assert.deepEqual(payload.components.map((c: { currency: string }) => c.currency).sort(), ['QAR', 'USD']);
    assert.deepEqual(payload.components.map((c: { clientName: string }) => c.clientName), [registeredName, registeredName]);
    assert.equal(payload.reportingCurrency, 'USD');
    assert.equal(payload.inputManifest, fxRecord.inputManifest);
    assert.equal(sha(artifact.deliverableJson), artifact.deliverableSha256);
    assert.deepEqual(payload.lines.map((line: Line) => line.component), report.lines.map((line: Line) => line.component));
    const { verifyAndRestoreGroupDeliverable } = await import('@auditsphere/server');
    const restoreDir = mkdtempSync(join(tmpdir(), 'translated-group-'));
    try {
      const restored = verifyAndRestoreGroupDeliverable(Buffer.from(artifact.deliverableJson), {
        firmId, groupId, scopeVersionId: translated, expectedSha256: artifact.deliverableSha256,
      }, restoreDir);
      assert.equal(restored.lineCount, report.lines.length);
      assert.equal(restored.componentCount, 2);
      assert.equal(restored.runHash, report.runHash);
    } finally {
      rmSync(restoreDir, { recursive: true, force: true });
    }
    const journal = { journalNumber: 'FX-J1', journalType: 'INTERCOMPANY_ELIMINATION', currency: 'USD',
      evidenceReference: 'Reviewed group adjustment', lines: [
        { taxonomyCode: 'CASH', debit: '0.100000', credit: '0', description: 'Group cash' },
        { taxonomyCode: 'SALES', debit: '0', credit: '0.100000', description: 'Group sales' },
      ] };
    const journals = fxScope + '/journals';
    assert.equal((await maker.request(journals, { ...journal, lines: [{ ...journal.lines[0], taxonomyCode: 'cta_reserve' },
      journal.lines[1]] })).status, 400);
    const entry = (await maker.ok(journals, journal)).value;
    await peer.ok('/journals/' + entry + '/approve', {});
    assert.equal((await maker.ok(fxScope)).latestReport.value.state, 'STALE');
    const revised = (await calculate()).value;
    assert.notEqual(revised, runId);
    if (browser === 'peer') await runBrowser(revised);
    else await peer.ok('/runs/' + revised + '/approve', {});
    assert.equal((await db.runApproval.findUniqueOrThrow({ where: { runId: revised } })).actorId, peer.id);
    const updated = (await maker.ok(fxScope)).latestReport.value;
    assert.equal(updated.state, 'CURRENT_APPROVED');
    assert.notEqual(updated.runHash, report.runHash);
    // An idempotent rebuild returns the saved artifact bytes, not a report rebuilt from the newer run.
    assert.deepEqual((await maker.ok(fxScope + '/deliverables/build', build)).value, artifact);
    assert.deepEqual(updated.lines.filter((l: { component: string }) => l.component !== 'Group-only adjustment'), report.lines);
    assert.deepEqual(updated.lines.filter((l: { component: string }) => l.component === 'Group-only adjustment')
      .map((l: { eliminationAmount: string }) => l.eliminationAmount), ['0.100000', '-0.100000']);
    assert.deepEqual(await db.consolidationRun.findUniqueOrThrow({ where: { id: runId } }), fxRecord);
    assert.deepEqual(await db.externalPack.findUniqueOrThrow({ where: { id: fxPack } }), before);
    const after = await books();
    assert.deepEqual(after, baseline);
    console.info('AC-38 translated packs', JSON.stringify({ baseline, after }));
    // Both period journeys and the replacement now exceed one local request window.
    // Count the first period's work toward the wait and retain normal server limits.
    await delay(Math.max(0, nextWindow - performance.now()));
    const next = await db.clientReportingPeriod.create({ data: { firmId, clientId, periodCode: 'H2-PERIOD', basis: 'IFRS', currency: 'QAR',
      startDate: new Date('2026-07-01'), endDate: new Date('2026-12-31'), createdAt: new Date(), createdByUserId: maker.id } });
    const successor = { ...fx, exchangeRateSetVersionId: nextSet.id, openingBasis: 'APPROVED_PRIOR_SCOPE', periodId: next.id, translationRateDate: '2026-12-31',
      priorScopeVersionId: translated, expectedOpeningRunHash: updated.runHash };
    const refused = await maker.request('/scopes', successor);
    assert.equal(refused.status, 400);
    assert.match((await refused.json()).message, /zero closing reserve/);
    const options = '/groups/' + groupId + '/scope-options';
    assert.ok(!(await maker.ok(options)).approvedPriorScopes.some((x: { id: string }) => x.id === translated));
    const initialCorrection = (await maker.ok('/scopes', correction)).value;
    assert.equal((await maker.ok('/scopes/' + initialCorrection)).components.length, 0);
    const zeroId = (await maker.ok('/scopes', fx)).value;
    const complete = async (id: string, second: boolean, priorHash?: string, replacement = false) => {
      const base = '/scopes/' + id, packs = base + '/external-packs';
      const periodStart = second ? '2026-07-01' : '2026-01-01', periodEnd = second ? '2026-12-31' : '2026-06-30';
      let foreignPin: string | undefined;
      for (const parent of [true, false]) {
        const reportingCurrency = parent ? 'USD' : 'QAR';
        const entity = parent ? domestic.id : clientId;
        const source = await db.engagement.create({ data: { firmId, clientId: entity, serviceRoute: 'AUDIT',
          name: 'Translation ' + id, periodStart: new Date(periodStart), periodEnd: new Date(periodEnd) } });
        await assign(source);
        const amount = replacement ? '12.000000' : '10.000000';
        const rows = parent ? parentLines : [{ ...lines[0]!, amount },
          { ...lines[0]!, taxonomyCode: 'AP', amount: '-' + amount, sourceLineReference: 'ROW-2' }];
        const externalComponentPackId = (await maker.ok(packs, { ...pack, ...fxReview, clientId: entity,
          engagementId: source.id, periodStart, periodEnd, periodBasis: second ? 'H2' : 'H1', taxonomyVersion: taxonomy.id,
          reportingCurrency, lines: rows, declaredSignedTotal: '0.000000', rawSourceHash: sha(JSON.stringify(rows)),
          normalizedSourceDigest: sha(rows.map(l => [l.taxonomyCode, l.amount, l.currency, l.sourceLineReference].join('|')).join('\n')) })).value;
        const item = packs + '/' + externalComponentPackId;
        await peer.ok(item + '/reconcile', { ...fxReview, evidenceReference: 'Tie out' });
        await peer.ok(item + '/approve', fxReview);
        const pin = (await maker.ok(base + '/external-components', { ...fxReview, externalComponentPackId,
          ownershipPercent: '100', controlMethod: 'CONTROLLED' })).value;
        await peer.ok('/components/' + pin + '/approve', {});
        if (parent) continue;
        foreignPin = pin;
        const route = base + '/components/' + pin + '/translation';
        const body = { expectedGroupRevision: 3, expectedPackDigest: (await maker.ok(item)).pack.packDigest, selections: [] };
        const previewed = await maker.ok(route + '/preview', body);
        assert.equal(previewed.result.openingRunHash, priorHash);
        if (second) {
          assert.ok(predecessor);
          assert.deepEqual(previewed.result.openingSource, predecessor);
          assert.equal(previewed.result.openingReserve, predecessor.closingReserve);
          for (const openingSource of [undefined, { ...predecessor, componentId: pin },
            { ...predecessor, digest: receipt.digest }, { ...predecessor, closingReserve: '0.000001' }]) {
            const resultJson = JSON.stringify({ ...previewed.result, openingSource });
            await assert.rejects(db.componentTranslation.create({ data: { componentId: pin, createdByUserId: maker.id,
              resultJson, digest: sha(resultJson) } }), /Approved component opening source required/);
          }
        } else {
          assert.equal(previewed.result.openingSource, undefined);
          predecessor = { scopeId: id, componentId: pin, digest: previewed.digest, closingReserve: previewed.result.closingReserve };
          const resultJson = JSON.stringify({ ...previewed.result, openingSource: predecessor });
          await assert.rejects(db.componentTranslation.create({ data: { componentId: pin, createdByUserId: maker.id,
            resultJson, digest: sha(resultJson) } }), /Initial translations cannot carry/);
        }
        assert.equal(previewed.result.closingReserve, '0.000000');
        assert.equal(previewed.result.closingRate, second ? '0.275000' : '0.274725');
        const consent = { expectedDigest: previewed.digest, reviewed: true };
        await maker.ok(route, { ...body, ...consent });
        if (replacement) {
          assert.equal((await peer.request(base + '/approve', {})).status, 400, 'fresh translation review required');
          assert.equal((await maker.request(route + '/approve', consent)).status, 400, 'translator cannot self-approve');
        }
        await peer.ok(route + '/approve', consent);
      }
      await peer.ok(base + '/approve', {});
      const calculatedId = (await maker.ok(base + '/run', {})).value;
      await peer.ok('/runs/' + calculatedId + '/approve', {});
      const output = (await maker.ok(base)).latestReport.value;
      assert.equal(output.state, 'CURRENT_APPROVED');
      assert.equal(output.lines.length, 4);
      assert.ok(foreignPin);
      const cash = replacement ? '3.300000' : second ? '2.750000' : '2.747250';
      assert.deepEqual(output.lines.filter((line: Line) => line.component === componentLabel(foreignPin))
        .map((line: Line) => [line.taxonomyCode, line.consolidatedAmount, line.currency]),
        [['AP', '-' + cash, 'USD'], ['CASH', cash, 'USD']]);
      return db.consolidationRun.findUniqueOrThrow({ where: { id: calculatedId } });
    };
    const zeroRun = await complete(zeroId, false);
    const alternatePolicy = await db.currencyConfiguration.create({ data: { ...configuration, kind: 'POLICY', code: 'USD-ALTERNATE',
      functionalCurrency: 'QAR', presentationCurrency: 'USD' } });
    await db.currencyApproval.create({ data: { configurationId: alternatePolicy.id, approvedByUserId: peer.id, revision: 'c'.repeat(64) } });
    const available = await maker.ok(options);
    assert.ok(available.approvedTranslationPolicies.some((x: { id: string }) => x.id === alternatePolicy.id));
    const opening = available.approvedPriorScopes.find((x: { id: string; nextPeriodId: string }) =>
      x.id === zeroId && x.nextPeriodId === next.id);
    assert.equal(opening.approvedRun, zeroRun.runHash);
    assert.equal(opening.translationPolicyVersionId, policy.id);
    const roll = { ...successor, priorScopeVersionId: zeroId };
    assert.equal((await maker.request('/scopes', roll)).status, 409);
    const wrongPolicy = await maker.request('/scopes', { ...roll, expectedOpeningRunHash: zeroRun.runHash,
      translationPolicyVersionId: alternatePolicy.id });
    assert.equal(wrongPolicy.status, 400);
    assert.match((await wrongPolicy.json()).message, /same policy/);
    assert.equal(await db.consolidationScope.count({ where: { groupId, periodId: next.id } }), 0);
    const nextId = (await maker.ok('/scopes', { ...roll, expectedOpeningRunHash: zeroRun.runHash })).value;
    const pinned = await db.consolidationScope.findUniqueOrThrow({ where: { id: nextId } });
    await assert.rejects(db.consolidationScope.create({ data: { ...pinned, id: randomUUID(), version: pinned.version + 1,
      priorScopeVersionId: translated, openingRunHash: updated.runHash } }), /approved adjacent opening/);
    const nextRun = await complete(nextId, true, zeroRun.runHash);
    // Displace the approved inputs from both default lists without changing the reviewed scope.
    const extraSets = Array.from({ length: 200 }, (_, i) => ({ ...configuration, id: randomUUID(),
      kind: 'SET', code: 'A-SET-' + i, version: 1, source: 'Pagination fixture' }));
    const extraPolicies = Array.from({ length: 200 }, (_, i) => ({ ...configuration, id: randomUUID(),
      kind: 'POLICY', code: 'A-POLICY-' + i, functionalCurrency: 'QAR', presentationCurrency: 'EUR' }));
    await db.currencyConfiguration.createMany({ data: [...extraSets, ...extraPolicies] });
    await db.currencyObservation.createMany({ data: extraSets.map(c => ({ ...rateBasis, configurationId: c.id,
      rateType: 'CLOSING', rateDate: closing.rateDate, rate: '0.275000' })) });
    await db.currencyApproval.createMany({ data: [...extraSets, ...extraPolicies].map(c => ({
      configurationId: c.id, approvedByUserId: peer.id, revision: sha(c.id) })) });
    const ids = (rows: { id: string }[]) => rows.map(row => row.id);
    const first = await maker.ok(options);
    assert.ok(!ids(first.approvedRateSets).includes(nextSet.id));
    assert.ok(!ids(first.approvedTranslationPolicies).includes(policy.id));
    const correctionOptions = options + '?correctionScopeId=' + nextId;
    const original = await maker.ok(correctionOptions);
    assert.deepEqual(ids(original.approvedRateSets), [nextSet.id]);
    assert.deepEqual(ids(original.approvedTranslationPolicies), [policy.id]);
    assert.deepEqual([original.hasMoreRateSets, original.hasMorePolicies], [false, false]);
    assert.deepEqual([first.rateSetPage, first.policyPage, first.hasMoreRateSets, first.hasMorePolicies], [1, 1, true, true]);
    const policyPage = await maker.ok(options + '?policyPage=2');
    assert.deepEqual(ids(policyPage.approvedRateSets), ids(first.approvedRateSets));
    assert.deepEqual(ids(policyPage.approvedTranslationPolicies), [policy.id, alternatePolicy.id]);
    const both = await maker.ok(options + '?policyPage=2&rateSetPage=2');
    assert.deepEqual([both.rateSetPage, both.policyPage, both.hasMoreRateSets, both.hasMorePolicies], [2, 2, false, false]);
    assert.deepEqual(ids(both.approvedRateSets), [set.id, inverse.id, nextSet.id]);
    assert.equal(new Set(ids([...first.approvedRateSets, ...both.approvedRateSets])).size, 203);
    assert.equal(new Set(ids([...first.approvedTranslationPolicies, ...both.approvedTranslationPolicies])).size, 202);
    for (const invalid of ['policyPage=0', 'rateSetPage=1.5', 'rateSetPage=10737420', 'policyPage=1&policyPage=2'])
      assert.equal((await maker.request(options + '?' + invalid)).status, 400);
    assert.equal((await maker.request(correctionOptions + '&rateSetPage=2')).status, 400);
    if (browser) await runBrowser('', nextId, zeroRun.runHash);
    assert.equal(nextRun.engineVersion, 'auditsphere.consolidation-engine.fx.opening.v1');
    assert.equal(nextRun.inputManifest.split('\n')[5], 'PRIOR|' + zeroId + '|' + zeroRun.runHash);
    assert.deepEqual(await db.consolidationRun.findUniqueOrThrow({ where: { id: zeroRun.id } }), zeroRun);
    const priorPin = await db.componentPin.findFirstOrThrow({ where: { scopeId: nextId, clientId } });
    const amend = { ...roll, expectedOpeningRunHash: zeroRun.runHash, supersedesScopeVersionId: nextId,
      supersedesComponentId: priorPin.id };
    for (const patch of [{ translationPolicyVersionId: randomUUID() }, { exchangeRateSetVersionId: set.id },
      { translationRateDate: '2026-12-30' }, { translationRateType: 'AVERAGE' }, { supersedesComponentId: component },
      { openingBasis: 'INITIAL_CONSOLIDATION', priorScopeVersionId: null, expectedOpeningRunHash: null }])
      assert.equal((await maker.request('/scopes', { ...amend, ...patch })).status, 400);
    assert.equal((await foreign.request('/scopes', amend)).status, 403);
    await assert.rejects(db.consolidationScope.create({ data: { ...pinned, id: randomUUID(), version: pinned.version + 1,
      supersedesScopeVersionId: nextId, supersedesComponentId: priorPin.id, exchangeRateSetVersionId: set.id } }),
      /Invalid consolidation correction source/);
    if (browser !== 'maker') await maker.ok('/scopes', amend);
    const correctedScope = await db.consolidationScope.findFirstOrThrow({ where: { supersedesScopeVersionId: nextId },
      include: { componentPins: true, approval: true, journals: true } });
    assert.deepEqual([correctedScope.supersedesComponentId, correctedScope.translationPolicyVersionId, correctedScope.exchangeRateSetVersionId,
      correctedScope.openingRunHash, correctedScope.componentPins, correctedScope.approval, correctedScope.journals],
      [priorPin.id, policy.id, nextSet.id, zeroRun.runHash, [], null, []]);
    const revisedFx = await complete(correctedScope.id, true, zeroRun.runHash, true);
    assert.notEqual(revisedFx.runHash, nextRun.runHash);
    assert.equal(revisedFx.inputManifest.split('\n')[5], 'PRIOR|' + zeroId + '|' + zeroRun.runHash);
    assert.deepEqual(await db.consolidationRun.findUniqueOrThrow({ where: { id: nextRun.id } }), nextRun);
    const later = await db.client.create({ data: { firmId, name: 'Later member' } });
    await maker.ok('/groups/' + groupId + '/members', { ...memberInput, clientId: later.id, economicInterestPercent: '99.999999' });
    assert.equal((await maker.request(translation, submission)).status, 409);
    assert.deepEqual(await maker.ok(translation), reviewedTranslation);
    const staleWorkspace = await maker.ok(fxScope);
    assert.match(staleWorkspace.runBlocker, /perimeter changed/);
    assert.equal(staleWorkspace.latestReport.value.state, 'STALE');
    assert.deepEqual(staleWorkspace.latestReport.value.lines, []);
    assert.equal((await maker.request(fxScope + '/run', {})).status, 409);
    const partial = (await maker.ok('/scopes', { ...fx, expectedGroupRevision: 4 })).value;
    const partialReview = await peer.request('/scopes/' + partial + '/approve', {});
    assert.equal(partialReview.status, 400);
    assert.match((await partialReview.json()).message, /100% ownership and economic interest/);
  } finally {
    await close();
  }
}, 180_000);

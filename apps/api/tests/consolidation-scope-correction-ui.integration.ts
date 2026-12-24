import { spawn } from 'node:child_process';
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { consolidationFixture } from './consolidation-fixture.js';

test('a domestic component correction requires its own approval and both reviewed versions survive isolated restore', async () => {
  const browser = process.env.RUN_OPENING_CORRECTION_BROWSER === '1';
  const { db, firmId, clientId, maker, peer, foreign, assign, close, origin, readRestoredCorrection } = await consolidationFixture(browser ? 'maker' : undefined);
  try {
    const groupId = (await maker.ok('/groups', { code: 'CORRECTION', name: 'Synthetic correction group' })).value;
    const group = '/groups/' + groupId;
    await maker.ok(group + '/members', { clientId, effectiveFrom: '2026-01-01', controlMethod: 'CONTROLLED',
      ownershipPercent: '100', economicInterestPercent: '100', evidenceReference: 'Synthetic control agreement' });
    await db.consolidationGrant.create({ data: { firmId, groupId, userId: peer.id, role: 'MANAGE', grantedByUserId: maker.id } });
    const period = async (periodCode: string, start: string, end: string, id = randomUUID()) => db.clientReportingPeriod.create({
      data: { id, firmId, clientId, periodCode, basis: 'IFRS', currency: 'QAR', startDate: new Date(start), endDate: new Date(end),
        createdByUserId: maker.id, createdAt: new Date() },
    });
    const originalPeriod = await period('H1-CORRECTION', '2026-01-01', '2026-06-30');
    const otherPeriod = await period('H2-CORRECTION', '2026-07-01', '2026-12-31', 'ffffffff-ffff-4fff-8fff-ffffffffffff');
    const base = { groupId, periodId: originalPeriod.id, method: 'FULLY_OWNED_SAME_CURRENCY', reportingCurrency: 'QAR',
      openingBasis: 'INITIAL_CONSOLIDATION', expectedGroupRevision: 2 };
    const originalId = (await maker.ok('/scopes', base)).value;
    const requestKey = randomUUID();
    const otherId = (await maker.ok('/scopes', { ...base, requestKey })).value;
    const scopeUrl = group + '/scope-options';
    const keyed = await db.consolidationScope.findUniqueOrThrow({ where: { id: otherId } });
    await assert.rejects(db.consolidationScope.create({ data: { ...keyed, id: randomUUID(), version: 3 } }),
      { code: 'P2002' });
    const recovery = scopeUrl + '?requestKey=' + requestKey;
    const recovered = await maker.ok(recovery);
    assert.equal(recovered.recoveredScopeId, otherId);
    assert.deepEqual(recovered.existingScopes.map((row: { id: string }) => row.id), [otherId]);
    assert.equal((await peer.ok(recovery)).recoveredScopeId, null);
    assert.deepEqual((await maker.ok(scopeUrl + '?requestKey=' + randomUUID())).existingScopes, []);
    assert.equal((await maker.request(scopeUrl + '?requestKey=invalid')).status, 400);
    assert.equal((await maker.request('/scopes', { ...base, requestKey })).status, 409);
    assert.equal((await maker.request('/scopes', { ...base, requestKey: 'invalid' })).status, 400);
    const original = '/scopes/' + originalId;
    const engagement = await db.engagement.create({ data: { firmId, clientId, name: 'Synthetic source component',
      serviceRoute: 'AUDIT', periodStart: originalPeriod.startDate, periodEnd: originalPeriod.endDate } });
    await assign(engagement);
    const sha = (value: string) => createHash('sha256').update(value).digest('hex');
    const review = { reviewed: true, expectedGroupRevision: 2 };
    const submission = async (scope: string, amount: string, sourceReference: string, second?: typeof engagement): Promise<string> => {
      const lines = [
        { taxonomyCode: 'ASSETS', amount, currency: 'QAR', sourceLineReference: 'ROW-1' },
        { taxonomyCode: 'EQUITY', amount: '-' + amount, currency: 'QAR', sourceLineReference: 'ROW-2' },
      ];
      return (await maker.ok(scope + '/external-packs', { ...review, clientId, engagementId: (second ?? engagement).id, lines,
        periodStart: second ? '2026-07-01' : '2026-01-01', periodEnd: second ? '2026-12-31' : '2026-06-30', periodBasis: second ? 'H2' : 'H1', framework: 'IFRS', reportingCurrency: 'QAR',
        taxonomyVersion: 'T1', mappingVersion: 'M1', sourceReference, rawSourceHash: sha(JSON.stringify(lines)),
        declaredSignedTotal: '0.000000',
        normalizedSourceDigest: sha(lines.map(l => [l.taxonomyCode, l.amount, l.currency, l.sourceLineReference].join('|')).join('\n')) })).value;
    };
    const pinIntent = (packId: string) => ({ ...review, externalComponentPackId: packId,
      ownershipPercent: '100', controlMethod: 'CONTROLLED' });
    const reviewAndPin = async (scope: string, packId: string): Promise<string> => {
      const packPath = scope + '/external-packs/' + packId;
      await peer.ok(packPath + '/reconcile', { ...review, evidenceReference: 'Synthetic reconciliation of this package' });
      await peer.ok(packPath + '/approve', review);
      return (await maker.ok(scope + '/external-components', pinIntent(packId))).value;
    };
    const report = async (scope: string) => (await maker.ok(scope)).latestReport.value;
    const approveCalculation = async (scope: string) => {
      const runId: string = (await maker.ok(scope + '/run', {})).value;
      const pending = await report(scope);
      assert.deepEqual([pending.runId, pending.state, pending.lines], [runId, 'REVIEW_REQUIRED', []]);
      const approve = '/runs/' + runId + '/approve';
      assert.equal((await maker.request(approve, {})).status, 400);
      await peer.ok(approve, {});
      const approved = await report(scope);
      assert.deepEqual([approved.runId, approved.state], [runId, 'CURRENT_APPROVED']);
      return approved;
    };
    const amounts = (lines: { taxonomyCode: string; consolidatedAmount: string }[]) =>
      lines.map(l => [l.taxonomyCode, l.consolidatedAmount]).sort();

    const pack = await submission(original, '10.000000', 'Synthetic original package');
    const componentId = await reviewAndPin(original, pack);
    const correction = { ...base, supersedesScopeVersionId: originalId, supersedesComponentId: componentId };
    assert.equal((await maker.request('/scopes', correction)).status, 400, 'a draft component is not eligible in the bounded flow');
    await peer.ok('/components/' + componentId + '/approve', {});
    const { createGroupProfile, acceptGroupProfile } = await import('@auditsphere/server');
    const profileId = await createGroupProfile(maker.actor, { groupId, method: base.method,
      currency: 'QAR', framework: 'IFRS', edition: '2026', periodRule: 'HALF_YEAR', accountingMethod: 'STATUTORY',
      reviewHierarchy: 'PARTNER', templateFamily: 'GROUP' });
    await acceptGroupProfile(peer.actor, { profileId, stage: 'METHOD_OWNER_APPROVAL', evidence: 'Synthetic accepted domestic method' });
    await peer.ok(original + '/approve', {});
    const originalReport = await approveCalculation(original);
    assert.deepEqual(amounts(originalReport.lines), [['ASSETS', '10.000000'], ['EQUITY', '-10.000000']]);
    const originalRun = await db.consolidationRun.findUniqueOrThrow({ where: { id: originalReport.runId }, include: { approval: true } });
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
    assert.equal((await maker.request(path + '/external-components', pinIntent(pack))).status, 403,
      'the predecessor package is provenance, not a package in the new scope');
    const replacementPack = await submission(path, '12.123456', 'Synthetic separately corrected package');
    assert.notEqual(replacementPack, pack);
    assert.equal((await maker.request(path + '/external-components', pinIntent(replacementPack))).status, 400);
    const replacement = await reviewAndPin(path, replacementPack);
    assert.notEqual(replacement, componentId);
    assert.equal((await peer.request(path + '/approve', {})).status, 400, 'the replacement component is still unapproved');
    await peer.ok('/components/' + replacement + '/approve', {});
    assert.equal((await maker.request(path + '/approve', {})).status, 400);
    await peer.ok(path + '/approve', {});
    const correctedReport = await approveCalculation(path);
    assert.notEqual(correctedReport.runId, originalReport.runId);
    assert.notEqual(correctedReport.runHash, originalReport.runHash);
    assert.deepEqual(amounts(correctedReport.lines), [['ASSETS', '12.123456'], ['EQUITY', '-12.123456']]);
    assert.deepEqual(await report(original), originalReport);
    assert.deepEqual(await db.consolidationRun.findUniqueOrThrow({ where: { id: originalReport.runId }, include: { approval: true } }), originalRun);
    assert.deepEqual(await db.consolidationScope.findUniqueOrThrow({ where: { id: originalId },
      include: { componentPins: { include: { approval: true, pack: { include: { decisions: true } } } }, approval: true } }), before);
    // Two approved H1 runs are eligible for H2. A correction cannot exchange them.
    const second = await db.engagement.create({ data: { firmId, clientId, name: 'Synthetic second half',
      serviceRoute: 'AUDIT', periodStart: otherPeriod.startDate, periodEnd: otherPeriod.endDate } });
    await assign(second);
    const successor = { ...base, periodId: otherPeriod.id, openingBasis: 'APPROVED_PRIOR_SCOPE',
      priorScopeVersionId: createdId, expectedOpeningRunHash: correctedReport.runHash };
    const successorId = (await maker.ok('/scopes', successor)).value;
    const secondPath = '/scopes/' + successorId;
    const secondPin = await reviewAndPin(secondPath, await submission(secondPath, '15.000000', 'Second half pack', second));
    await peer.ok('/components/' + secondPin + '/approve', {});
    await peer.ok(secondPath + '/approve', {});
    const secondReport = await approveCalculation(secondPath);
    const amend = { ...successor, supersedesScopeVersionId: successorId, supersedesComponentId: secondPin };
    const alternate = { priorScopeVersionId: originalId, expectedOpeningRunHash: originalReport.runHash };
    for (const patch of [alternate, { expectedOpeningRunHash: originalReport.runHash },
      { openingBasis: 'INITIAL_CONSOLIDATION', priorScopeVersionId: null, expectedOpeningRunHash: null }])
      assert.equal((await maker.request('/scopes', { ...amend, ...patch })).status, 400);
    const saved = await db.consolidationScope.findUniqueOrThrow({ where: { id: successorId } });
    await assert.rejects(db.consolidationScope.create({ data: { ...saved, id: randomUUID(), version: 2,
      supersedesScopeVersionId: successorId, supersedesComponentId: secondPin,
      priorScopeVersionId: originalId, openingRunHash: originalReport.runHash } }), /Invalid consolidation correction source/);
    // Sort the actual successor behind a full page of other eligible periods.
    await db.clientReportingPeriod.createMany({ data: Array.from({ length: 100 }, (_, i) => ({
      id: '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'), firmId, clientId,
      periodCode: 'NEXT-' + i, basis: 'IFRS', currency: 'QAR', startDate: otherPeriod.startDate,
      endDate: otherPeriod.endDate, createdAt: new Date(), createdByUserId: maker.id,
    })) });
    await db.clientReportingPeriod.createMany({ data: Array.from({ length: 500 }, (_, i) => ({
      firmId, clientId, periodCode: 'LATER-' + i, basis: 'IFRS', currency: 'QAR',
      startDate: new Date('2027-01-01'), endDate: new Date('2027-12-31'), createdAt: new Date(), createdByUserId: maker.id,
    })) });
    const first = await maker.ok(scopeUrl);
    assert.equal(first.periods.length, 500);
    assert.ok(first.periods.every((p: { code: string }) => p.code.startsWith('LATER-')));
    const url = scopeUrl + '?periodPage=2';
    const pages = [await maker.ok(url), await maker.ok(url + '&priorPage=2'), await maker.ok(url + '&priorPage=3')];
    assert.deepEqual([first.periodPage, first.hasMorePeriods, pages[0].periodPage, pages[0].hasMorePeriods], [1, true, 2, false]);
    assert.equal(pages[0].periods.length, 102);
    assert.equal(new Set([...first.periods, ...pages[0].periods].map(p => p.id)).size, 602);
    const correctionUrl = scopeUrl + '?correctionScopeId=' + successorId;
    assert.equal((await foreign.request(correctionUrl)).status, 403);
    const otherGroupId = (await maker.ok('/groups', { code: 'SECOND', name: 'Separate group' })).value;
    assert.equal((await maker.request('/groups/' + otherGroupId + '/scope-options?correctionScopeId=' + successorId)).status, 404);
    const target = await maker.ok(correctionUrl);
    assert.deepEqual(target.periods.map((p: { id: string }) => p.id), [otherPeriod.id]);
    assert.deepEqual(target.existingScopes.map((s: { id: string }) => s.id), [successorId]);
    assert.deepEqual(target.approvedPriorScopes.map((s: { id: string }) => s.id), [createdId]);
    assert.equal((await maker.request(scopeUrl + '?correctionScopeId=' + randomUUID())).status, 404);
    for (const query of ['periodPage=0', 'periodPage=1.5', 'periodPage=4294969', 'periodPage=1&periodPage=2',
      'correctionScopeId=invalid', 'correctionScopeId=' + successorId + '&requestKey=' + requestKey])
      assert.equal((await maker.request(scopeUrl + '?' + query)).status, 400);
    assert.equal(pages[1].approvedPriorScopes[0].nextPeriodId, otherPeriod.id);
    assert.equal(pages[1].approvedPriorScopes[0].approvedRun, correctedReport.runHash);
    assert.deepEqual(pages.map(p => [p.priorPage, p.hasMorePriorScopes, p.approvedPriorScopes.length]),
      [[1, true, 100], [2, true, 100], [3, false, 2]]);
    const pairs = pages.flatMap(p => p.approvedPriorScopes.map((row: { id: string; nextPeriodId: string }) =>
      row.id + ':' + row.nextPeriodId));
    assert.equal(new Set(pairs).size, 202);
    for (const invalid of ['0', '-1', '1.5', '1&priorPage=2', '21474838'])
      assert.equal((await maker.request(url + '&priorPage=' + invalid)).status, 400);
    if (browser) {
      await new Promise<void>((done, reject) => {
        const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts',
          '--grep', 'Roll forward a reviewed group', '--output', 'dist/parity-opening-correction'], {
          env: { ...process.env, INTAKE_FIXTURE_ORIGIN: origin, INTAKE_FIXTURE_ID: groupId,
            NEXT_PERIOD_ID: otherPeriod.id, OPENING_HASH: correctedReport.runHash, PRIOR_SCOPE_ID: createdId,
            CORRECTION_SOURCE_ID: successorId, CORRECTION_PIN_ID: secondPin }, stdio: 'inherit', timeout: 60000 });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? done() : reject(new Error('Correction browser verification failed')));
      });
    } else await maker.ok('/scopes', amend);
    const amended = await db.consolidationScope.findFirstOrThrow({ where: { supersedesScopeVersionId: successorId },
      include: { componentPins: true, approval: true, journals: true } });
    assert.deepEqual([amended.supersedesComponentId, amended.priorScopeVersionId, amended.openingRunHash,
      amended.componentPins, amended.approval, amended.journals], [secondPin, createdId, correctedReport.runHash, [], null, []]);
    const revisedPath = '/scopes/' + amended.id;
    const revisedPin = await reviewAndPin(revisedPath, await submission(revisedPath, '14.999999', 'Second half correction', second));
    assert.equal((await peer.request(revisedPath + '/approve', {})).status, 400);
    await peer.ok('/components/' + revisedPin + '/approve', {});
    await peer.ok(revisedPath + '/approve', {});
    const revised = await approveCalculation(revisedPath);
    assert.deepEqual(amounts(revised.lines), [['ASSETS', '14.999999'], ['EQUITY', '-14.999999']]);
    const run = await db.consolidationRun.findUniqueOrThrow({ where: { id: revised.runId } });
    assert.equal(run.inputManifest.split('\n')[5], 'PRIOR|' + createdId + '|' + correctedReport.runHash);
    assert.deepEqual(await report(secondPath), secondReport);
    assert.deepEqual(await report(path), correctedReport);
    const corrected = await maker.ok(path);
    const scopedOptions = (await maker.ok(group + '/scope-options')).existingScopes;
    const afterRestore = await readRestoredCorrection(groupId, originalId, createdId);
    const opening = { firmId, groupId, periodId: otherPeriod.id, groupRevision: 2,
      priorScopeVersionId: createdId, openingRunHash: correctedReport.runHash };
    assert.deepEqual(afterRestore, { original: originalReport, correction: correctedReport,
      successors: [
        { report: revised, event: { actorId: maker.id, detail: { ...opening, scopeId: amended.id, version: 2,
          supersedesScopeVersionId: successorId, supersedesComponentId: secondPin } } },
        { report: secondReport, event: { actorId: maker.id, detail: { ...opening, scopeId: successorId, version: 1 } } },
      ],
      scope: corrected.scope, options: scopedOptions, receipt: { actorId: receipt.actorId,
        createdAt: receipt.createdAt.toISOString(), detail: receipt.detail } });
    assert.deepEqual(await report(original), originalReport, 'the source database remains readable and unchanged');
    // The authorized overview can include 1,000 scopes, but the default options list only holds 500.
    await db.consolidationScope.createMany({ data: Array.from({ length: 500 }, (_, i) => ({
      ...keyed, id: randomUUID(), requestKey: null, version: i + 4,
    })) });
    assert.ok(!(await maker.ok(scopeUrl)).existingScopes.some((s: { id: string }) => s.id === successorId));
    assert.equal((await maker.ok(correctionUrl)).existingScopes[0].id, successorId);
    assert.equal((await maker.ok(recovery)).recoveredScopeId, otherId);
  } finally { await close(); }
}, 180_000);

import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { consolidationFixture } from './consolidation-fixture.js';
import { photograph, uiBrowser } from './ui-browser.js';

type Row = [code: string, amount: string];
type Selection = { lineId: string; rateDate: string; evidence: string };
type Placement = { resultLineId?: string; ociLineId?: string; evidence: string };
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

test('[AC-38] a wholly owned foreign subsidiary keeps its translation reserve over three approved years', async () => {
  const { db, firmId, clientId, maker, peer, foreign, assign, continueOnNewListener, close } = await consolidationFixture();
  try {
    const { createGroupProfile, acceptGroupProfile, createStaffSession, staffXsrfToken } = await import('@auditsphere/server');
    const parent = await db.client.create({ data: { firmId, name: 'Parent in dollars' } });
    const groupId = (await maker.ok('/groups', { code: 'RESERVE', name: 'Reserve group' })).value;
    for (const id of [clientId, parent.id]) await maker.ok('/groups/' + groupId + '/members', { clientId: id, effectiveFrom: '2026-01-01',
      controlMethod: 'CONTROLLED', ownershipPercent: '100', economicInterestPercent: '100', evidenceReference: 'Share register' });
    await db.consolidationGrant.create({ data: { firmId, groupId, userId: peer.id, role: 'MANAGE', grantedByUserId: maker.id } });
    const taxonomy = await db.taxonomyVersion.create({ data: { firmId, name: 'Group', version: 1, createdBy: maker.id, lines: { create: [
      ['CASH', 'ASSETS'], ['CAP', 'EQUITY'], ['RE', 'EQUITY'], ['SALES', 'INCOME'],
    ].map(([code, statementSection], sortOrder) => ({ code: code!, label: code!, statementSection: statementSection!, sortOrder })) } } });
    await db.taxonomyVersion.update({ where: { id: taxonomy.id }, data: { status: 'APPROVED', approvedBy: peer.id, approvedAt: new Date() } });
    const configuration = { firmId, createdByUserId: maker.id };
    const policy = await db.currencyConfiguration.create({ data: { ...configuration, kind: 'POLICY', code: 'USD',
      functionalCurrency: 'QAR', presentationCurrency: 'USD' } });
    // One approved rate set for each year: closing, average, and the date of a movement in equity.
    const years = [
      { year: 2026, closing: '0.250000', average: '0.240000', dated: ['2026-01-01', '0.200000'] as const },
      { year: 2027, closing: '0.280000', average: '0.270000', dated: ['2027-05-01', '0.260000'] as const },
      { year: 2028, closing: '0.270000', average: '0.270000', dated: null },
    ];
    const setup: { year: number; set: { id: string }; period: { id: string } }[] = [];
    for (const { year, closing, average, dated } of years) {
      const startDate = new Date(`${year}-01-01`), endDate = new Date(`${year}-12-31`);
      const set = await db.currencyConfiguration.create({ data: { ...configuration, kind: 'SET', code: 'BANK-' + year, version: 1,
        effectiveFrom: startDate, effectiveTo: endDate, source: 'Central bank' } });
      const rates = [['CLOSING', endDate, closing], ['AVERAGE', endDate, average],
        ...(dated ? [['HISTORICAL', new Date(dated[0]), dated[1]]] : [])] as [string, Date, string][];
      for (const [rateType, rateDate, rate] of rates) await db.currencyObservation.create({ data: { configurationId: set.id,
        createdByUserId: maker.id, fromCurrency: 'QAR', toCurrency: 'USD', rateType, rateDate, rate } });
      const period = await db.clientReportingPeriod.create({ data: { firmId, clientId, periodCode: String(year), basis: 'IFRS', currency: 'QAR',
        startDate, endDate, createdAt: new Date(), createdByUserId: maker.id } });
      setup.push({ year, set, period });
    }
    await db.currencyApproval.createMany({ data: [policy, ...setup.map(s => s.set)].map(c => ({ configurationId: c.id,
      approvedByUserId: peer.id, revision: 'a'.repeat(64) })) });
    const method = 'CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1';
    const profileId = await createGroupProfile(maker.actor, { groupId, method, currency: 'USD', framework: 'IFRS', edition: '2026',
      periodRule: 'ANNUAL', accountingMethod: 'STATUTORY', reviewHierarchy: 'PARTNER', templateFamily: 'GROUP' });
    await acceptGroupProfile(peer.actor, { profileId, stage: 'METHOD_OWNER_APPROVAL', evidence: 'Worked example of three years' });
    const review = { reviewed: true, expectedGroupRevision: 3 };

    const scopeInput = (index: number, prior?: { scopeId: string; runHash: string }) => ({ groupId, periodId: setup[index]!.period.id,
      method, reportingCurrency: 'USD', expectedGroupRevision: 3, translationRateDate: `${setup[index]!.year}-12-31`,
      translationRateType: 'CLOSING', exchangeRateSetVersionId: setup[index]!.set.id, translationPolicyVersionId: policy.id,
      ...(prior ? { openingBasis: 'APPROVED_PRIOR_SCOPE', priorScopeVersionId: prior.scopeId, expectedOpeningRunHash: prior.runHash }
        : { openingBasis: 'INITIAL_CONSOLIDATION' }) });
    /** A scope with both approved packs, ready for the subsidiary's translation. */
    async function prepared(index: number, rows: Row[], prior?: { scopeId: string; runHash: string }) {
      const { year } = setup[index]!;
      const scopeId = (await maker.ok('/scopes', scopeInput(index, prior))).value as string;
      const base = '/scopes/' + scopeId;
      let pin = '', packId = '';
      for (const [entity, reportingCurrency, values] of [[parent.id, 'USD', [['CASH', '12.000000'], ['CAP', '-12.000000']]],
        [clientId, 'QAR', rows]] as [string, string, Row[]][]) {
        const engagement = await db.engagement.create({ data: { firmId, clientId: entity, name: entity + year, serviceRoute: 'AUDIT',
          periodStart: new Date(`${year}-01-01`), periodEnd: new Date(`${year}-12-31`) } });
        await assign(engagement);
        const lines = values.map(([taxonomyCode, amount], i) => ({ taxonomyCode, amount, currency: reportingCurrency, sourceLineReference: 'ROW-' + (i + 1) }));
        packId = (await maker.ok(base + '/external-packs', { ...review, clientId: entity, engagementId: engagement.id, lines, reportingCurrency,
          periodStart: `${year}-01-01`, periodEnd: `${year}-12-31`, periodBasis: 'FY', framework: 'IFRS', taxonomyVersion: taxonomy.id,
          mappingVersion: 'M1', sourceReference: 'Signed pack', declaredSignedTotal: '0.000000', rawSourceHash: sha(JSON.stringify(lines)),
          normalizedSourceDigest: sha(lines.map(l => [l.taxonomyCode, l.amount, l.currency, l.sourceLineReference].join('|')).join('\n')) })).value;
        await peer.ok(`${base}/external-packs/${packId}/reconcile`, { ...review, evidenceReference: 'Tie out' });
        await peer.ok(`${base}/external-packs/${packId}/approve`, review);
        pin = (await maker.ok(base + '/external-components', { ...review, externalComponentPackId: packId,
          ownershipPercent: '100', controlMethod: 'CONTROLLED' })).value;
        await peer.ok('/components/' + pin + '/approve', {});
      }
      const translation = `${base}/components/${pin}/translation`;
      const workspace = await maker.ok(translation + '/workspace');
      const line = (code: string) => workspace.lines.find((l: { taxonomyCode: string }) => l.taxonomyCode === code).id as string;
      const input = (selections: Selection[], opening?: Placement) => ({ expectedGroupRevision: 3, expectedPackDigest: workspace.packDigest,
        selections, ...(opening && { opening }) });
      return { scopeId, base, pin, translation, workspace, line, input };
    }
    type Prepared = Awaited<ReturnType<typeof prepared>>;
    async function finish(scope: Prepared) {
      const saved = await peer.ok(scope.translation);
      assert.equal(saved.canApprove, true);
      await peer.ok(scope.translation + '/approve', { expectedDigest: saved.digest, reviewed: true });
      await peer.ok(scope.base + '/approve', {});
      const runId = (await maker.ok(scope.base + '/run', {})).value;
      await peer.ok('/runs/' + runId + '/approve', {});
      const report = (await maker.ok(scope.base)).latestReport.value;
      assert.equal(report.state, 'CURRENT_APPROVED');
      const run = await db.consolidationRun.findUniqueOrThrow({ where: { id: runId } });
      const amounts = Object.fromEntries((run.lines as { componentId?: string; taxonomyCode: string; amount: string }[])
        .filter(l => l.componentId === scope.pin).map(l => [l.taxonomyCode, l.amount]));
      return { scopeId: scope.scopeId, runHash: run.runHash, digest: saved.digest as string, result: saved.result, amounts, run };
    }
    const submit = async (scope: Prepared, input: object) => {
      const preview = await maker.ok(scope.translation + '/preview', input);
      await maker.ok(scope.translation, { ...input, expectedDigest: preview.digest, reviewed: true });
      return preview;
    };

    // 2026: capital 1,000 issued at 0.20, profit 250 at 0.24, closing at 0.25.
    const first = await prepared(0, [['CASH', '1250.000000'], ['CAP', '-1000.000000'], ['SALES', '-250.000000']]);
    assert.equal(first.workspace.opening, null);
    const firstInput = first.input([{ lineId: first.line('CAP'), rateDate: '2026-01-01', evidence: 'Share issue' },
      { lineId: first.line('SALES'), rateDate: '2026-12-31', evidence: 'Even sales' }]);
    const early = await maker.request(first.translation + '/preview', { ...firstInput, opening: { evidence: 'None' } });
    assert.equal(early.status, 400);
    assert.match((await early.json()).message, /Only a component with a translation reserve/);
    await submit(first, firstInput);
    const year1 = await finish(first);
    assert.deepEqual(year1.amounts, { CASH: '312.500000', CAP: '-200.000000', SALES: '-60.000000', CTA_RESERVE: '-52.500000' });

    // 2027: the profit moved to retained earnings, a dividend of 50 was paid at 0.26, profit 300 at 0.27, closing at 0.28.
    const options = await maker.ok('/groups/' + groupId + '/scope-options');
    assert.ok(options.approvedPriorScopes.some((x: { id: string; approvedRun: string }) => x.id === year1.scopeId && x.approvedRun === year1.runHash),
      'a prior year with a reserve can be continued');
    await continueOnNewListener();
    const second = await prepared(1, [['CASH', '1500.000000'], ['CAP', '-1000.000000'], ['RE', '-200.000000'], ['SALES', '-300.000000']], year1);
    assert.deepEqual(second.workspace.opening, { reserve: '-52.500000', closingDate: '2026-12-31', closingRate: '0.250000',
      result: { functional: '-250.000000', translated: '-60.000000' },
      equity: [{ taxonomyCode: 'CAP', section: 'EQUITY', functional: '-1000.000000', translated: '-200.000000' }] });
    const dividend = { lineId: second.line('RE'), rateDate: '2027-05-01', evidence: 'Dividend of 50 in May' };
    const profit = { lineId: second.line('SALES'), rateDate: '2027-12-31', evidence: 'Even sales' };
    const placement = { resultLineId: second.line('RE'), evidence: 'Closing entry of 2026' };
    for (const [input, message] of [
      [second.input([dividend, profit]), /where the prior period result now sits/],
      [second.input([dividend, profit], { evidence: 'Not chosen' }), /received the prior period result/],
      [second.input([dividend, profit], { ...placement, resultLineId: second.line('SALES') }), /received the prior period result/],
      [second.input([profit], placement), /RE \(ROW-3\) changed by 50\.000000/],
      [second.input([dividend, profit, { ...dividend, lineId: second.line('CAP') }], placement), /did not change/],
      [second.input([{ ...dividend, rateDate: '2026-01-01' }, profit], placement), /HISTORICAL date/],
    ] as const) {
      const refused = await maker.request(second.translation + '/preview', input);
      assert.equal(refused.status, 400);
      assert.match((await refused.json()).message, message);
    }
    const input = second.input([dividend, profit], placement);
    assert.equal((await foreign.request(second.translation + '/preview', input)).status, 403);
    const preview = await maker.ok(second.translation + '/preview', input);
    assert.equal(preview.result.version, 'CARRIED_OPENING_TRANSLATION_V1');
    assert.equal(preview.result.openingSource.digest, year1.digest);
    // Reserve: -52.50, opening net assets 1,250 x 0.03, dividend 50 x 0.02, profit 300 x 0.01.
    assert.deepEqual(['openingReserve', 'openingDifference', 'equityDifference', 'profitDifference', 'closingReserve'].map(k => preview.result[k]),
      ['-52.500000', '-37.500000', '1.000000', '-3.000000', '-92.000000']);

    // The database refuses a reserve that is not the approved one, whatever the server sends.
    for (const patch of [{ openingReserve: '-50.000000' }, { openingReserve: '0.000000' }, { version: 'ZERO_OPENING_TRANSLATION_V1' },
      { version: 'INITIAL_EXTERNAL_TRANSLATION_V1' }, { openingSource: undefined },
      { openingReserve: '-50.000000', openingSource: { ...preview.result.openingSource, closingReserve: '-50.000000' } }]) {
      const resultJson = JSON.stringify({ ...preview.result, ...patch });
      await assert.rejects(db.componentTranslation.create({ data: { componentId: second.pin, createdByUserId: maker.id,
        resultJson, digest: sha(resultJson) } }), /opening source required|authorized component translation required/);
    }

    // The same work on the screen: rates only where equity changed, then the preview and the submission.
    const origin = await continueOnNewListener();
    const browser = await uiBrowser(origin);
    if (browser) {
      try {
        const { sessionToken } = await createStaffSession(maker.id);
        const { page, problems } = await browser.open([
          { name: 'auditsphere_session', value: sessionToken, url: origin, httpOnly: true, sameSite: 'Lax' },
          { name: 'XSRF-TOKEN', value: staffXsrfToken(sessionToken), url: origin, sameSite: 'Lax' }]);
        await page.goto(`${origin}/ui/app/consolidation/scopes/${second.scopeId}`);
        await page.getByRole('button', { name: /translation/i }).first().click();
        const panel = page.getByRole('region', { name: 'Component translation' });
        await panel.getByText('Balances from the prior period').waitFor();
        await panel.getByLabel('Equity line that received the prior result').selectOption({ label: 'RE · ROW-3' });
        await panel.getByLabel('Evidence for the carried balances').fill(placement.evidence);
        await panel.getByLabel('Historical rate for RE').selectOption({ label: 'HISTORICAL 2027-05-01 · 0.260000' });
        await panel.getByLabel('Evidence for RE').fill(dividend.evidence);
        await panel.getByLabel('Transaction or average rate for SALES').selectOption({ label: 'AVERAGE 2027-12-31 · 0.270000' });
        await panel.getByLabel('Evidence for SALES').fill(profit.evidence);
        await panel.getByRole('button', { name: 'Preview translation' }).click();
        await panel.getByText('Closing reserve -92.000000 USD', { exact: false }).last().waitFor();
        await panel.getByText('Carried from the prior period').first().waitFor();
        await photograph(page, 'consolidation-carried-reserve', problems);
        await page.setViewportSize({ width: 1440, height: 900 });
        await panel.getByLabel('I reviewed the rates, evidence and reserve').check();
        await panel.getByRole('button', { name: 'Submit translation' }).click();
        await panel.getByText('Translation submitted').waitFor();
        assert.deepEqual(problems, []);
      } finally { await browser.close(); }
      assert.equal((await maker.ok(second.translation)).digest, preview.digest, 'the screen sent the same translation');
    } else await submit(second, input);
    const year2 = await finish(second);
    assert.deepEqual(year2.amounts, { CASH: '420.000000', CAP: '-200.000000', RE: '-47.000000', SALES: '-81.000000', CTA_RESERVE: '-92.000000' });
    const evidence = (year2.run.lines as { componentId?: string; taxonomyCode: string; translation?: { purpose: string; rate: string } }[])
      .find(l => l.componentId === second.pin && l.taxonomyCode === 'CAP')?.translation;
    assert.deepEqual([evidence?.purpose, evidence?.rate], ['OPENING', '0.250000']);

    // 2028: only last year's profit moved within equity, so no equity line needs a rate. The reserve can fall.
    const third = await prepared(2, [['CASH', '1600.000000'], ['CAP', '-1000.000000'], ['RE', '-500.000000'], ['SALES', '-100.000000']], year2);
    const thirdPreview = await submit(third, third.input([{ lineId: third.line('SALES'), rateDate: '2028-12-31', evidence: 'Even sales' }],
      { resultLineId: third.line('RE'), evidence: 'Closing entry of 2027' }));
    assert.deepEqual(['openingReserve', 'openingDifference', 'equityDifference', 'profitDifference', 'closingReserve'].map(k => thirdPreview.result[k]),
      ['-92.000000', '15.000000', '0.000000', '0.000000', '-77.000000']);
    const year3 = await finish(third);
    assert.deepEqual(year3.amounts, { CASH: '432.000000', CAP: '-200.000000', RE: '-128.000000', SALES: '-27.000000', CTA_RESERVE: '-77.000000' });
    // Earlier years stay exactly as approved.
    for (const year of [year1, year2]) assert.deepEqual(await db.consolidationRun.findUniqueOrThrow({ where: { id: year.run.id } }), year.run);
  } finally {
    await close();
  }
}, 300_000);

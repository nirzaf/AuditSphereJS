import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { exerciseSyntheticRecovery } from './synthetic-statement-recovery.js';
import { finishPortalSignIn } from './portal-sign-in.js';
import { createHash, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

import type { db as database } from '@auditsphere/server';

type Headers = { cookie: string; 'x-xsrf-token': string };
type Fixture = {
  db: typeof database; firmId: string; clientId: string; engagementId: string; fixtureUser: string; reviewerId: string; secondReviewer: string; partnerId: string;
  preparationOrigin: string; base: string; maintenanceBase: string; exportBase: string; comparisonBase: string; siblingBase: string; groupReviewBase: string; mixedBase: string; xsrf: Headers; reviewer: Headers; partner: Headers; validatePendingPeriods: () => Promise<number>;
  processPackages: (count: number) => Promise<void>; render: () => Promise<void>;
};

// A separate reporting period supplies all three cash sections and explicit profit and OCI balances.
export async function exerciseStatementCandidate(f: Fixture) {
  const { db, base, engagementId, clientId, firmId, fixtureUser, reviewerId, xsrf, reviewer } = f;
  const client = base + '/accounting/clients/' + clientId;
  const engagement = base + '/engagements/' + engagementId;
  const ok = async (response: Response) => {
    assert.equal(response.status, 200, response.url + ' ' + await response.clone().text());
    return response.json();
  };
  const get = (url: string, headers = xsrf) => fetch(url, { headers }).then(ok);
  const post = (url: string, data: object, headers = xsrf) => fetch(url, { method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(data) });
  const write = (url: string, data: object, headers = xsrf) => post(url, { reviewed: true, ...data }, headers).then(ok);
  // Balanced non-cash triples exercise a large layout without changing statement totals.
  const scale = process.env['RUN_LARGE_STATEMENT'];
  const positions = Array.from({ length: scale === '500' ? 495 : scale === '1' ? 300 : 0 }, (_, i) => {
    const code = String(100 + i);
    return [code, 'POSITION' + code, 'ASSETS', i % 3 === 2 ? '-3' : i % 3 === 1 ? '2' : '1'] as const;
  });
  const intakeStarted = performance.now();
  const accounts = [
    ['001', 'CASH', 'ASSETS', '140'], ['002', 'CAP', 'EQUITY', '-100'],
    ['003', 'SALES', 'INCOME', '-40'], ['004', 'RESERVE', 'OCI', '-10'], ['005', 'INVESTMENT', 'ASSETS', '10'],
    ...positions,
  ] as const;
  const charts = client + '/charts';
  const chart = await write(charts, { latestVersion: '1', sourceScope: 'ERP', effectiveFrom: '2029-01-01' });
  const chartUrl = charts + '/' + chart.id;
  for (let offset = 0; offset < accounts.length; offset += 100) {
    const added = await post(chartUrl + '/accounts', { reviewed: true, version: '2',
      accounts: accounts.slice(offset, offset + 100).map(([accountCode, accountName, section]) => ({ stableIdentity: accountName, accountCode,
        accountName, accountType: section, normalBalance: section === 'ASSETS' ? 'DEBIT' : 'CREDIT', isPosting: true })) });
    assert.equal(added.status, 204, await added.text());
  }
  const publication = await get(chartUrl + '/publication', reviewer);
  assert.equal((await post(chartUrl + '/publish', { reviewed: true, version: '2', digest: publication.digest }, reviewer)).status, 204);
  const { createTaxonomyVersion, approveTaxonomyVersion } = await import('@auditsphere/server');
  const grants = await Promise.all([reviewerId, f.secondReviewer].map(userId => db.roleGrant.create({ data: {
    userId, firmId, clientId, engagementId, grantedBy: fixtureUser, capability: 'TAXONOMY_MANAGE', reason: 'Candidate fixture',
  } })));
  const taxonomyVersion = 'candidate-tax';
  try {
    const taxonomy = await createTaxonomyVersion(f.secondReviewer, engagementId, { name: taxonomyVersion,
      lines: accounts.map(([, code, statementSection], i) => ({ code, label: code, statementSection, sortOrder: i + 1 })) });
    await approveTaxonomyVersion(reviewerId, engagementId, taxonomy.id, { expectedVersion: taxonomy.version });
  } finally {
    await db.roleGrant.updateMany({ where: { id: { in: grants.map(g => g.id) } }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
  }
  const layouts = client + '/statement-layouts';
  const framework = 'IFRS-2029';
  // External packs use the group period's basis as their framework. Keep both sources aligned.
  const periodBasis = framework;
  const publishLayout = async (frameworkPolicy: string) => {
    const layout = (await write(layouts + '/drafts', { requestId: randomUUID(), layoutVersionId: null, expectedLayoutHash: null,
      draft: { clientId, frameworkPolicy, name: 'Complete statements', supersedesLayoutId: null,
        lines: accounts.map(([, code, section], i) => ({ lineCode: code, label: code, taxonomyNodeCode: code,
          section: section === 'INCOME' ? 'PROFIT_OR_LOSS' : section === 'OCI' ? 'OCI' : 'FINANCIAL_POSITION',
          kind: 'MAPPED_TAXONOMY_BALANCE', order: i + 1, displaySign: section === 'ASSETS' ? 'SIGNED' : 'INVERTED' })) } })).value;
    await write(layouts + '/' + layout.layoutVersionId + '/publish', { requestId: randomUUID(),
      expectedLayoutHash: layout.resultLayoutHash, reason: 'Independent review' }, reviewer);
    return layout;
  };
  const layout = await publishLayout(framework);
  const packages = base + '/accounting/packages';
  const prepareYear = async (api: string, year: '2029' | '2030' | '2031', priorPeriodId?: string, fileId = engagementId) => {
    const periodClient = api + '/accounting/clients/' + clientId;
    const periodEngagement = api + '/engagements/' + fileId;
    const start = year + '-01-01', end = year + '-12-31';
    // Carry the previous cash, investment and retained equity into the second trial balance.
    const [cashBeginning, cashEnding, openingAmount, closingAmount, capital, investment] = ({
      '2029': ['0', '140', '0', '150', '-100', '10'],
      '2030': ['140', '280', '150', '300', '-250', '20'],
      '2031': ['280', '420', '300', '450', '-400', '30'],
    } as const)[year];
    const closing = new Map([['001', cashEnding], ['002', capital], ['005', investment]]);
    const period = await write(periodClient + '/periods', { code: year, start, end, priorPeriodId, basis: periodBasis, currency: 'QAR' });
    const bookCode = year === '2031' ? 'STATUTORY' : 'Statutory';
    const book = priorPeriodId ? await write(periodClient + '/books', { periodId: period.id, code: bookCode,
      basis: periodBasis, inclusionRule: 'Statutory', currency: 'QAR' }) : null;
    const ingest = async (path: string, lines: string[]) => {
      const form = new FormData();
      if (book && path === 'tb-intake') form.set('bookId', book.id);
      if (book && path === 'general-ledger') lines = lines.map((line, i) => line + ',' + (i ? bookCode : 'BookCode'));
      form.set('file', new Blob([lines.join('\n')], { type: 'text/csv' }), 'Candidate.csv');
      const send = (action: string) => fetch(periodEngagement + '/' + path + '/' + action, { method: 'POST', headers: xsrf, body: form }).then(ok);
      const preview = (await send('preview')).value;
      assert.equal(preview.canImport, true, preview.blocker);
      form.set('revision', preview.revision);
      form.set('fileSha256', preview.fileSha256);
      form.set('reviewed', 'true');
      return (await send('import')).value;
    };
    const tb = await ingest('tb-intake', ['PeriodCode,Entity,AccountCode,AccountName,NetClosingBalance,Currency,MappingCode',
      ...accounts.map(([code, label, , amount]) => [year, 'HQ', code, label, closing.get(code) ?? amount, 'QAR', ''].join(','))]);
    assert.equal(await f.validatePendingPeriods(), 1);
    const dataset = api + '/datasets/' + tb.periods[0].datasetId;
    const accept = async (url: string) => write(url, { revision: (await get(url, reviewer)).revision,
      evidenceReference: 'Independent source review ' + year }, reviewer);
    await accept(dataset + '/source/acceptance');
    const cash = [['OPERATING', '30', '003'], ['INVESTING', '10', '003'], ['FINANCING', '100', '002']] as const;
    const ledger = await ingest('general-ledger', [
      'PeriodCode,Entity,Currency,JournalId,LineId,DocumentNumber,PostingDate,SourceSystem,SourceUser,AccountCode,Debit,Credit,OriginalCurrency,OriginalAmount,FunctionalAmount',
      ...cash.flatMap(([section, amount, offset]) => [
        year + ',HQ,QAR,' + section + ',' + section + '-A,Doc,' + start + ',ERP,Staff,001,' + amount + ',0,QAR,' + amount + ',' + amount,
        year + ',HQ,QAR,' + section + ',' + section + '-B,Doc,' + start + ',ERP,Staff,' + offset + ',0,' + amount + ',QAR,-' + amount + ',-' + amount,
      ]),
      year + ',HQ,QAR,REVALUE,FV-A,Doc,' + start + ',ERP,Staff,005,10,0,QAR,10,10',
      year + ',HQ,QAR,REVALUE,FV-B,Doc,' + start + ',ERP,Staff,004,0,10,QAR,-10,-10',
      ...(year === '2029' ? positions : []).map(([code, label, , amount], i) =>
        [year, 'HQ', 'QAR', 'POSITION' + Math.floor(i / 3), label, 'Doc', start, 'ERP', 'Staff', code,
          amount.startsWith('-') ? '0' : amount, amount.startsWith('-') ? amount.slice(1) : '0', 'QAR', amount, amount].join(',')),
    ]);
    await accept(api + '/gl-sources/' + ledger.importBatchId + '/acceptance');
    const mappingVersionId = (await write(dataset + '/draft-mapping', { taxonomyVersion, chartId: chart.id,
      allocations: accounts.map(([accountCode, destination, section]) => ({ accountCode, destination, section })) })).value;
    const approval = api + '/accounting/mappings/' + mappingVersionId + '/approval';
    await write(approval, { revision: (await get(approval, reviewer)).revision }, reviewer);
    const plans = dataset + '/adjustment-plans';
    const plan = { reason: 'No adjustments required', evidenceReference: 'Plan ' + year, journals: [] };
    const adjustmentPlanId = (await write(plans, { ...plan, requestId: randomUUID(), action: 'CREATE',
      reviewBasis: (await get(plans)).reviewBasis })).value.planId;
    const selected = api + '/accounting/adjustment-plans/' + adjustmentPlanId;
    await write(selected + '/finalization', { ...plan, requestId: randomUUID(), action: 'FINALIZE', reviewBasis: (await get(selected)).reviewBasis });
    const sourceUrl = periodEngagement + '/specialist-preparation/source-lines?periodId=' + period.id + '&mappingVersionId=' + mappingVersionId;
    const lines: { accountCode: string; journal: string; lineId: string }[] = [];
    for (let page = 1; ; page++) {
      const sources = await get(sourceUrl + '&page=' + page);
      assert.equal(sources.batchId, ledger.importBatchId);
      assert.equal(sources.page, page);
      lines.push(...sources.lines);
      if (!sources.hasMore) break;
    }
    assert.equal(lines.length, 8 + (year === '2029' ? positions.length : 0));
    const buildRequest = { mappingVersionId, adjustmentPlanId, framework,
      periodStart: start, periodEnd: end, templateVersion: 'candidate-v1',
      supplementaryInformation: { cashBeginning, cashEnding, cashAccountCodes: ['001'],
        openingCashEvidenceReferences: ['opening'], closingCashEvidenceReferences: ['closing'],
        cashFlowLines: cash.map(([section, amount, offset]) => {
          const counterpart = lines.find(line =>
            line.accountCode === offset && line.journal === section);
          assert.ok(counterpart, 'Missing cash counterpart for ' + section);
          return { section, description: section, amount, movementDate: start, activityCode: section,
            sourceReferences: [section], classificationRationale: 'Reviewed ' + section,
            sourceAllocations: [{ generalLedgerLineId: counterpart.lineId, signedAmount: '-' + amount }] };
        }), fxCashAssessment: { state: 'ASSESSED_ZERO', evidenceReference: 'FX report', rationale: 'No foreign currency' },
        disclosures: [{ code: 'N1', response: 'Contributions', notApplicable: false }],
        equityLines: [{ lineCode: 'CAP', description: 'Equity', openingAmount, profitOrLossAmount: '40',
          ociAmount: '10', capitalMovementAmount: '100', dividendsAmount: '0', closingAmount, evidenceReference: 'Capital schedule' }] },
    };
    return { buildRequest, periodId: period.id };
  };
  const { buildRequest, periodId } = await prepareYear(base, '2029');
  const operation = await post(packages + '/builds', buildRequest).then(ok);
  await f.processPackages(1);
  const result = await get(engagement + '/financial-package-builds/' + operation.value);
  assert.equal(result.status, 'COMPLETED');
  const root = packages + '/' + result.packageId;
  const detail = await get(root);
  assert.equal(detail.status, 'VALIDATED');
  assert.deepEqual(detail.statementTotals, [{ section: 'ASSETS', amount: '150.000000' }, { section: 'EQUITY', amount: '-100.000000' },
    { section: 'INCOME', amount: '-40.000000' }, { section: 'OCI', amount: '-10.000000' }]);
  const queue = base + '/accounting/reviews';
  const page = queue + '/page';
  let windowUrl = page;
  const item = async (headers = reviewer, url = windowUrl) => (await get(url, headers)).items.find(
    (row: { packageId: string }) => row.packageId === result.packageId);
  assert.equal((await fetch(page, { headers: xsrf })).status, 403);
  for (const suffix of ['?afterId=' + result.packageId, '?afterCreatedAt=2029-01-01T00:00:00Z',
    '?afterCreatedAt=invalid&afterId=' + result.packageId, '?afterCreatedAt=2029-01-01T00:00:00Z&afterId=00000000-0000-0000-0000-000000000000'])
    assert.equal((await fetch(page + suffix, { headers: reviewer })).status, 400);
  assert.equal(await item(), undefined);
  const review = root + '/cash-flow-source-review';
  await post(review, { requestId: randomUUID(), decision: 'APPROVED', reason: 'Verified movements',
    expectedPreviousReviewId: null, expectedLinkDigest: (await get(review, reviewer)).linkDigest }, reviewer).then(ok);
  const initial = await item();
  assert.deepEqual(initial, { packageId: result.packageId, clientId, engagementId, clientName: 'Export fixture',
    engagementService: 'Service unavailable', framework, periodStart: '2029-01-01', periodEnd: '2029-12-31',
    currency: 'QAR', packageHash: detail.calculationHash, managementDecision: 'PENDING', accountingDecision: 'PENDING',
    partnerDecision: 'PENDING', nextAction: 'MANAGEMENT_APPROVAL' });
  const legacy = (await get(queue, reviewer)).find((row: { packageId: string }) => row.packageId === result.packageId);
  assert.equal(legacy.nextAction, initial.nextAction);
  assert.equal('clientId' in legacy || 'engagementId' in legacy || 'clientName' in legacy || 'engagementService' in legacy, false);
  const createdAt = (await db.financialPackage.findUniqueOrThrow({ where: { id: result.packageId } })).createdAt.toISOString();
  const afterTime = (time: string) => page + '?' + new URLSearchParams({ afterCreatedAt: time, afterId: result.packageId });
  assert.equal(await item(reviewer, afterTime(createdAt)), undefined);
  assert.deepEqual(await item(reviewer, afterTime(createdAt.replace('Z', '001Z'))), initial);
  if (process.env['RUN_QUEUE_WINDOW'] === '1') {
    const started = Date.now();
    for (let i = 0; i < 100; i += 5) {
      for (let j = 0; j < 5; j++) await post(packages + '/builds', { ...buildRequest, templateVersion: 'window-' + (i + j) }).then(ok);
      await f.processPackages(5);
    }
    const empty = await get(page, reviewer);
    assert.deepEqual(empty.items, []);
    assert.ok(empty.nextCursor);
    const older = page + '?' + new URLSearchParams({ afterCreatedAt: empty.nextCursor.createdAt, afterId: empty.nextCursor.id });
    assert.deepEqual(await item(reviewer, older), initial);
    assert.equal((await fetch(older, { headers: xsrf })).status, 403);
    windowUrl = older;
    // The 100 build commands share the normal API mutation quota with the remaining decision journey.
    await new Promise(resolve => setTimeout(resolve, Math.max(0, 60_100 - (Date.now() - started))));
  }
  const origin = new URL(base).origin;
  const server = await import('@auditsphere/server');
  const participant = async (email: string) => {
    const user = await db.portalUser.create({ data: { email } });
    const access = await db.portalMembership.create({ data: { portalUserId: user.id, firmId, clientId, engagementId, advanceClearedAt: new Date() } });
    const invitation = await server.issuePortalInvitation(access.id);
    const password = randomUUID() + 'Aa2';
    const ready = await finishPortalSignIn(server, await server.redeemPortalInvitation(invitation.token), password);
    return { access, password, key: ready.phone.key, headers: { cookie: 'auditsphere_portal_session=' + ready.sessionToken +
      '; auditsphere_portal_csrf=' + ready.csrfToken, 'x-csrf-token': ready.csrfToken, origin, 'content-type': 'application/json' } };
  };
  const figures = await participant('figures@example.test');
  const acknowledgeInBrowser = (packageId: string) => new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
      'scripts/parity/visual.config.ts', '--grep', 'Client acknowledges figures', '--output', 'dist/parity-client-figures'],
    { env: { ...process.env, INTAKE_FIXTURE_ID: engagementId, INTAKE_FIXTURE_ORIGIN: origin,
      FIGURES_PACKAGE: packageId, CLIENT_FIXTURE_PASSWORD: figures.password, CLIENT_FIXTURE_KEY: figures.key }, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error('Package acknowledgement browser failed')));
  });
  const figuresPath = base + '/portal/accounting/packages/' + result.packageId;
  const figuresView = () => fetch(figuresPath, { headers: figures.headers }).then(ok);
  const acknowledgement = { decision: 'APPROVED', reviewed: true, expectedHash: detail.calculationHash,
    requestId: String(randomUUID()), expectedLatestDecisionId: null, presentationRevisionId: null,
    presentationCompositionId: null, compositionManifestDigest: null, comment: '', evidenceReference: 'Figures only' };
  const acknowledge = (data: object) => fetch(figuresPath + '/decision', { method: 'POST', headers: figures.headers,
    body: JSON.stringify(data) });
  const previousOrigin = process.env['WEB_ORIGIN'];
  process.env['WEB_ORIGIN'] = origin;
  try {
    const before = await figuresView();
    assert.equal(before.composition, null);
    assert.equal(before.managementDecision, 'PENDING');
    assert.equal('artifact' in before || 'renderedText' in before, false);
    assert.equal((await acknowledge(acknowledgement)).status, 400);
    const job = await post(root + '/render', {}).then(ok);
    await f.processPackages(1);
    assert.equal((await acknowledge({ ...acknowledgement, presentationRevisionId: randomUUID() })).status, 409);
    if (process.env['RUN_PORTAL_PACKAGE_BROWSER'] === '1') {
      await acknowledgeInBrowser(result.packageId);
      const recorded = await db.packageDecision.findFirstOrThrow({ where: { packageId: result.packageId,
        portalMembershipId: figures.access.id, textRenderId: job.value } });
      acknowledgement.requestId = recorded.requestId;
    }
    const [one, two] = await Promise.all([acknowledge(acknowledgement).then(ok), acknowledge(acknowledgement).then(ok)]);
    assert.deepEqual(one, two);
    const row = await db.packageDecision.findUniqueOrThrow({ where: { id: one.value } });
    assert.equal(row.textRenderId, job.value);
    const next = { ...row, id: randomUUID(), requestId: randomUUID(), decision: 'CHANGES_REQUIRED', sequence: 2 };
    await assert.rejects(db.packageDecision.create({ data: { ...next, previousId: null } }), /Invalid package decision chain/);
    await assert.rejects(db.packageDecision.create({ data: { ...next, previousId: row.id, textRenderId: null } }),
      /package_decision_target/);
    assert.equal(row.compositionId, null);
    assert.equal((await figuresView()).latestDecisionId, row.id);
    assert.equal((await item()).nextAction, 'ACCOUNTING_REVIEW');
    const receipt = await fetch(figuresPath + '/decision-receipts/' + acknowledgement.requestId, { headers: figures.headers }).then(ok);
    assert.equal(receipt.decisionId, row.id);
    assert.equal(receipt.presentationRevisionId, null);
    assert.equal(receipt.presentationCompositionId, null);
    assert.equal(receipt.compositionManifestDigest, null);
    assert.equal((await acknowledge({ ...acknowledgement, requestId: randomUUID(), decision: 'REJECTED' })).status, 409);
  } finally {
    if (previousOrigin === undefined) delete process.env['WEB_ORIGIN'];
    else process.env['WEB_ORIGIN'] = previousOrigin;
  }
  const pins = root + '/presentation/pins';
  const draft = await post(pins, { layoutVersionId: layout.layoutVersionId }).then(ok);
  const saved = pins + '/' + draft.revisionId;
  const snapshot = await get(saved);
  assert.deepEqual(snapshot.checks.filter((c: { passed: boolean }) => !c.passed).map((c: { code: string }) => c.code),
    ['NOTE_CONTENT', 'EQUITY_SOURCE_LINEAGE']);
  const decide = (decision: 'APPROVED' | 'RETURNED', expectedPreviousReviewId: string | null) =>
    post(saved + '/content-review', { requestId: randomUUID(), decision, expectedPreviousReviewId,
      expectedSnapshotSha256Hex: draft.snapshotSha256Hex, reason: 'Check contributions and independent evidence' }, reviewer).then(ok);
  const queued = async (packageId = result.packageId) => {
    for (let attempt = 0; attempt < 300; attempt++) {
      const job = await db.statementRender.findFirst({ where: { state: 'QUEUED', pin: { packageId } } });
      if (job) return job;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('The worker did not receive the expected statement job');
  };
  const draftFile = post(saved + '/artifacts', { format: 'pdf' });
  assert.equal((await queued()).pinId, draft.revisionId);
  await f.render();
  const retained = await draftFile;
  assert.equal(retained.status, 200);
  const draftPdf = Buffer.from(await retained.arrayBuffer());
  const promote = () => post(saved + '/candidate', {});
  assert.equal((await promote()).status, 400);
  const preparation = f.preparationOrigin + new URL(saved).pathname + '/candidate';
  const prepareCandidate = (body: object = {}) => post(preparation + '/prepare', body);
  assert.equal((await prepareCandidate()).status, 400);
  const first = await decide('APPROVED', null);
  const staged = await prepareCandidate().then(ok);
  assert.equal(staged.state, 'QUEUED');
  assert.deepEqual(await prepareCandidate({ renderId: staged.renderId }).then(ok), staged);
  assert.equal((await post(preparation, { renderId: staged.renderId })).status, 409);
  const interrupted = promote();
  const abandoned = await queued();
  assert.notEqual(abandoned.pinId, draft.revisionId);
  assert.equal((await get(pins)).length, 1);
  assert.equal((await fetch(pins + '/' + abandoned.pinId, { headers: xsrf })).status, 403);
  assert.equal((await post(pins + '/' + abandoned.pinId + '/artifacts', { format: 'pdf' })).status, 403);
  const returned = await decide('RETURNED', first.value);
  await f.render();
  assert.equal((await interrupted).status, 400);
  assert.equal(await db.statementArtifact.count({ where: { pinId: abandoned.pinId } }), 0);
  assert.equal((await get(pins)).length, 1);
  const approved = await decide('APPROVED', returned.value);
  assert.equal((await prepareCandidate({ renderId: staged.renderId })).status, 409);
  assert.equal((await post(preparation, { renderId: staged.renderId })).status, 409);
  if (positions.length) {
    const artifact = (await get(root)).artifact;
    assert.ok(artifact.renderedText.length > 20_000);
    console.log('AC-48 canonical text characters', artifact.renderedText.length);
  }
  const browser = process.env['RUN_PRESENTATION_BROWSER'] === '1' || process.env['RUN_CANDIDATE_BROWSER'] === '1' ? new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
      'scripts/parity/visual.config.ts', '--grep', 'Promote a complete statement', '--output', 'dist/parity-candidate'],
    { env: { ...process.env, INTAKE_FIXTURE_ID: engagementId, INTAKE_FIXTURE_ORIGIN: f.preparationOrigin, CANDIDATE_PACKAGE: result.packageId,
      CANDIDATE_DRAFT: draft.revisionId }, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error('Candidate browser failed')));
  }) : null;
  const concurrent = browser ? null : Promise.all([promote(), promote()]);
  const active = browser ? await Promise.race([queued(), browser.then(() => { throw new Error('Browser ended before dispatch'); })]) : await queued();
  assert.notEqual(active.pinId, abandoned.pinId);
  await f.render();
  if (browser) {
    for (let attempt = 0; attempt < 300 && !await db.statementArtifact.count({ where: { promotedFrom: draft.revisionId } }); attempt++)
      await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(await db.statementArtifact.count({ where: { promotedFrom: draft.revisionId } }), 1);
  }
  const [one, two] = await (concurrent ?? Promise.all([promote(), promote()]));
  const candidate = await ok(one);
  assert.deepEqual(await ok(two), candidate);
  assert.deepEqual(await promote().then(ok), candidate);
  assert.equal(candidate.revisionId, active.pinId);
  assert.equal(candidate.status, 'CANDIDATE');
  assert.equal(candidate.predecessorRevisionId, draft.revisionId);
  assert.deepEqual(candidate.artifactFormats, ['pdf']);
  assert.notEqual(candidate.snapshotSha256Hex, draft.snapshotSha256Hex);
  assert.equal(candidate.compositionId, null);
  const published = pins + '/' + candidate.revisionId;
  assert.deepEqual((await get(pins)).map((p: { revisionId: string }) => p.revisionId), [active.pinId, draft.revisionId]);
  assert.deepEqual(await get(saved), snapshot);
  const current = await get(published, reviewer);
  assert.equal(current.status, 'CANDIDATE');
  assert.equal(current.canPin, false);
  assert.ok(current.checks.every((c: { passed: boolean }) => c.passed));
  assert.ok(current.checks.find((c: { code: string }) => c.code === 'EQUITY_EVIDENCE_REVIEW').detail.includes(approved.value));
  assert.deepEqual(current.statements, snapshot.statements);
  assert.equal((await post(published + '/candidate', {})).status, 403);
  assert.equal((await fetch(published + '/content-review', { headers: reviewer })).status, 403);
  const file = await post(published + '/artifacts', { format: 'pdf' }, reviewer);
  assert.equal(file.status, 200);
  const candidatePdf = Buffer.from(await file.arrayBuffer());
  assert.equal(candidatePdf.subarray(0, 5).toString(), '%PDF-');
  assert.ok(!candidatePdf.equals(draftPdf));
  assert.equal(file.headers.get('x-statement-presentation-sha256'), createHash('sha256').update(candidatePdf).digest('hex'));
  assert.equal(await db.statementArtifact.count({ where: { promotedFrom: draft.revisionId } }), 1);
  assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'STATEMENT_CANDIDATE_CREATED' } }), 1);
  assert.equal((await post(saved + '/composition', {})).status, 400);
  assert.equal((await post(pins + '/' + abandoned.pinId + '/composition', {})).status, 403);
  assert.equal((await post(published + '/composition', { manifestDigest: '0'.repeat(64) })).status, 400);
  const compose = () => post(published + '/composition', {}).then(ok);
  const seals = browser ? null : Promise.all([compose(), compose()]);
  assert.equal((await queued()).format, 'docx');
  if (browser) assert.equal(await db.statementArtifact.count({ where: { pinId: candidate.revisionId } }), 1);
  await f.render();
  assert.equal((await queued()).format, 'xlsx');
  assert.equal((await get(pins))[0].compositionId, null);
  const pinId = candidate.revisionId;
  await assert.rejects(db.statementComposition.create({ data: { id: randomUUID(), pinId,
    actorId: fixtureUser, manifestDigest: '0'.repeat(64) } }));
  await f.render();
  await browser;
  const [sealed, repeat] = await (seals ?? Promise.all([compose(), compose()]));
  assert.deepEqual(repeat, sealed);
  assert.deepEqual(await compose(), sealed);
  const formats = [];
  for (const [format, key] of [['pdf', 'pdf'], ['docx', 'word'], ['xlsx', 'excel']] as const) {
    const download = await post(published + '/artifacts', { format }, reviewer);
    assert.equal(download.status, 200);
    const bytes = Buffer.from(await download.arrayBuffer());
    if (format === 'pdf') assert.deepEqual(bytes, candidatePdf);
    else assert.equal(bytes.subarray(0, 2).toString(), 'PK');
    const receipt = await db.statementArtifact.findUniqueOrThrow({ where: { pinId_format: { pinId, format } } });
    const digest = createHash('sha256').update(bytes).digest('hex');
    assert.equal(sealed.value[key + 'ArtifactId'], receipt.renderId);
    assert.equal(sealed.value[key + 'Sha256Hex'], digest);
    if (positions.length) {
      const { assertPositions } = await import('../../../packages/server/tests/statement-download.js');
      await assertPositions(format, bytes, positions);
    }
    formats.push({ Format: format, ArtifactId: receipt.renderId, ArtifactSha256Hex: digest });
  }
  const expected = createHash('sha256').update(JSON.stringify({ Version: 'statement-composition.v1',
    PresentationRevisionId: pinId, PackageCalculationHash: candidate.packageCalculationHash, Formats: formats })).digest('hex');
  assert.equal(sealed.value.manifestDigest, expected);
  const listed = (await get(pins, reviewer))[0];
  assert.equal(listed.compositionId, sealed.value.id);
  assert.equal(listed.compositionManifestDigest, expected);
  assert.deepEqual(await promote().then(ok), listed);
  assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'STATEMENT_COMPOSITION_SEALED' } }), 1);
  await assert.rejects(db.statementComposition.delete({ where: { pinId } }));
  if (!browser) {
    const afterSeal = await figuresView();
    assert.equal(afterSeal.managementDecision, 'PENDING');
    assert.equal(afterSeal.latestDecisionId, null);
    assert.equal(afterSeal.composition.compositionId, sealed.value.id);
    assert.equal((await item()).nextAction, 'MANAGEMENT_APPROVAL');
  }
  const formal = root + '/reviews';
  const management = { requestId: randomUUID(), expectedLatestDecisionId: null, stage: 'MANAGEMENT_APPROVAL',
    decision: 'APPROVED', evidenceMode: 'OFFLINE', evidenceReference: 'Signed management acknowledgement 2029',
    comment: null, presentationRevisionId: pinId, presentationCompositionId: sealed.value.id, compositionManifestDigest: expected };
  const accounting = { ...management, requestId: randomUUID(), evidenceMode: 'SIGNED_IN', stage: 'ACCOUNTING_REVIEW',
    evidenceReference: 'Accounting review 2029' };
  const final = { ...accounting, requestId: randomUUID(), stage: 'PARTNER_APPROVAL', evidenceReference: 'Partner review 2029' };
  const send = (data: object, headers = xsrf) => post(formal, data, headers);
  assert.deepEqual((await get(root, f.partner)).reviewStages, ['MANAGEMENT_APPROVAL', 'ACCOUNTING_REVIEW', 'PARTNER_APPROVAL']);
  assert.equal((await send({ ...management, evidenceMode: 'SIGNED_IN' })).status, 403);
  assert.equal((await send({ ...management, evidenceReference: ' ' })).status, 400);
  assert.equal((await send({ ...management, compositionManifestDigest: '0'.repeat(64) })).status, 409);
  assert.equal((await send({ ...management, presentationRevisionId: draft.revisionId })).status, 409);
  assert.equal((await send(accounting)).status, 403);
  assert.equal((await send(final, reviewer)).status, 403);
  if (!browser) {
    assert.equal((await send(accounting, reviewer)).status, 400);
    const [a, b] = await Promise.all([send(management).then(ok), send(management).then(ok)]);
    assert.deepEqual(a, b);
    assert.equal((await send({ ...management, comment: 'different' })).status, 409);
  }
  assert.equal((await item()).nextAction, 'ACCOUNTING_REVIEW');
  const allReviews = (await get(root, reviewer)).reviews;
  assert.equal(allReviews[0].compositionId, null);
  assert.equal(allReviews[0].presentationRevisionId, null);
  const history = allReviews.slice(1);
  assert.equal(history.length, 1);
  assert.equal(history[0].compositionManifestDigest, expected);
  assert.equal(history[0].evidenceReference, management.evidenceReference);
  assert.equal((await send(accounting, reviewer)).status, 409);
  const after = (data: object, expectedLatestDecisionId: string) => ({ ...data, requestId: randomUUID(), expectedLatestDecisionId });
  assert.equal((await send(after(final, history[0].id), f.partner)).status, 400);
  assert.equal((await send(after(management, history[0].id))).status, 409);
  // Match the reference decision chain with a management return both before and after partner approval.
  const earlyReturn = await send(after({ ...management, decision: 'CHANGES_REQUIRED', comment: 'Fix note 3' }, history[0].id)).then(ok);
  assert.equal((await send(after(accounting, earlyReturn.value), reviewer)).status, 400);
  // A sealed historical composition does not survive a management return as an eligible current export.
  const unapprovedExport190=await post(root+'/presentation/export',{format:'pdf',layoutVersionId:layout.layoutVersionId},xsrf);
  assert.equal(unapprovedExport190.status,409,await unapprovedExport190.clone().text());
  const corrected = await send(after(management, earlyReturn.value)).then(ok);
  assert.equal((await send(after(management, corrected.value))).status, 409);
  const approvedAccounting = await send(after(accounting, corrected.value), reviewer).then(ok);
  assert.equal((await item()).nextAction, 'PARTNER_APPROVAL_REQUIRED');
  assert.equal((await item(f.partner)).nextAction, 'PARTNER_APPROVAL');
  if (browser && windowUrl === page) {
    const member = { userId_engagementId: { userId: fixtureUser, engagementId } };
    const grant = await db.roleGrant.create({ data: { firmId, clientId, engagementId, userId: fixtureUser,
      capability: 'ADJUSTMENT_POST', grantedBy: reviewerId, reason: 'Synthetic review queue' } });
    try {
      await db.membership.update({ where: member, data: { role: 'REVIEWER' } });
      await new Promise<void>((resolve, reject) => {
        const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
          'scripts/parity/visual.config.ts', '--grep', 'Review queue previews', '--output', 'dist/parity-review-queue'],
        { env: { ...process.env, INTAKE_FIXTURE_ID: engagementId, INTAKE_FIXTURE_ORIGIN: new URL(base).origin,
          QUEUE_PACKAGE: result.packageId }, stdio: 'inherit' });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? resolve() : reject(new Error('Review queue browser failed')));
      });
    } finally {
      await db.roleGrant.update({ where: { id: grant.id }, data: { revokedAt: new Date(), revokedBy: reviewerId } });
      await db.membership.update({ where: member, data: { role: 'PREPARER' } });
    }
    assert.equal((await fetch(page, { headers: xsrf })).status, 403);
  }
  const approvedPartner = await send(after(final, approvedAccounting.value), f.partner).then(ok);
  assert.equal((await send(after({ ...accounting, decision: 'REJECTED' }, approvedPartner.value), f.partner)).status, 400);
  assert.equal(await item(), undefined);
  const reviewedPresentation = root.replace(base, f.exportBase) + '/presentation';
  const reviewedExport = reviewedPresentation + '/export';
  // An approval decision changes eligibility, never the retained artifact or its composition.
  const retainedInventory = () => Promise.all([
    db.statementRender.count({ where: { pin: { packageId: result.packageId } } }),
    db.statementArtifact.count({ where: { pin: { packageId: result.packageId } } }),
    db.statementComposition.count({ where: { pin: { packageId: result.packageId } } }),
    db.packageDecision.count({ where: { packageId: result.packageId } }),
  ]);
  const group = await db.consolidationGroup.findUniqueOrThrow({ where: { firmId_code: { firmId, code: 'GRP' } } });
  const consolidation = f.groupReviewBase + '/consolidation';
  const scopeId = (await post(consolidation + '/scopes', { groupId: group.id, periodId, method: 'FULLY_OWNED_SAME_CURRENCY',
    reportingCurrency: 'QAR', openingBasis: 'INITIAL_CONSOLIDATION', expectedGroupRevision: 2 }, xsrf).then(ok)).value;
  const workspace = consolidation + '/scopes/' + scopeId;
  const header = (await get(workspace)).eligiblePackages.items.find((row: { packageId: string }) => row.packageId === result.packageId);
  assert.ok(header);
  const componentId = (await post(workspace + '/components', { packageId: result.packageId, clientId, engagementId,
    ownershipPercent: '100', controlMethod: 'CONTROLLED', periodBasis: header.periodBasis,
    taxonomyVersion: header.taxonomyVersion, mappingVersion: header.mappingVersion }).then(ok)).value;
  const selection = workspace + '?selectedComponentId=' + componentId;
  assert.equal((await get(selection)).resolvedComponent.currentnessState, 'UNAVAILABLE');
  assert.equal((await get(selection, reviewer)).resolvedComponent.currentnessState, 'UNAVAILABLE');
  const deliveries = workspace + '/deliverables';
  let mixedPath = '';
  let artifactPath = '';
  const sourceAccess = await db.roleGrant.create({ data: { firmId, clientId, engagementId, userId: reviewerId,
    capability: 'ADJUSTMENT_MANAGE', grantedBy: fixtureUser, reason: 'Review the current source package' } });
  const assertReviewedExport = async (eligible: boolean) => {
    const before = await retainedInventory();
    const selected = await get(selection, reviewer);
    const component = selected.resolvedComponent;
    assert.deepEqual(component, selected.components[0]);
    assert.equal(component.currentnessState, eligible ? 'CURRENT' : 'UNAVAILABLE');
    assert.equal(component.status, 'SUBMITTED');
    assert.equal(component.canApprove, eligible);
    if (eligible) {
      assert.equal(component.approvalBlocker, null);
      assert.ok(component.currentPartnerDecisionId);
    } else {
      assert.equal(component.currentPartnerDecisionId, null);
      assert.match(component.approvalBlocker, /approval of the exact package/);
    }
    assert.equal(await db.pinApproval.count({ where: { componentId } }), 0);
    const presentation = await get(reviewedPresentation);
    const downloaded = await post(reviewedExport, { format: 'pdf', layoutVersionId: layout.layoutVersionId });
    if (eligible) {
      assert.equal(presentation.nativeFinalPresentationExport?.compositionId, sealed.value.id);
      assert.equal(presentation.nativeFinalPresentationExport?.presentationRevisionId, pinId);
      assert.equal(presentation.nativeFinalPresentationExport?.compositionManifestDigest, expected);
      assert.equal(downloaded.status, 200, downloaded.url);
      assert.equal(downloaded.headers.get('x-statement-presentation-manifest-sha256'), expected);
      assert.equal(createHash('sha256').update(Buffer.from(await downloaded.arrayBuffer())).digest('hex'), sealed.value.pdfSha256Hex);
    } else {
      assert.equal(presentation.nativeFinalPresentationExport, undefined);
      assert.equal(downloaded.status, 409, downloaded.url);
      assert.equal(downloaded.headers.get('content-disposition'), null);
      assert.equal(downloaded.headers.get('x-statement-presentation-sha256'), null);
      assert.equal((await downloaded.json()).code, 'gate.blocked');
    }
    assert.deepEqual(await retainedInventory(), before);
  };
  const reviewBrowser = async (expectBlocked: boolean) => {
    const flag = expectBlocked ? 'RUN_NATIVE_PRESENTATION_EXPORT_RETURN_BROWSER' : 'RUN_NATIVE_PRESENTATION_EXPORT_BROWSER';
    if (process.env[flag] !== '1') return;
    await new Promise<void>((done, reject) => {
      const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts'], {
        env: { ...process.env, RUN_NATIVE_PRESENTATION_EXPORT_BROWSER: '1', NATIVE_PRESENTATION_EXPORT_ORIGIN: new URL(f.exportBase).origin,
          NATIVE_PRESENTATION_EXPORT_STAFF_COOKIE: xsrf.cookie, NATIVE_PRESENTATION_EXPORT_PACKAGE_ID: result.packageId,
          NATIVE_PRESENTATION_EXPORT_LAYOUT_VERSION_ID: layout.layoutVersionId, NATIVE_PRESENTATION_EXPORT_PIN_ID: pinId,
          NATIVE_PRESENTATION_EXPORT_COMPOSITION_ID: sealed.value.id, NATIVE_PRESENTATION_EXPORT_PDF_SHA256: sealed.value.pdfSha256Hex,
          NATIVE_PRESENTATION_EXPORT_DOCX_SHA256: sealed.value.wordSha256Hex, NATIVE_PRESENTATION_EXPORT_XLSX_SHA256: sealed.value.excelSha256Hex,
          NATIVE_PRESENTATION_EXPORT_EXPECT_BLOCKED: expectBlocked ? '1' : '0' },
        stdio: 'inherit',
      });
      child.once('error', reject);
      child.once('exit', code => code === 0 ? done() : reject(new Error('Native retained presentation browser verification failed.')));
    });
  };
  const approvalUrl = consolidation + '/components/' + componentId + '/approve';
  const approve = (expectedPartnerDecisionId: string, headers = reviewer) =>
    post(approvalUrl, { expectedPartnerDecisionId }, headers);
  const correctionIntent = { groupId: group.id, periodId, method: 'FULLY_OWNED_SAME_CURRENCY', reportingCurrency: 'QAR',
    openingBasis: 'INITIAL_CONSOLIDATION', expectedGroupRevision: 2,
    supersedesScopeVersionId: scopeId, supersedesComponentId: componentId };
  const componentBrowser = async (returned: boolean, approveNow = false, report = '') => {
    if (process.env['RUN_INTERNAL_REVIEW_BROWSER'] !== '1') return;
    await new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts',
        '--grep', 'Review a selected internal package'], { stdio: 'inherit', env: { ...process.env,
          INTAKE_FIXTURE_ORIGIN: new URL(report.startsWith('mixed') ? f.mixedBase : f.groupReviewBase).origin,
          INTAKE_FIXTURE_ID: report.startsWith('mixed') ? mixedPath.split('/').at(-1) : scopeId,
          INTERNAL_REPORT: report, INTERNAL_APPROVE: approveNow ? '1' : '0', INTERNAL_REVIEW_FIXTURE: reviewer.cookie, INTERNAL_RETURNED: returned ? '1' : '0' } });
      child.once('error', reject);
      child.once('exit', code => code === 0 ? resolve() : reject(new Error('Internal package review browser failed')));
    });
  };
  await assertReviewedExport(true);
  await componentBrowser(false);
  const renewalReadiness = f.maintenanceBase + '/accounting/clients/' + clientId + '/periods/' + periodId + '/readiness';
  // The separate queue-overflow fixture deliberately exceeds the reader's bounded package inventory.
  const renewalGrant = process.env['RUN_QUEUE_WINDOW'] === '1' ? null : await db.roleGrant.create({ data: { firmId, clientId, engagementId: null, userId: reviewerId,
    capability: 'NATIVE_EXTERNAL_PERIOD_READ', grantedBy: fixtureUser, reason: 'Synthetic current-composition review renewal' } });
  const renewalPeriod = await db.clientReportingPeriod.findUniqueOrThrow({ where: { id: periodId } });
  const renewalRollForward = f.maintenanceBase + '/accounting/period-maintenance/clients/' + clientId +
    '/state?action=ROLL_FORWARD&periodId=' + periodId;
  const assertRenewalBlocker = async (expectedBlocker: boolean, expectedReturn = false) => {
    if (!renewalGrant) return;
    const view = await get(renewalReadiness, reviewer);
    const blockers: { code: string }[] = view.blockers;
    assert.equal(blockers.some(b => b.code === 'external-packages.superseded-approvals'), expectedBlocker);
    assert.equal(blockers.some(b => b.code === 'external-packages.returned'), expectedReturn);
    assert.equal(blockers.some(b => b.code === 'period.additional-checks-unavailable'), true);
    assert.deepEqual([view.periodStatus, view.revision, view.canClose, view.canDecideClose, view.canReopen,
      view.readinessAssessmentAvailable], ['DRAFT', String(renewalPeriod.revision), false, false, false, false]);
    assert.equal(JSON.stringify(view).includes(sealed.value.id), false);
    const rollForward = await get(renewalRollForward, reviewer);
    assert.deepEqual([rollForward.periodStatus, rollForward.revision, rollForward.canProceed, rollForward.blockers],
      ['DRAFT', String(renewalPeriod.revision), false, ['A closed reporting period is required.']]);
    assert.deepEqual(rollForward.packages, [{ id: result.packageId, calculationHash: detail.calculationHash, currency: renewalPeriod.currency }]);
    assert.equal(JSON.stringify(rollForward).includes(sealed.value.id), false);
    assert.deepEqual(await db.clientReportingPeriod.findUniqueOrThrow({ where: { id: periodId } }), renewalPeriod);
  };
  let changes: { value: string }, renewed: { value: string }, checked: { value: string }, last: { value: string };
  try {
    await assertRenewalBlocker(false);
    changes = await send(after({ ...management, decision: 'CHANGES_REQUIRED' }, approvedPartner.value)).then(ok);
    await assertRenewalBlocker(false, true);
    await assertReviewedExport(false);
    assert.equal((await approve(approvedPartner.value)).status, 400);
    await assert.rejects(db.pinApproval.create({ data: { componentId, actorId: reviewerId,
      partnerDecisionId: approvedPartner.value } }), /composition/);
    await componentBrowser(true);
    await reviewBrowser(true);
    assert.deepEqual(await item(), { ...initial, managementDecision: 'CHANGES_REQUIRED' });
    renewed = await send(after(management, changes.value)).then(ok);
    await assertRenewalBlocker(true);
    await assertReviewedExport(false);
    if (renewalGrant) {
      // A real staff member may see the period overview, but neither financial package source
      // nor approval metadata. Do not expose whether that package needs another independent signoff.
      const viewer = randomUUID();
      await db.user.create({ data: { id: viewer, email: viewer + '@example.invalid', role: 'REVIEWER' } });
      await db.membership.create({ data: { firmId, clientId, engagementId, userId: viewer, role: 'REVIEWER' } });
      await db.roleGrant.createMany({ data: [
        { firmId, clientId, engagementId: null, userId: viewer, capability: 'NATIVE_EXTERNAL_PERIOD_READ', grantedBy: fixtureUser },
        { firmId, clientId, engagementId, userId: viewer, capability: 'ENGAGEMENT_READ', grantedBy: fixtureUser },
      ] });
      const { createStaffSession, staffXsrfToken } = await import('@auditsphere/server');
      const token = (await createStaffSession(viewer)).sessionToken, xsrfToken = staffXsrfToken(token);
      const visibility = await get(renewalReadiness, { cookie: 'auditsphere_session=' + token + '; XSRF-TOKEN=' + xsrfToken,
        'x-xsrf-token': xsrfToken });
      assert.equal(visibility.blockers.some((b: { code: string }) => b.code === 'external-packages.superseded-approvals'), false);
      assert.ok(!JSON.stringify(visibility).includes(sealed.value.id));
      assert.equal(visibility.readinessAssessmentAvailable, false);
    }

    assert.equal((await send(after(final, renewed.value), f.partner)).status, 400);
    assert.deepEqual(await item(), { ...initial, managementDecision: 'APPROVED', nextAction: 'ACCOUNTING_REVIEW' });
    checked = await send(after(accounting, renewed.value), reviewer).then(ok);
    await assertReviewedExport(false);
    last = await send(after(final, checked.value), f.partner).then(ok);
    await assertRenewalBlocker(false);
    await assertReviewedExport(true);
    assert.equal((await get(selection, reviewer)).resolvedComponent.currentPartnerDecisionId, last.value);
    assert.equal((await post(approvalUrl, {}, reviewer)).status, 409);
    assert.equal((await approve(approvedPartner.value)).status, 409);
    assert.equal((await approve(last.value, xsrf)).status, 403);
    assert.equal((await fetch(approvalUrl, { method: 'POST', headers: { cookie: reviewer.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ expectedPartnerDecisionId: last.value }) })).status, 403);
    await assert.rejects(db.pinApproval.create({ data: { componentId, actorId: reviewerId,
      partnerDecisionId: approvedPartner.value } }), /composition/);
    await assert.rejects(db.pinApproval.create({ data: { componentId, actorId: fixtureUser,
      partnerDecisionId: last.value } }), /composition/);
    if (process.env['RUN_INTERNAL_REVIEW_BROWSER'] === '1') await componentBrowser(false, true);
    else await approve(last.value).then(ok);
    assert.equal((await approve(last.value)).status, 400);
    const approval = await db.pinApproval.findUniqueOrThrow({ where: { componentId } });
    assert.equal(approval.actorId, reviewerId);
    assert.equal(approval.partnerDecisionId, last.value);
    assert.equal(await db.securityEvent.count({ where: { action: 'consolidation.component.approved', actorId: reviewerId,
      detail: { path: ['partnerDecisionId'], equals: last.value } } }), 1);
    const approvedWorkspace = await get(selection, reviewer);
    assert.equal(approvedWorkspace.resolvedComponent.status, 'APPROVED');
    assert.equal(approvedWorkspace.resolvedComponent.currentnessState, 'CURRENT');
    assert.equal(approvedWorkspace.canApproveScope, false);
    assert.equal(await db.consolidationRun.count({ where: { scopeId } }), 0);
    const { createGroupProfile, acceptGroupProfile, createStaffSession, resolveStaffSession } = await import('@auditsphere/server');
    const profileOwner = await resolveStaffSession((await createStaffSession(f.secondReviewer)).sessionToken);
    const groupReviewer = await resolveStaffSession((await createStaffSession(reviewerId)).sessionToken);
    assert.ok(profileOwner && groupReviewer);
    await db.consolidationGrant.create({ data: { groupId: group.id, firmId, userId: f.secondReviewer, role: 'MANAGE', grantedByUserId: reviewerId } });
    const profileId = await createGroupProfile(profileOwner, { groupId: group.id, method: 'FULLY_OWNED_SAME_CURRENCY',
      currency: 'QAR', framework, edition: '2029', periodRule: 'YEAR', accountingMethod: 'STATUTORY',
      reviewHierarchy: 'PARTNER', templateFamily: 'GROUP' });
    await acceptGroupProfile(profileOwner, { profileId, stage: 'LOCAL_CONSTRUCTION', evidence: 'Synthetic construction' });
    await acceptGroupProfile(groupReviewer, { profileId, stage: 'METHOD_OWNER_APPROVAL', evidence: 'Independent acceptance' });
    assert.equal((await get(selection, reviewer)).canApproveScope, true);
    assert.equal((await post(consolidation + '/scopes', correctionIntent)).status, 400,
      'a reviewed internal component does not admit correction from an unapproved perimeter');
    const retained = await db.financialPackage.findUniqueOrThrow({ where: { id: result.packageId } });
    await post(workspace + '/approve', {}, reviewer).then(ok);
    const runId = (await post(workspace + '/run', {}).then(ok)).value;
    assert.equal((await post(workspace + '/run', {}).then(ok)).value, runId);
    const pending = await get(workspace, reviewer);
    assert.equal(pending.latestReport.value.state, 'REVIEW_REQUIRED');
    assert.deepEqual(pending.latestReport.value.lines, []);
    const run = await db.consolidationRun.findUniqueOrThrow({ where: { id: runId } });
    assert.ok(run.signedTotal.isZero());
    assert.ok(run.inputManifest.includes('PACKAGE:' + result.packageId + ':' + last.value + ':1'));
    // Changing the allocation label leaves the signed total at zero and must still fail at the database boundary.
    const changed = run.inputManifest.replace('|CASH|', '|OTHER|');
    assert.notEqual(changed, run.inputManifest);
    await assert.rejects(db.$executeRaw`INSERT INTO "ConsolidationRun"
      (id, "scopeId", "engineVersion", "inputManifest", "runHash", lines, "signedTotal", "createdByUserId")
      SELECT gen_random_uuid(), "scopeId", "engineVersion", ${changed}, ${createHash('sha256').update(changed).digest('hex')},
        (SELECT jsonb_agg(CASE WHEN l->>'taxonomyCode' = 'CASH' THEN l || '{"taxonomyCode":"OTHER"}'::jsonb ELSE l END)
         FROM jsonb_array_elements(lines) l), "signedTotal", "createdByUserId" FROM "ConsolidationRun" WHERE id = ${runId}::uuid`,
      /reviewed internal package lines/);
    const reviewRun = consolidation + '/runs/' + runId + '/approve';
    assert.equal((await post(reviewRun, {})).status, 403);
    await post(reviewRun, {}, reviewer).then(ok);
    const currentReport = (await get(workspace)).latestReport.value;
    assert.equal(currentReport.state, 'CURRENT_APPROVED');
    assert.equal(currentReport.runHash, run.runHash);
    assert.deepEqual(Object.fromEntries(currentReport.lines.map((line: { taxonomyCode: string; consolidatedAmount: string }) =>
      [line.taxonomyCode, line.consolidatedAmount])), { CASH: '140.000000', CAP: '-100.000000', SALES: '-40.000000',
      RESERVE: '-10.000000', INVESTMENT: '10.000000', ...Object.fromEntries(positions.map(([, code,, amount]) => [code, amount + '.000000'])) });
    const build = { runId, expectedRunHash: run.runHash, expectedGroupRevision: 2, requestKey: randomUUID() };
    const built = (await post(deliveries + '/build', build).then(ok)).value;
    assert.deepEqual((await post(deliveries + '/build', build).then(ok)).value, built);
    artifactPath = deliveries + '/' + built.deliverableId;
    const payload = JSON.parse(built.deliverableJson);
    assert.equal(payload.components.length, 1);
    const [source] = payload.components;
    assert.deepEqual([source.sourceType, source.componentId, source.packageId, source.partnerDecisionId,
      source.compositionId, source.compositionManifestDigest], ['INTERNAL_PACKAGE', componentId, result.packageId,
      last.value, sealed.value.id, expected]);
    assert.ok(built.deliverableJson.includes('"consolidatedAmount":-40.000000,'));
    const issue = { expectedDeliverableRevision: 1, expectedGroupRevision: 2, expectedDeliverableSha256: built.deliverableSha256,
      authorizedReleaseKey: 'Fixture review', requestKey: randomUUID() };
    const archive = { expectedDeliverableRevision: 2, expectedDeliverableSha256: built.deliverableSha256,
      reason: 'Synthetic close', requestKey: randomUUID() };
    await db.consolidationGrant.create({ data: { groupId: group.id, firmId, userId: f.partnerId, role: 'MANAGE', grantedByUserId: reviewerId } });
    assert.equal((await fetch(artifactPath, { headers: f.partner })).status, 403);
    assert.equal((await post(artifactPath + '/issue', issue, f.partner)).status, 403);
    const releaseAccess = await db.roleGrant.create({ data: { firmId, clientId, engagementId, userId: f.partnerId,
      capability: 'ADJUSTMENT_MANAGE', grantedBy: fixtureUser, reason: 'Synthetic internal delivery review' } });
    try {
      assert.equal((await post(artifactPath + '/issue', { ...issue, expectedDeliverableSha256: '0'.repeat(64) }, f.partner)).status, 409);
      const issued = await post(artifactPath + '/issue', issue, f.partner).then(ok);
      assert.equal(issued.value.status, 'ISSUED');
      assert.deepEqual(await post(artifactPath + '/issue', issue, f.partner).then(ok), issued);
      assert.equal((await post(artifactPath + '/archive', archive, f.partner).then(ok)).value.status, 'ARCHIVED');
    } finally {
      await db.roleGrant.update({ where: { id: releaseAccess.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    }
    assert.equal((await post(artifactPath + '/archive', archive, f.partner)).status, 403);
    await componentBrowser(false, false, 'current');
    const download = await fetch(deliveries + '/issued/download', { headers: reviewer });
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('etag'), '"' + built.deliverableSha256 + '"');
    const bytes = Buffer.from(await download.arrayBuffer());
    assert.equal(bytes.toString(), built.deliverableJson);
    const { verifyAndRestoreGroupDeliverable } = await import('@auditsphere/server');
    const dir = mkdtempSync(join(tmpdir(), 'internal-group-'));
    try {
      const identity = { firmId, groupId: group.id, scopeVersionId: scopeId, expectedSha256: built.deliverableSha256 };
      // Change only the source evidence. Re-stringifying the amounts loses their original numeric scale.
      const json = bytes.toString();
      const componentJson = json.slice(json.indexOf('"components":[') + '"components":['.length, json.lastIndexOf('],"lines":'));
      for (const [replacement, refusal] of [
        [componentJson.replace(source.partnerDecisionId, randomUUID()), /internal package evidence/],
        [componentJson.replace('INTERNAL_PACKAGE', 'EXTERNAL_PACK'), /external pack evidence/],
        [componentJson + ',' + componentJson, /Duplicate group component evidence/],
      ] as const) {
        const altered = Buffer.from(json.replace(componentJson, () => replacement));
        assert.throws(() => verifyAndRestoreGroupDeliverable(altered, { ...identity,
          expectedSha256: createHash('sha256').update(altered).digest('hex') }, dir), refusal);
      }
      assert.deepEqual(readdirSync(dir), []);
      const restored = verifyAndRestoreGroupDeliverable(bytes, identity, dir);
      assert.equal(restored.componentCount, 1);
      assert.equal(restored.lineCount, currentReport.lines.length);
      assert.equal(restored.deliverableSha256, built.deliverableSha256);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // A separate group tests mixed sources without revising the retained single-member perimeter.
    const mixed = f.mixedBase + '/consolidation';
    const groupId = (await post(mixed + '/groups', { name: 'Mixed sources', code: 'MIX' }, reviewer).then(ok)).value;
    const other = await db.client.create({ data: { firmId, name: 'External subsidiary' } });
    const subsidiary = await db.engagement.create({ data: { firmId, clientId: other.id, name: 'External year', serviceRoute: 'AUDIT',
      periodStart: new Date('2029-01-01'), periodEnd: new Date('2029-12-31') } });
    for (const member of [clientId, other.id]) await post(mixed + '/groups/' + groupId + '/members', { clientId: member,
      effectiveFrom: '2029-01-01', controlMethod: 'CONTROLLED', ownershipPercent: '100', economicInterestPercent: '100',
      evidenceReference: 'Full year control' }, reviewer).then(ok);
    for (const [userId, role] of [[fixtureUser, 'PREPARE'], [f.secondReviewer, 'MANAGE']] as const)
      await db.consolidationGrant.create({ data: { groupId, firmId, userId, role, grantedByUserId: reviewerId } });
    const method = 'FULLY_OWNED_SAME_CURRENCY';
    const mixedProfile = await createGroupProfile(profileOwner, { groupId, method, currency: 'QAR', framework, edition: '2029',
      periodRule: 'YEAR', accountingMethod: 'STATUTORY', reviewHierarchy: 'PARTNER', templateFamily: 'GROUP' });
    await acceptGroupProfile(profileOwner, { profileId: mixedProfile, stage: 'LOCAL_CONSTRUCTION', evidence: 'Synthetic mixed group' });
    await acceptGroupProfile(groupReviewer, { profileId: mixedProfile, stage: 'METHOD_OWNER_APPROVAL', evidence: 'Independent acceptance' });
    const review = { reviewed: true, expectedGroupRevision: 3 };
    const mixedId = (await post(mixed + '/scopes', { groupId, periodId, method, reportingCurrency: 'QAR',
      openingBasis: 'INITIAL_CONSOLIDATION', expectedGroupRevision: 3 }).then(ok)).value;
    const path = mixed + '/scopes/' + mixedId;
    mixedPath = path;
    const internalId = (await post(path + '/components', { packageId: result.packageId, clientId, engagementId,
      ownershipPercent: '100', controlMethod: 'CONTROLLED', periodBasis: header.periodBasis,
      taxonomyVersion: header.taxonomyVersion, mappingVersion: header.mappingVersion }).then(ok)).value;
    await post(mixed + '/components/' + internalId + '/approve', { expectedPartnerDecisionId: last.value }, reviewer).then(ok);
    const lines = [{ taxonomyCode: 'EXPENSE', amount: '40.000000', currency: 'QAR', sourceLineReference: 'A' },
      { taxonomyCode: 'PAYABLE', amount: '-40.000000', currency: 'QAR', sourceLineReference: 'B' }];
    const sha = (value: string) => createHash('sha256').update(value).digest('hex');
    const packs = path + '/external-packs';
    const pack = { ...review, clientId: other.id, engagementId: subsidiary.id, lines,
      periodStart: '2029-01-01', periodEnd: '2029-12-31', framework, reportingCurrency: 'QAR', periodBasis: '2029',
      taxonomyVersion: 'T1', mappingVersion: 'M1', sourceReference: 'Fixture', rawSourceHash: sha(JSON.stringify({ lines })),
      declaredSignedTotal: '0.000000', normalizedSourceDigest: sha('EXPENSE|40.000000|QAR|A\nPAYABLE|-40.000000|QAR|B') };
    // [R23-D08] A place in the group is not enough: the preparer also needs a place on the subsidiary's engagement.
    assert.equal((await post(packs, pack)).status, 403);
    const team = { firmId, clientId: other.id, engagementId: subsidiary.id, userId: fixtureUser };
    await db.membership.create({ data: { ...team, role: 'PREPARER' } });
    await db.roleGrant.create({ data: { ...team, capability: 'ENGAGEMENT_READ', grantedBy: reviewerId, reason: 'Subsidiary team' } });
    const packId = (await post(packs, pack).then(ok)).value;
    await post(packs + '/' + packId + '/reconcile', { ...review, evidenceReference: 'Tie out' }, reviewer).then(ok);
    await post(packs + '/' + packId + '/approve', review, reviewer).then(ok);
    const externalId = (await post(path + '/external-components', { ...review, externalComponentPackId: packId,
      ownershipPercent: '100', controlMethod: 'CONTROLLED' }).then(ok)).value;
    await post(mixed + '/components/' + externalId + '/approve', {}, reviewer).then(ok);
    const inventory = async () => {
      const where = { firmId, clientId: { in: [clientId, other.id] } };
      const orderBy = { id: 'asc' } as const;
      const imports = await db.tbImport.findMany({ where, orderBy, include: { rows: { orderBy } } });
      const adjustments = await db.adjustmentJournal.findMany({ where, orderBy, include: { lines: { orderBy } } });
      const batches = await db.clientLedgerBatch.findMany({ where, orderBy });
      // Hash every journal and line without constructing one unbounded relation query.
      const population = createHash('sha256');
      for (const batch of batches) {
        let after: string | undefined;
        for (;;) {
          const page = await db.clientLedgerJournal.findMany({
            where: { batchId: batch.id, ...(after && { id: { gt: after } }) }, orderBy, take: 1000,
            include: { lines: { orderBy } },
          });
          for (const journal of page) population.update(JSON.stringify(journal) + '\n');
          if (page.length < 1000) break;
          after = page[page.length - 1]!.id;
        }
      }
      const pack = await db.externalPack.findUniqueOrThrow({ where: { id: packId } });
      return { digest: sha(JSON.stringify({ imports, adjustments, batches, population: population.digest('hex'), pack })), packDigest: pack.packDigest,
        versions: imports.map(i => [i.version, ...i.rows.map(r => r.version)]),
        adjustments: adjustments.map(j => j.version), batches: batches.length };
    };
    const beforeMixed = await inventory();
    await post(path + '/approve', {}, reviewer).then(ok);
    const matches = path + '/intercompany-matches';
    const options = await get(path + '/intercompany-match-options');
    // At 500 internal balances the two external codes push SALES beyond the suggestion window.
    // The match below must still accept the exact approved code and reject unknown codes.
    const approvedCodes = [...accounts.map(([, code]) => code), 'EXPENSE', 'PAYABLE'].sort();
    assert.deepEqual(options.taxonomyCodes, approvedCodes.slice(0, 500));
    assert.equal(options.taxonomyCodesTruncated, approvedCodes.length > 500);
    const exposure = { ...review, sellerClientId: clientId, buyerClientId: other.id, accountNature: 'REVENUE_EXPENSE',
      sellerTaxonomyCode: 'SALES', buyerTaxonomyCode: 'EXPENSE', sellerAmount: '-40', buyerAmount: '40', matchedAmount: '40',
      periodCode: '2029', currency: 'QAR', transactionReference: 'IC-2029', evidenceReference: 'Signed balances', matchMode: 'ONE_TO_ONE' };
    for (const patch of [{ sellerTaxonomyCode: 'UNKNOWN' }, { buyerTaxonomyCode: 'PAYABLE' }, { periodCode: '2028' },
      { sellerAmount: '40', buyerAmount: '-40' }, { sellerAmount: '-40.000001', buyerAmount: '40.000001', matchedAmount: '40.000001' }])
      assert.equal((await post(matches, { ...exposure, ...patch })).status, 400);
    await db.consolidationGrant.create({ data: { groupId, firmId, userId: f.partnerId, role: 'MANAGE', grantedByUserId: reviewerId } });
    assert.equal((await post(matches, exposure, f.partner)).status, 403);
    const partial = { ...exposure, matchedAmount: '35.123456', differenceReason: 'Retained unmatched balance' };
    const matchId = (await post(matches, partial).then(ok)).value;
    assert.equal((await post(matches, exposure)).status, 409);
    assert.equal((await post(matches, { ...exposure, transactionReference: 'IC-ALIAS' })).status, 400);
    const claim = await db.intercompanyMatch.findUniqueOrThrow({ where: { id: matchId } });
    await assert.rejects(db.intercompanyMatch.create({ data: { ...claim, id: randomUUID(), transactionReference: 'IC-ALIAS' } }),
      /reviewed component exposure/);
    const approveMatch = mixed + '/intercompany-matches/' + matchId + '/approve';
    assert.equal((await post(approveMatch, review)).status, 403);
    assert.equal((await post(approveMatch, review, f.partner)).status, 403);
    await post(approveMatch, review, reviewer).then(ok);
    assert.equal((await get(matches)).items[0].unmatchedResidual, '9.753088');
    assert.equal((await get(matches)).items[0].status, 'APPROVED');
    const mixedRun = (await post(path + '/run', {}).then(ok)).value;
    await post(mixed + '/runs/' + mixedRun + '/approve', {}, reviewer).then(ok);
    const report = (await get(path)).latestReport.value;
    assert.equal(report.state, 'CURRENT_APPROVED');
    assert.equal(report.lines.length, currentReport.lines.length + 4);
    const adjustments = report.lines.filter((line: { component: string }) => line.component === 'Group-only adjustment');
    assert.deepEqual(adjustments.map((line: { taxonomyCode: string; eliminationAmount: string }) =>
      [line.taxonomyCode, line.eliminationAmount]), [['EXPENSE', '-35.123456'], ['SALES', '35.123456']]);
    const artifact = (await post(path + '/deliverables/build', { runId: mixedRun, expectedRunHash: report.runHash,
      expectedGroupRevision: 3, requestKey: randomUUID() }).then(ok)).value;
    const sources = JSON.parse(artifact.deliverableJson).components;
    assert.deepEqual(sources.map((c: { sourceType: string }) => c.sourceType).sort(), ['EXTERNAL_PACK', 'INTERNAL_PACKAGE']);
    assert.equal(sources.find((c: { componentId: string }) => c.componentId === internalId).partnerDecisionId, last.value);
    assert.equal(sources.find((c: { componentId: string }) => c.componentId === externalId).packageHash,
      beforeMixed.packDigest);
    await componentBrowser(false, false, 'mixed');
    assert.deepEqual(await inventory(), beforeMixed);
    const correctionId: string = (await post(consolidation + '/scopes', correctionIntent).then(ok)).value;
    const correction = consolidation + '/scopes/' + correctionId;
    const draft = await get(correction);
    assert.deepEqual([draft.scope.status, draft.scope.supersedesScopeVersionId, draft.scope.supersedesComponentId],
      ['DRAFT', scopeId, componentId]);
    assert.deepEqual(draft.components, []);
    assert.equal(draft.latestReport.value.state, 'NO_RUN');
    const oldPackage = { packageId: result.packageId, clientId, engagementId, ownershipPercent: '100', controlMethod: 'CONTROLLED',
      periodBasis: header.periodBasis, taxonomyVersion: header.taxonomyVersion, mappingVersion: header.mappingVersion };
    assert.ok(!draft.eligiblePackages.items.some((p: { packageId: string }) => p.packageId === oldPackage.packageId));
    const reused = await post(correction + '/components', oldPackage);
    assert.equal(reused.status, 400);
    assert.match((await reused.json()).message, /separately reviewed replacement package/i);
    assert.equal((await post(correction + '/approve', {}, reviewer)).status, 400);
    assert.equal((await post(correction + '/run', {})).status, 400);
    if (!positions.length) {
      // Correct the disclosure while retaining the exact approved underlying ledger and group amounts.
      const correctionApi = f.preparationOrigin + '/api/ui';
      const correctedBuild = await post(correctionApi + '/accounting/packages/builds', { ...buildRequest,
        supplementaryInformation: { ...buildRequest.supplementaryInformation, disclosures: [{ code: 'N1',
          response: 'Contributions exclude prior year subscriptions', notApplicable: false }] } }).then(ok);
      await f.processPackages(1);
      const completed = await get(correctionApi + '/engagements/' + engagementId + '/financial-package-builds/' + correctedBuild.value);
      assert.equal(completed.status, 'COMPLETED');
      const packageId: string = completed.packageId;
      assert.notEqual(packageId, result.packageId);
      const replacement = correctionApi + '/accounting/packages/' + packageId;
      const correctedPackage = await get(replacement);
      assert.notEqual(correctedPackage.supplementaryHash, detail.supplementaryHash);
      assert.deepEqual(correctedPackage.statementTotals, detail.statementTotals);
      const cash = replacement + '/cash-flow-source-review';
      await post(cash, { requestId: randomUUID(), decision: 'APPROVED', reason: 'Recheck cash movement sources',
        expectedPreviousReviewId: null, expectedLinkDigest: (await get(cash, reviewer)).linkDigest }, reviewer).then(ok);
      const pins = replacement + '/presentation/pins';
      const replacementDraft = await post(pins, { layoutVersionId: layout.layoutVersionId }).then(ok);
      const saved = pins + '/' + replacementDraft.revisionId;
      const render = async (url: string, body: object, formats: string[]) => {
        const response = post(url, body);
        for (const format of formats) {
          const ready = await Promise.race([queued(packageId), response]);
          if (ready instanceof Response) throw new Error(`Expected replacement ${format} job: ${ready.status} ${await ready.text()}`);
          assert.equal(ready.format, format);
          await f.render();
        }
        return response;
      };
      const disclosurePdf = await render(saved + '/artifacts', { format: 'pdf' }, ['pdf']);
      assert.equal(disclosurePdf.status, 200, await disclosurePdf.clone().text());
      assert.equal(Buffer.from(await disclosurePdf.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
      await post(saved + '/content-review', { requestId: randomUUID(), decision: 'APPROVED', expectedPreviousReviewId: null,
        expectedSnapshotSha256Hex: replacementDraft.snapshotSha256Hex, reason: 'Reviewed the corrected disclosure' }, reviewer).then(ok);
      const promoted = await render(saved + '/candidate', {}, ['pdf']).then(ok);
      const composition = (await render(pins + '/' + promoted.revisionId + '/composition', {}, ['docx', 'xlsx']).then(ok)).value;
      const option = (await get(correction)).eligiblePackages.items.find((p: { packageId: string }) => p.packageId === packageId);
      assert.ok(option);
      const pinned = (await post(correction + '/components', { ...oldPackage, packageId, periodBasis: option.periodBasis,
        taxonomyVersion: option.taxonomyVersion, mappingVersion: option.mappingVersion }).then(ok)).value;
      const approve = consolidation + '/components/' + pinned + '/approve';
      assert.equal((await post(approve, { expectedPartnerDecisionId: last.value }, reviewer)).status, 400);
      assert.equal((await post(correction + '/approve', {}, reviewer)).status, 400);
      const exact = { ...management, requestId: randomUUID(), presentationRevisionId: promoted.revisionId,
        presentationCompositionId: composition.id, compositionManifestDigest: composition.manifestDigest,
        evidenceReference: 'Management acknowledges the corrected disclosure' };
      const reviews = replacement + '/reviews';
      const accepted = await post(reviews, exact).then(ok);
      const reviewed = await post(reviews, after({ ...exact, stage: 'ACCOUNTING_REVIEW', evidenceMode: 'SIGNED_IN',
        evidenceReference: 'Accounting reviewed the corrected package' }, accepted.value), reviewer).then(ok);
      const partner = await post(reviews, after({ ...exact, stage: 'PARTNER_APPROVAL', evidenceMode: 'SIGNED_IN',
        evidenceReference: 'Partner approved the exact corrected package' }, reviewed.value), f.partner).then(ok);
      assert.notEqual(partner.value, last.value);
      assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'PACKAGE_DECISION_RECORDED',
        payload: { path: ['packageId'], equals: packageId } } }), 3);
      assert.equal((await post(approve, { expectedPartnerDecisionId: last.value }, reviewer)).status, 409);
      await post(approve, { expectedPartnerDecisionId: partner.value }, reviewer).then(ok);
      await post(correction + '/approve', {}, reviewer).then(ok);
      const correctedRunId = (await post(correction + '/run', {}).then(ok)).value;
      assert.notEqual(correctedRunId, runId);
      await post(consolidation + '/runs/' + correctedRunId + '/approve', {}, reviewer).then(ok);
      const correctedReport = (await get(correction)).latestReport.value;
      assert.equal(correctedReport.state, 'CURRENT_APPROVED');
      assert.notEqual(correctedReport.runHash, currentReport.runHash);
      const amounts = (report: typeof currentReport) => report.lines.map((line: { taxonomyCode: string; consolidatedAmount: string }) =>
        [line.taxonomyCode, line.consolidatedAmount]);
      assert.deepEqual(amounts(correctedReport), amounts(currentReport));
      const correctedArtifact = (await post(correction + '/deliverables/build', { runId: correctedRunId,
        expectedRunHash: correctedReport.runHash, expectedGroupRevision: 2, requestKey: randomUUID() }).then(ok)).value;
      const [correctedSource] = JSON.parse(correctedArtifact.deliverableJson).components;
      assert.deepEqual([correctedSource.packageId, correctedSource.partnerDecisionId, correctedSource.compositionId,
        correctedSource.compositionManifestDigest], [packageId, partner.value, composition.id, composition.manifestDigest]);
      assert.notEqual(correctedArtifact.deliverableSha256, built.deliverableSha256);
      const original = await fetch(artifactPath + '/download', { headers: reviewer });
      assert.equal(original.status, 200);
      assert.equal(await original.text(), built.deliverableJson);
    }
    assert.deepEqual((await get(workspace)).latestReport.value, currentReport);
    assert.deepEqual(await db.financialPackage.findUniqueOrThrow({ where: { id: result.packageId } }), retained);
  } finally {
    await db.roleGrant.update({ where: { id: sourceAccess.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
    if (renewalGrant) await db.roleGrant.update({ where: { id: renewalGrant.id }, data: { revokedAt: new Date(), revokedBy: fixtureUser } });
  }
  assert.equal(await item(), undefined);
  assert.equal((await get(selection, reviewer)).resolvedComponent.currentnessState, 'UNAVAILABLE');
  assert.equal((await post(consolidation + '/scopes', correctionIntent, reviewer)).status, 400,
    'retained component approval cannot replace current package access');
  for (const path of [artifactPath, artifactPath + '/download', deliveries + '/issued/download'])
    assert.equal((await fetch(path, { headers: reviewer })).status, 403);
  assert.equal((await get(artifactPath)).status, 'ARCHIVED');
  for (const endpoint of ['/intercompany-matches', '/intercompany-match-options'])
    assert.equal((await fetch(mixedPath + endpoint, { headers: reviewer })).status, 403);
  const restricted = await get(mixedPath, reviewer);
  assert.equal(restricted.intercompanyExceptions.available, false);
  assert.equal(restricted.intercompanyExceptions.value, null);
  assert.ok(!JSON.stringify(restricted).includes('IC-2029'));
  const hidden = (await get(workspace, reviewer)).latestReport.value;
  assert.equal(hidden.state, 'STALE');
  assert.deepEqual(hidden.lines, []);
  assert.equal(hidden.runHash, null);
  await componentBrowser(false, false, 'mixed-revoked');
  await componentBrowser(false, false, 'revoked');
  const entries = (await get(root, f.partner)).reviews;
  const sequence = [history[0].id, earlyReturn.value, corrected.value, approvedAccounting.value, approvedPartner.value,
    changes.value, renewed.value, checked.value, last.value];
  assert.deepEqual(entries.slice(1).map((entry: { id: string }) => entry.id), sequence);
  const storedChain = await db.packageDecision.findMany({ where: { packageId: result.packageId, compositionId: sealed.value.id },
    orderBy: { sequence: 'asc' }, select: { id: true, previousId: true } });
  assert.deepEqual(storedChain, sequence.map((id, index) => ({ id, previousId: sequence[index - 1] ?? null })));
  assert.equal(entries.at(-1).id, last.value);
  assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'PACKAGE_DECISION_RECORDED',
    payload: { path: ['packageId'], equals: result.packageId } } }), sequence.length + 1);
  await assert.rejects(db.packageDecision.delete({ where: { id: last.value } }));
  // C09 true external-source DRAFT readiness; not an authorization to close or reopen.
  const overview195=f.maintenanceBase+'/accounting/external-period-maintenance';
  const readiness195=f.maintenanceBase+'/accounting/clients/'+clientId+'/periods/'+periodId+'/readiness';
  const rollState269=(target:string=periodId, clientTarget:string=clientId)=>f.maintenanceBase+'/accounting/period-maintenance/clients/'+clientTarget+
    '/state?action=ROLL_FORWARD&periodId='+target;
  const denied195=async(url:string,headers:Record<string,string>,status:number,code:string)=>{
    const response=await fetch(url,{headers});
    assert.equal(response.status,status,await response.clone().text());
    assert.equal((await response.json()).code,code);
  };
  const beforePeriod195=await db.clientReportingPeriod.findUniqueOrThrow({where:{id:periodId}});
  assert.deepEqual([beforePeriod195.firmId,beforePeriod195.clientId,beforePeriod195.periodCode,beforePeriod195.status,beforePeriod195.priorPeriodId],
    [firmId,clientId,'2029','DRAFT',null]);
  const beforePackage195=await db.financialPackage.findUniqueOrThrow({where:{id:result.packageId},
    include:{build:{include:{mapping:{include:{decision:{include:{dataset:true}},review:true}}}}}});
  assert.ok(beforePackage195.build.mapping.review);
  assert.deepEqual([beforePackage195.build.mapping.decision.periodId,beforePackage195.build.mapping.decision.dataset.importState,
    beforePackage195.build.mapping.review.reviewedByUserId],[periodId,'SEALED',reviewerId]);
  assert.notEqual(beforePackage195.build.mapping.createdByUserId,beforePackage195.build.mapping.review.reviewedByUserId);
  const packageCount195=await db.financialPackage.count({where:{build:{firmId,clientId,mapping:{decision:{periodId,dataset:{periodId,bookId:null}}}}}});
  assert.ok(packageCount195>=1);
  await denied195(overview195,{},401,'session.unavailable');
  await denied195(overview195,reviewer,403,'scope.denied');
  await denied195(rollState269(),{},401,'session.unavailable');
  await denied195(rollState269(),reviewer,403,'scope.denied');
  const registerRead195=(engagementId:string|null)=>db.roleGrant.create({data:{firmId,clientId,engagementId,userId:reviewerId,
    capability:'NATIVE_EXTERNAL_PERIOD_READ',grantedBy:fixtureUser,reason:'Exact synthetic external reporting period readiness'}});
  const engRead195=await registerRead195(engagementId);
  try {
    await denied195(overview195,reviewer,403,'scope.denied');
    await denied195(readiness195,reviewer,403,'scope.denied');
    await denied195(rollState269(),reviewer,403,'scope.denied');
  } finally {
    await db.roleGrant.update({where:{id:engRead195.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
  }
  const clientRead195=await registerRead195(null);
  try {
    const overviewView195=await get(overview195,reviewer);
    assert.deepEqual([overviewView195.nativeExternalPeriodMaintenanceReadOnly,overviewView195.restatementsAvailable,overviewView195.restatements],
      [true,false,null]);
    const client195=await db.client.findUniqueOrThrow({where:{id:clientId}});
    assert.deepEqual(overviewView195.clients,[{id:clientId,name:client195.name}]);
    const exact195=overviewView195.periods.find((row:{id:string})=>row.id===periodId);
    assert.deepEqual(exact195,{id:periodId,clientId,clientName:client195.name,periodCode:beforePeriod195.periodCode,
      startDate:beforePeriod195.startDate.toISOString().slice(0,10),endDate:beforePeriod195.endDate.toISOString().slice(0,10),
      status:'DRAFT',revision:beforePeriod195.revision.toString(),priorPeriodCode:null});
    assert.ok(overviewView195.periods.every((p:{clientId:string})=>p.clientId===clientId));
    const ordered195=overviewView195.periods.map((p:{endDate:string})=>p.endDate);
    assert.deepEqual(ordered195,[...ordered195].sort().reverse());
    await denied195(overview195+'?clientId='+clientId,reviewer,400,'request.invalid');
    await denied195(readiness195.replace(clientId,randomUUID()),reviewer,403,'scope.denied');
    await denied195(readiness195.replace(periodId,randomUUID()),reviewer,403,'scope.denied');
    const proof195=await get(readiness195,reviewer);
    assert.deepEqual([proof195.nativeExternalPeriodMaintenanceReadOnly,proof195.clientId,proof195.periodId,proof195.periodCode,
      proof195.periodStatus,proof195.revision,proof195.readinessAssessmentAvailable,proof195.packageCount,proof195.canClose,proof195.canDecideClose,proof195.canReopen],
      [true,clientId,periodId,'2029','DRAFT',beforePeriod195.revision.toString(),false,packageCount195,false,false,false]);
    assert.ok(Array.isArray(proof195.blockers)&&proof195.blockers.length>0);
    assert.deepEqual(await get(readiness195,reviewer),proof195);
    const reconciliationBlocker195='reconciliations.unapproved';
    const hasReconciliationBlocker195=(view:{blockers:{code:string}[]})=>
      view.blockers.some(b=>b.code===reconciliationBlocker195);
    assert.equal(hasReconciliationBlocker195(proof195),false);
    const hiddenReconciliationSeat195=await db.engagement.create({data:{firmId,clientId,name:'Unassigned synthetic reconciliation',
      serviceRoute:'FinancialStatementAudit',serviceProfileId:'standard',
      periodStart:beforePeriod195.startDate,periodEnd:beforePeriod195.endDate}});
    const retained195={firmId,clientId,engagementId,periodId,area:'BANK',accountSelection:'001',
      asOfDate:beforePeriod195.endDate,agingBasis:'POSTING',agingBucketRuleVersion:'1',
      sourceTotal:'140.000000',glTotal:'140.000000',residual:'0.000000',sourceHash:'d'.repeat(64),
      status:'UNRECONCILED',revision:1n,inputGeneration:1n,createdByUserId:fixtureUser,createdAt:new Date()};
    await db.retainedReconciliation.createMany({data:[
      {...retained195,id:randomUUID(),engagementId:hiddenReconciliationSeat195.id},
      {...retained195,id:randomUUID(),asOfDate:beforePeriod195.startDate},
      {...retained195,id:randomUUID(),status:'APPROVED',reviewedAt:new Date(),reviewedByUserId:reviewerId},
    ]});
    assert.equal(hasReconciliationBlocker195(await get(readiness195,reviewer)),false);
    const visible195=await db.retainedReconciliation.create({data:{...retained195,id:randomUUID()}});
    const blockedReadiness195=await get(readiness195,reviewer);
    const overviewOnly195=randomUUID();
    await db.user.create({data:{id:overviewOnly195,email:overviewOnly195+'@example.invalid',role:'REVIEWER'}});
    await db.membership.create({data:{firmId,clientId,engagementId,userId:overviewOnly195,role:'REVIEWER'}});
    await db.roleGrant.createMany({data:[
      {firmId,clientId,engagementId:null,userId:overviewOnly195,capability:'NATIVE_EXTERNAL_PERIOD_READ',grantedBy:fixtureUser,reason:'Synthetic overview'},
      {firmId,clientId,engagementId,userId:overviewOnly195,capability:'ENGAGEMENT_READ',grantedBy:fixtureUser,reason:'Synthetic engagement only'},
      {firmId,clientId,engagementId,userId:overviewOnly195,capability:'ADJUSTMENT_POST',grantedBy:fixtureUser,reason:'Synthetic engagement only'},
    ]});
    const {createStaffSession,staffXsrfToken}=await import('@auditsphere/server');
    const onlyToken195=(await createStaffSession(overviewOnly195)).sessionToken;
    const onlyXsrf195=staffXsrfToken(onlyToken195);
    const hiddenFromOverview195=await get(readiness195,{
      cookie:'auditsphere_session='+onlyToken195+'; XSRF-TOKEN='+onlyXsrf195,'x-xsrf-token':onlyXsrf195,
    });
    assert.equal(hasReconciliationBlocker195(hiddenFromOverview195),false);
    assert.equal(hiddenFromOverview195.canClose,false);
    assert.deepEqual(blockedReadiness195.blockers.filter((b:{code:string})=>b.code===reconciliationBlocker195),[
      {code:reconciliationBlocker195,detail:'A visible period-end reconciliation for this reporting period has not been approved.'},
    ]);
    assert.deepEqual([blockedReadiness195.canClose,blockedReadiness195.canDecideClose,blockedReadiness195.canReopen,
      blockedReadiness195.readinessAssessmentAvailable,blockedReadiness195.revision],
      [false,false,false,false,beforePeriod195.revision.toString()]);
    assert.ok(blockedReadiness195.blockers.some((b:{code:string})=>b.code==='period.additional-checks-unavailable'));
    assert.equal(JSON.stringify(blockedReadiness195).includes(visible195.id),false);
    assert.deepEqual(await db.retainedReconciliation.findUniqueOrThrow({where:{id:visible195.id}}),visible195);
    // This original read can prove a real ineligible DRAFT and validated package identities, not closure.
    await denied195(rollState269(randomUUID()),reviewer,403,'scope.denied');
    await denied195(rollState269(periodId,randomUUID()),reviewer,403,'scope.denied');
    await denied195(rollState269().replace('ROLL_FORWARD','CREATE_RESTATEMENT'),reviewer,400,'request.invalid');
    await denied195(rollState269()+'&restatementId='+randomUUID(),reviewer,400,'request.invalid');
    const draftState269=await get(rollState269(),reviewer);
    assert.deepEqual([draftState269.nativeExternalPeriodMaintenanceReadOnly,draftState269.readinessAssessmentAvailable,
      draftState269.clientId,draftState269.periodId,draftState269.action,draftState269.restatementId,draftState269.canProceed,
      draftState269.periodStatus,draftState269.revision,draftState269.blockers],
      [true,false,clientId,periodId,'ROLL_FORWARD',null,false,'DRAFT','1',['A closed reporting period is required.']]);
    assert.match(draftState269.reviewBasis,/^[a-f0-9]{64}$/);
    assert.equal(Object.hasOwn(draftState269,'stateJson'),false);
    assert.deepEqual(draftState269.packages.find((x:{id:string})=>x.id===result.packageId),
      {id:result.packageId,calculationHash:beforePackage195.calculationHash,currency:beforePackage195.currency});
    assert.ok(draftState269.packages.every((x:{id:string;calculationHash:string;currency:string})=>
      /^[a-f0-9-]{36}$/.test(x.id)&&/^[a-f0-9]{64}$/.test(x.calculationHash)&&x.currency===beforePeriod195.currency));
    assert.deepEqual(await get(rollState269(),reviewer),draftState269);
    const noCandidate269=await db.clientReportingPeriod.findMany({
      where:{firmId,clientId,status:'DRAFT',id:{not:periodId},currency:beforePeriod195.currency,books:{none:{}}},take:5,
    });
    for(const period of noCandidate269){
      const count=await db.financialPackage.count({where:{build:{firmId,clientId,mapping:{decision:{periodId:period.id}}}}});
      if(!count){await denied195(rollState269(period.id),reviewer,409,'gate.blocked');break;}
    }
    if(process.env['RUN_NATIVE_EXTERNAL_PERIOD_MAINTENANCE_BROWSER']==='1'){
      await new Promise<void>((done,reject)=>{
        const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
          env:{...process.env,NATIVE_EXTERNAL_PERIOD_MAINTENANCE_ORIGIN:new URL(f.maintenanceBase).origin,
            NATIVE_EXTERNAL_PERIOD_MAINTENANCE_STAFF_COOKIE:reviewer.cookie,NATIVE_EXTERNAL_PERIOD_MAINTENANCE_CLIENT_ID:clientId,
            NATIVE_EXTERNAL_PERIOD_MAINTENANCE_PERIOD_ID:periodId,NATIVE_EXTERNAL_PERIOD_MAINTENANCE_PERIOD_CODE:'2029',
            NATIVE_EXTERNAL_PERIOD_MAINTENANCE_PACKAGE_COUNT:String(packageCount195),
            NATIVE_EXTERNAL_PERIOD_MAINTENANCE_PACKAGE_ID:result.packageId},stdio:'inherit',
        });
        child.once('error',reject);
        child.once('exit',code=>code===0?done():reject(new Error('Native read-only external-period browser verification failed.')));
      });
    }
    assert.deepEqual(await db.clientReportingPeriod.findUniqueOrThrow({where:{id:periodId}}),beforePeriod195);
    assert.deepEqual(await db.packageDecision.findMany({where:{packageId:result.packageId,compositionId:sealed.value.id},
      orderBy:{sequence:'asc'},select:{id:true,previousId:true}}),storedChain);
  } finally {
    await db.roleGrant.update({where:{id:clientRead195.id},data:{revokedAt:new Date(),revokedBy:fixtureUser}});
  }
  await denied195(overview195,reviewer,403,'scope.denied');
  await denied195(readiness195,reviewer,403,'scope.denied');
  await denied195(rollState269(),reviewer,403,'scope.denied');

  // Original presentation export, restricted to the exact current, already sealed and independently approved composition.
  const exactExport190=reviewedExport;
  const currentPin190=await db.statementPin.findUniqueOrThrow({where:{id:pinId}});
  const composed190=await db.statementComposition.findUniqueOrThrow({where:{id:sealed.value.id}});
  assert.equal(composed190.pinId,pinId);
  assert.equal(composed190.manifestDigest,expected);
  // A review-only assignment is not authority to export the current source package.
  assert.equal((await post(exactExport190,{format:'pdf',layoutVersionId:currentPin190.layoutId},reviewer)).status,403);
  const nRenders190=await db.statementRender.count({where:{pin:{packageId:result.packageId}}});
  const nArtifacts190=await db.statementArtifact.count({where:{pin:{packageId:result.packageId}}});
  const nCompositions190=await db.statementComposition.count({where:{pin:{packageId:result.packageId}}});
  const nDecisions190=await db.packageDecision.count({where:{packageId:result.packageId}});
  const ext190=[
    ['pdf','application/pdf','pdf'],['docx','application/vnd.openxmlformats-officedocument.wordprocessingml.document','word'],
    ['xlsx','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','excel'],
  ] as const;
  const witnessFiles:Parameters<typeof exerciseSyntheticRecovery>[1][number][]=[];
  for(const [format,contentType,manifestKey] of ext190){
    const artifact=await db.statementArtifact.findUniqueOrThrow({where:{pinId_format:{pinId,format}},include:{render:true}});
    assert.equal(artifact.render.state,'COMPLETED');
    const retained=artifact.render.bytes;
    assert.ok(retained);
    const hash=createHash('sha256').update(retained).digest('hex');
    assert.equal(hash,sealed.value[manifestKey+'Sha256Hex']);
    assert.equal(artifact.render.id,sealed.value[manifestKey+'ArtifactId']);
    const response=await post(exactExport190,{format,layoutVersionId:currentPin190.layoutId},xsrf);
    assert.equal(response.status,200,await (response.ok?Promise.resolve(''):response.clone().text()));
    assert.equal(response.headers.get('content-type'),contentType);
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.equal(response.headers.get('x-content-type-options'),'nosniff');
    assert.equal(response.headers.get('x-statement-presentation-sha256'),hash);
    assert.ok((response.headers.get('content-disposition')??'').includes('auditsphere-statement-presentation-'+result.packageId+'-'+pinId.replaceAll('-','')+'.'+format));
    const downloaded=Buffer.from(await response.arrayBuffer());
    assert.deepEqual(downloaded,Buffer.from(retained));
    witnessFiles.push({format,renderId:artifact.render.id,sha256:hash,bytes:downloaded});
  }
  // Pace the scale fixture before portal decisions and comparative publication.
  // Extra account and ledger pages consume the first request window.
  if (positions.length) await delay(Math.max(0, 61_000 - (performance.now() - intakeStarted)));
  await exerciseSyntheticRecovery({firmId,clientId,engagementId,packageId:result.packageId,decisionId:last.value,
    pinId,compositionId:sealed.value.id,compositionDigest:expected},witnessFiles);
  assert.equal((await post(exactExport190,{format:'zip',layoutVersionId:currentPin190.layoutId},xsrf)).status,400);
  const unknownLayout190=await post(exactExport190,{format:'pdf',layoutVersionId:randomUUID()},xsrf);
  assert.ok([403,409].includes(unknownLayout190.status),await unknownLayout190.clone().text());
  assert.equal((await post(exactExport190.replace(result.packageId,randomUUID()),
    {format:'pdf',layoutVersionId:currentPin190.layoutId},xsrf)).status,403);
  const csrf190=await fetch(exactExport190,{method:'POST',headers:{cookie:xsrf.cookie,
    'content-type':'application/json'},body:JSON.stringify({format:'pdf',layoutVersionId:currentPin190.layoutId})});
  assert.equal(csrf190.status,403);
  assert.equal(await db.statementRender.count({where:{pin:{packageId:result.packageId}}}),nRenders190);
  assert.equal(await db.statementArtifact.count({where:{pin:{packageId:result.packageId}}}),nArtifacts190);
  assert.equal(await db.statementComposition.count({where:{pin:{packageId:result.packageId}}}),nCompositions190);
  assert.equal(await db.packageDecision.count({where:{packageId:result.packageId}}),nDecisions190);
  await reviewBrowser(false);
  assert.equal(await db.statementRender.count({where:{pin:{packageId:result.packageId}}}),nRenders190);
  assert.equal(await db.packageDecision.count({where:{packageId:result.packageId}}),nDecisions190);

  const originalOrigin = process.env['WEB_ORIGIN'];
  process.env['WEB_ORIGIN'] = origin;
  try {
    assert.equal((await acknowledge({ ...acknowledgement, requestId: randomUUID() })).status, 409);
    assert.equal((await acknowledge(acknowledgement)).status, 200);
    const clientEmail = 'management@example.test';
    const manager = await participant(clientEmail);
    const colleague = await participant('another@example.test');
    const path = base + '/portal/accounting/packages/' + result.packageId;
    const readClient = (url = path, headers = manager.headers) => fetch(url, { headers }).then(ok);
    const command = (url: string, body: object, headers = manager.headers) => fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
    assert.equal((await fetch(path, { headers: reviewer })).status, 401);
    assert.equal((await fetch(root, { headers: manager.headers })).status, 401);
    assert.equal((await fetch(path.replace(result.packageId, randomUUID()), { headers: manager.headers })).status, 403);
    const view = await readClient();
    assert.equal(view.managementDecision, 'APPROVED');
    assert.equal(view.latestDecisionId, last.value);
    assert.equal(view.composition.compositionManifestDigest, expected);
    // 173 real candidate composition; current local consent is required for the workspace list, not the preexisting detail.
    {
      const termsVersion='SYN-173';
      const termsText='Synthetic statement workspace terms for isolated test 173.';
      const termsDigest=createHash('sha256').update(termsText,'utf8').digest('hex');
      const env={NATIVE_PORTAL_TERMS_VERSION:termsVersion,NATIVE_PORTAL_TERMS_TEXT:termsText,NATIVE_PORTAL_TERMS_SHA256:termsDigest};
      const before=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));
      const workspace=base+'/portal?page=0&pageSize=50&packagePage=0&packagePageSize=10';
      const terms=base+'/portal/first-sign-in';
      const consent=(headers=manager.headers)=>fetch(terms,{method:'POST',headers,
        body:JSON.stringify({acknowledged:true,termsDigest})});
      const refused=async(res:Response,status:number,code?:string)=>{
        assert.equal(res.status,status,await res.clone().text());
        if(code) assert.equal((await res.json()).code,code);
      };
      Object.assign(process.env,env);
      try {
        await refused(await fetch(workspace),401);
        await refused(await fetch(workspace,{headers:reviewer}),401);
        await refused(await fetch(workspace,{headers:manager.headers}),403,'scope.denied');
        assert.equal((await readClient()).composition.compositionManifestDigest,expected);
        const initialTerms=await fetch(terms,{headers:manager.headers}).then(ok);
        assert.deepEqual([initialTerms.available,initialTerms.completed,initialTerms.termsDigest],[true,false,termsDigest]);
        assert.deepEqual(await consent().then(ok),{value:true});
        assert.equal((await fetch(terms,{headers:manager.headers}).then(ok)).completed,true);
        const listing=await fetch(workspace,{headers:manager.headers});
        if(process.env['RUN_QUEUE_WINDOW']==='1'){
          // The independent queue-window fixture deliberately adds one hundred same-scope builds.
          // No partial package inventory may be exposed beyond the portal's scan ceiling.
          await refused(listing,409,'gate.blocked');
        }else{
          assert.equal(listing.headers.get('cache-control'),'no-store');
          const scoped=await ok(listing);
          assert.deepEqual([scoped.nativeValidatedPackagesOnly,scoped.engagementCount,scoped.packagePage,scoped.packagePageSize,
            scoped.firstSignIn.completed,scoped.firstSignIn.identityPath,scoped.firstSignIn.canComplete,scoped.pendingOnboarding,
            scoped.requests,scoped.hasMoreRequests],[true,1,0,10,true,'UNOBSERVED',false,null,null,null]);
          assert.match(scoped.asOfDateUtc,/^\d{4}-\d{2}-\d{2}$/);
          assert.equal(typeof scoped.hasMorePackages,'boolean');
          const pkg=scoped.packages.find((entry:{id:string})=>entry.id===result.packageId);
          assert.deepEqual(pkg,{id:result.packageId,framework,periodStart:'2029-01-01',periodEnd:'2029-12-31',currency:'QAR'});
          assert.ok(scoped.packages.every((entry:object)=>Object.keys(entry).sort().join(',')==='currency,framework,id,periodEnd,periodStart'));
          const remotePage=await fetch(workspace.replace('packagePage=0','packagePage=10000'),{headers:manager.headers}).then(ok);
          assert.deepEqual([remotePage.packagePage,remotePage.packages,remotePage.hasMorePackages],[10000,[],false]);
          assert.ok([400,403].includes((await fetch(workspace.replace('packagePageSize=10','packagePageSize=3'),
            {headers:manager.headers})).status));
          await refused(await fetch(workspace,{headers:colleague.headers}),403,'scope.denied');
          if(process.env['RUN_NATIVE_PORTAL_PACKAGE_WORKSPACE_BROWSER']==='1') {
            await new Promise<void>((done,reject)=>{
              const child=spawn(process.execPath,['scripts/run-node-test-tool.ts','playwright','--config','scripts/parity/visual.config.ts'],{
                env:{...process.env,NATIVE_PORTAL_PACKAGE_WORKSPACE_ORIGIN:origin,
                  NATIVE_PORTAL_PACKAGE_WORKSPACE_SESSION_COOKIE:manager.headers.cookie.split(';')[0],
                  NATIVE_PORTAL_PACKAGE_WORKSPACE_PACKAGE_ID:result.packageId,
                  NATIVE_PORTAL_PACKAGE_WORKSPACE_FRAMEWORK:framework},stdio:'inherit',
              });
              child.once('error',reject);
              child.once('exit',code=>code===0?done():reject(new Error('Native portal package workspace browser verification failed.')));
            });
          }
        }
        const receipt=await db.portalFirstSignInReceipt.findFirstOrThrow({
          where:{firmId,portalUserId:manager.access.portalUserId},include:{nativeConsent:true}});
        assert.deepEqual([receipt.membershipId,receipt.termsVersion,receipt.identityPath,receipt.nativeConsent?.termsDigest],
          [manager.access.id,termsVersion,'UNOBSERVED',termsDigest]);
      } finally {
        for(const [key,value] of Object.entries(before)) {
          if(value===undefined) delete process.env[key]; else process.env[key]=value;
        }
      }
    }
    assert.deepEqual(view.statementTotals, detail.statementTotals.map((line: { section: string; amount: string }) =>
      ({ statementSection: line.section, amount: line.amount })));
    assert.equal('reviews' in view || 'cashEvidence' in view || 'actorId' in view, false);
    const pdf = path + '/compositions/' + sealed.value.id + '/pdf';
    assert.equal((await command(pdf, {}, { ...manager.headers, origin: 'https://invalid.example' })).status, 401);
    assert.equal((await command(pdf, {}, { ...manager.headers, 'x-csrf-token': '' })).status, 401);
    assert.equal((await command(pdf.replace(sealed.value.id, randomUUID()), {})).status, 409);
    const downloaded = await command(pdf, {});
    assert.equal(downloaded.status, 200);
    assert.equal(downloaded.headers.get('x-statement-composition-pdf-sha256'), view.composition.pdfSha256Hex);
    assert.equal(downloaded.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), candidatePdf);
    const change = { reviewed: true, decision: 'CHANGES_REQUIRED', evidenceReference: 'Management correction', comment: '',
      requestId: randomUUID(), expectedHash: view.packageHash, expectedLatestDecisionId: last.value,
      presentationRevisionId: pinId, presentationCompositionId: sealed.value.id, compositionManifestDigest: expected };
    const receipt = path + '/decision-receipts/' + change.requestId;
    const action = path + '/decision';
    assert.equal((await readClient(receipt)).found, false);
    for (const invalid of [{ reviewed: false }, { expectedHash: '0'.repeat(64) }, { expectedLatestDecisionId: null },
      { presentationRevisionId: draft.revisionId }, { compositionManifestDigest: '0'.repeat(64) }, { presentationCompositionId: randomUUID() }])
      assert.equal((await command(action, { ...change, ...invalid })).status, 409);
    assert.equal((await command(action, { ...change, stage: 'PARTNER_APPROVAL' })).status, 400);
    const [written, replay] = await Promise.all([command(action, change).then(ok), command(action, change).then(ok)]);
    assert.deepEqual(written, replay);
    assert.equal((await command(action, { ...change, comment: 'wrong retry' })).status, 409);
    assert.equal((await readClient(receipt)).decisionId, written.value);
    const principal = await db.packageDecision.findUniqueOrThrow({ where: { id: written.value } });
    assert.equal(principal.actorId, null);
    assert.equal(principal.portalUserId, manager.access.portalUserId);
    assert.equal(principal.portalMembershipId, manager.access.id);
    assert.equal((await command(action, change, colleague.headers)).status, 409);
    assert.equal((await readClient(receipt, colleague.headers)).found, false);
    assert.equal((await readClient()).managementDecision, 'CHANGES_REQUIRED');
    assert.equal((await item()).nextAction, 'MANAGEMENT_APPROVAL');
    assert.equal(await db.auditEvent.count({ where: { engagementId, actorKind: 'PORTAL', actorId: manager.access.portalUserId,
      action: 'PACKAGE_DECISION_RECORDED' } }), 1);
    if (process.env['RUN_PORTAL_PACKAGE_BROWSER'] === '1') {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
          'scripts/parity/visual.config.ts', '--grep', 'Client reviews sealed package', '--output', 'dist/parity-client-package'],
        { env: { ...process.env, INTAKE_FIXTURE_ID: engagementId, INTAKE_FIXTURE_ORIGIN: origin,
          CLIENT_PACKAGE: result.packageId, CLIENT_FIXTURE_PASSWORD: manager.password, CLIENT_FIXTURE_KEY: manager.key }, stdio: 'inherit' });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? resolve() : reject(new Error('Portal package browser failed')));
      });
    } else {
      await command(action, { ...change, requestId: randomUUID(), decision: 'APPROVED', expectedLatestDecisionId: written.value }).then(ok);
    }
    assert.equal((await item()).nextAction, 'ACCOUNTING_REVIEW');
    assert.equal(await db.packageDecision.count({ where: { packageId: result.packageId, portalMembershipId: manager.access.id } }), 2);
    await db.portalMembership.update({ where: { id: manager.access.id }, data: { revokedAt: new Date() } });
    for (const url of [path, receipt]) assert.equal((await fetch(url, { headers: manager.headers })).status, 403);
    assert.equal((await command(pdf, {})).status, 403);
    assert.equal((await command(action, change)).status, 403);
  } finally {
    if (originalOrigin === undefined) delete process.env['WEB_ORIGIN'];
    else process.env['WEB_ORIGIN'] = originalOrigin;
  }
  const comparisonPackages = f.comparisonBase + '/accounting/packages';
  const comparisonEngagement = f.comparisonBase + '/engagements/' + engagementId;
  const options = (await get(comparisonEngagement + '/financial-package-inputs')).comparatives;
  const prior = options.find((p: { framework: string; periodEnd: string }) =>
    p.framework === 'IFRS' && p.periodEnd === '2025-12-31');
  assert.ok(prior);
  const compare = (packageId: string, policy = 'IFRS') => post(comparisonPackages + '/builds', {
    ...buildRequest, framework: policy, supplementaryInformation: { ...buildRequest.supplementaryInformation,
      comparative: { packageId, basis: 'AS_REPORTED', evidenceReference: 'Prior approved figures' } },
  });
  assert.equal((await compare(randomUUID())).status, 403);
  assert.equal((await compare(prior.id, framework)).status, 400);
  assert.equal((await compare(result.packageId, framework)).status, 400);
  const comparisonJob = await compare(prior.id).then(ok);
  await f.processPackages(1);
  const completed = await get(comparisonEngagement + '/financial-package-builds/' + comparisonJob.value);
  assert.equal(completed.status, 'COMPLETED');
  const compared = comparisonPackages + '/' + completed.packageId;
  const comparisonDetail = await get(compared);
  assert.equal(comparisonDetail.status, 'VALIDATED');
  assert.equal(comparisonDetail.comparativePackageId, prior.id);
  await post(compared + '/render', {}).then(ok);
  await f.processPackages(1);
  assert.ok(JSON.stringify((await get(compared)).artifact).includes('Comparative Package: ' + prior.id));
  const combined = await publishLayout('IFRS');
  const draftComparison = await get(compared + '/presentation?layoutVersionId=' + combined.layoutVersionId);
  assert.equal(draftComparison.header.priorPeriodEnd, prior.periodEnd);
  assert.equal(draftComparison.manifest.comparativePackageId, prior.id);
  assert.equal(draftComparison.manifest.comparativeCalculationHash, (await get(comparisonPackages + '/' + prior.id)).calculationHash);
  assert.equal(draftComparison.canPin, false);
  assert.equal((await post(compared + '/presentation/pins', { layoutVersionId: combined.layoutVersionId })).status, 409);
  assert.ok(draftComparison.checks.some((c: { code: string }) => c.code === 'PRIOR_TB_BALANCED'));
  const browserComparison = (approved: boolean) => new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
      'scripts/parity/visual.config.ts', '--grep', 'Review comparative package', '--output', 'dist/parity-comparative'],
    { env: { ...process.env, INTAKE_FIXTURE_ORIGIN: new URL(f.comparisonBase).origin,
      INTAKE_FIXTURE_ID: completed.packageId, PRIOR_PACKAGE: prior.id, COMPARATIVE_APPROVED: String(approved) }, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error('Comparative browser check failed')));
  });
  if (process.env['RUN_COMPARATIVE_BROWSER'] === '1') await browserComparison(false);
  const priorUrl = comparisonPackages + '/' + prior.id;
  const decideCash = async (url: string, decision: 'APPROVED' | 'RETURNED') => {
    const path = url + '/cash-flow-source-review';
    const state = await get(path, reviewer);
    await post(path, { requestId: randomUUID(), decision, reason: 'Independent comparative check',
      expectedPreviousReviewId: state.latestReviewId, expectedLinkDigest: state.linkDigest }, reviewer).then(ok);
  };
  const comparePins = compared + '/presentation/pins';
  const pinBoth = () => post(comparePins, { layoutVersionId: combined.layoutVersionId });
  assert.match(draftComparison.manifest.noteSourceManifestHash, /^[a-f0-9]{64}$/);
  await decideCash(priorUrl, 'RETURNED');
  await decideCash(compared, 'APPROVED');
  const listedForReview = async (id: string) => (await get(f.comparisonBase + '/accounting/reviews/page', reviewer)).items
    .some((entry: { packageId: string }) => entry.packageId === id);
  assert.equal(await listedForReview(completed.packageId), false);
  const clientComparison = base + '/portal/accounting/packages/' + completed.packageId;
  const readComparison = () => fetch(clientComparison, { headers: figures.headers });
  const act = (body: object) => fetch(clientComparison + '/decision', {
    method: 'POST', headers: figures.headers, body: JSON.stringify(body),
  });
  const consent = { ...acknowledgement, requestId: randomUUID(), expectedHash: comparisonDetail.calculationHash };
  assert.equal((await readComparison()).status, 400);
  process.env['WEB_ORIGIN'] = origin;
  try {
    assert.equal((await act(consent)).status, 400);
  } finally {
    if (originalOrigin === undefined) delete process.env['WEB_ORIGIN'];
    else process.env['WEB_ORIGIN'] = originalOrigin;
  }
  assert.equal((await pinBoth()).status, 409);
  await decideCash(priorUrl, 'APPROVED');
  assert.equal(await listedForReview(completed.packageId), true);
  const safe = await readComparison().then(ok);
  assert.equal(safe.packageHash, comparisonDetail.calculationHash);
  assert.equal(safe.composition, null);
  assert.equal(safe.managementDecision, 'PENDING');
  for (const hidden of [prior.id, 'Prior approved figures', 'AS_REPORTED', 'Independent comparative check',
    draftComparison.manifest.comparativeCalculationHash]) assert.equal(JSON.stringify(safe).includes(hidden), false);
  process.env['WEB_ORIGIN'] = origin;
  try {
    assert.equal((await act({ ...consent, expectedHash: detail.calculationHash })).status, 409);
    if (process.env['RUN_PORTAL_PACKAGE_BROWSER'] === '1') await acknowledgeInBrowser(completed.packageId);
    else await act(consent).then(ok);
    const decision = await db.packageDecision.findFirstOrThrow({ where: { packageId: completed.packageId } });
    assert.equal(decision.portalMembershipId, figures.access.id);
    assert.equal(decision.compositionId, null);
    assert.ok(decision.textRenderId);
    assert.equal((await readComparison().then(ok)).managementDecision, 'APPROVED');
  } finally {
    if (originalOrigin === undefined) delete process.env['WEB_ORIGIN'];
    else process.env['WEB_ORIGIN'] = originalOrigin;
  }
  const eligible = await get(compared + '/presentation');
  assert.equal(eligible.canPin, true);
  assert.notEqual(eligible.manifest.noteSourceManifestHash, draftComparison.manifest.noteSourceManifestHash);
  if (process.env['RUN_COMPARATIVE_BROWSER'] === '1') await browserComparison(true);
  const pinnedBoth = await pinBoth().then(ok);
  assert.equal((await pinBoth().then(ok)).revisionId, pinnedBoth.revisionId);
  const [summary] = await get(comparePins);
  assert.equal(summary.comparativePackageId, prior.id);
  assert.equal(summary.comparativeBasis, 'AS_REPORTED');
  assert.equal(summary.comparativeEvidenceReference, 'Prior approved figures');
  assert.equal(summary.sourceIsCurrent, true);
  const savedBoth = comparePins + '/' + pinnedBoth.revisionId;
  assert.deepEqual((await get(savedBoth)).manifest, eligible.manifest);
  const workbook = () => post(savedBoth + '/artifacts', { format: 'xlsx' });
  const pendingWorkbook = workbook();
  assert.equal((await queued(completed.packageId)).pinId, pinnedBoth.revisionId);
  await f.render();
  const exported = await pendingWorkbook;
  assert.equal(exported.status, 200);
  const originalBytes = Buffer.from(await exported.arrayBuffer());
  await decideCash(priorUrl, 'RETURNED');
  assert.equal((await readComparison()).status, 400);
  assert.equal(await listedForReview(completed.packageId), false);
  assert.equal((await get(comparePins))[0].sourceIsCurrent, false);
  assert.deepEqual(Buffer.from(await (await workbook()).arrayBuffer()), originalBytes);
  assert.equal((await post(savedBoth + '/artifacts', { format: 'docx' })).status, 409);
  assert.equal((await fetch(savedBoth, { headers: xsrf })).status, 409);
  await decideCash(priorUrl, 'APPROVED');
  assert.equal((await fetch(savedBoth, { headers: xsrf })).status, 409);
  assert.notEqual((await pinBoth().then(ok)).revisionId, pinnedBoth.revisionId);
  const signed = await db.packageDecision.findFirstOrThrow({ where: { packageId: completed.packageId,
    portalMembershipId: figures.access.id } });
  const comparisonReceipt = () => fetch(clientComparison + '/decision-receipts/' + signed.requestId, { headers: figures.headers });
  const confirmed = await comparisonReceipt().then(ok);
  assert.equal(confirmed.decisionId, signed.id);
  assert.equal(confirmed.packageHash, comparisonDetail.calculationHash);
  assert.equal(confirmed.presentationCompositionId, null);
  await db.portalMembership.update({ where: { id: figures.access.id }, data: { revokedAt: new Date() } });
  assert.equal((await readComparison()).status, 403);
  assert.equal((await comparisonReceipt()).status, 403);

  const nextYear = await prepareYear(f.comparisonBase, '2030', periodId);
  const twoYears = await post(comparisonPackages + '/builds', { ...nextYear.buildRequest,
    supplementaryInformation: { ...nextYear.buildRequest.supplementaryInformation,
      comparative: { packageId: result.packageId, basis: 'AS_REPORTED', evidenceReference: 'Prior complete statements' } },
  }).then(ok);
  await f.processPackages(1);
  const built = await get(comparisonEngagement + '/financial-package-builds/' + twoYears.value);
  assert.equal(built.status, 'COMPLETED');
  const both = comparisonPackages + '/' + built.packageId;
  assert.equal((await get(both)).status, 'VALIDATED');
  await decideCash(both, 'APPROVED');
  const sealComparison = async (both: string, packageId: string) => {
    const bothPins = both + '/presentation/pins';
    const bothDraft = await post(bothPins, { layoutVersionId: layout.layoutVersionId }).then(ok);
    const bothSaved = bothPins + '/' + bothDraft.revisionId;
    const bothSnapshot = await get(bothSaved);
    assert.deepEqual(bothSnapshot.checks.filter((c: { passed: boolean }) => !c.passed).map((c: { code: string }) => c.code),
      ['NOTE_CONTENT', 'EQUITY_SOURCE_LINEAGE']);
    const renderBoth = async (url: string, data: object, formats: string[]) => {
      const response = post(url, data);
      for (const format of formats) {
        const job = await Promise.race([queued(packageId), response]);
        if (job instanceof Response) throw new Error('Expected queued ' + format + ', got ' + job.status + ' ' +
          (await job.text()).slice(0, 180));
        assert.equal(job.format, format);
        await f.render();
      }
      return response;
    };
    assert.equal((await renderBoth(bothSaved + '/artifacts', { format: 'pdf' }, ['pdf'])).status, 200);
    await post(bothSaved + '/content-review', { requestId: randomUUID(), decision: 'APPROVED', expectedPreviousReviewId: null,
      expectedSnapshotSha256Hex: bothDraft.snapshotSha256Hex, reason: 'Reviewed both reporting periods' }, reviewer).then(ok);
    const successor = await renderBoth(bothSaved + '/candidate', {}, ['pdf']).then(ok);
    const bothCandidate = bothPins + '/' + successor.revisionId;
    const pairedSnapshot = await get(bothCandidate);
    assert.ok(pairedSnapshot.checks.every((c: { passed: boolean }) => c.passed));
    const composition = await renderBoth(bothCandidate + '/composition', {}, ['docx', 'xlsx']).then(ok);
    assert.ok(composition.value.id);
    return { successor, pairedSnapshot, composition, bothCandidate, bothDraft };
  };
  const { successor, pairedSnapshot, composition, bothDraft } = await sealComparison(both, built.packageId);
  assert.equal(pairedSnapshot.header.priorPeriodEnd, '2029-12-31');
  assert.equal(pairedSnapshot.header.currentPeriodEnd, '2030-12-31');
  type Row = { code: string; current: string | null; prior: string | null };
  const rows: Row[] = pairedSnapshot.statements.flatMap((statement: { rows: Row[] }) => statement.rows);
  for (const [code, now, then] of [['CASH', '280', '140'], ['INVESTMENT', '20', '10'],
    ['CF_BEGINNING_CASH', '140', '0'], ['CF_ENDING_CASH', '280', '140']]) {
    const row = rows.find(r => r.code === code);
    assert.deepEqual([row?.current, row?.prior], [now, then], code);
  }
  assert.equal(pairedSnapshot.manifest.comparativeBasis, 'AS_REPORTED');
  assert.equal(pairedSnapshot.manifest.comparativeEvidenceReference, 'Prior complete statements');
  const portalOrigin = new URL(f.comparisonBase).origin;
  process.env['WEB_ORIGIN'] = portalOrigin;
  try {
    const director = await participant('director@example.test');
    const headers = { ...director.headers, origin: portalOrigin };
    const path = f.comparisonBase + '/portal/accounting/packages/' + built.packageId;
    const read = () => fetch(path, { headers });
    const command = (url: string, body: object) => fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
    const view = await read().then(ok);
    assert.equal(view.managementDecision, 'PENDING');
    assert.equal(view.composition.presentationRevisionId, successor.revisionId);
    assert.equal(view.composition.compositionManifestDigest, composition.value.manifestDigest);
    const pdf = path + '/compositions/' + composition.value.id + '/pdf';
    const download = await command(pdf, {});
    assert.equal(download.status, 200);
    assert.equal(createHash('sha256').update(await download.bytes()).digest('hex'), composition.value.pdfSha256Hex);
    const approve = { ...acknowledgement, requestId: randomUUID(), expectedHash: view.packageHash,
      presentationRevisionId: successor.revisionId, presentationCompositionId: composition.value.id,
      compositionManifestDigest: composition.value.manifestDigest };
    assert.equal((await command(path + '/decision', { ...approve, presentationRevisionId: bothDraft.revisionId })).status, 409);
    if (process.env['RUN_SEALED_COMPARATIVE'] === '1') {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
          'scripts/parity/visual.config.ts', '--grep', 'Client reviews sealed package', '--output', 'dist/parity-sealed-comparative'],
        { env: { ...process.env, INTAKE_FIXTURE_ID: engagementId, INTAKE_FIXTURE_ORIGIN: portalOrigin,
          CLIENT_PACKAGE: built.packageId, CLIENT_FIXTURE_PASSWORD: director.password, CLIENT_FIXTURE_KEY: director.key, SEALED_COMPARATIVE: '1' }, stdio: 'inherit' });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? resolve() : reject(new Error('Comparative client browser failed')));
      });
    } else await command(path + '/decision', approve).then(ok);
    assert.equal((await read().then(ok)).managementDecision, 'APPROVED');
    const recorded = await db.packageDecision.findFirstOrThrow({ where: { packageId: built.packageId } });
    assert.equal(recorded.compositionId, composition.value.id);
    assert.equal(recorded.portalMembershipId, director.access.id);
    const receipt = await fetch(path + '/decision-receipts/' + recorded.requestId, { headers }).then(ok);
    assert.equal(receipt.compositionManifestDigest, composition.value.manifestDigest);
    await decideCash(comparisonPackages + '/' + result.packageId, 'RETURNED');
    assert.equal((await read()).status, 400);
    assert.equal((await command(pdf, {})).status, 400);
    await decideCash(comparisonPackages + '/' + result.packageId, 'APPROVED');
    assert.equal((await read()).status, 400);
    assert.equal((await command(pdf, {})).status, 400);
    assert.equal((await command(path + '/decision', { ...approve, requestId: randomUUID(),
      decision: 'CHANGES_REQUIRED', expectedLatestDecisionId: recorded.id })).status, 400);
    assert.equal(await db.packageDecision.count({ where: { packageId: built.packageId } }), 1);
  } finally {
    if (originalOrigin === undefined) delete process.env['WEB_ORIGIN'];
    else process.env['WEB_ORIGIN'] = originalOrigin;
  }

  const siblingId = randomUUID();
  await db.engagement.create({ data: { id: siblingId, firmId, clientId, name: 'Next audit', state: 'FIELDWORK_EXECUTION' } });
  const sibling = { firmId, clientId, engagementId: siblingId };
  await db.membership.createMany({ data: [
    { ...sibling, userId: fixtureUser, role: 'PREPARER' }, { ...sibling, userId: reviewerId, role: 'REVIEWER' },
  ] });
  const grant = { ...sibling, grantedBy: fixtureUser, reason: 'Sibling comparison fixture' };
  await db.roleGrant.createMany({ data: [
    { ...grant, userId: fixtureUser, capability: 'ADJUSTMENT_MANAGE' },
    { ...grant, userId: reviewerId, capability: 'ADJUSTMENT_POST' },
  ] });
  const siblingPackages = f.siblingBase + '/accounting/packages';
  const third = await prepareYear(f.siblingBase, '2031', nextYear.periodId, siblingId);
  const siblingRoot = f.siblingBase + '/engagements/' + siblingId;
  const optionsForSibling = async () => (await get(siblingRoot + '/financial-package-inputs')).comparatives
    .some((row: { id: string }) => row.id === built.packageId);
  const enqueue = (packageId: string, templateVersion: string) => post(siblingPackages + '/builds', {
    ...third.buildRequest, templateVersion, supplementaryInformation: { ...third.buildRequest.supplementaryInformation,
      comparative: { packageId, basis: 'AS_REPORTED', evidenceReference: 'Previous audit' } },
  });
  const status = (id: string) => get(siblingRoot + '/financial-package-builds/' + id);
  assert.ok(await optionsForSibling());
  assert.equal((await enqueue(result.packageId, 'unlinked')).status, 400);
  const crossJob = await enqueue(built.packageId, 'linked').then(ok);
  await f.processPackages(1);
  const cross = await status(crossJob.value);
  assert.equal(cross.status, 'COMPLETED');
  const url = siblingPackages + '/' + cross.packageId;
  assert.equal((await get(url)).comparativePackageId, built.packageId);
  await decideCash(url, 'APPROVED');
  const controlJob = await post(siblingPackages + '/builds', third.buildRequest).then(ok);
  await f.processPackages(1);
  const control = await status(controlJob.value);
  assert.equal(control.status, 'COMPLETED');
  const controlUrl = siblingPackages + '/' + control.packageId;
  await decideCash(controlUrl, 'APPROVED');
  const paired = await sealComparison(url, cross.packageId);
  assert.equal(paired.successor.comparativePackageId, built.packageId);
  const savedPdf = () => post(paired.bothCandidate + '/artifacts', { format: 'pdf' });
  assert.equal((await savedPdf()).status, 200);
  await post(url + '/render', {}).then(ok);
  await f.processPackages(1);
  const textFile = () => post(url + '/artifact', { artifactVersion: 'financial-package-text.v1' });
  assert.equal((await textFile()).status, 200);

  const siblingOrigin = new URL(f.siblingBase).origin;
  process.env['WEB_ORIGIN'] = siblingOrigin;
  try {
    const clientActor = await participant('sibling@example.test');
    const headers = { ...clientActor.headers, origin: siblingOrigin };
    const path = f.siblingBase + '/portal/accounting/packages/' + cross.packageId;
    const read = () => fetch(path, { headers });
    const pdf = () => fetch(path + '/compositions/' + paired.composition.value.id + '/pdf', { method: 'POST', headers, body: '{}' });
    assert.equal((await read()).status, 403);
    const access = await db.portalMembership.create({ data: { ...sibling, portalUserId: clientActor.access.portalUserId,
      advanceClearedAt: new Date() } });
    const view = await read().then(ok);
    assert.equal(view.composition.compositionManifestDigest, paired.composition.value.manifestDigest);
    const file = await pdf();
    assert.equal(file.status, 200);
    assert.equal(createHash('sha256').update(await file.bytes()).digest('hex'), view.composition.pdfSha256Hex);
    await db.portalMembership.update({ where: { id: clientActor.access.id }, data: { revokedAt: new Date() } });
    assert.equal((await read()).status, 403);
    assert.equal((await pdf()).status, 403);
    const single = await fetch(path.replace(cross.packageId, control.packageId), { headers }).then(ok);
    assert.equal(single.packageId, control.packageId);
    const decision = await fetch(path + '/decision', { method: 'POST', headers, body: JSON.stringify({
      ...acknowledgement, requestId: randomUUID(), expectedHash: view.packageHash,
      presentationRevisionId: paired.successor.revisionId, presentationCompositionId: paired.composition.value.id,
      compositionManifestDigest: paired.composition.value.manifestDigest,
    }) });
    assert.equal(decision.status, 403);
    assert.equal(await db.packageDecision.count({ where: { packageId: cross.packageId } }), 0);
    assert.equal((await db.portalMembership.findUniqueOrThrow({ where: { id: access.id } })).revokedAt, null);
  } finally {
    if (originalOrigin === undefined) delete process.env['WEB_ORIGIN'];
    else process.env['WEB_ORIGIN'] = originalOrigin;
  }

  const browserAccess = (revoked: boolean) => new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config',
      'scripts/parity/visual.config.ts', '--grep', 'Sibling package access', '--output', 'dist/parity-sibling'],
    { env: { ...process.env, INTAKE_FIXTURE_ID: cross.packageId, INTAKE_FIXTURE_ORIGIN: siblingOrigin,
      SIBLING_PRIOR: built.packageId, SIBLING_REVOKED: String(revoked) }, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error('Sibling browser check failed')));
  });
  if (process.env['RUN_SIBLING_BROWSER'] === '1') await browserAccess(false);
  const siblingApproval = { ...management, requestId: randomUUID(), evidenceReference: 'Signed management acknowledgement 2031',
    presentationRevisionId: paired.successor.revisionId, presentationCompositionId: paired.composition.value.id,
    compositionManifestDigest: paired.composition.value.manifestDigest };
  const replayApproval = () => post(url + '/reviews', siblingApproval);
  const acceptedApproval = await replayApproval().then(ok);
  assert.deepEqual(await replayApproval().then(ok), acceptedApproval);
  const pending = await enqueue(built.packageId, 'before-recall').then(ok);
  const recall = { revokedAt: new Date(), revokedBy: fixtureUser };
  await db.roleGrant.updateMany({ where: { firmId, clientId, engagementId, userId: fixtureUser,
    capability: 'ADJUSTMENT_MANAGE', revokedAt: null }, data: recall });
  await f.processPackages(1);
  const stopped = await status(pending.value);
  assert.equal(stopped.status, 'AUTHORIZATION_BLOCKED');
  assert.equal(stopped.packageId, null);
  assert.equal(await optionsForSibling(), false);
  assert.equal((await enqueue(built.packageId, 'after-recall')).status, 403);
  for (const path of [url, url + '/presentation', url + '/presentation/pins', paired.bothCandidate])
    assert.equal((await fetch(path, { headers: xsrf })).status, 403);
  // The original actor can recover only the recorded ID under current engagement authority.
  assert.deepEqual(await replayApproval().then(ok), { value: acceptedApproval.value });
  assert.equal((await post(url + '/reviews', { ...siblingApproval, comment: 'Changed intent' })).status, 409);
  assert.equal((await post(url + '/reviews', siblingApproval, reviewer)).status, 409);
  assert.equal((await post(url + '/reviews', { ...siblingApproval, requestId: randomUUID(),
    expectedLatestDecisionId: acceptedApproval.value, decision: 'CHANGES_REQUIRED' })).status, 403);
  assert.deepEqual(await db.packageDecision.findMany({ where: { packageId: cross.packageId }, select: { id: true } }),
    [{ id: acceptedApproval.value }]);
  assert.equal((await savedPdf()).status, 403);
  assert.equal((await textFile()).status, 403);
  assert.equal((await get(url, reviewer)).comparativePackageId, built.packageId);
  assert.equal((await get(controlUrl)).id, control.packageId);
  if (process.env['RUN_SIBLING_BROWSER'] === '1') await browserAccess(true);
  assert.equal(await listedForReview(cross.packageId), true);
  await db.roleGrant.updateMany({ where: { firmId, clientId, engagementId, userId: reviewerId,
    capability: 'ADJUSTMENT_POST', revokedAt: null }, data: recall });
  assert.equal(await listedForReview(cross.packageId), false);
  assert.equal(await listedForReview(control.packageId), true);
  const controlReview = controlUrl + '/cash-flow-source-review';
  const stateBeforeRecall = await get(controlReview, reviewer);
  await db.roleGrant.updateMany({ where: { ...sibling, userId: reviewerId, capability: 'ADJUSTMENT_POST' }, data: recall });
  await db.roleGrant.create({ data: { ...grant, userId: reviewerId, capability: 'ADJUSTMENT_POST',
    grantedAt: new Date(Date.now() + 3_600_000) } });
  assert.equal((await fetch(controlReview, { headers: reviewer })).status, 403);
  assert.equal((await post(controlReview, { requestId: randomUUID(), decision: 'RETURNED', reason: 'Premature review',
    expectedPreviousReviewId: stateBeforeRecall.latestReviewId, expectedLinkDigest: stateBeforeRecall.linkDigest }, reviewer)).status, 403);
  assert.equal((await get(controlReview)).latestReviewId, stateBeforeRecall.latestReviewId);
  await db.roleGrant.updateMany({ where: sibling, data: recall });
  assert.equal((await replayApproval()).status, 403);
}

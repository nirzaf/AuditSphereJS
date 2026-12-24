import { createHash, randomUUID } from 'node:crypto';
import type { db as Database } from '@auditsphere/server';

type Scope = { firmId: string; clientId: string; engagementId: string };
type People = { partnerId: string; preparerId: string; reviewerId: string };
const sha256 = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const HOUR = 3_600_000;

/**
 * What management gives before a report is signed (docs/parity D-P90): approved statements and a signed letter the Partner checked.
 * For suites about something else, as the database owner. whole-audit.integration.ts makes both through the application.
 */
export async function seedManagementEvidence(db: typeof Database, scope: Scope, people: People, only: { statements?: boolean; letter?: boolean; letterDate?: Date } = {}) {
  const { statements = true, letter = true } = only;
  const client = await seedClientContact(db, scope);
  if (statements) await approveStatements(db, scope, people, client);
  if (letter) await signLetter(db, scope, people, client, only.letterDate);
}

type Contact = { portalUserId: string; membershipId: string; sessionId: string; receiptId: string };
async function seedClientContact(db: typeof Database, scope: Scope): Promise<Contact> {
  const portalUserId = randomUUID(), membershipId = randomUUID(), sessionId = randomUUID(), oldSessionId = randomUUID(), receiptId = randomUUID();
  const session = { portalUserId, csrfHash: sha256(randomUUID()), expiresAt: new Date(Date.now() + HOUR) };
  await db.$transaction(async tx => {
    await tx.portalUser.create({ data: { id: portalUserId, email: `management-${portalUserId}@client.test`, passwordHash: 'synthetic', mustChangePassword: false } });
    await tx.portalMembership.create({ data: { id: membershipId, portalUserId, ...scope, version: 1, advanceClearedAt: new Date(Date.now() - 2 * HOUR) } });
    await tx.portalSession.createMany({ data: [
      { ...session, id: oldSessionId, tokenHash: sha256(randomUUID()), mustChangePassword: true, revokedAt: new Date() },
      { ...session, id: sessionId, tokenHash: sha256(randomUUID()), mustChangePassword: false },
    ] });
    await tx.nativePortalPasswordRotation.create({ data: { portalUserId, oldSessionId, newSessionId: sessionId } });
    await tx.portalFirstSignInReceipt.create({ data: { id: receiptId, ...scope, portalUserId, membershipId, termsVersion: 'v1' } });
    await tx.nativePortalTermsConsent.create({ data: { receiptId, portalUserId, portalSessionId: sessionId, membershipVersion: 1, termsDigest: '1'.repeat(64) } });
  });
  return { portalUserId, membershipId, sessionId, receiptId };
}

async function buildStatements(db: typeof Database, scope: Scope, { partnerId, preparerId, reviewerId }: People) {
  const { firmId, clientId } = scope, at = new Date(Date.now() - 2 * HOUR), hash = (letter: string) => letter.repeat(64);
  const periodId = randomUUID(), chartId = randomUUID(), datasetId = randomUUID(), decisionId = randomUUID(), mappingId = randomUUID(), planId = randomUUID(), packageId = randomUUID();
  const validate = randomUUID(), build = randomUUID(), code = `S${periodId.slice(0, 6)}`;
  const taxonomy = await db.taxonomyVersion.create({ data: { firmId, name: `seed-${periodId.slice(0, 8)}`, version: 1, createdBy: preparerId, lines: { create: [
    { code: '100', label: 'Cash', statementSection: 'ASSETS', sortOrder: 0 }, { code: '400', label: 'Revenue', statementSection: 'INCOME', sortOrder: 1 }] } } });
  await db.taxonomyVersion.update({ where: { id: taxonomy.id }, data: { status: 'APPROVED', approvedBy: partnerId, approvedAt: at } });
  await db.clientReportingPeriod.create({ data: { id: periodId, firmId, clientId, periodCode: code, startDate: new Date('2026-01-01'), endDate: new Date('2026-12-31'),
    currency: 'QAR', basis: 'ACCRUAL', status: 'DRAFT', createdByUserId: partnerId, createdAt: at } });
  const { _max } = await db.clientLedgerChart.aggregate({ where: { firmId, clientId }, _max: { version: true } });
  await db.clientLedgerChart.create({ data: { id: chartId, firmId, clientId, version: (_max.version ?? 0) + 1, sourceScope: code, effectiveFrom: new Date('2026-01-01'), status: 'DRAFT',
    createdByUserId: preparerId, createdAt: at } });
  await db.clientLedgerAccount.create({ data: { id: randomUUID(), firmId, clientId, chartId, stableIdentity: '100', accountCode: '100', accountName: 'Cash', accountType: 'ASSET',
    normalBalance: 'DEBIT', isPosting: true, status: 'ACTIVE', createdByUserId: preparerId, createdAt: at } });
  await db.clientLedgerChart.update({ where: { id: chartId }, data: { status: 'APPROVED', publishedAt: at, publishedByUserId: partnerId, publicationDigest: sha256(chartId) } });
  await db.backgroundOperation.createMany({ data: [{ id: validate, ...scope, type: 'ValidateTrialBalance.v1', state: 'QUEUED' }, { id: build, ...scope, type: 'BuildFinancialPackage.v1', state: 'QUEUED' }] });
  await db.$transaction(async tx => {
    const canonicalCsv = 'code,name,amount\n100,Cash,100000\n400,Revenue,-100000\n', file = sha256(canonicalCsv);
    await tx.periodDataset.create({ data: { id: datasetId, ...scope, periodId, operationId: validate, sourceFileSha256: file, rawFileSha256Hex: file, normalizedDatasetDigest: hash('b'),
      digestVersion: 'tb-csv-normalized.v3', sourceLayout: 'SIGNED_NET', importProfileVersion: 'tb-signed-net.v1', reviewRevision: hash('c'), periodRevision: hash('d'), importState: 'LOADING',
      canonicalCsv, formulaEvidence: [], currency: 'QAR', rowCount: 2, importedAt: at, importedByUserId: preparerId } });
    await tx.periodDatasetRow.createMany({ data: [['100', 'Cash', '100000.000000'], ['400', 'Revenue', '-100000.000000']].map(([accountCode, accountName, amount], line) =>
      ({ id: randomUUID(), datasetId, sourceLine: line + 2, entity: 'MAIN', accountCode: accountCode!, accountName: accountName!, amount: amount!, currency: 'QAR' })) });
    await tx.periodDataset.update({ where: { id: datasetId }, data: { importState: 'SEALED' } });
  });
  await db.backgroundOperation.update({ where: { id: validate }, data: { state: 'COMPLETED', completedAt: at,
    result: { datasetId, revision: '1', digest: hash('b'), validationStatus: 'Accepted', balanced: true } } });
  const last = await db.periodSourceDecision.aggregate({ where: { firmId, clientId }, _max: { generation: true } });
  await db.periodSourceDecision.create({ data: { id: decisionId, ...scope, datasetId, periodId, currency: 'QAR', entity: 'MAIN', sourceIdentityHash: hash('b'), reviewRevision: hash('c'),
    evidenceReference: 'TB-2026', acceptedByUserId: partnerId, generation: (last._max.generation ?? 0n) + 1n, createdAt: at } });
  await db.$transaction(async tx => {
    const versions = await tx.periodMapping.aggregate({ where: { firmId, clientId }, _max: { version: true } });
    await tx.periodMapping.create({ data: { id: mappingId, ...scope, decisionId, allocationCount: 2, chartId, taxonomyId: taxonomy.id, version: (versions._max.version ?? 0) + 1, generation: 1n,
      requestId: randomUUID(), requestHash: sha256(mappingId), reviewRevision: hash('c'), createdByUserId: preparerId, createdAt: at } });
    await tx.periodMappingAllocation.createMany({ data: [['100', 'ASSETS'], ['400', 'INCOME']].map(([account, statementSection]) =>
      ({ mappingId, sourceAccountCode: account!, destinationCode: account!, statementSection: statementSection!, fraction: '1.000000', rationale: 'Seed', residualPolicy: 'LAST_DESTINATION' })) });
  });
  // A suite with two people on the team: the Partner reviews what the other one prepared.
  await db.periodMappingReview.create({ data: { mappingId, reviewedByUserId: reviewerId === preparerId ? partnerId : reviewerId, reviewedAt: at, reviewRevision: hash('c') } });
  const command = { ...scope, actorId: preparerId, actorEpoch: '1', reviewBasis: hash('c'), createdAt: at };
  await db.adjustmentPlan.create({ data: { ...command, id: planId, requestId: randomUUID(), requestHash: sha256(planId), reason: 'Final plan', evidenceReference: 'PLAN-1', decisionId, members: [] } });
  await db.adjustedSnapshot.create({ data: { ...command, id: randomUUID(), requestId: randomUUID(), requestHash: sha256(`${planId}|final`), reason: 'Snapshot', evidenceReference: 'SNAP-1', planId,
    membershipDigest: hash('f'), resultHash: sha256('100|100000.000000\n400|-100000.000000'), debits: '100000.000000', credits: '100000.000000', appliedCount: 0,
    balances: [{ accountCode: '100', amount: '100000.000000' }, { accountCode: '400', amount: '-100000.000000' }] } });
  await db.financialPackageBuild.create({ data: { operationId: build, ...scope, actorId: preparerId, mappingId, planId, generation: 1n, requestHash: sha256(packageId),
    request: { mappingVersionId: mappingId, adjustmentPlanId: planId, framework: 'IFRS', periodStart: '2026-01-01', periodEnd: '2026-12-31', templateVersion: 1 } } });
  const calculationHash = sha256(`${packageId}|calculation`);
  await db.$transaction(async tx => {
    await tx.financialPackage.create({ data: { id: packageId, operationId: build, calculationHash, currency: 'QAR', lines: [{ lineCode: '100', amount: '100000.000000' }],
      statementTotals: [{ section: 'ASSETS', amount: '100000.000000' }], validations: [{ code: 'TRIAL_BALANCE', status: 'PASSED' }], cashFlow: [] } });
    await tx.backgroundOperation.update({ where: { id: build }, data: { state: 'COMPLETED', completedAt: at, result: { id: packageId, calculationHash } } });
  });
  return packageId;
}

/** The database accepts a trial balance only while the work is open. */
async function duringFieldwork<T>(db: typeof Database, id: string, run: () => Promise<T>) {
  const { state } = await db.engagement.findUniqueOrThrow({ where: { id }, select: { state: true } });
  await db.engagement.update({ where: { id }, data: { state: 'FIELDWORK_EXECUTION' } });
  try { return await run(); } finally { await db.engagement.update({ where: { id }, data: { state } }); }
}

async function approveStatements(db: typeof Database, scope: Scope, people: People, { portalUserId, membershipId }: Contact) {
  const packageId = (await db.financialPackage.findFirst({ where: { build: scope }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } }))?.id ??
    await duringFieldwork(db, scope.engagementId, () => buildStatements(db, scope, people));
  const textRenderId = randomUUID(), bytes = Buffer.from('Final financial statements', 'utf8');
  await db.packageTextRender.create({ data: { id: textRenderId, packageId, actorId: people.partnerId, version: 'financial-package-text.v1', state: 'QUEUED' } });
  await db.packageTextRender.update({ where: { id: textRenderId }, data: { state: 'COMPLETED', bytes, digest: sha256(bytes), finishedAt: new Date() } });
  await db.packageDecision.create({ data: { id: randomUUID(), packageId, textRenderId, portalUserId, portalMembershipId: membershipId, requestId: randomUUID(), requestHash: sha256(textRenderId),
    sequence: 1, stage: 'MANAGEMENT_APPROVAL', decision: 'APPROVED', evidenceMode: 'SIGNED_IN', evidenceReference: 'Board approval', comment: '' } });
}

async function signLetter(db: typeof Database, scope: Scope, { partnerId, reviewerId }: People, contact: Contact, artifactDate = new Date('2026-12-18')) {
  const { portalUserId, membershipId, sessionId, receiptId } = contact;
  const { id: activationId } = await db.engagementActivation.findFirst({ where: scope, select: { id: true } }) ?? await activate(db, scope, partnerId);
  const policyId = randomUUID(), mandateId = randomUUID(), draftId = randomUUID(), disclosureId = randomUUID(), acknowledgementId = randomUUID(), scanPolicyId = randomUUID(), scanId = randomUUID(), verificationId = randomUUID();
  const valid = { validFrom: new Date(Date.now() - HOUR), validUntil: new Date(Date.now() + 24 * HOUR) };
  const templateText = JSON.stringify([{ heading: 'Representations', paragraphs: ['We gave you all information and access, and every transaction is recorded in the financial statements.'] }]);
  const authorityStatement = 'General manager according to the commercial registration on file.', authority = sha256(authorityStatement);
  const content = Buffer.alloc(240, 0x44), letterSha256 = sha256(content), scan = Buffer.from(`%PDF-1.7\n${scanId}\n%%EOF\n`), scanSha256 = sha256(scan), sourceDigest = '4'.repeat(64);
  const actor = { actorSessionId: randomUUID(), actorEpoch: 0n }, at = new Date(Date.now() - HOUR);
  const { _max } = await db.nativeRepresentationDraft.aggregate({ where: scope, _max: { version: true } }), version = (_max.version ?? 0) + 1;
  await db.nativeRepresentationPolicy.create({ data: { ...scope, ...valid, id: policyId, activationId, templateText, templateSha256: sha256(templateText), templateVersion: `REPRESENTATION-V${version}`,
    approvalReference: 'APPROVED-BY-SHARING', approvalEvidenceSha256: '2'.repeat(64), authoredByUserId: reviewerId } });
  await db.nativeRepresentationMandate.create({ data: { ...scope, ...valid, id: mandateId, policyId, membershipId, membershipVersion: 1, portalUserId, termsReceiptId: receiptId, termsDigest: '1'.repeat(64),
    authorityReference: 'STATED-IN-FILE', authorityEvidenceSha256: authority, authorityStatement, signatoryName: 'Salma Al Kuwari', signatoryPosition: 'General manager' } });
  await db.nativeRepresentationScanPolicy.create({ data: { ...scope, ...valid, id: scanPolicyId, representationPolicyId: policyId, mandateId, authorizedSignatory: 'Salma Al Kuwari', signatoryAuthorityDigest: authority } });
  await db.nativeRepresentationDraft.create({ data: { ...scope, ...actor, id: draftId, policyId, activationId, version, artifactDate, templateSha256: sha256(templateText), sourceDigest, sourceModel: { title: 'Representation letter' },
    artifactSha256: letterSha256, content, fileName: `representation-letter-${draftId}-v${version}.docx`, actorUserId: reviewerId, requestId: draftId, reviewBasis: '5'.repeat(64), requestHash: '6'.repeat(64), receipt: { draftId }, createdAt: at } });
  await db.nativeRepresentationDisclosure.create({ data: { ...scope, ...actor, id: disclosureId, draftId, mandateId, membershipId, membershipVersion: 1, portalUserId, termsReceiptId: receiptId, artifactSha256: letterSha256, sourceDigest,
    actorUserId: partnerId, requestId: disclosureId, reviewBasis: '7'.repeat(64), requestHash: '8'.repeat(64), receipt: { disclosureId }, createdAt: at } });
  await db.nativeRepresentationAcknowledgement.create({ data: { ...scope, id: acknowledgementId, reviewId: disclosureId, portalUserId, portalSessionId: sessionId, artifactSha256: letterSha256, reviewed: true, createdAt: at } });
  await db.nativeRepresentationScan.create({ data: { ...scope, id: scanId, policyId: scanPolicyId, deliverableId: draftId, reviewId: disclosureId, acknowledgementId, mandateId, membershipId, membershipVersion: 1, consentReceiptId: receiptId,
    actorPortalUserId: portalUserId, actorPortalSessionId: sessionId, letterSha256, sourceDigest, scanSha256, signatory: 'Salma Al Kuwari', content: scan, uploadedAt: at } });
  await db.nativeRepresentationScanVerification.create({ data: { ...scope, ...actor, id: verificationId, scanId, policyId: scanPolicyId, assignmentId: await leadAssignment(db, scope, partnerId), actorUserId: partnerId, letterSha256, scanSha256,
    signatoryAuthorityDigest: authority, reason: 'Signature, person and pages checked', reviewed: true, verifiedAt: new Date(), receipt: { verificationId } } });
}

async function leadAssignment(db: typeof Database, scope: Scope, partnerId: string) {
  const where = { ...scope, userId: partnerId, staffingLevel: 'ENGAGEMENT_PARTNER' };
  return (await db.engagementStaffAssignment.findFirstOrThrow({ where, orderBy: { assignedAt: 'desc' }, select: { id: true } })).id;
}

async function activate(db: typeof Database, scope: Scope, partnerId: string) {
  const at = new Date(Date.now() - 2 * HOUR), acceptanceDecisionId = randomUUID();
  await db.clientAcceptanceDecision.create({ data: { id: acceptanceDecisionId, ...scope, decision: 'Accepted', serviceRoute: 'FinancialStatementAudit', generation: 1n, path: 'NEW_CLIENT', rationale: 'Accepted',
    evaluationTemplateVersion: 'CE-1.1', evaluationSnapshotDigest: 'c'.repeat(64), decidedByUserId: partnerId, decidedAt: at } });
  return db.engagementActivation.create({ data: { id: randomUUID(), ...scope, actorId: partnerId, actorGeneration: '1', requestId: randomUUID(), requestHash: 'd'.repeat(64), reviewBasis: 'e'.repeat(64), acceptanceDecisionId,
    acceptancePath: 'NEW_CLIENT', clientGeneration: 1n, engagementGeneration: 1, resultGeneration: 2, activatedAt: at, evidence: {} }, select: { id: true } });
}

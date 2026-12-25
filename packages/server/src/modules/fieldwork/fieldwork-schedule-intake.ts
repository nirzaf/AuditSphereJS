import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { hasCapability, type Scope } from '../../platform/authorization.js';
import { Decimal6 } from '../../platform/decimal6.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { retrieveBytes } from '../../platform/storage.js';
import { requireAssemblyWindow } from './assembly-window.js';
import { UiError } from '../../platform/ui-errors.js';
import {
  AUDIT_SCHEDULE_CSV_PROFILE,
  AuditScheduleCsvError,
  discoverAuditScheduleHeaders,
  parseAuditScheduleCsv,
} from './audit-schedule-csv.js';

const uuid = z.uuid().toLowerCase().refine((v) => v !== '00000000-0000-0000-0000-000000000000');
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const isoDate = z.iso.date();
const positiveLong = z.string().regex(/^[1-9][0-9]{0,18}$/);
const nonNegIntStr = z.string().regex(/^(0|[1-9][0-9]{0,6})$/).transform(Number);
const limitStr = (max: number, fallback: number) =>
  z.string().regex(/^[1-9][0-9]{0,3}$/).transform(Number).refine((n) => n >= 1 && n <= max).optional().default(fallback);

const optionsQuerySchema = z.strictObject({
  pbcOffset: nonNegIntStr.optional().default(0),
  trialBalanceOffset: nonNegIntStr.optional().default(0),
  limit: limitStr(100, 25),
});

const controlAccountsQuerySchema = z.strictObject({
  sourceDate: isoDate,
  offset: nonNegIntStr.optional().default(0),
  limit: limitStr(100, 100),
});

const reviewCandidatesQuerySchema = z.strictObject({
  offset: nonNegIntStr.optional().default(0),
  limit: limitStr(100, 25),
});

const sourceRowsQuerySchema = z.strictObject({
  captureHash: sha256,
  offset: nonNegIntStr.optional().default(0),
  limit: limitStr(100, 50),
});

const receiptQuerySchema = z.strictObject({
  requestHash: sha256,
});

const captureFieldsSchema = z.strictObject({
  pbcAcceptanceReceiptId: uuid,
  acceptedSourceDecisionId: uuid,
  sourceDate: isoDate,
  columns: z.strictObject({
    accountCode: z.string().trim().min(1).max(256),
    description: z.string().trim().min(1).max(256),
    signedAmount: z.string().trim().min(1).max(256),
    currency: z.string().trim().min(1).max(256),
    stableRowId: z.string().trim().min(1).max(256).nullable(),
    transactionDate: z.string().trim().min(1).max(256).nullable(),
    postingDate: z.string().trim().min(1).max(256).nullable(),
    deliveryDate: z.string().trim().min(1).max(256).nullable(),
    serviceDate: z.string().trim().min(1).max(256).nullable(),
  }),
  selectedControlAccountCodes: z.array(z.string().trim().min(1).max(100)).min(1).max(20000),
});

const capturePreviewSchema = z.strictObject({
  requestId: uuid,
  fields: captureFieldsSchema,
});

const captureActionSchema = z.strictObject({
  requestId: uuid,
  fields: captureFieldsSchema,
  expectedManifestHash: sha256,
  expectedInputGeneration: positiveLong,
  expectedPeriodRevision: positiveLong,
  expectedRequestHash: sha256,
  reviewed: z.literal(true),
});

const reviewFieldsSchema = z.strictObject({
  action: z.enum(['APPROVE', 'RETURN']),
  reason: z.string().trim().min(1).max(2000),
  evidenceReference: z.string().trim().max(2000),
});

const reviewPreviewSchema = z.strictObject({
  requestId: uuid,
  fields: reviewFieldsSchema,
});

const reviewActionSchema = z.strictObject({
  requestId: uuid,
  expectedCaptureHash: sha256,
  expectedInputGeneration: positiveLong,
  expectedReviewBasis: sha256,
  fields: reviewFieldsSchema,
  expectedRequestHash: sha256,
  reviewed: z.literal(true),
});

type CaptureFields = z.infer<typeof captureFieldsSchema>;
type ReviewFields = z.infer<typeof reviewFieldsSchema>;

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new UiError(400, 'request.invalid', parsed.error.issues.map((i) => i.message).join('; '));
  }
  return parsed.data;
}

function sha256Json(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function isoDateOnly(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function actorEpochString(actor: StaffSessionActor): string {
  // The page compares this with its own session. A person who was never signed out everywhere has 0.
  return BigInt(actor.generation || 0).toString();
}

async function authorizeScheduleEngagement(
  tx: Prisma.TransactionClient,
  actor: StaffSessionActor,
  engagementId: string,
  mode: 'MANAGE' | 'REVIEW',
  lock: boolean,
) {
  if (!actor.staff) throw new UiError(403, 'access.denied');
  await requireStaffSession(tx, actor);
  if (lock) {
    await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${engagementId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
  }
  const engagement = await tx.engagement.findFirst({
    where: { id: engagementId, firmId: actor.firmId },
    select: {
      id: true,
      firmId: true,
      clientId: true,
      state: true,
      client: { select: { status: true } },
    },
  });
  if (!engagement) throw new UiError(404, 'not.found', 'Engagement not found');
  const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
  const member = await tx.membership.findFirst({
    where: { ...scope, userId: actor.userId, user: { active: true } },
    select: { userId: true, role: true },
  });
  if (!member) throw new UiError(403, 'access.denied', 'Engagement membership required');

  const canManage = await hasCapability(tx, actor.userId, 'FIELDWORK_WRITE', scope);
  const canReview =
    (await hasCapability(tx, actor.userId, 'REVIEW_RESOLVE', scope)) ||
    (await hasCapability(tx, actor.userId, 'FIELDWORK_FINALIZE', scope));

  if (mode === 'MANAGE' && !canManage) {
    throw new UiError(403, 'access.denied', 'Fieldwork schedule capture authority is required');
  }
  if (mode === 'REVIEW' && !canReview) {
    throw new UiError(403, 'access.denied', 'Independent schedule review authority is required');
  }

  if (lock) {
    if (engagement.client.status === 'ARCHIVED') {
      throw new UiError(409, 'CLIENT_ARCHIVED', 'An active client record is required');
    }
    if (engagement.state === 'ARCHIVED_READ_ONLY' || engagement.state === 'COMPLIANCE_COUNTDOWN') {
      throw new UiError(409, 'ENGAGEMENT_FROZEN', 'Archived or countdown engagements cannot be modified');
    }
    const holds = await tx.engagementHold.count({
      where: { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id, releasedAt: null },
    });
    if (holds > 0) {
      throw new UiError(409, 'ENGAGEMENT_HELD', 'Resolve active engagement holds first');
    }
  }
  return { engagement, scope, member };
}

type ResolvedPbcListing = {
  receiptId: string;
  fileName: string;
  byteCount: number;
  contentSha256: string;
  entityScope: string;
  periodStart: string;
  periodEnd: string;
  bytes: Uint8Array;
};

async function resolvePbcListingSource(
  tx: Prisma.TransactionClient,
  scope: Scope,
  receiptId: string,
): Promise<ResolvedPbcListing> {
  const receipt = await tx.fieldworkScheduleSourceReceipt.findFirst({
    where: { id: receiptId, firmId: scope.firmId, clientId: scope.clientId, engagementId: scope.engagementId },
  });
  if (receipt) {
    return {
      receiptId: receipt.id,
      fileName: receipt.fileName,
      byteCount: receipt.byteCount,
      contentSha256: receipt.contentSha256,
      entityScope: receipt.entityScope,
      periodStart: isoDateOnly(receipt.periodStart),
      periodEnd: isoDateOnly(receipt.periodEnd),
      bytes: new Uint8Array(receipt.contentBytes),
    };
  }

  const upload = await tx.documentUploadSession.findFirst({
    where: {
      id: receiptId,
      firmId: scope.firmId,
      clientId: scope.clientId,
      engagementId: scope.engagementId,
      status: 'FINALIZED',
    },
    include: {
      documentVersion: { select: { storageReference: true, sha256: true, sizeBytes: true } },
    },
  });
  if (!upload || !upload.documentVersion) {
    throw new UiError(404, 'not.found', 'Accepted PBC listing source receipt not found');
  }

  const latestTb = await tx.periodSourceDecision.findFirst({
    where: { firmId: scope.firmId, clientId: scope.clientId, engagementId: scope.engagementId },
    orderBy: { generation: 'desc' },
    include: { dataset: { include: { period: true } } },
  });
  if (!latestTb) {
    throw new UiError(409, 'state.conflict', 'No accepted reporting period context is available for this upload');
  }
  let bytes: Buffer;
  try {
    bytes = await retrieveBytes(upload.documentVersion.storageReference);
  } catch {
    throw new UiError(503, 'storage.unavailable', 'Accepted listing source bytes could not be retrieved from storage');
  }
  return {
    receiptId: upload.id,
    fileName: upload.originalFilename,
    byteCount: upload.documentVersion.sizeBytes,
    contentSha256: upload.documentVersion.sha256,
    entityScope: latestTb.entity,
    periodStart: isoDateOnly(latestTb.dataset.period.startDate),
    periodEnd: isoDateOnly(latestTb.dataset.period.endDate),
    bytes: new Uint8Array(bytes),
  };
}

function normalizeCaptureFields(fields: CaptureFields): CaptureFields {
  const uniqueSorted = [...new Set(fields.selectedControlAccountCodes.map((c) => c.trim()))].sort();
  if (uniqueSorted.length !== fields.selectedControlAccountCodes.length) {
    throw new UiError(400, 'request.invalid', 'selectedControlAccountCodes must not contain duplicates');
  }
  return {
    pbcAcceptanceReceiptId: fields.pbcAcceptanceReceiptId,
    acceptedSourceDecisionId: fields.acceptedSourceDecisionId,
    sourceDate: fields.sourceDate,
    columns: { ...fields.columns },
    selectedControlAccountCodes: uniqueSorted,
  };
}

async function computeCaptureEvaluation(
  tx: Prisma.TransactionClient,
  scope: Scope,
  actor: StaffSessionActor,
  requestId: string,
  rawFields: CaptureFields,
) {
  const canonicalInput = normalizeCaptureFields(rawFields);
  const pbc = await resolvePbcListingSource(tx, scope, canonicalInput.pbcAcceptanceReceiptId);

  const decision = await tx.periodSourceDecision.findFirst({
    where: {
      id: canonicalInput.acceptedSourceDecisionId,
      firmId: scope.firmId,
      clientId: scope.clientId,
      engagementId: scope.engagementId,
    },
    include: {
      dataset: {
        include: {
          period: true,
          rows: { orderBy: { accountCode: 'asc' } },
        },
      },
    },
  });
  if (!decision) throw new UiError(404, 'not.found', 'Accepted trial-balance decision not found');

  const periodStart = isoDateOnly(decision.dataset.period.startDate);
  const periodEnd = isoDateOnly(decision.dataset.period.endDate);
  if (pbc.periodStart !== periodStart || pbc.periodEnd !== periodEnd || pbc.entityScope !== decision.entity) {
    throw new UiError(409, 'state.conflict', 'Accepted PBC listing scope/period does not match the accepted trial balance');
  }
  if (canonicalInput.sourceDate !== periodEnd) {
    throw new UiError(400, 'request.invalid', 'Schedule sourceDate must match the accepted reporting period end date');
  }

  let parsed: ReturnType<typeof parseAuditScheduleCsv>;
  try {
    parsed = parseAuditScheduleCsv(pbc.fileName, pbc.bytes, {
      currency: decision.currency,
      columns: {
        accountCode: canonicalInput.columns.accountCode,
        description: canonicalInput.columns.description,
        signedAmount: canonicalInput.columns.signedAmount,
        currency: canonicalInput.columns.currency,
        ...(canonicalInput.columns.stableRowId ? { stableRowId: canonicalInput.columns.stableRowId } : {}),
        ...(canonicalInput.columns.transactionDate ? { transactionDate: canonicalInput.columns.transactionDate } : {}),
        ...(canonicalInput.columns.postingDate ? { postingDate: canonicalInput.columns.postingDate } : {}),
        ...(canonicalInput.columns.deliveryDate ? { deliveryDate: canonicalInput.columns.deliveryDate } : {}),
        ...(canonicalInput.columns.serviceDate ? { serviceDate: canonicalInput.columns.serviceDate } : {}),
      },
    });
  } catch (err) {
    if (err instanceof AuditScheduleCsvError) {
      throw new UiError(400, 'request.invalid', err.message);
    }
    throw err;
  }

  const tbByAccount = new Map<string, { total: Decimal6; count: number }>();
  for (const row of decision.dataset.rows) {
    if (row.entity !== decision.entity) continue;
    const prev = tbByAccount.get(row.accountCode) ?? { total: Decimal6.zero(), count: 0 };
    tbByAccount.set(row.accountCode, {
      total: prev.total.add(Decimal6.from(row.amount.toString())),
      count: prev.count + 1,
    });
  }

  const selectedSet = new Set(canonicalInput.selectedControlAccountCodes);
  for (const code of selectedSet) {
    if (!tbByAccount.has(code)) {
      throw new UiError(400, 'request.invalid', `Control account ${code} does not exist in the accepted trial balance`);
    }
  }

  const listingByAccount = new Map<string, { total: Decimal6; count: number }>();
  let unmappedListingRows = 0;
  for (const row of parsed.rows) {
    if (!selectedSet.has(row.accountCode)) {
      unmappedListingRows++;
      continue;
    }
    const prev = listingByAccount.get(row.accountCode) ?? { total: Decimal6.zero(), count: 0 };
    listingByAccount.set(row.accountCode, {
      total: prev.total.add(row.signedAmount),
      count: prev.count + 1,
    });
  }

  let closingControl = Decimal6.zero();
  let allAccountsReconciled = unmappedListingRows === 0;
  const accounts = canonicalInput.selectedControlAccountCodes.map((accountCode) => {
    const listing = listingByAccount.get(accountCode) ?? { total: Decimal6.zero(), count: 0 };
    const tb = tbByAccount.get(accountCode) ?? { total: Decimal6.zero(), count: 0 };
    const difference = listing.total.subtract(tb.total);
    closingControl = closingControl.add(tb.total);
    if (difference.compare(Decimal6.zero()) !== 0) {
      allAccountsReconciled = false;
    }
    return {
      accountCode,
      listingAmount: listing.total.toFixed(),
      trialBalanceAmount: tb.total.toFixed(),
      difference: difference.toFixed(),
      listingRowCount: String(listing.count),
      trialBalanceRowCount: String(tb.count),
    };
  });

  const hasCompleteListingCoverage = unmappedListingRows === 0;
  const signedTotal = parsed.signedTotal.toFixed();
  const closingControlStr = closingControl.toFixed();
  const residual = parsed.signedTotal.subtract(closingControl).toFixed();
  const inputGeneration = decision.generation.toString();
  const periodRevision = decision.dataset.period.revision.toString();

  const manifestHash = sha256Json({
    profileVersion: AUDIT_SCHEDULE_CSV_PROFILE,
    rawFileSha256: parsed.sourceSha256,
    acceptedSourceDecisionId: decision.id,
    trialBalanceDatasetId: decision.datasetId,
    datasetRevision: decision.dataset.revision.toString(),
    periodId: decision.periodId,
    periodRevision,
    inputGeneration,
    canonicalInput,
    accounts,
    signedTotal,
    closingControl: closingControlStr,
    residual,
  });

  const requestHash = sha256Json({
    kind: 'CAPTURE',
    firmId: scope.firmId,
    clientId: scope.clientId,
    engagementId: scope.engagementId,
    actorUserId: actor.userId,
    actorEpoch: actorEpochString(actor),
    requestId,
    manifestHash,
    inputGeneration,
    periodRevision,
    canonicalInput,
  });

  return {
    pbc,
    decision,
    parsed,
    canonicalInput,
    periodStart,
    periodEnd,
    inputGeneration,
    periodRevision,
    manifestHash,
    requestHash,
    signedTotal,
    closingControl: closingControlStr,
    residual,
    hasCompleteListingCoverage,
    allAccountsReconciled,
    accounts,
  };
}

export async function listScheduleIntakeOptions(actor: StaffSessionActor, engagementId: string, query: unknown) {
  const engId = parseOrThrow(uuid, engagementId);
  const q = parseOrThrow(optionsQuerySchema, query);

  return db.$transaction(async (tx) => {
    const { scope } = await authorizeScheduleEngagement(tx, actor, engId, 'MANAGE', false);

    const receipts = await tx.fieldworkScheduleSourceReceipt.findMany({
      where: { firmId: scope.firmId, clientId: scope.clientId, engagementId: scope.engagementId },
      orderBy: [{ acceptedAt: 'desc' }, { id: 'asc' }],
      skip: q.pbcOffset,
      take: q.limit + 1,
      select: { id: true, fileName: true, byteCount: true, entityScope: true, periodStart: true, periodEnd: true },
    });
    const hasMorePbcSources = receipts.length > q.limit;
    const pbcPage = receipts.slice(0, q.limit);

    const decisions = await tx.periodSourceDecision.findMany({
      where: { firmId: scope.firmId, clientId: scope.clientId, engagementId: scope.engagementId },
      orderBy: [{ generation: 'desc' }, { id: 'asc' }],
      skip: q.trialBalanceOffset,
      take: q.limit + 1,
      include: { dataset: { include: { period: true } } },
    });
    const hasMoreTrialBalances = decisions.length > q.limit;
    const tbPage = decisions.slice(0, q.limit);

    return {
      pbcSources: pbcPage.map((r) => ({
        receiptId: r.id,
        fileName: r.fileName,
        byteCount: r.byteCount,
        entityScope: r.entityScope,
        periodStart: isoDateOnly(r.periodStart),
        periodEnd: isoDateOnly(r.periodEnd),
      })),
      nextPbcOffset: q.pbcOffset + pbcPage.length,
      hasMorePbcSources,
      trialBalances: tbPage.map((d) => ({
        decisionId: d.id,
        periodId: d.periodId,
        bookId: d.dataset.bookId ?? null,
        basis: d.dataset.period.basis,
        periodStart: isoDateOnly(d.dataset.period.startDate),
        periodEnd: isoDateOnly(d.dataset.period.endDate),
        legalEntityKey: d.entity,
        currency: d.currency,
        datasetRevision: d.dataset.revision.toString(),
        inputGeneration: d.generation.toString(),
      })),
      nextTrialBalanceOffset: q.trialBalanceOffset + tbPage.length,
      hasMoreTrialBalances,
    };
  });
}

export async function getScheduleIntakePbcHeaders(actor: StaffSessionActor, engagementId: string, receiptId: string) {
  const engId = parseOrThrow(uuid, engagementId);
  const recId = parseOrThrow(uuid, receiptId);

  return db.$transaction(async (tx) => {
    const { scope } = await authorizeScheduleEngagement(tx, actor, engId, 'MANAGE', false);
    const pbc = await resolvePbcListingSource(tx, scope, recId);
    try {
      const headers = [...discoverAuditScheduleHeaders(pbc.fileName, pbc.bytes)];
      return {
        receiptId: pbc.receiptId,
        profileVersion: AUDIT_SCHEDULE_CSV_PROFILE,
        headers,
      };
    } catch (err) {
      if (err instanceof AuditScheduleCsvError) {
        throw new UiError(400, 'request.invalid', err.message);
      }
      throw err;
    }
  });
}

export async function listScheduleIntakeControlAccounts(
  actor: StaffSessionActor,
  engagementId: string,
  decisionId: string,
  query: unknown,
) {
  const engId = parseOrThrow(uuid, engagementId);
  const decId = parseOrThrow(uuid, decisionId);
  const q = parseOrThrow(controlAccountsQuerySchema, query);

  return db.$transaction(async (tx) => {
    const { scope } = await authorizeScheduleEngagement(tx, actor, engId, 'MANAGE', false);
    const decision = await tx.periodSourceDecision.findFirst({
      where: { id: decId, firmId: scope.firmId, clientId: scope.clientId, engagementId: scope.engagementId },
      include: { dataset: { include: { period: true } } },
    });
    if (!decision) throw new UiError(404, 'not.found', 'Accepted trial-balance decision not found');
    if (q.sourceDate !== isoDateOnly(decision.dataset.period.endDate)) {
      throw new UiError(400, 'request.invalid', 'sourceDate must match the accepted reporting period end date');
    }

    const rows = await tx.periodDatasetRow.findMany({
      where: { datasetId: decision.datasetId, entity: decision.entity },
      orderBy: [{ accountCode: 'asc' }, { id: 'asc' }],
      skip: q.offset,
      take: q.limit + 1,
      select: { accountCode: true, accountName: true, amount: true, currency: true },
    });
    const hasMore = rows.length > q.limit;
    const page = rows.slice(0, q.limit);

    return {
      offset: q.offset,
      limit: q.limit,
      hasMore,
      items: page.map((r) => ({
        accountCode: r.accountCode,
        accountName: r.accountName,
        balance: Decimal6.from(r.amount.toString()).toFixed(),
        currency: r.currency,
      })),
    };
  });
}

export async function previewScheduleIntakeCapture(actor: StaffSessionActor, engagementId: string, body: unknown) {
  const engId = parseOrThrow(uuid, engagementId);
  const input = parseOrThrow(capturePreviewSchema, body);

  return db.$transaction(async (tx) => {
    const { scope } = await authorizeScheduleEngagement(tx, actor, engId, 'MANAGE', false);
    const evalResult = await computeCaptureEvaluation(tx, scope, actor, input.requestId, input.fields);

    return {
      value: {
        requestId: input.requestId,
        requestHash: evalResult.requestHash,
        manifestHash: evalResult.manifestHash,
        inputGeneration: evalResult.inputGeneration,
        periodRevision: evalResult.periodRevision,
        canonicalInput: evalResult.canonicalInput,
        fileName: evalResult.pbc.fileName,
        rawFileSha256: evalResult.parsed.sourceSha256,
        rowCount: String(evalResult.parsed.rows.length),
        currency: evalResult.decision.currency,
        legalEntityKey: evalResult.decision.entity,
        sourceDate: evalResult.canonicalInput.sourceDate,
        signedTotal: evalResult.signedTotal,
        closingControl: evalResult.closingControl,
        residual: evalResult.residual,
        hasCompleteListingCoverage: evalResult.hasCompleteListingCoverage,
        allAccountsReconciled: evalResult.allAccountsReconciled,
        accounts: evalResult.accounts,
      },
    };
  });
}

export async function executeScheduleIntakeCapture(actor: StaffSessionActor, engagementId: string, body: unknown) {
  const engId = parseOrThrow(uuid, engagementId);
  const input = parseOrThrow(captureActionSchema, body);

  return db.$transaction(async (tx) => {
    const { scope, engagement } = await authorizeScheduleEngagement(tx, actor, engId, 'MANAGE', true);
    const normalizedFields = normalizeCaptureFields(input.fields);

    const prior = await tx.fieldworkScheduleIntake.findUnique({
      where: {
        firmId_engagementId_actorUserId_requestId: {
          firmId: scope.firmId,
          engagementId: scope.engagementId,
          actorUserId: actor.userId,
          requestId: input.requestId,
        },
      },
    });
    if (prior) {
      if (
        prior.actorSessionId !== actor.sessionId ||
        prior.actorEpoch.toString() !== actorEpochString(actor) ||
        prior.requestHash !== input.expectedRequestHash ||
        prior.manifestHash !== input.expectedManifestHash ||
        prior.inputGeneration.toString() !== input.expectedInputGeneration ||
        prior.periodRevision.toString() !== input.expectedPeriodRevision ||
        !isDeepStrictEqual(prior.canonicalInputJson, normalizedFields)
      ) {
        throw new UiError(409, 'state.conflict', 'Request identity already committed with different capture parameters');
      }
      return { value: { receipt: prior.receiptJson, receiptHash: prior.receiptHash } };
    }

    await requireAssemblyWindow(tx, scope, engagement.state);
    const evalResult = await computeCaptureEvaluation(tx, scope, actor, input.requestId, input.fields);
    if (
      evalResult.manifestHash !== input.expectedManifestHash ||
      evalResult.inputGeneration !== input.expectedInputGeneration ||
      evalResult.periodRevision !== input.expectedPeriodRevision ||
      evalResult.requestHash !== input.expectedRequestHash
    ) {
      throw new UiError(409, 'generation.stale', 'Source data or preview hash changed; refresh the capture preview');
    }

    const scheduleId = randomUUID();
    const capturedAt = new Date();
    const status = evalResult.allAccountsReconciled ? 'RECONCILED' : 'UNRECONCILED';
    const captureHash = sha256Json({
      scheduleId,
      manifestHash: evalResult.manifestHash,
      rawFileSha256: evalResult.parsed.sourceSha256,
      rowCount: evalResult.parsed.rows.length,
    });

    const receipt = {
      version: 'schedule-intake.v1',
      action: 'CAPTURE' as const,
      scheduleId,
      reviewId: null,
      firmId: scope.firmId,
      clientId: scope.clientId,
      engagementId: scope.engagementId,
      actorUserId: actor.userId,
      actorEpoch: actorEpochString(actor),
      requestId: input.requestId,
      requestHash: evalResult.requestHash,
      manifestHash: evalResult.manifestHash,
      inputGeneration: evalResult.inputGeneration,
      rowCount: String(evalResult.parsed.rows.length),
      signedTotal: evalResult.signedTotal,
      closingControl: evalResult.closingControl,
      residual: evalResult.residual,
      status,
      createdAt: capturedAt.toISOString(),
    };
    const receiptHash = sha256Json(receipt);

    await tx.fieldworkScheduleIntake.create({
      data: {
        id: scheduleId,
        firmId: scope.firmId,
        clientId: scope.clientId,
        engagementId: scope.engagementId,
        actorUserId: actor.userId,
        actorSessionId: actor.sessionId,
        actorEpoch: BigInt(actorEpochString(actor)),
        requestId: input.requestId,
        scheduleType: 'CLIENT_LISTING',
        pbcAcceptanceReceiptId: evalResult.pbc.receiptId,
        acceptedSourceDecisionId: evalResult.decision.id,
        trialBalanceDatasetId: evalResult.decision.datasetId,
        periodId: evalResult.decision.periodId,
        periodCode: evalResult.decision.dataset.period.periodCode,
        periodStart: evalResult.decision.dataset.period.startDate,
        periodEnd: evalResult.decision.dataset.period.endDate,
        periodRevision: evalResult.decision.dataset.period.revision,
        datasetRevision: evalResult.decision.dataset.revision,
        inputGeneration: evalResult.decision.generation,
        bookId: evalResult.decision.dataset.bookId ?? null,
        bookRevision: null,
        basis: evalResult.decision.dataset.period.basis,
        legalEntityKey: evalResult.decision.entity,
        currency: evalResult.decision.currency,
        sourceDate: new Date(`${evalResult.canonicalInput.sourceDate}T00:00:00.000Z`),
        fileName: evalResult.pbc.fileName.slice(0, 255),
        profileVersion: AUDIT_SCHEDULE_CSV_PROFILE,
        rawFileSha256: evalResult.parsed.sourceSha256,
        byteCount: evalResult.pbc.byteCount,
        rowCount: evalResult.parsed.rows.length,
        controlBasis: 'TB_CLOSING_SIGNED_NET',
        signedTotal: new Prisma.Decimal(evalResult.signedTotal),
        closingControl: new Prisma.Decimal(evalResult.closingControl),
        residual: new Prisma.Decimal(evalResult.residual),
        hasCompleteListingCoverage: evalResult.hasCompleteListingCoverage,
        allAccountsReconciled: evalResult.allAccountsReconciled,
        status,
        manifestHash: evalResult.manifestHash,
        captureHash,
        requestHash: evalResult.requestHash,
        receiptHash,
        headersJson: evalResult.parsed.originalHeaders,
        canonicalInputJson: evalResult.canonicalInput as unknown as Prisma.InputJsonValue,
        accountsJson: evalResult.accounts as unknown as Prisma.InputJsonValue,
        receiptJson: receipt as unknown as Prisma.InputJsonValue,
        capturedAt,
      },
    });

    await tx.fieldworkScheduleIntakeRow.createMany({
      data: evalResult.parsed.rows.map((row, ordinal) => ({
        id: randomUUID(),
        scheduleId,
        firmId: scope.firmId,
        clientId: scope.clientId,
        engagementId: scope.engagementId,
        ordinal,
        sourceLineNumber: row.sourceLineNumber,
        stableRowId: row.stableRowId.slice(0, 255),
        accountCode: row.accountCode.slice(0, 100),
        signedAmount: new Prisma.Decimal(row.signedAmount.toFixed()),
        cellsJson: row.originalCells as unknown as Prisma.InputJsonValue,
      })),
    });

    await tx.auditEvent.create({
      data: {
        engagementId: scope.engagementId,
        actorId: actor.userId,
        action: 'FIELDWORK_SCHEDULE_INTAKE_CAPTURED',
        payload: {
          scheduleId,
          requestId: input.requestId,
          status,
          rowCount: evalResult.parsed.rows.length,
          captureHash,
        },
      },
    });

    return { value: { receipt, receiptHash } };
  });
}

export async function lookupScheduleIntakeCaptureReceipt(
  actor: StaffSessionActor,
  engagementId: string,
  requestId: string,
  query: unknown,
) {
  const engId = parseOrThrow(uuid, engagementId);
  const reqId = parseOrThrow(uuid, requestId);
  const q = parseOrThrow(receiptQuerySchema, query);

  return db.$transaction(async (tx) => {
    const { scope } = await authorizeScheduleEngagement(tx, actor, engId, 'MANAGE', false);
    const prior = await tx.fieldworkScheduleIntake.findUnique({
      where: {
        firmId_engagementId_actorUserId_requestId: {
          firmId: scope.firmId,
          engagementId: scope.engagementId,
          actorUserId: actor.userId,
          requestId: reqId,
        },
      },
    });
    if (!prior) return { found: false, receipt: null };
    if (
      prior.actorSessionId !== actor.sessionId ||
      prior.actorEpoch.toString() !== actorEpochString(actor) ||
      prior.requestHash !== q.requestHash
    ) {
      throw new UiError(409, 'state.conflict', 'Receipt identity does not match actor session or request hash');
    }
    return { found: true, receipt: { receipt: prior.receiptJson, receiptHash: prior.receiptHash } };
  });
}

export async function listScheduleIntakeReviewCandidates(
  actor: StaffSessionActor,
  engagementId: string,
  query: unknown,
) {
  const engId = parseOrThrow(uuid, engagementId);
  const q = parseOrThrow(reviewCandidatesQuerySchema, query);

  return db.$transaction(async (tx) => {
    const { scope } = await authorizeScheduleEngagement(tx, actor, engId, 'REVIEW', false);
    const rows = await tx.fieldworkScheduleIntake.findMany({
      where: {
        firmId: scope.firmId,
        clientId: scope.clientId,
        engagementId: scope.engagementId,
        reviews: { none: {} },
      },
      orderBy: [{ capturedAt: 'desc' }, { id: 'asc' }],
      skip: q.offset,
      take: q.limit + 1,
      select: { id: true, sourceDate: true, fileName: true, status: true, capturedAt: true },
    });
    const hasMore = rows.length > q.limit;
    const page = rows.slice(0, q.limit);

    return {
      offset: q.offset,
      limit: q.limit,
      hasMore,
      items: page.map((r) => ({
        scheduleId: r.id,
        sourceDate: isoDateOnly(r.sourceDate),
        fileName: r.fileName,
        scheduleStatus: r.status,
        capturedAt: r.capturedAt.toISOString(),
      })),
    };
  });
}

export async function listScheduleIntakeReviewSourceRows(
  actor: StaffSessionActor,
  engagementId: string,
  scheduleId: string,
  query: unknown,
) {
  const engId = parseOrThrow(uuid, engagementId);
  const schedId = parseOrThrow(uuid, scheduleId);
  const q = parseOrThrow(sourceRowsQuerySchema, query);

  return db.$transaction(async (tx) => {
    const { scope } = await authorizeScheduleEngagement(tx, actor, engId, 'REVIEW', false);
    const schedule = await tx.fieldworkScheduleIntake.findFirst({
      where: { id: schedId, firmId: scope.firmId, clientId: scope.clientId, engagementId: scope.engagementId },
      select: { id: true, captureHash: true, rowCount: true, headersJson: true },
    });
    if (!schedule) throw new UiError(404, 'not.found', 'Captured schedule not found');
    if (schedule.captureHash !== q.captureHash) {
      throw new UiError(409, 'generation.stale', 'Requested captureHash does not match the retained schedule capture');
    }
    if (q.offset > schedule.rowCount) {
      throw new UiError(400, 'request.invalid', 'offset exceeds retained row count');
    }
    const rows = await tx.fieldworkScheduleIntakeRow.findMany({
      where: { scheduleId: schedule.id },
      orderBy: { ordinal: 'asc' },
      skip: q.offset,
      take: q.limit,
      select: { stableRowId: true, sourceLineNumber: true, cellsJson: true },
    });
    const headers = z.array(z.string()).parse(schedule.headersJson);
    return {
      captureHash: schedule.captureHash,
      offset: q.offset,
      limit: q.limit,
      totalRows: schedule.rowCount,
      hasMore: q.offset + rows.length < schedule.rowCount,
      headers,
      items: rows.map((r) => ({
        stableRowId: r.stableRowId,
        sourceLineNumber: r.sourceLineNumber,
        cells: z.array(z.string()).parse(r.cellsJson),
      })),
    };
  });
}

async function computeReviewEvaluation(
  tx: Prisma.TransactionClient,
  scope: Scope,
  actor: StaffSessionActor,
  scheduleId: string,
  requestId: string,
  fields: ReviewFields,
) {
  const schedule = await tx.fieldworkScheduleIntake.findFirst({
    where: { id: scheduleId, firmId: scope.firmId, clientId: scope.clientId, engagementId: scope.engagementId },
    include: { reviews: { take: 1, select: { id: true, action: true } } },
  });
  if (!schedule) throw new UiError(404, 'not.found', 'Captured schedule not found');

  const latestDecision = await tx.periodSourceDecision.findFirst({
    where: {
      firmId: scope.firmId,
      clientId: scope.clientId,
      engagementId: scope.engagementId,
      periodId: schedule.periodId,
      entity: schedule.legalEntityKey,
      currency: schedule.currency,
    },
    orderBy: { generation: 'desc' },
    include: { dataset: { include: { period: true } } },
  });

  const existingReview = schedule.reviews[0] ?? null;
  let sourceCurrent = true;
  let sourceFailureCode: string | null = null;
  if (
    !latestDecision ||
    latestDecision.id !== schedule.acceptedSourceDecisionId ||
    latestDecision.generation !== schedule.inputGeneration ||
    latestDecision.dataset.period.revision !== schedule.periodRevision
  ) {
    sourceCurrent = false;
    sourceFailureCode = 'SOURCE_SUPERSEDED';
  }
  const sameActor = schedule.actorUserId === actor.userId;
  if (sameActor && !sourceFailureCode) {
    sourceFailureCode = 'SELF_REVIEW_FORBIDDEN';
  }

  const canApprove =
    !existingReview &&
    !sameActor &&
    sourceCurrent &&
    schedule.hasCompleteListingCoverage &&
    schedule.allAccountsReconciled;

  const canonicalInput: ReviewFields = {
    action: fields.action,
    reason: fields.reason.trim(),
    evidenceReference: fields.evidenceReference.trim(),
  };

  const reviewBasis = sha256Json({
    scheduleId: schedule.id,
    captureHash: schedule.captureHash,
    inputGeneration: schedule.inputGeneration.toString(),
    sourceCurrent,
    canApprove,
    existingReviewId: existingReview?.id ?? null,
  });

  const requestHash = sha256Json({
    kind: 'REVIEW',
    firmId: scope.firmId,
    clientId: scope.clientId,
    engagementId: scope.engagementId,
    scheduleId: schedule.id,
    actorUserId: actor.userId,
    actorEpoch: actorEpochString(actor),
    requestId,
    captureHash: schedule.captureHash,
    inputGeneration: schedule.inputGeneration.toString(),
    reviewBasis,
    canonicalInput,
  });

  const canonicalCapture = captureFieldsSchema.parse(schedule.canonicalInputJson);
  const accounts = z
    .array(
      z.strictObject({
        accountCode: z.string(),
        listingAmount: z.string(),
        trialBalanceAmount: z.string(),
        difference: z.string(),
        listingRowCount: z.string(),
        trialBalanceRowCount: z.string(),
      }),
    )
    .parse(schedule.accountsJson);

  return {
    schedule,
    existingReview,
    sameActor,
    sourceCurrent,
    canApprove,
    sourceFailureCode,
    canonicalInput,
    reviewBasis,
    requestHash,
    source: {
      scheduleType: schedule.scheduleType,
      pbcAcceptanceReceiptId: schedule.pbcAcceptanceReceiptId,
      acceptedSourceDecisionId: schedule.acceptedSourceDecisionId,
      trialBalanceDatasetId: schedule.trialBalanceDatasetId,
      datasetRevision: schedule.datasetRevision.toString(),
      periodId: schedule.periodId,
      periodCode: schedule.periodCode,
      periodStart: isoDateOnly(schedule.periodStart),
      periodEnd: isoDateOnly(schedule.periodEnd),
      periodRevision: schedule.periodRevision.toString(),
      bookId: schedule.bookId,
      bookRevision: schedule.bookRevision ? schedule.bookRevision.toString() : null,
      basis: schedule.basis,
      legalEntityKey: schedule.legalEntityKey,
      currency: schedule.currency,
      sourceDate: isoDateOnly(schedule.sourceDate),
      fileName: schedule.fileName,
      profileVersion: schedule.profileVersion,
      rawFileSha256: schedule.rawFileSha256,
      byteCount: schedule.byteCount,
      rowCount: schedule.rowCount,
      controlBasis: schedule.controlBasis,
      selectedControlAccountCodes: canonicalCapture.selectedControlAccountCodes,
      signedTotal: Decimal6.from(schedule.signedTotal.toString()).toFixed(),
      closingControl: Decimal6.from(schedule.closingControl.toString()).toFixed(),
      residual: Decimal6.from(schedule.residual.toString()).toFixed(),
      hasCompleteListingCoverage: schedule.hasCompleteListingCoverage,
      allAccountsReconciled: schedule.allAccountsReconciled,
      accounts,
    },
  };
}

export async function previewScheduleIntakeReview(
  actor: StaffSessionActor,
  engagementId: string,
  scheduleId: string,
  body: unknown,
) {
  const engId = parseOrThrow(uuid, engagementId);
  const schedId = parseOrThrow(uuid, scheduleId);
  const input = parseOrThrow(reviewPreviewSchema, body);

  return db.$transaction(async (tx) => {
    const { scope } = await authorizeScheduleEngagement(tx, actor, engId, 'REVIEW', false);
    const evalResult = await computeReviewEvaluation(tx, scope, actor, schedId, input.requestId, input.fields);

    return {
      value: {
        requestId: input.requestId,
        scheduleId: evalResult.schedule.id,
        captureHash: evalResult.schedule.captureHash,
        inputGeneration: evalResult.schedule.inputGeneration.toString(),
        reviewBasis: evalResult.reviewBasis,
        requestHash: evalResult.requestHash,
        canonicalInput: evalResult.canonicalInput,
        sourceCurrent: evalResult.sourceCurrent,
        canApprove: evalResult.canApprove,
        sourceFailureCode: evalResult.sourceFailureCode,
        status: evalResult.existingReview
          ? evalResult.existingReview.action === 'APPROVE'
            ? 'APPROVED'
            : 'RETURNED'
          : evalResult.schedule.status,
        existingReviewId: evalResult.existingReview?.id ?? null,
        source: evalResult.source,
      },
    };
  });
}

export async function executeScheduleIntakeReview(
  actor: StaffSessionActor,
  engagementId: string,
  scheduleId: string,
  body: unknown,
) {
  const engId = parseOrThrow(uuid, engagementId);
  const schedId = parseOrThrow(uuid, scheduleId);
  const input = parseOrThrow(reviewActionSchema, body);

  return db.$transaction(async (tx) => {
    const { scope, engagement } = await authorizeScheduleEngagement(tx, actor, engId, 'REVIEW', true);

    const prior = await tx.fieldworkScheduleIntakeReview.findUnique({
      where: {
        firmId_engagementId_actorUserId_requestId: {
          firmId: scope.firmId,
          engagementId: scope.engagementId,
          actorUserId: actor.userId,
          requestId: input.requestId,
        },
      },
    });
    if (prior) {
      if (
        prior.scheduleId !== schedId ||
        prior.actorSessionId !== actor.sessionId ||
        prior.actorEpoch.toString() !== actorEpochString(actor) ||
        prior.captureHash !== input.expectedCaptureHash ||
        prior.inputGeneration.toString() !== input.expectedInputGeneration ||
        prior.reviewBasis !== input.expectedReviewBasis ||
        prior.requestHash !== input.expectedRequestHash ||
        prior.action !== input.fields.action ||
        prior.reason !== input.fields.reason.trim() ||
        prior.evidenceReference !== input.fields.evidenceReference.trim()
      ) {
        throw new UiError(409, 'state.conflict', 'Review request identity already committed with different parameters');
      }
      return { value: { receipt: prior.receiptJson, receiptHash: prior.receiptHash } };
    }

    await requireAssemblyWindow(tx, scope, engagement.state);
    const evalResult = await computeReviewEvaluation(tx, scope, actor, schedId, input.requestId, input.fields);
    if (evalResult.existingReview) {
      throw new UiError(409, 'state.conflict', 'This captured schedule already has a recorded review decision');
    }
    if (evalResult.sameActor) {
      throw new UiError(409, 'SELF_REVIEW_FORBIDDEN', 'Independent review cannot be performed by the preparer who captured the schedule');
    }
    if (
      evalResult.schedule.captureHash !== input.expectedCaptureHash ||
      evalResult.schedule.inputGeneration.toString() !== input.expectedInputGeneration ||
      evalResult.reviewBasis !== input.expectedReviewBasis ||
      evalResult.requestHash !== input.expectedRequestHash
    ) {
      throw new UiError(409, 'generation.stale', 'Review basis changed; refresh the schedule review preview');
    }
    if (evalResult.canonicalInput.action === 'APPROVE' && !evalResult.canApprove) {
      throw new UiError(409, 'state.conflict', 'Schedule cannot be approved until sources are current and all control accounts reconcile');
    }

    const reviewId = randomUUID();
    const reviewedAt = new Date();
    const status = evalResult.canonicalInput.action === 'APPROVE' ? 'APPROVED' : 'RETURNED';
    const receipt = {
      version: 'schedule-intake.v1',
      action: evalResult.canonicalInput.action,
      scheduleId: evalResult.schedule.id,
      reviewId,
      firmId: scope.firmId,
      clientId: scope.clientId,
      engagementId: scope.engagementId,
      actorUserId: actor.userId,
      actorEpoch: actorEpochString(actor),
      requestId: input.requestId,
      requestHash: evalResult.requestHash,
      manifestHash: evalResult.schedule.manifestHash,
      inputGeneration: evalResult.schedule.inputGeneration.toString(),
      rowCount: String(evalResult.schedule.rowCount),
      signedTotal: Decimal6.from(evalResult.schedule.signedTotal.toString()).toFixed(),
      closingControl: Decimal6.from(evalResult.schedule.closingControl.toString()).toFixed(),
      residual: Decimal6.from(evalResult.schedule.residual.toString()).toFixed(),
      status,
      createdAt: reviewedAt.toISOString(),
    };
    const receiptHash = sha256Json(receipt);

    await tx.fieldworkScheduleIntakeReview.create({
      data: {
        id: reviewId,
        firmId: scope.firmId,
        clientId: scope.clientId,
        engagementId: scope.engagementId,
        scheduleId: evalResult.schedule.id,
        actorUserId: actor.userId,
        actorSessionId: actor.sessionId,
        actorEpoch: BigInt(actorEpochString(actor)),
        requestId: input.requestId,
        action: evalResult.canonicalInput.action,
        reason: evalResult.canonicalInput.reason,
        evidenceReference: evalResult.canonicalInput.evidenceReference,
        captureHash: evalResult.schedule.captureHash,
        inputGeneration: evalResult.schedule.inputGeneration,
        reviewBasis: evalResult.reviewBasis,
        requestHash: evalResult.requestHash,
        receiptHash,
        receiptJson: receipt as unknown as Prisma.InputJsonValue,
        reviewedAt,
      },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: scope.engagementId,
        actorId: actor.userId,
        action: evalResult.canonicalInput.action === 'APPROVE'
          ? 'FIELDWORK_SCHEDULE_INTAKE_APPROVED'
          : 'FIELDWORK_SCHEDULE_INTAKE_RETURNED',
        payload: {
          scheduleId: evalResult.schedule.id,
          reviewId,
          requestId: input.requestId,
          status,
        },
      },
    });

    return { value: { receipt, receiptHash } };
  });
}

export async function lookupScheduleIntakeReviewReceipt(
  actor: StaffSessionActor,
  engagementId: string,
  requestId: string,
  query: unknown,
) {
  const engId = parseOrThrow(uuid, engagementId);
  const reqId = parseOrThrow(uuid, requestId);
  const q = parseOrThrow(receiptQuerySchema, query);

  return db.$transaction(async (tx) => {
    const { scope } = await authorizeScheduleEngagement(tx, actor, engId, 'REVIEW', false);
    const prior = await tx.fieldworkScheduleIntakeReview.findUnique({
      where: {
        firmId_engagementId_actorUserId_requestId: {
          firmId: scope.firmId,
          engagementId: scope.engagementId,
          actorUserId: actor.userId,
          requestId: reqId,
        },
      },
    });
    if (!prior) return { found: false, receipt: null };
    if (
      prior.actorSessionId !== actor.sessionId ||
      prior.actorEpoch.toString() !== actorEpochString(actor) ||
      prior.requestHash !== q.requestHash
    ) {
      throw new UiError(409, 'state.conflict', 'Receipt identity does not match actor session or request hash');
    }
    return { found: true, receipt: { receipt: prior.receiptJson, receiptHash: prior.receiptHash } };
  });
}

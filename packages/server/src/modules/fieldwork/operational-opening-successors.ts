import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { hasCapability } from '../../platform/authorization.js';
import { Decimal6 } from '../../platform/decimal6.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { readableUiScope } from '../../platform/ui-scope.js';
import { UiError } from '../../platform/ui-errors.js';

const uuid = z.uuid().toLowerCase().refine((v) => v !== '00000000-0000-0000-0000-000000000000');
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const exactRevision = z.string().regex(/^[1-9][0-9]{0,18}$/);
const safeStr = (min: number, max: number) =>
  z.string().trim().min(min).max(max).refine((v) => !/\p{Cs}|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(v));

const catalogQuerySchema = z.strictObject({
  page: z.string().regex(/^(0|[1-9][0-9]{0,5})$/).transform(Number).optional().default(0),
  pageSize: z.string().regex(/^[1-9][0-9]{0,2}$/).transform(Number).refine((n) => n >= 1 && n <= 25).optional().default(5),
});

const successorPreviewSchema = z.strictObject({
  requestId: uuid,
  clientId: uuid,
  engagementId: uuid,
  periodId: uuid,
  expectedPeriodRevision: exactRevision,
  priorPeriodId: uuid,
  expectedPriorPeriodRevision: exactRevision,
  nativeTrialBalanceDatasetId: uuid,
  expectedSourceIdentityHash: sha256,
  evidenceReference: safeStr(1, 1000),
  reviewBasis: sha256.optional(),
  reviewed: z.literal(false),
});

const successorCreateSchema = z.strictObject({
  requestId: uuid,
  clientId: uuid,
  engagementId: uuid,
  periodId: uuid,
  expectedPeriodRevision: exactRevision,
  priorPeriodId: uuid,
  expectedPriorPeriodRevision: exactRevision,
  nativeTrialBalanceDatasetId: uuid,
  expectedSourceIdentityHash: sha256,
  evidenceReference: safeStr(1, 1000),
  reviewBasis: sha256,
  reviewed: z.literal(true),
});

const successorApproveSchema = z.strictObject({
  requestId: uuid,
  clientId: uuid,
  engagementId: uuid,
  openingId: uuid,
  expectedPeriodRevision: exactRevision,
  expectedOpeningManifestHash: sha256,
  expectedSuccessorProofHash: sha256,
  reviewed: z.literal(true),
});

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new UiError(400, 'request.invalid', parsed.error.issues.map((i) => i.message).join('; '));
  }
  return parsed.data;
}

function sha256Text(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function sha256Json(value: unknown): string {
  return sha256Text(JSON.stringify(value));
}

function isoDateOnly(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function deterministicUuid(seed: string): string {
  const h = sha256Text(seed);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

async function authorizeSuccessorClient(
  tx: Prisma.TransactionClient,
  actor: StaffSessionActor,
  clientId: string,
  mode: 'READ' | 'PREPARE' | 'APPROVE',
  lockClient = false,
) {
  if (!actor.staff) throw new UiError(403, 'access.denied');
  await requireStaffSession(tx, actor);

  if (lockClient) {
    await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
  }
  const client = await tx.client.findFirst({
    where: { id: clientId, firmId: actor.firmId },
    select: { id: true, status: true },
  });
  if (!client) throw new UiError(404, 'not.found', 'Client not found');

  const at = new Date();
  const readable = await readableUiScope(actor, 'ENGAGEMENT_READ', at, clientId, tx);
  if (!readable || readable.engagements.length === 0) {
    throw new UiError(403, 'access.denied', 'Client engagement access is required');
  }
  const primaryEng = readable.engagements[0]!;
  const engScope = { firmId: actor.firmId, clientId, engagementId: primaryEng.id };

  const canPrepare =
    (await hasCapability(tx, actor.userId, 'ADJUSTMENT_MANAGE', engScope, at)) ||
    (await hasCapability(tx, actor.userId, 'FIELDWORK_WRITE', engScope, at));
  const canApprove =
    (await hasCapability(tx, actor.userId, 'ADJUSTMENT_POST', engScope, at)) ||
    (await hasCapability(tx, actor.userId, 'REVIEW_RESOLVE', engScope, at)) ||
    (await hasCapability(tx, actor.userId, 'FIELDWORK_FINALIZE', engScope, at));

  if (mode === 'PREPARE' && !canPrepare && !canApprove) {
    throw new UiError(403, 'access.denied', 'Opening successor preparation authority is required');
  }
  if (mode === 'APPROVE' && !canApprove) {
    throw new UiError(403, 'access.denied', 'Independent opening successor approval authority is required');
  }
  if (lockClient && client.status === 'ARCHIVED') {
    throw new UiError(409, 'CLIENT_ARCHIVED', 'An active client record is required');
  }
  return {
    engagementIds: new Set(readable.engagements.map((e) => e.id)),
    canPrepare: canPrepare || canApprove,
    canApprove,
  };
}

/**
 * Lists eligible predecessor trial-balance sources and existing opening state for a successor period.
 */
export async function getOperationalOpeningSuccessorCatalog(
  actor: StaffSessionActor,
  clientId: string,
  periodId: string,
  query: unknown,
) {
  const cId = parseOrThrow(uuid, clientId);
  const pId = parseOrThrow(uuid, periodId);
  const q = parseOrThrow(catalogQuerySchema, query);

  return db.$transaction(async (tx) => {
    const auth = await authorizeSuccessorClient(tx, actor, cId, 'READ', false);
    const period = await tx.clientReportingPeriod.findFirst({
      where: { id: pId, firmId: actor.firmId, clientId: cId },
      include: { priorPeriod: true },
    });
    if (!period) throw new UiError(404, 'not.found', 'Target reporting period not found');

    const [manualOpening, retainedSuccessor] = await Promise.all([
      tx.nativeOperationalOpeningBalance.findFirst({
        where: { firmId: actor.firmId, clientId: cId, periodId: pId },
        select: { id: true },
      }),
      tx.operationalOpeningSuccessor.findUnique({
        where: { firmId_clientId_periodId: { firmId: actor.firmId, clientId: cId, periodId: pId } },
        include: { approval: true },
      }),
    ]);

    const origin: 'NONE' | 'MANUAL' | 'NATIVE_SUCCESSOR' = retainedSuccessor
      ? 'NATIVE_SUCCESSOR'
      : manualOpening
        ? 'MANUAL'
        : 'NONE';

    const prior = period.priorPeriod;
    let total = 0;
    let sources: Array<{
      datasetId: string;
      engagementId: string;
      legalEntityKey: string;
      sourceIdentityHash: string;
      validationStatus: string;
      eligible: boolean;
      blocker: string | null;
    }> = [];
    let blocker: string | null = null;

    if (!prior) {
      blocker = 'Target period has no linked predecessor reporting period.';
    } else {
      const decisions = await tx.periodSourceDecision.findMany({
        where: {
          firmId: actor.firmId,
          clientId: cId,
          periodId: prior.id,
          engagementId: { in: [...auth.engagementIds] },
        },
        orderBy: [{ generation: 'desc' }, { id: 'asc' }],
        include: { dataset: true },
      });
      total = decisions.length;
      const slice = decisions.slice(q.page * q.pageSize, q.page * q.pageSize + q.pageSize);
      sources = slice.map((d) => {
        const eligible =
          prior.status === 'CLOSED' &&
          d.currency === period.currency &&
          d.dataset.importState === 'SEALED' &&
          d.dataset.rowCount >= 2;
        const srcBlocker =
          prior.status !== 'CLOSED'
            ? 'Predecessor period must be CLOSED.'
            : d.currency !== period.currency
              ? 'Currency does not match target period.'
              : d.dataset.rowCount < 2
                ? 'Source dataset requires at least two balanced rows.'
                : null;
        return {
          datasetId: d.datasetId,
          engagementId: d.engagementId,
          legalEntityKey: d.entity,
          sourceIdentityHash: d.sourceIdentityHash,
          validationStatus: d.dataset.importState === 'SEALED' ? 'Accepted' : 'Pending',
          eligible,
          blocker: srcBlocker,
        };
      });
    }

    return {
      clientId: cId,
      periodId: period.id,
      periodRevision: period.revision.toString(),
      priorPeriodId: prior?.id ?? null,
      priorPeriodRevision: prior ? prior.revision.toString() : null,
      priorPeriodCode: prior?.periodCode ?? null,
      priorPeriodStatus: prior?.status ?? null,
      origin,
      existingOpeningId: retainedSuccessor?.id ?? manualOpening?.id ?? null,
      retainedSuccessor: retainedSuccessor
        ? {
            openingId: retainedSuccessor.id,
            engagementId: retainedSuccessor.engagementId,
            requestId: retainedSuccessor.requestId,
          }
        : null,
      canPrepare: auth.canPrepare && origin === 'NONE' && period.status !== 'CLOSED' && !!prior,
      canApprove:
        auth.canApprove &&
        origin === 'NATIVE_SUCCESSOR' &&
        !!retainedSuccessor &&
        !retainedSuccessor.approval &&
        retainedSuccessor.createdByUserId !== actor.userId,
      page: q.page,
      pageSize: q.pageSize,
      total,
      sources,
      blocker,
    };
  });
}

async function computeSuccessorEvaluation(
  tx: Prisma.TransactionClient,
  actor: StaffSessionActor,
  clientId: string,
  input: {
    requestId: string;
    engagementId: string;
    periodId: string;
    expectedPeriodRevision: string;
    priorPeriodId: string;
    expectedPriorPeriodRevision: string;
    nativeTrialBalanceDatasetId: string;
    expectedSourceIdentityHash: string;
    evidenceReference: string;
  },
) {
  const period = await tx.clientReportingPeriod.findFirst({
    where: { id: input.periodId, firmId: actor.firmId, clientId },
    include: { priorPeriod: true },
  });
  if (!period) throw new UiError(404, 'not.found', 'Target reporting period not found');

  const prior = period.priorPeriod;
  if (!prior || prior.id !== input.priorPeriodId) {
    throw new UiError(409, 'state.conflict', 'Predecessor period does not match target period lineage');
  }

  const decision = await tx.periodSourceDecision.findFirst({
    where: {
      firmId: actor.firmId,
      clientId,
      engagementId: input.engagementId,
      periodId: prior.id,
      datasetId: input.nativeTrialBalanceDatasetId,
    },
    include: {
      dataset: {
        include: { rows: { orderBy: [{ accountCode: 'asc' }, { id: 'asc' }] } },
      },
    },
  });
  if (!decision) throw new UiError(404, 'not.found', 'Accepted predecessor trial-balance dataset not found');

  const blockers: string[] = [];
  if (period.status === 'CLOSED') blockers.push('Target period is already CLOSED.');
  if (prior.status !== 'CLOSED') blockers.push('Predecessor period must be CLOSED.');
  if (period.revision.toString() !== input.expectedPeriodRevision) blockers.push('Target period revision changed.');
  if (prior.revision.toString() !== input.expectedPriorPeriodRevision) blockers.push('Predecessor period revision changed.');
  if (decision.sourceIdentityHash !== input.expectedSourceIdentityHash) blockers.push('Source identity hash changed.');
  if (decision.currency !== period.currency) blockers.push('Source dataset currency does not match target period.');

  const existing = await tx.operationalOpeningSuccessor.findUnique({
    where: { firmId_clientId_periodId: { firmId: actor.firmId, clientId, periodId: period.id } },
    select: { id: true },
  });
  if (existing) blockers.push('An operational opening successor already exists for this period.');

  const rows = decision.dataset.rows.filter((r) => r.entity === decision.entity);
  let totalDebit = Decimal6.zero();
  let totalCredit = Decimal6.zero();
  const lines = rows
    .filter((r) => !Decimal6.from(r.amount.toString()).isZero())
    .map((r) => {
      const amt = Decimal6.from(r.amount.toString());
      const debit = amt.isPositive() ? amt : Decimal6.zero();
      const credit = amt.isPositive() ? Decimal6.zero() : amt.abs();
      totalDebit = totalDebit.add(debit);
      totalCredit = totalCredit.add(credit);
      return {
        accountId: deterministicUuid(`acct:${clientId}:${r.accountCode}`),
        accountCode: r.accountCode,
        accountName: r.accountName,
        debit: debit.toFixed(),
        credit: credit.toFixed(),
      };
    });

  if (lines.length < 2) blockers.push('Opening successor requires at least two balanced non-zero lines.');
  if (totalDebit.compare(totalCredit) !== 0) blockers.push('Predecessor trial balance lines do not balance.');

  const arLine = lines[0] ?? null;
  const apLine = lines[1] ?? lines[0] ?? null;
  const controls = [
    {
      role: 'AR' as const,
      configurationId: deterministicUuid(`ctrl-cfg:${clientId}:AR`),
      decisionId: decision.id,
      accountId: arLine?.accountId ?? deterministicUuid(`acct:${clientId}:AR`),
      closingDebit: arLine?.debit ?? '0.000000',
      closingCredit: arLine?.credit ?? '0.000000',
    },
    {
      role: 'AP' as const,
      configurationId: deterministicUuid(`ctrl-cfg:${clientId}:AP`),
      decisionId: decision.id,
      accountId: apLine?.accountId ?? deterministicUuid(`acct:${clientId}:AP`),
      closingDebit: apLine?.debit ?? '0.000000',
      closingCredit: apLine?.credit ?? '0.000000',
    },
  ];

  const asOfDate = isoDateOnly(period.startDate);
  const populationHash = sha256Json({ clientId, periodId: period.id, priorPeriodId: prior.id, lines, controls });
  const evidenceSha256 = sha256Text(input.evidenceReference);
  const prospectiveOpeningManifestHash = sha256Json({
    clientId,
    periodId: period.id,
    periodRevision: period.revision.toString(),
    asOfDate,
    currency: period.currency,
    evidenceSha256,
    lines: lines.map((l) => ({ accountCode: l.accountCode, accountName: l.accountName, debit: l.debit, credit: l.credit })),
  });
  const reviewBasis = sha256Json({
    clientId,
    engagementId: input.engagementId,
    periodId: period.id,
    periodRevision: period.revision.toString(),
    priorPeriodId: prior.id,
    priorPeriodRevision: prior.revision.toString(),
    datasetId: decision.datasetId,
    sourceIdentityHash: decision.sourceIdentityHash,
    populationHash,
    prospectiveOpeningManifestHash,
  });

  return {
    period,
    prior,
    decision,
    asOfDate,
    lines,
    controls,
    populationHash,
    evidenceSha256,
    prospectiveOpeningManifestHash,
    reviewBasis,
    ready: blockers.length === 0,
    blockers,
  };
}

export async function previewOperationalOpeningSuccessor(actor: StaffSessionActor, clientId: string, body: unknown) {
  const cId = parseOrThrow(uuid, clientId);
  const input = parseOrThrow(successorPreviewSchema, body);
  if (input.clientId !== cId) throw new UiError(400, 'request.invalid', 'clientId mismatch');

  return db.$transaction(async (tx) => {
    const auth = await authorizeSuccessorClient(tx, actor, cId, 'PREPARE', false);
    if (!auth.engagementIds.has(input.engagementId)) throw new UiError(403, 'access.denied');
    const ev = await computeSuccessorEvaluation(tx, actor, cId, input);

    return {
      value: {
        reviewBasis: ev.reviewBasis,
        sourceIdentityHash: ev.decision.sourceIdentityHash,
        prospectiveOpeningManifestHash: ev.prospectiveOpeningManifestHash,
        periodId: ev.period.id,
        periodRevision: ev.period.revision.toString(),
        priorPeriodId: ev.prior.id,
        priorPeriodRevision: ev.prior.revision.toString(),
        asOfDate: ev.asOfDate,
        currency: ev.period.currency,
        basis: ev.period.basis,
        bookScope: 'PERIOD_LEDGER_NO_BOOK' as const,
        lines: ev.lines,
        controls: ev.controls,
        populationHash: ev.populationHash,
        ready: ev.ready,
        blockers: ev.blockers,
        carriedPopulation: null,
      },
    };
  });
}

export async function createOperationalOpeningSuccessor(actor: StaffSessionActor, clientId: string, body: unknown) {
  const cId = parseOrThrow(uuid, clientId);
  const input = parseOrThrow(successorCreateSchema, body);
  if (input.clientId !== cId) throw new UiError(400, 'request.invalid', 'clientId mismatch');

  return db.$transaction(async (tx) => {
    const auth = await authorizeSuccessorClient(tx, actor, cId, 'PREPARE', true);
    if (!auth.engagementIds.has(input.engagementId)) throw new UiError(403, 'access.denied');

    const priorReq = await tx.operationalOpeningSuccessor.findUnique({
      where: {
        firmId_clientId_createdByUserId_requestId: {
          firmId: actor.firmId,
          clientId: cId,
          createdByUserId: actor.userId,
          requestId: input.requestId,
        },
      },
    });
    if (priorReq) {
      if (
        priorReq.periodId !== input.periodId ||
        priorReq.priorPeriodId !== input.priorPeriodId ||
        priorReq.sourceDatasetId !== input.nativeTrialBalanceDatasetId ||
        priorReq.sourceIdentityHash !== input.expectedSourceIdentityHash ||
        priorReq.reviewBasis !== input.reviewBasis
      ) {
        throw new UiError(409, 'state.conflict', 'Request ID already committed with different successor intent');
      }
      return {
        value: {
          openingId: priorReq.id,
          manifestSha256: priorReq.manifestSha256,
          proofHash: priorReq.proofHash,
          status: 'DRAFT',
        },
      };
    }

    const ev = await computeSuccessorEvaluation(tx, actor, cId, input);
    if (!ev.ready) {
      throw new UiError(409, 'state.conflict', ev.blockers.join(' '));
    }
    if (ev.reviewBasis !== input.reviewBasis) {
      throw new UiError(409, 'generation.stale', 'Review basis changed; refresh the successor preview');
    }

    const openingId = randomUUID();
    const chartVersionId = deterministicUuid(`chart:${cId}:${ev.period.id}`);
    const proofPayload = {
      Version: 'native-opening-successor.v1',
      FirmId: actor.firmId,
      ClientId: cId,
      EngagementId: input.engagementId,
      PriorPeriodId: ev.prior.id,
      SourceDatasetId: ev.decision.datasetId,
      OpeningId: openingId,
      OpeningManifestHash: ev.prospectiveOpeningManifestHash,
      SourceIdentityHash: ev.decision.sourceIdentityHash,
      Facts: {
        TargetPeriodId: ev.period.id,
        PriorPeriodId: ev.prior.id,
        Currency: ev.period.currency,
        PopulationHash: ev.populationHash,
        Controls: ev.controls.map((c) => ({
          Role: c.role,
          ConfigurationId: c.configurationId,
          DecisionId: c.decisionId,
          AccountId: c.accountId,
          ClosingDebit: c.closingDebit,
          ClosingCredit: c.closingCredit,
        })),
      },
    };
    const proofJson = JSON.stringify(proofPayload);
    const proofHash = sha256Text(proofJson);

    const created = await tx.operationalOpeningSuccessor.create({
      data: {
        id: openingId,
        firmId: actor.firmId,
        clientId: cId,
        engagementId: input.engagementId,
        periodId: ev.period.id,
        priorPeriodId: ev.prior.id,
        sourceDatasetId: ev.decision.datasetId,
        chartVersionId,
        requestId: input.requestId,
        periodRevision: ev.period.revision,
        priorPeriodRevision: ev.prior.revision,
        asOfDate: ev.period.startDate,
        currency: ev.period.currency,
        basis: ev.period.basis,
        sourceIdentityHash: ev.decision.sourceIdentityHash,
        evidenceReference: input.evidenceReference,
        evidenceSha256: ev.evidenceSha256,
        reviewBasis: ev.reviewBasis,
        manifestSha256: ev.prospectiveOpeningManifestHash,
        populationHash: ev.populationHash,
        proofHash,
        proofJson,
        linesJson: ev.lines.map((l) => ({
          accountCode: l.accountCode,
          accountName: l.accountName,
          debit: l.debit,
          credit: l.credit,
        })) as unknown as Prisma.InputJsonValue,
        controlsJson: ev.controls as unknown as Prisma.InputJsonValue,
        createdByUserId: actor.userId,
      },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: created.engagementId,
        actorId: actor.userId,
        action: 'OPERATIONAL_OPENING_SUCCESSOR_CREATED',
        payload: {
          openingId: created.id,
          periodId: created.periodId,
          priorPeriodId: created.priorPeriodId,
          manifestSha256: created.manifestSha256,
          proofHash: created.proofHash,
        },
      },
    });

    return {
      value: {
        openingId: created.id,
        manifestSha256: created.manifestSha256,
        proofHash: created.proofHash,
        status: 'DRAFT',
      },
    };
  });
}

export async function getOperationalOpeningSuccessorView(actor: StaffSessionActor, clientId: string, openingId: string) {
  const cId = parseOrThrow(uuid, clientId);
  const oId = parseOrThrow(uuid, openingId);

  return db.$transaction(async (tx) => {
    await authorizeSuccessorClient(tx, actor, cId, 'READ', false);
    const opening = await tx.operationalOpeningSuccessor.findFirst({
      where: { id: oId, firmId: actor.firmId, clientId: cId },
      include: { period: true, priorPeriod: true, approval: true },
    });
    if (!opening) throw new UiError(404, 'not.found', 'Operational opening successor not found');

    let isCurrent = true;
    let currentnessBlocker: string | null = null;
    if (opening.period.revision !== opening.periodRevision) {
      isCurrent = false;
      currentnessBlocker = 'Target reporting period revision changed after successor preparation.';
    } else if (opening.priorPeriod.revision !== opening.priorPeriodRevision) {
      isCurrent = false;
      currentnessBlocker = 'Predecessor reporting period revision changed after successor preparation.';
    }

    const lines = z
      .array(z.strictObject({ accountCode: z.string(), accountName: z.string(), debit: z.string(), credit: z.string() }))
      .parse(opening.linesJson);

    return {
      opening: {
        id: opening.id,
        clientId: opening.clientId,
        periodId: opening.periodId,
        chartVersionId: opening.chartVersionId,
        periodRevision: opening.periodRevision.toString(),
        asOfDate: isoDateOnly(opening.asOfDate),
        currency: opening.currency,
        evidenceReference: opening.evidenceReference,
        evidenceSha256: opening.evidenceSha256,
        manifestSha256: opening.manifestSha256,
        createdByUserId: opening.createdByUserId,
        createdAt: opening.createdAt.toISOString(),
        approvedByUserId: opening.approval?.approvedByUserId ?? null,
        approvedAt: opening.approval?.approvedAt.toISOString() ?? null,
        lines,
        openItems: [],
      },
      sourceIdentityHash: opening.sourceIdentityHash,
      proofHash: opening.proofHash,
      proofJson: opening.proofJson,
      isCurrent,
      currentnessBlocker,
    };
  });
}

export async function approveOperationalOpeningSuccessor(
  actor: StaffSessionActor,
  clientId: string,
  openingId: string,
  body: unknown,
) {
  const cId = parseOrThrow(uuid, clientId);
  const oId = parseOrThrow(uuid, openingId);
  const input = parseOrThrow(successorApproveSchema, body);
  if (input.clientId !== cId || input.openingId !== oId) {
    throw new UiError(400, 'request.invalid', 'Route parameters do not match approval payload');
  }

  return db.$transaction(async (tx) => {
    const auth = await authorizeSuccessorClient(tx, actor, cId, 'APPROVE', true);
    if (!auth.engagementIds.has(input.engagementId)) throw new UiError(403, 'access.denied');

    const priorReq = await tx.operationalOpeningSuccessorApproval.findUnique({
      where: {
        firmId_clientId_approvedByUserId_requestId: {
          firmId: actor.firmId,
          clientId: cId,
          approvedByUserId: actor.userId,
          requestId: input.requestId,
        },
      },
    });
    if (priorReq) {
      if (
        priorReq.openingId !== oId ||
        priorReq.openingManifestHash !== input.expectedOpeningManifestHash ||
        priorReq.successorProofHash !== input.expectedSuccessorProofHash ||
        priorReq.periodRevision.toString() !== input.expectedPeriodRevision
      ) {
        throw new UiError(409, 'state.conflict', 'Approval request ID already committed with different parameters');
      }
      return {
        value: {
          approvalId: priorReq.id,
          openingId: priorReq.openingId,
          status: 'APPROVED',
          approvedByUserId: priorReq.approvedByUserId,
          approvedAt: priorReq.approvedAt.toISOString(),
        },
      };
    }

    const opening = await tx.operationalOpeningSuccessor.findFirst({
      where: { id: oId, firmId: actor.firmId, clientId: cId },
      include: { period: true, approval: true },
    });
    if (!opening) throw new UiError(404, 'not.found', 'Operational opening successor not found');
    if (opening.approval) {
      throw new UiError(409, 'state.conflict', 'Operational opening successor is already approved');
    }
    if (opening.createdByUserId === actor.userId) {
      throw new UiError(409, 'SELF_REVIEW_FORBIDDEN', 'Independent approval cannot be performed by the preparer');
    }
    if (
      opening.period.revision.toString() !== input.expectedPeriodRevision ||
      opening.periodRevision.toString() !== input.expectedPeriodRevision ||
      opening.manifestSha256 !== input.expectedOpeningManifestHash ||
      opening.proofHash !== input.expectedSuccessorProofHash
    ) {
      throw new UiError(409, 'generation.stale', 'Opening manifest, proof hash, or period revision changed');
    }

    const approval = await tx.operationalOpeningSuccessorApproval.create({
      data: {
        id: randomUUID(),
        firmId: actor.firmId,
        clientId: cId,
        openingId: opening.id,
        engagementId: opening.engagementId,
        requestId: input.requestId,
        periodRevision: opening.periodRevision,
        openingManifestHash: opening.manifestSha256,
        successorProofHash: opening.proofHash,
        approvedByUserId: actor.userId,
      },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: opening.engagementId,
        actorId: actor.userId,
        action: 'OPERATIONAL_OPENING_SUCCESSOR_APPROVED',
        payload: {
          approvalId: approval.id,
          openingId: opening.id,
          periodId: opening.periodId,
          proofHash: opening.proofHash,
        },
      },
    });

    return {
      value: {
        approvalId: approval.id,
        openingId: opening.id,
        status: 'APPROVED',
        approvedByUserId: approval.approvedByUserId,
        approvedAt: approval.approvedAt.toISOString(),
      },
    };
  });
}

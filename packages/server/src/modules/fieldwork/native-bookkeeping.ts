import type { Prisma } from '../../generated/prisma/client.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { lockStaffSession } from '../../platform/staff-session-lock.js';
import { readableUiScope } from '../../platform/ui-scope.js';

type Tx = Prisma.TransactionClient;
type Power = 'NATIVE_BOOKKEEPING_PROFILE' | 'COUNTERPARTY_MANAGE' | 'COUNTERPARTY_REVIEW' | 'NATIVE_ACCOUNT_ROLE_MANAGE' | 'NATIVE_ACCOUNT_ROLE_REVIEW'
  | 'NATIVE_PERIOD_MANAGE' | 'NATIVE_OPERATIONAL_JOURNAL_DRAFT' | 'NATIVE_OPERATIONAL_JOURNAL_REVIEW' | 'NATIVE_OPERATIONAL_JOURNAL_POST' | 'NATIVE_OPERATIONAL_JOURNAL_REVERSE'
  | 'NATIVE_OPERATIONAL_OPENING_PREPARE' | 'NATIVE_OPERATIONAL_OPENING_APPROVE' | 'NATIVE_INVOICE_DRAFT' | 'NATIVE_INVOICE_SUBMIT' | 'NATIVE_INVOICE_REVIEW' | 'NATIVE_INVOICE_APPROVE' | 'NATIVE_OPEN_ITEM_READ'
  | 'NATIVE_CREDIT_SUBMIT' | 'NATIVE_CREDIT_REVIEW' | 'NATIVE_CREDIT_APPROVE' | 'NATIVE_OPEN_ITEM_ALLOCATE_PREPARE' | 'NATIVE_OPEN_ITEM_ALLOCATE_REVIEW' | 'NATIVE_MANUAL_SETTLEMENT_DRAFT' | 'NATIVE_LEDGER_CAPTURE' | 'NATIVE_PERIOD_READINESS';

export const nativeBookkeepingEnabled = () => process.env['AUDITSPHERE_NATIVE_BOOKKEEPING_ENABLED'] === 'true';

// A generic accounting screen or a single engagement permission cannot authorize
// a client-wide change. The new power is separate from the existing work grant.
export async function bookkeepingSeat(tx: Tx, actor: StaffSessionActor, clientId: string, capability: Power) {
  if (!nativeBookkeepingEnabled() || !actor.staff) return null;
  const at = new Date();
  const { userId, firmId } = actor;
  const identity = await tx.user.findFirst({ where: { id: userId, active: true }, select: { role: true } });
  const roles = capability === 'COUNTERPARTY_MANAGE' || capability === 'NATIVE_ACCOUNT_ROLE_MANAGE' ||
    capability === 'NATIVE_OPERATIONAL_JOURNAL_DRAFT' || capability === 'NATIVE_OPERATIONAL_JOURNAL_REVERSE' ||
    capability === 'NATIVE_OPERATIONAL_OPENING_PREPARE' || capability === 'NATIVE_INVOICE_DRAFT' || capability === 'NATIVE_INVOICE_SUBMIT' || capability === 'NATIVE_CREDIT_SUBMIT' || capability === 'NATIVE_OPEN_ITEM_ALLOCATE_PREPARE' || capability === 'NATIVE_LEDGER_CAPTURE' || capability === 'NATIVE_PERIOD_READINESS' || capability === 'NATIVE_MANUAL_SETTLEMENT_DRAFT' || capability === 'NATIVE_OPEN_ITEM_READ' ? ['PREPARER', 'REVIEWER', 'APPROVER'] : ['REVIEWER', 'APPROVER'];
  if (!identity || !roles.includes(identity.role)) return null;
  const required = ['FIELDWORK_WRITE', capability, ...(capability === 'NATIVE_LEDGER_CAPTURE' || capability === 'NATIVE_PERIOD_READINESS' ? ['ENGAGEMENT_READ'] : [])];
  const grants = await tx.roleGrant.findMany({ where: {
    userId, firmId, engagementId: null, capability: { in: required }, grantedAt: { lte: at }, revokedAt: null,
    AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: at } }] }, { OR: [{ clientId }, { clientId: null }] }],
  }, select: { capability: true } });
  if (!required.every(want => grants.some(grant => grant.capability === want))) return null;
  const scope = await readableUiScope(actor, capability, at, clientId, tx);
  return scope?.engagements.filter(e => e.clientId === clientId && e.membershipRole === identity.role)
    .map(e => e.id).sort()[0] ?? null;
}

// Never pre-filter to an old favourable decision if a newer row blocks the client.
// Acceptance and accounting generations are different concepts.
export async function currentBookkeepingDecision(tx: Tx, firmId: string, clientId: string) {
  const client = await tx.client.findFirst({ where: { id: clientId, firmId, status: 'ACTIVE' },
    select: { inputGeneration: true } });
  if (!client) return null;
  const decision = await tx.clientAcceptanceDecision.findFirst({
    where: { firmId, clientId, engagementId: null, serviceRoute: 'BOOKKEEPING' },
    orderBy: [{ generation: 'desc' }, { decidedAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
    select: { id: true, opportunityId: true, generation: true, decision: true, conditions: true, decidedAt: true,
      decidedByUserId: true, evaluationSnapshotDigest: true, evaluationTemplateVersion: true },
  });
  if (!decision || decision.opportunityId || decision.generation !== client.inputGeneration ||
      decision.decision !== 'Accepted' || decision.conditions || !decision.decidedAt ||
      decision.decidedAt > new Date() || !decision.decidedByUserId || !/^[a-f0-9]{64}$/.test(decision.evaluationSnapshotDigest) ||
      ['', 'NONE'].includes(decision.evaluationTemplateVersion.trim())) return null;
  return decision.id;
}

export async function profileSetup(tx: Tx, actor: StaffSessionActor, clientId: string) {
  const where = { firmId: actor.firmId, clientId };
  const profile = await tx.accountingProfileRevision.findFirst({ where, orderBy: { revision: 'desc' },
    select: { sourceMode: true, nativeAcceptanceDecisionId: true } });
  const native = profile?.sourceMode === 'NATIVE_BOOKKEEPING';
  if (!nativeBookkeepingEnabled() && !native) return undefined;
  const inactive = { canCreate: false, acceptanceDecisionId: null, active: false };
  if (!nativeBookkeepingEnabled()) return inactive;
  if (native) {
    const parties = await nativeClientAccess(tx, actor, clientId, 'counterparties');
    const active = !!profile.nativeAcceptanceDecisionId && !!await currentBookkeepingDecision(tx, actor.firmId, clientId);
    const roles = await nativeClientAccess(tx, actor, clientId, 'accountRoles');
    const operational = await nativePeriodAccess(tx, actor, clientId);
    let periodSetup;
    if (operational) {
      const { period, mandateId, profile, manager, writer, reviewer } = operational;
      periodSetup = { nativePosting: true, canReadLedger: !!period && !!mandateId && !!(writer || reviewer) && !operational.openingPending,
        profileId: profile.profileId, acceptanceDecisionId: mandateId,
        canCreate: !!manager && !period && !!mandateId, canReview: !!reviewer && !!period && !!mandateId, canDraft: !!writer && !!period && !!mandateId,
        periods: period ? [{ id: period.id, code: period.periodCode, basis: period.basis,
          start: period.startDate.toISOString().slice(0,10), end: period.endDate.toISOString().slice(0,10),
          currency: period.currency, status: period.status, revision: period.revision.toString() }] : [] };
    }
    const openingSetup = await nativeOpeningSetup(tx, actor, clientId);
    const invoice = parties?.permission.canManage ? await nativeInvoiceAccess(tx, actor, clientId) : null;
    const invoiceReview = await invoiceReviewSetup(tx, actor, clientId, invoice);
    const credit = await nativeCreditAccess(tx, actor, clientId);
    const creditNotes = credit.maker || credit.reviewer ? {
      canSubmitSales: !!credit.maker, canSubmitPurchase: !!credit.maker,
      canReturnSales: !!credit.reviewer, canReturnPurchase: !!credit.reviewer, canApprove: credit.canPost,
    } : undefined;
    const openItems = await nativeOpenItemAccess(tx, actor, clientId);
    const openItemSetup = openItems ? {
      periodId: openItems.period.id, periodCode: openItems.period.periodCode, currency: openItems.period.currency,
      start: openItems.period.startDate.toISOString().slice(0, 10), end: openItems.period.endDate.toISOString().slice(0, 10),
      canRead: true,
    } : undefined;
    const allocation = openItemSetup && active ? await nativeAllocationAccess(tx,actor,clientId) : null;
    const allocationSetup = openItemSetup && allocation && (allocation.maker || allocation.reviewer) ? {
      canPrepare:!!allocation.maker, canReview:!!allocation.reviewer, periodId:openItemSetup.periodId,
      start:openItemSetup.start, end:openItemSetup.end, currency:openItemSetup.currency,
    } : undefined;
    const readiness = active ? await nativeReadinessAccess(tx,actor,clientId) : null;
    const periodReadiness = readiness ? { periodId:readiness.period.id, canRead:true } : undefined;
    const capture = active ? await nativeCaptureAccess(tx,actor,clientId) : null;
    const ledgerCapture = capture && !capture.blocked ? {
      engagementId: capture.seat, canCapture: true,
      periods: [{ id: capture.period.id, code: capture.period.periodCode, basis: capture.period.basis,
        start: capture.period.startDate.toISOString().slice(0,10), end: capture.period.endDate.toISOString().slice(0,10),
        currency: capture.period.currency, status: capture.period.status, revision: capture.period.revision.toString() }],
    } : undefined;
    const settlement = active ? await nativeSettlementAccess(tx,actor,clientId) : null;
    const settlementSetup = settlement ? {
      canPrepare:true, periodId:settlement.period.id, currency:settlement.period.currency,
      start:settlement.period.startDate.toISOString().slice(0,10), end:settlement.period.endDate.toISOString().slice(0,10),
    } : undefined;
    const invoiceSetup = invoice ? { canCreate: !!invoice.mandateId,
      period: { id: invoice.period.id, code: invoice.period.periodCode, basis: invoice.period.basis, currency: invoice.period.currency,
        start: invoice.period.startDate.toISOString().slice(0,10), end: invoice.period.endDate.toISOString().slice(0,10),
        status: invoice.period.status, revision: invoice.period.revision.toString() } } : null;
    return { ...inactive, active, ...(periodReadiness ? { periodReadiness } : {}), ...(ledgerCapture ? { ledgerCapture } : {}), ...(settlementSetup ? { settlementSetup } : {}), ...(allocationSetup ? { allocationSetup } : {}), ...(creditNotes ? { creditNotes } : {}), ...(invoiceSetup ? { invoiceSetup } : {}), ...(invoiceReview ? { invoiceReview } : {}), ...(openItemSetup ? { openItemSetup } : {}), ...(openingSetup ? { openingSetup } : {}), ...(periodSetup ? { periodSetup } : {}), ...(parties ? { counterparties: parties.permission } : {}),
      ...(roles ? { accountRoles: { nativeControlRoles: true, canPropose: roles.permission.canManage, canReview: roles.permission.canReview } } : {}) };
  }
  if (profile || await tx.clientReportingPeriod.count({ where }) ||
      !await bookkeepingSeat(tx, actor, clientId, 'NATIVE_BOOKKEEPING_PROFILE')) return inactive;
  const acceptanceDecisionId = await currentBookkeepingDecision(tx, actor.firmId, clientId);
  return { active: !!acceptanceDecisionId, canCreate: !!acceptanceDecisionId, acceptanceDecisionId };
}

type Domain = 'counterparties' | 'accountRoles';
export async function nativeClientAccess(tx: Tx, actor: StaffSessionActor, clientId: string, domain: Domain) {
  const where = { firmId: actor.firmId, clientId };
  const [writer, reviewer] = await Promise.all([
    bookkeepingSeat(tx, actor, clientId, domain === 'counterparties' ? 'COUNTERPARTY_MANAGE' : 'NATIVE_ACCOUNT_ROLE_MANAGE'),
    bookkeepingSeat(tx, actor, clientId, domain === 'counterparties' ? 'COUNTERPARTY_REVIEW' : 'NATIVE_ACCOUNT_ROLE_REVIEW'),
  ]);
  if (!writer && !reviewer) return null;
  const profile = await tx.accountingProfileRevision.findFirst({ where: { ...where, revision: 1n, sourceMode: 'NATIVE_BOOKKEEPING',
    nativeAcceptanceDecisionId: { not: null } }, select: { profileId: true, currency: true } });
  const mandateId = profile && await currentBookkeepingDecision(tx, actor.firmId, clientId);
  return { domain, writer, reviewer, profile, mandateId, permission: {
    canManage: !!writer && !!mandateId, canReview: !!reviewer && !!mandateId,
  } };
}

export async function lockNativeClient(tx: Tx, actor: StaffSessionActor, clientId: string) {
  const { firmId, userId } = actor;
  const target = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Client"
    WHERE id=${clientId}::uuid AND "firmId"=${firmId}::uuid FOR UPDATE`;
  if (!target.length) throw new UiError(403, 'scope.denied');
  await lockStaffSession(tx, actor);
  await tx.$queryRaw`SELECT "userId" FROM "Membership" WHERE "userId"=${userId}::uuid
    AND "firmId"=${firmId}::uuid AND "clientId"=${clientId}::uuid FOR SHARE`;
  await tx.$queryRaw`SELECT id FROM "RoleGrant" WHERE "userId"=${userId}::uuid
    AND "firmId"=${firmId}::uuid AND "engagementId" IS NULL AND "revokedAt" IS NULL FOR SHARE`;
}

export async function nativePeriodAccess(tx: Tx, actor: StaffSessionActor, clientId: string) {
  const [manager, writer, reviewer, postingSeat, reversalSeat] = await Promise.all([
    bookkeepingSeat(tx, actor, clientId, 'NATIVE_PERIOD_MANAGE'),
    bookkeepingSeat(tx, actor, clientId, 'NATIVE_OPERATIONAL_JOURNAL_DRAFT'),
    bookkeepingSeat(tx, actor, clientId, 'NATIVE_OPERATIONAL_JOURNAL_REVIEW'),
    bookkeepingSeat(tx, actor, clientId, 'NATIVE_OPERATIONAL_JOURNAL_POST'),
    bookkeepingSeat(tx, actor, clientId, 'NATIVE_OPERATIONAL_JOURNAL_REVERSE'),
  ]);
  if (!manager && !writer && !reviewer) return null;
  const basis = await nativePeriodBasis(tx, actor, clientId);
  if (!basis) return null;
  const openingPending = !!basis.period && !!await tx.nativeOperationalOpeningBalance.findFirst({
    where: { firmId: actor.firmId, clientId, periodId: basis.period.id, approval: null }, select: { id: true },
  });
  const poster = reviewer && postingSeat === reviewer ? reviewer : null;
  const reverser = writer && reversalSeat === writer ? writer : null;
  return { manager, writer, reviewer, poster, reverser, openingPending, ...basis };
}

async function nativePeriodBasis(tx: Tx, actor: StaffSessionActor, clientId: string) {
  const where = { firmId: actor.firmId, clientId };
  const profile = await tx.accountingProfileRevision.findFirst({ where: { ...where, sourceMode: 'NATIVE_BOOKKEEPING',
    revision: 1n, nativeAcceptanceDecisionId: { not: null } }, select: { profileId: true, currency: true } });
  if (!profile) return null;
  const mandateId = await currentBookkeepingDecision(tx, actor.firmId, clientId);
  const period = await tx.nativeBookkeepingPeriod.findFirst({ where: { ...where, nativeProfileId: profile.profileId,
    profileRevision: 1n, currency: profile.currency, status: 'DRAFT', revision: 1n } });
  return { mandateId, profile, period };
}

export async function nativeOpeningAccess(tx: Tx, actor: StaffSessionActor, clientId: string) {
  const [preparer, approver] = await Promise.all([
    bookkeepingSeat(tx, actor, clientId, 'NATIVE_OPERATIONAL_OPENING_PREPARE'),
    bookkeepingSeat(tx, actor, clientId, 'NATIVE_OPERATIONAL_OPENING_APPROVE'),
  ]);
  if (!preparer && !approver) return null;
  const basis = await nativePeriodBasis(tx, actor, clientId);
  if (!basis?.period) return null;
  return { ...basis, period: basis.period, preparer, approver };
}

async function nativeOpeningSetup(tx: Tx, actor: StaffSessionActor, clientId: string) {
  const context = await nativeOpeningAccess(tx, actor, clientId);
  if (!context) return null;
  const { period, mandateId, approver, preparer } = context;
  const where = { firmId: actor.firmId, clientId };
  const opening = await tx.nativeOperationalOpeningBalance.findFirst({
    where: { ...where, periodId: period.id }, select: { actorId: true, approval: { select: { id: true } } },
  });
  const posted = await tx.nativeOperationalJournalTransition.findFirst({
    where: { ...where, action: 'POST', journal: { periodId: period.id } }, select: { id: true },
  }) ?? await tx.nativeOperationalInvoiceApproval.findFirst({
    where: { ...where, openItem: { periodId: period.id } }, select: { id: true },
  });
  return {
    period: { id: period.id, code: period.periodCode, basis: period.basis, currency: period.currency,
      start: period.startDate.toISOString().slice(0, 10), end: period.endDate.toISOString().slice(0, 10),
      status: period.status, revision: period.revision.toString() },
    canPrepare: !!mandateId && !posted && !!preparer && !opening,
    canApprove: !!mandateId && !posted && !!approver && !!opening && !opening.approval && opening.actorId !== actor.userId,
  };
}

export async function nativeInvoiceAccess(tx: Tx, actor: StaffSessionActor, clientId: string) {
  const [seat, partySeat, submit] = await Promise.all([
    bookkeepingSeat(tx, actor, clientId, 'NATIVE_INVOICE_DRAFT'),
    bookkeepingSeat(tx, actor, clientId, 'COUNTERPARTY_MANAGE'),
    bookkeepingSeat(tx, actor, clientId, 'NATIVE_INVOICE_SUBMIT'),
  ]);
  if (!seat || seat !== partySeat) return null;
  const basis = await nativePeriodBasis(tx, actor, clientId);
  if (!basis?.period) return null;
  return { ...basis, period: basis.period, seat, maySubmit: submit === seat };
}

// A return reviewer may inspect an exact submitted proposal without an
// independent grant to the maker's drafts or client contact catalogue.
export const invoicePostingEnabled = () => process.env['AUDITSPHERE_NATIVE_INVOICE_POSTING_ENABLED'] === 'true';

export async function nativeInvoiceReviewAccess(tx: Tx, actor: StaffSessionActor, clientId: string) {
  const seat = await bookkeepingSeat(tx, actor, clientId, 'NATIVE_INVOICE_REVIEW');
  if (!seat) return null;
  const basis = await nativePeriodBasis(tx, actor, clientId);
  if (!basis?.period) return null;
  const approve = await bookkeepingSeat(tx, actor, clientId, 'NATIVE_INVOICE_APPROVE');
  return { ...basis, period: basis.period, seat, mayApprove: approve === seat };
}

async function invoiceReviewSetup(tx: Tx, actor: StaffSessionActor, clientId: string,
  invoice: Awaited<ReturnType<typeof nativeInvoiceAccess>>) {
  const review = await nativeInvoiceReviewAccess(tx, actor, clientId);
  const submit = invoice?.maySubmit ? invoice : null;
  if (!submit && !review) return null;
  const roles = submit?.mandateId ? await tx.nativeClientAccountRoleConfiguration.findMany({
    where: { firmId: actor.firmId, clientId, role: { in: ['AR','AP'] },
      decision: { is: { decision: 'APPROVE' } },
      effectiveFrom: { lte: submit.period.endDate },
      OR: [{ effectiveTo: null }, { effectiveTo: { gte: submit.period.startDate } }],
      chart: { is: { status: 'APPROVED', publicationDigest: { not: null } } },
      account: { is: { status: 'ACTIVE', isPosting: true } } },
    select: { id: true, role: true, effectiveFrom: true, effectiveTo: true,
      account: { select: { accountCode: true, accountName: true } } },
    orderBy: [{ role: 'asc' }, { effectiveFrom: 'desc' }, { id: 'asc' }], take: 101,
  }) : [];
  const controlRoles = roles.length > 100 ? [] : roles.map(r => ({
    id: r.id, role: r.role, accountCode: r.account.accountCode, accountName: r.account.accountName,
    effectiveFrom: r.effectiveFrom.toISOString().slice(0,10), effectiveTo: r.effectiveTo?.toISOString().slice(0,10) ?? null,
  }));
  return { canSubmit: !!submit?.mandateId && controlRoles.length !== 0, canReturn: !!review?.mandateId,
    canApprove: invoicePostingEnabled() && !!review?.mandateId && review.mayApprove, controlRoles };
}

export async function nativeOpenItemAccess(tx: Tx, actor: StaffSessionActor, clientId: string) {
  const seat = await bookkeepingSeat(tx, actor, clientId, 'NATIVE_OPEN_ITEM_READ');
  if (!seat) return null;
  const basis = await nativePeriodBasis(tx, actor, clientId);
  if (!basis?.mandateId || !basis.period) return null;
  return { seat, mandateId: basis.mandateId, period: basis.period };
}


// Credit-note rights do not confer access to the originating invoice. Require
// both current authorities, at the same live staff seat, for each side.
export const creditPostingEnabled = () => process.env['AUDITSPHERE_NATIVE_CREDIT_POSTING_ENABLED'] === 'true';

export async function nativeCreditAccess(tx: Tx, actor: StaffSessionActor, clientId: string) {
  const [submit, review] = await Promise.all([
    bookkeepingSeat(tx, actor, clientId, 'NATIVE_CREDIT_SUBMIT'),
    bookkeepingSeat(tx, actor, clientId, 'NATIVE_CREDIT_REVIEW'),
  ]);
  const writer = submit ? await nativeInvoiceAccess(tx, actor, clientId) : null;
  const reader = review ? await nativeInvoiceReviewAccess(tx, actor, clientId) : null;
  const maker = writer?.mandateId && writer.maySubmit && writer.seat === submit ? writer : null;
  const reviewer = reader?.mandateId && reader.seat === review ? reader : null;
  const basis = maker ?? reviewer;
  const mayApprove = !!reviewer && reviewer.seat === await bookkeepingSeat(tx,actor,clientId,'NATIVE_CREDIT_APPROVE');
  return { maker: maker?.seat, reviewer: reviewer?.seat, periodId: basis?.period.id, mandateId: basis?.mandateId,
    mayApprove, canPost: mayApprove && creditPostingEnabled() };
}

// Native linked allocations require both principal visibility and the command
// grant on a single active seat. They do not grant ledger posting authority.
export async function nativeAllocationAccess(tx:Tx, actor:StaffSessionActor, clientId:string) {
  const facts = await nativeOpenItemAccess(tx,actor,clientId);
  const maker = facts && await bookkeepingSeat(tx,actor,clientId,'NATIVE_OPEN_ITEM_ALLOCATE_PREPARE');
  const reviewer = facts && await bookkeepingSeat(tx,actor,clientId,'NATIVE_OPEN_ITEM_ALLOCATE_REVIEW');
  return { maker:maker && maker === facts?.seat ? maker : null, reviewer:reviewer && reviewer === facts?.seat ? reviewer : null,
    periodId:facts?.period.id, mandateId:facts?.mandateId };
}

export async function nativeSettlementAccess(tx:Tx, actor:StaffSessionActor, clientId:string) {
  const seat = await bookkeepingSeat(tx,actor,clientId,'NATIVE_MANUAL_SETTLEMENT_DRAFT');
  if (!seat) return null;
  const basis = await nativePeriodBasis(tx,actor,clientId);
  if (!basis?.period || !basis.mandateId || basis.period.mandateId !== basis.mandateId) return null;
  return {seat,period:basis.period,mandateId:basis.mandateId};
}

// Do not choose an engagement on the operator's behalf if several seats
// qualify. A client-wide grant does not substitute for a current read seat.
export async function nativeCaptureAccess(tx:Tx, actor:StaffSessionActor, clientId:string) {
  const seat = await bookkeepingSeat(tx,actor,clientId,'NATIVE_LEDGER_CAPTURE');
  if (!seat) return null;
  const current = await readableUiScope(actor, 'ENGAGEMENT_READ', new Date(), clientId, tx);
  const seats = current?.engagements.filter(e => e.clientId === clientId && e.clientStatus === 'ACTIVE' &&
    ['PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION'].includes(e.state));
  if (seats?.length !== 1 || seats[0]?.id !== seat) return null;
  const basis = await nativePeriodBasis(tx,actor,clientId);
  if (!basis?.period || !basis.mandateId || basis.period.mandateId !== basis.mandateId) return null;
  const hold = await tx.engagementHold.findFirst({ where: {
    firmId:actor.firmId,clientId,engagementId:seat,releasedAt:null,
  }, select:{id:true} });
  return { seat, blocked: !!hold, period:basis.period, mandateId:basis.mandateId };
}

export async function nativeReadinessAccess(tx: Tx, actor: StaffSessionActor, clientId: string) {
  const seat = await bookkeepingSeat(tx, actor, clientId, 'NATIVE_PERIOD_READINESS');
  if (!seat) return null;
  const basis = await nativePeriodBasis(tx, actor, clientId);
  if (!basis?.period || !basis.mandateId || basis.period.mandateId !== basis.mandateId) return null;
  return { seat, period: basis.period, mandateId: basis.mandateId };
}

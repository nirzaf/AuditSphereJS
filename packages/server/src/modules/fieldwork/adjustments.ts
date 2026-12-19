import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { db } from '../../platform/db.js';
import { Decimal6 } from '../../platform/decimal6.js';
import { requireCapability, type Scope } from '../../platform/authorization.js';
import { withUnitOfWork, lockForUpdate, type UnitOfWork } from '../../platform/unit-of-work.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { createAdjustmentJournalSchema, postAdjustmentJournalSchema, reverseAdjustmentJournalSchema } from '@auditsphere/contracts';
import type { PaginationQuery } from '@auditsphere/contracts';

/**
 * Client audit adjustment journals (C15).
 *
 * A draft is editable; posting needs `ADJUSTMENT_POST`, a balanced set of at least two lines and a
 * preparer different from the poster. A posted journal is immutable and is corrected only by a
 * reversal journal that swaps the sides. The database independently enforces balance at posting and
 * freezes posted journals and their lines.
 */
const scopeOf = (engagement: { firmId: string; clientId: string; id: string }): Scope => ({ firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id });
export const adjustmentEditableStates = ['FIELDWORK_EXECUTION', 'MANAGERIAL_REVIEW'];
function assertAdjustmentEditable(state: string) {
  if (!adjustmentEditableStates.includes(state)) throw new ConflictException('Client audit adjustments are frozen outside fieldwork and managerial review');
}

async function loadEngagement(client: typeof db | Prisma.TransactionClient, engagementId: string) {
  const engagement = await client.engagement.findUnique({ where: { id: engagementId } });
  if (!engagement) throw new NotFoundException('Engagement not found');
  return engagement;
}

function validateLines(lines: Array<{ accountCode: string; fsli?: string; debit: string; credit: string }>) {
  const parsed = lines.map((line, index) => {
    const debit = Decimal6.from(line.debit ?? '0');
    const credit = Decimal6.from(line.credit ?? '0');
    if (debit.compare(Decimal6.zero()) < 0 || credit.compare(Decimal6.zero()) < 0) throw new BadRequestException(`Line ${index + 1} cannot use a negative amount`);
    if (debit.isPositive() === credit.isPositive()) throw new BadRequestException(`Line ${index + 1} must carry exactly one of debit or credit`);
    return { position: index, accountCode: line.accountCode, fsli: line.fsli ?? null, debit, credit };
  });
  const totalDebit = Decimal6.sum(parsed.map((line) => line.debit));
  const totalCredit = Decimal6.sum(parsed.map((line) => line.credit));
  if (!totalDebit.equals(totalCredit)) throw new BadRequestException('The adjustment must balance: total debit must equal total credit');
  if (!totalDebit.isPositive()) throw new BadRequestException('The adjustment must not be zero');
  return parsed;
}

const lineTotals = (lines: Array<{ debit: { toFixed: (n: number) => string }; credit: { toFixed: (n: number) => string } }>) => ({
  debit: Decimal6.sum(lines.map((line) => Decimal6.from(line.debit.toFixed(6)))),
  credit: Decimal6.sum(lines.map((line) => Decimal6.from(line.credit.toFixed(6)))),
});

export async function createAdjustmentJournal(actorId: string, engagementId: string, input: unknown, unitOfWork?: UnitOfWork) {
  return insertAdjustmentDraft(actorId, engagementId, input, unitOfWork);
}

export async function createLinkedReversal(actorId: string, engagementId: string, input: unknown, unitOfWork: UnitOfWork, originalId: string) {
  return insertAdjustmentDraft(actorId, engagementId, input, unitOfWork, originalId);
}

async function insertAdjustmentDraft(actorId: string, engagementId: string, input: unknown, unitOfWork?: UnitOfWork, reversesJournalId?: string) {
  const parsed = createAdjustmentJournalSchema.safeParse(input);
  if (!parsed.success) throw new BadRequestException(parsed.error.issues);
  const lines = validateLines(parsed.data.lines);
  return withUnitOfWork(unitOfWork, async ({ client: tx }) => {
    await lockForUpdate(tx, 'Engagement', engagementId);
    const engagement = await loadEngagement(tx, engagementId);
    await requireCapability(tx, actorId, 'ADJUSTMENT_MANAGE', scopeOf(engagement));
    assertAdjustmentEditable(engagement.state);
    const existing = await tx.adjustmentJournal.findUnique({ where: { engagementId_reference: { engagementId, reference: parsed.data.reference } } });
    if (existing) throw new ConflictException('An adjustment with this reference already exists');
    const journal = await tx.adjustmentJournal.create({ data: { firmId: engagement.firmId, clientId: engagement.clientId, engagementId, reference: parsed.data.reference, memo: parsed.data.memo, createdBy: actorId, reversesJournalId: reversesJournalId ?? null } });
    await tx.adjustmentJournalLine.createMany({ data: lines.map((line) => ({ journalId: journal.id, position: line.position, accountCode: line.accountCode, fsli: line.fsli, debit: line.debit.toFixed(6), credit: line.credit.toFixed(6) })) });
    await tx.auditEvent.create({ data: { engagementId, actorId, action: 'ADJUSTMENT_DRAFTED', payload: { journalId: journal.id, reference: journal.reference, lines: lines.length } } });
    return { journalId: journal.id, status: journal.status, version: journal.version, reference: journal.reference, lineCount: lines.length };
  });
}

export async function postAdjustmentJournal(actorId: string, engagementId: string, journalId: string, input: unknown, unitOfWork?: UnitOfWork) {
  const parsed = postAdjustmentJournalSchema.safeParse(input);
  if (!parsed.success) throw new BadRequestException(parsed.error.issues);
  return withUnitOfWork(unitOfWork, async ({ client: tx }) => {
    await lockForUpdate(tx, 'Engagement', engagementId);
    const engagement = await loadEngagement(tx, engagementId);
    await requireCapability(tx, actorId, 'ADJUSTMENT_POST', scopeOf(engagement));
    assertAdjustmentEditable(engagement.state);
    const journal = await tx.adjustmentJournal.findFirst({ where: { id: journalId, engagementId, firmId: engagement.firmId, clientId: engagement.clientId }, include: { lines: true, periodSource: { select: { id: true } }, dispositions: { where: { kind: 'MANAGEMENT_REFUSED' }, select: { id: true } } } });
    if (!journal) throw new NotFoundException('Adjustment journal not found');
    if (journal.periodSource) throw new ConflictException('Use the source-bound journal review workflow');
    if (journal.status !== 'DRAFT') throw new ConflictException('Only a draft adjustment can be posted');
    if (journal.dispositions.length > 0) throw new ConflictException('A management-refused adjustment remains in unadjusted differences and cannot be posted');
    if (journal.createdBy === actorId) throw new ForbiddenException('The preparer cannot post their own adjustment');
    const totals = lineTotals(journal.lines);
    if (!totals.debit.equals(totals.credit) || !totals.debit.isPositive()) throw new BadRequestException('The adjustment must balance and be non-zero');
    const changed = await tx.adjustmentJournal.updateMany({ where: { id: journalId, status: 'DRAFT', version: parsed.data.expectedVersion }, data: { status: 'POSTED', postedBy: actorId, postedAt: new Date(), version: { increment: 1 } } });
    if (changed.count !== 1) throw new ConflictException('Adjustment changed; reload before posting');
    await tx.auditEvent.create({ data: { engagementId, actorId, action: 'ADJUSTMENT_POSTED', payload: { journalId, reference: journal.reference } } });
    return { journalId, status: 'POSTED', version: journal.version + 1 };
  });
}

export async function reverseAdjustmentJournal(actorId: string, engagementId: string, journalId: string, input: unknown, unitOfWork?: UnitOfWork) {
  const parsed = reverseAdjustmentJournalSchema.safeParse(input);
  if (!parsed.success) throw new BadRequestException(parsed.error.issues);
  return withUnitOfWork(unitOfWork, async ({ client: tx }) => {
    await lockForUpdate(tx, 'Engagement', engagementId);
    const engagement = await loadEngagement(tx, engagementId);
    await requireCapability(tx, actorId, 'ADJUSTMENT_POST', scopeOf(engagement));
    assertAdjustmentEditable(engagement.state);
    const original = await tx.adjustmentJournal.findFirst({ where: { id: journalId, engagementId, firmId: engagement.firmId, clientId: engagement.clientId }, include: { lines: { orderBy: { position: 'asc' } }, periodSource: { select: { id: true } }, reversedBy: true } });
    if (!original) throw new NotFoundException('Adjustment journal not found');
    if (original.periodSource) throw new ConflictException('Use the source-bound journal review workflow');
    if (original.reversedBy) throw new ConflictException('This adjustment has already been reversed');
    if (original.status !== 'POSTED') throw new ConflictException('Only a posted adjustment can be reversed');
    if (original.createdBy === actorId) throw new ForbiddenException('The preparer cannot reverse their own adjustment');
    const now = new Date();
    // The reversal is drafted, balanced and then posted inside the same transaction so the database
    // balance rule applies to it as well.
    const reversal = await tx.adjustmentJournal.create({ data: { firmId: engagement.firmId, clientId: engagement.clientId, engagementId, reference: `${original.reference}-REV`, memo: `Reversal of ${original.reference}`, createdBy: original.createdBy, reversesJournalId: original.id } });
    await tx.adjustmentJournalLine.createMany({ data: original.lines.map((line) => ({ journalId: reversal.id, position: line.position, accountCode: line.accountCode, fsli: line.fsli, debit: line.credit, credit: line.debit })) });
    const postedReversal = await tx.adjustmentJournal.updateMany({ where: { id: reversal.id, status: 'DRAFT', version: reversal.version }, data: { status: 'POSTED', postedBy: actorId, postedAt: now, version: { increment: 1 } } });
    if (postedReversal.count !== 1) throw new ConflictException('The reversal could not be posted');
    const changed = await tx.adjustmentJournal.updateMany({ where: { id: original.id, status: 'POSTED', version: parsed.data.expectedVersion }, data: { status: 'REVERSED', version: { increment: 1 } } });
    if (changed.count !== 1) throw new ConflictException('Adjustment changed; reload before reversing');
    await tx.auditEvent.create({ data: { engagementId, actorId, action: 'ADJUSTMENT_REVERSED', payload: { journalId: original.id, reversalJournalId: reversal.id, reference: original.reference } } });
    return { journalId: original.id, status: 'REVERSED', reversalJournalId: reversal.id, reversalReference: reversal.reference };
  });
}

/**
 * Marks a posted adjustment journal as already incorporated into a revised published trial balance
 * (AC-17), preventing double-counting when computing adjusted balances against that publication.
 */
export async function markAdjustmentIncorporated(
  actorId: string,
  engagementId: string,
  journalId: string,
  input: { publicationId: string; auditConclusion: string },
  unitOfWork?: UnitOfWork,
) {
  const auditConclusion = input.auditConclusion?.trim();
  if (!auditConclusion) throw new BadRequestException('An audit conclusion is required');
  return withUnitOfWork(unitOfWork, async ({ client: tx }) => {
    await lockForUpdate(tx, 'Engagement', engagementId);
    const engagement = await loadEngagement(tx, engagementId);
    await requireCapability(tx, actorId, 'ADJUSTMENT_POST', scopeOf(engagement));
    assertAdjustmentEditable(engagement.state);
    const journal = await tx.adjustmentJournal.findFirst({
      where: { id: journalId, engagementId, firmId: engagement.firmId, clientId: engagement.clientId },
      include: { periodSource: { select: { id: true } } },
    });
    if (!journal) throw new NotFoundException('Adjustment journal not found');
    if (journal.periodSource) throw new ConflictException('Use the source-bound journal review workflow');
    if (journal.status !== 'POSTED') throw new ConflictException('Only a posted adjustment can be marked incorporated');
    if (journal.createdBy === actorId) throw new ForbiddenException('The preparer cannot mark their own adjustment incorporated');
    const publication = await tx.balancePublication.findFirst({
      where: { id: input.publicationId, engagementId, firmId: engagement.firmId, clientId: engagement.clientId },
      select: { id: true, sequence: true },
    });
    if (!publication) throw new NotFoundException('Publication not found');
    if (publication.sequence < 2) throw new ConflictException('Incorporation requires a revised published trial balance');
    const existing = await tx.adjustmentJournalDisposition.findFirst({
      where: { firmId: engagement.firmId, clientId: engagement.clientId, engagementId, journalId, kind: 'INCORPORATED_IN_PUBLICATION' },
      select: { id: true },
    });
    if (existing) throw new ConflictException('This adjustment is already marked incorporated');
    const disposition = await tx.adjustmentJournalDisposition.create({
      data: {
        id: randomUUID(),
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId,
        journalId,
        kind: 'INCORPORATED_IN_PUBLICATION',
        publicationId: publication.id,
        auditConclusion,
        recordedBy: actorId,
      },
    });
    await tx.auditEvent.create({
      data: { engagementId, actorId, action: 'ADJUSTMENT_INCORPORATED_IN_TB', payload: { journalId, reference: journal.reference, publicationId: publication.id, publicationSequence: publication.sequence } },
    });
    return { dispositionId: disposition.id, journalId, publicationId: publication.id, kind: disposition.kind };
  });
}

/**
 * Records management's refusal of a draft proposed adjustment alongside the auditor's conclusion
 * (AC-17). The draft remains immutable in the unadjusted differences schedule and cannot be posted.
 */
export async function recordManagementRefusal(
  actorId: string,
  engagementId: string,
  journalId: string,
  input: { managementReason: string; auditConclusion: string },
  unitOfWork?: UnitOfWork,
) {
  const managementReason = input.managementReason?.trim();
  const auditConclusion = input.auditConclusion?.trim();
  if (!managementReason) throw new BadRequestException('A management refusal reason is required');
  if (!auditConclusion) throw new BadRequestException('An audit conclusion is required');
  return withUnitOfWork(unitOfWork, async ({ client: tx }) => {
    await lockForUpdate(tx, 'Engagement', engagementId);
    const engagement = await loadEngagement(tx, engagementId);
    await requireCapability(tx, actorId, 'ADJUSTMENT_POST', scopeOf(engagement));
    assertAdjustmentEditable(engagement.state);
    const journal = await tx.adjustmentJournal.findFirst({
      where: { id: journalId, engagementId, firmId: engagement.firmId, clientId: engagement.clientId },
      include: { periodSource: { select: { id: true } } },
    });
    if (!journal) throw new NotFoundException('Adjustment journal not found');
    if (journal.periodSource) throw new ConflictException('Use the source-bound journal review workflow');
    if (journal.status !== 'DRAFT') throw new ConflictException('Only a draft adjustment can be marked refused by management');
    if (journal.createdBy === actorId) throw new ForbiddenException('The preparer cannot record management refusal for their own adjustment');
    const existing = await tx.adjustmentJournalDisposition.findFirst({
      where: { firmId: engagement.firmId, clientId: engagement.clientId, engagementId, journalId, kind: 'MANAGEMENT_REFUSED' },
      select: { id: true },
    });
    if (existing) throw new ConflictException('Management refusal is already recorded for this adjustment');
    const disposition = await tx.adjustmentJournalDisposition.create({
      data: {
        id: randomUUID(),
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId,
        journalId,
        kind: 'MANAGEMENT_REFUSED',
        managementReason,
        auditConclusion,
        recordedBy: actorId,
      },
    });
    await tx.auditEvent.create({
      data: { engagementId, actorId, action: 'ADJUSTMENT_MANAGEMENT_REFUSED', payload: { journalId, reference: journal.reference } },
    });
    return { dispositionId: disposition.id, journalId, kind: disposition.kind };
  });
}

/**
 * Derived adjusted balances: the latest published version plus the net effect of every posted
 * adjustment not already incorporated into that publication (or an earlier one), grouped by FSLI.
 * Also flags suspected duplicate posted journals whose lines match the exact account delta between
 * the latest publication and its immediate predecessor.
 */
export async function adjustedBalances(actorId: string, engagementId: string) {
  const engagement = await loadEngagement(db, engagementId);
  await requireCapability(db, actorId, 'ENGAGEMENT_READ', scopeOf(engagement));
  const publication = await db.balancePublication.findFirst({ where: { engagementId }, orderBy: { sequence: 'desc' } });
  if (!publication) throw new ConflictException('Publish an accepted balance version before reviewing adjusted balances');
  const priorPublication = publication.sequence > 1
    ? await db.balancePublication.findFirst({ where: { engagementId, sequence: publication.sequence - 1 } })
    : null;
  const [rows, priorRows, journals, incorporated] = await Promise.all([
    db.publishedBalanceRow.findMany({ where: { publicationId: publication.id }, orderBy: { position: 'asc' } }),
    priorPublication ? db.publishedBalanceRow.findMany({ where: { publicationId: priorPublication.id } }) : Promise.resolve([]),
    db.adjustmentJournal.findMany({
      where: { engagementId, periodSource: null, status: { in: ['POSTED', 'REVERSED'] } },
      orderBy: [{ createdAt: 'asc' }, { reference: 'asc' }],
      select: { id: true, reference: true, status: true, lines: { select: { accountCode: true, fsli: true, debit: true, credit: true } } },
    }),
    db.adjustmentJournalDisposition.findMany({
      where: {
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId,
        kind: 'INCORPORATED_IN_PUBLICATION',
        publication: { sequence: { lte: publication.sequence } },
      },
      select: { journalId: true },
    }),
  ]);
  const incorporatedIds = new Set(incorporated.map((d) => d.journalId));
  const includedJournals = journals.filter((journal) => !incorporatedIds.has(journal.id));
  const incorporatedJournals = journals.filter((journal) => incorporatedIds.has(journal.id));

  // Detect any non-incorporated POSTED journal whose net per-account lines already match the delta
  // between the previous and current published trial balances.
  const suspectedDuplicateJournalReferences: string[] = [];
  if (priorPublication) {
    const accountDelta = new Map<string, Decimal6>();
    for (const row of rows) {
      accountDelta.set(row.code, (accountDelta.get(row.code) ?? Decimal6.zero()).add(Decimal6.from(row.current.toFixed(6))));
    }
    for (const row of priorRows) {
      accountDelta.set(row.code, (accountDelta.get(row.code) ?? Decimal6.zero()).subtract(Decimal6.from(row.current.toFixed(6))));
    }
    for (const journal of includedJournals) {
      if (journal.status !== 'POSTED' || journal.lines.length === 0) continue;
      const journalNet = new Map<string, Decimal6>();
      for (const line of journal.lines) {
        const net = Decimal6.from(line.debit.toFixed(6)).subtract(Decimal6.from(line.credit.toFixed(6)));
        journalNet.set(line.accountCode, (journalNet.get(line.accountCode) ?? Decimal6.zero()).add(net));
      }
      const matchesDelta = [...journalNet.entries()].every(([code, net]) => {
        const delta = accountDelta.get(code) ?? Decimal6.zero();
        return !net.isZero() && delta.equals(net);
      });
      if (matchesDelta) suspectedDuplicateJournalReferences.push(journal.reference);
    }
  }

  const amounts = new Map<string, { published: Decimal6; adjustment: Decimal6 }>();
  const entryFor = (fsli: string) => {
    let entry = amounts.get(fsli);
    if (!entry) { entry = { published: Decimal6.zero(), adjustment: Decimal6.zero() }; amounts.set(fsli, entry); }
    return entry;
  };
  for (const row of rows) entryFor(row.fsli).published = entryFor(row.fsli).published.add(Decimal6.from(row.current.toFixed(6)));
  for (const journal of includedJournals) {
    for (const line of journal.lines) {
      const entry = entryFor(line.fsli ?? 'Unmapped');
      entry.adjustment = entry.adjustment.add(Decimal6.from(line.debit.toFixed(6))).subtract(Decimal6.from(line.credit.toFixed(6)));
    }
  }
  const items = [...amounts.entries()]
    .map(([fsli, entry]) => ({ fsli, publishedCurrent: entry.published.toFixed(6), adjustmentNet: entry.adjustment.toFixed(6), adjustedCurrent: entry.published.add(entry.adjustment).toFixed(6) }))
    .sort((left, right) => left.fsli.localeCompare(right.fsli));
  const total = (selector: (entry: { published: Decimal6; adjustment: Decimal6 }) => Decimal6) => Decimal6.sum([...amounts.values()].map(selector)).toFixed(6);
  return {
    engagementId,
    publicationId: publication.id,
    publicationSequence: publication.sequence,
    currency: publication.currency,
    journalCount: includedJournals.length,
    includedJournalReferences: includedJournals.map((journal) => journal.reference),
    incorporatedJournalReferences: incorporatedJournals.map((journal) => journal.reference),
    suspectedDuplicateJournalReferences,
    items,
    totals: {
      publishedCurrent: total((entry) => entry.published),
      adjustmentNet: total((entry) => entry.adjustment),
      adjustedCurrent: total((entry) => entry.published.add(entry.adjustment)),
    },
  };
}

/**
 * Unadjusted differences schedule containing every draft adjustment with a recorded management
 * refusal, its reason, and the auditor's conclusion (AC-17).
 */
export async function unadjustedDifferencesSchedule(actorId: string, engagementId: string) {
  const engagement = await loadEngagement(db, engagementId);
  await requireCapability(db, actorId, 'ENGAGEMENT_READ', scopeOf(engagement));
  const dispositions = await db.adjustmentJournalDisposition.findMany({
    where: {
      firmId: engagement.firmId,
      clientId: engagement.clientId,
      engagementId,
      kind: 'MANAGEMENT_REFUSED',
      journal: { status: 'DRAFT' },
    },
    orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
    include: { journal: { include: { lines: { orderBy: { position: 'asc' } } } } },
  });
  const items = dispositions.map((d) => {
    const totals = lineTotals(d.journal.lines);
    return {
      journalId: d.journalId,
      reference: d.journal.reference,
      memo: d.journal.memo,
      debitTotal: totals.debit.toFixed(6),
      creditTotal: totals.credit.toFixed(6),
      managementReason: d.managementReason,
      auditConclusion: d.auditConclusion,
      recordedBy: d.recordedBy,
      recordedAt: d.recordedAt.toISOString(),
    };
  });
  return {
    engagementId,
    items,
    totalUnadjustedDebit: Decimal6.sum(items.map((i) => Decimal6.from(i.debitTotal))).toFixed(6),
    totalUnadjustedCredit: Decimal6.sum(items.map((i) => Decimal6.from(i.creditTotal))).toFixed(6),
  };
}

export async function listAdjustmentJournals(engagementId: string, options: { status?: string } = {}, page: PaginationQuery = { offset: 0, limit: 50 }) {
  await loadEngagement(db, engagementId);
  const statuses = ['DRAFT', 'POSTED', 'REVERSED'];
  if (options.status && !statuses.includes(options.status)) throw new BadRequestException('Unknown status filter');
  return db.adjustmentJournal.findMany({ where: { engagementId, ...(options.status ? { status: options.status } : {}) }, orderBy: { createdAt: 'asc' }, skip: page.offset, take: page.limit });
}

export async function adjustmentJournalDetail(engagementId: string, journalId: string) {
  await loadEngagement(db, engagementId);
  const journal = await db.adjustmentJournal.findFirst({ where: { id: journalId, engagementId }, include: { periodSource: { select: { id: true } }, lines: { orderBy: { position: 'asc' } } } });
  if (!journal) throw new NotFoundException('Adjustment journal not found');
  const { periodSource, ...detail } = journal;
  return { ...detail, lines: journal.lines.filter(line => !periodSource || line.draftRevision === journal.version).map((line) => ({ ...line, debit: line.debit.toFixed(6), credit: line.credit.toFixed(6) })) };
}

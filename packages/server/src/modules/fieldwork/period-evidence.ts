import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { clientAcceptanceAuthority, readableUiScope, uiDate } from '../../platform/ui-scope.js';
import { lockStaffSession, requireStaffSession } from '../../platform/staff-session-lock.js';
import { requireClientWrite } from './period-ui.js';
import { retainedProfile } from './specialist-inspection.js';
import { validation } from './period-source.js';

const denied = () => new UiError(403, 'scope.denied');
const invalid = () => new UiError(400, 'request.invalid');
const text = (n: number) => z.string().trim().min(1).max(n).refine(value => !value.includes('\0'));
const book = z.object({
  periodId: z.uuid().transform(id => id.toLowerCase()), reviewed: z.literal(true), code: text(50),
  basis: text(50), inclusionRule: text(100), currency: z.string().length(3).toUpperCase(),
});
export async function createReportingBook(actor: StaffSessionActor, clientId: string, body: unknown) {
  const input = book.safeParse(body);
  if (!input.success) throw invalid();
  const { periodId, code, basis, inclusionRule, currency } = input.data;
  if (!/^[A-Z]{3}$/.test(currency)) throw new UiError(400, 'mapping.invalid');
  const { firmId, userId } = actor;
  await requireClientWrite(db, actor, clientId);
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
    await lockStaffSession(tx, actor);
    await requireClientWrite(tx, actor, clientId);
    const period = await tx.clientReportingPeriod.findFirst({ where: { firmId, clientId, id: periodId } });
    if (!period) throw denied();
    if (!['ACTIVE', 'DRAFT'].includes(period.status)) throw new UiError(400, 'state.protected');
    if (await tx.clientReportingBook.count({ where: { firmId, clientId, periodId, code } }))
      throw new UiError(400, 'idempotency.conflict');
    const saved = await tx.clientReportingBook.create({ data: {
      firmId, clientId, periodId, code, basis, inclusionRule, currency, createdByUserId: userId, createdAt: new Date(),
    }, select: { id: true } });
    await requireClientWrite(tx, actor, clientId);
    await requireStaffSession(tx, actor);
    return saved;
  });
}

type Tx = Prisma.TransactionClient;
type Category = 'period-references' | 'books' | 'trial-balances' | 'general-ledgers' | 'completeness' | 'specialist-schedules';
const pageSize = 25;

async function resolveScope(tx: Tx, actor: StaffSessionActor, periodId: string, kind: Category | 'record') {
  const { firmId } = actor;
  const period = await tx.clientReportingPeriod.findFirst({ where: { firmId, id: periodId } });
  if (!period) throw denied();
  const { clientId } = period;
  const now = new Date();
  if (!await clientAcceptanceAuthority(actor, 'ENGAGEMENT_READ', clientId, now, tx)) throw denied();
  const scope = await readableUiScope(actor, 'ENGAGEMENT_READ', now, clientId, tx);
  if (!scope?.engagements.length) throw denied();
  let engagements = scope.engagements.map(e => e.id);
  if (kind === 'specialist-schedules' || kind === 'record') {
    if (!actor.staff) throw denied();
    await requireStaffSession(tx, actor);
    const prepare = await readableUiScope(actor, 'ADJUSTMENT_MANAGE', now, clientId, tx);
    const review = await readableUiScope(actor, 'ADJUSTMENT_POST', now, clientId, tx);
    const allowed = new Set([...(prepare?.engagements ?? []), ...(review?.engagements ?? [])].map(e => e.id));
    engagements = engagements.filter(id => allowed.has(id));
    if (!engagements.length) throw denied();
  }
  return { firmId, clientId, periodId, revision: String(period.revision), prior: period.priorPeriodId,
    engagements: engagements.sort() };
}

export async function periodEvidence(actor: StaffSessionActor, periodId: string, kind: Category, query: Record<string, unknown>) {
  const raw = query['page'] ?? '1';
  const page = typeof raw === 'string' && /^\d{1,10}$/.test(raw) ? Number(raw) : 0;
  const skip = (page - 1) * pageSize;
  if (page < 1 || skip > 2147483647) throw new UiError(400, 'accounting.page-invalid', 'Choose a valid 1-based evidence page.');
  const { scope, response } = await db.$transaction(async tx => {
    const scope = await resolveScope(tx, actor, periodId, kind);
    const { firmId, clientId, prior, engagements } = scope;
    const client = { firmId, clientId };
    const source = { ...client, periodId, engagementId: { in: engagements }, importState: 'SEALED' };
    const paging = { skip, take: pageSize };
    function result(totalCount: number, items: unknown[]) {
      return { scope, response: { periodId, clientId, kind, page, pageSize, totalCount, items } };
    }
    if (kind === 'period-references') {
      const where = { ...client, OR: [{ priorPeriodId: periodId }, ...(prior ? [{ id: prior }] : [])] };
      const rows = await tx.clientReportingPeriod.findMany({ where, ...paging, orderBy: [{ startDate: 'asc' }, { id: 'asc' }] });
      return result(await tx.clientReportingPeriod.count({ where }), rows.map(p => ({
        id: p.id, periodCode: p.periodCode, status: p.status, relation: p.priorPeriodId === periodId ? 'SUBSEQUENT' : 'PRIOR',
        startDate: uiDate(p.startDate), endDate: uiDate(p.endDate),
      })));
    }
    if (kind === 'books') {
      const where = { ...client, periodId };
      const rows = await tx.clientReportingBook.findMany({ where, ...paging, orderBy: [{ code: 'asc' }, { id: 'asc' }],
        select: { id: true, code: true, basis: true, inclusionRule: true, currency: true, status: true, revision: true } });
      return result(await tx.clientReportingBook.count({ where }), rows.map(b => ({ ...b, revision: String(b.revision) })));
    }
    if (kind === 'specialist-schedules') {
      const where = { ...client, periodId, engagementId: source.engagementId };
      const rows = await tx.specialistSchedule.findMany({ where, ...paging, orderBy: { id: 'asc' },
        select: { id: true, engagementId: true, revision: true, supersedesScheduleId: true, area: true,
          methodologyVersion: true, managementAmount: true, calculatedAmount: true, difference: true,
          fields: true, actorId: true, createdAt: true } });
      return result(await tx.specialistSchedule.count({ where }), rows.map(r => {
        const { assumptionsHash, evidenceReference } = retainedProfile({ ...r, clientId, periodId });
        return { id: r.id, engagementId: r.engagementId, revision: String(r.revision),
          supersedesScheduleId: r.supersedesScheduleId, area: r.area, methodologyVersion: r.methodologyVersion,
          managementAmount: r.managementAmount.toFixed(6), calculatedAmount: r.calculatedAmount.toFixed(6),
          difference: r.difference.toFixed(6), assumptionsHash, evidenceReference,
          reviewConclusion: '', status: 'DRAFT',
          createdByUserId: r.actorId, reviewedByUserId: null, createdAt: r.createdAt.toISOString(), reviewedAt: null };
      }));
    }
    if (kind === 'completeness') {
      const where = { ...client, engagementId: source.engagementId, batch: { periodId }, operation: { state: 'COMPLETED' } };
      const rows = await tx.clientLedgerProof.findMany({ where, ...paging, orderBy: { id: 'asc' },
        include: { decision: true, batch: { select: { bookId: true } } } });
      // Leave the potentially large account population in PostgreSQL. The detail route pages it separately.
      const reports = rows.length ? await tx.$queryRaw<{
        id: string; completedAt: Date; summary: Record<string, unknown>;
      }[]>`SELECT id, "completedAt", result - 'residuals' AS summary FROM background_operations
        WHERE id IN (${Prisma.join(rows.map(r => Prisma.sql`${r.operationId}::uuid`))})
          AND "firmId" = ${firmId}::uuid AND "clientId" = ${clientId}::uuid AND state = 'COMPLETED'` : [];
      return result(await tx.clientLedgerProof.count({ where }), rows.map(p => {
        const report = reports.find(r => r.id === p.operationId);
        if (!report || report.summary['id'] !== p.id) throw denied();
        return { ...report.summary, engagementId: p.engagementId, bookId: p.batch.bookId, trialBalanceDatasetId: p.closingId,
          importBatchId: p.batchId, openingTrialBalanceDatasetId: p.openingId,
          status: p.decision ? p.decision.approve ? 'APPROVED' : 'REJECTED' : report.summary['status'],
          evidenceReference: p.evidenceReference, createdByUserId: p.createdByUserId, createdAt: report.completedAt.toISOString(),
          reviewedByUserId: p.decision?.reviewedByUserId ?? null, reviewedAt: p.decision?.reviewedAt.toISOString() ?? null };
      }));
    }
    if (kind === 'trial-balances') {
      const rows = await tx.periodDataset.findMany({ where: source, ...paging, orderBy: { id: 'asc' }, select: {
        id: true, engagementId: true, bookId: true, revision: true, currency: true, rawFileSha256Hex: true, normalizedDatasetDigest: true,
        importState: true, importedAt: true, importedByUserId: true, operation: { select: { state: true, result: true } },
        period: { select: { basis: true } }, rows: { select: { entity: true }, orderBy: { sourceLine: 'asc' }, take: 1 },
        decision: { select: { id: true } },
      } });
      return result(await tx.periodDataset.count({ where: source }), rows.map(d => {
        const state = validation(d);
        if (!d.rows[0]) throw new UiError(400, 'gate.blocked');
        return { id: d.id, engagementId: d.engagementId, bookId: d.bookId, basis: d.period.basis, sourceKind: 'Raw',
          revision: String(d.revision), legalEntityKey: d.rows[0].entity, currency: d.currency, rawFileSha256Hex: d.rawFileSha256Hex,
          normalizedDatasetDigest: d.normalizedDatasetDigest, sha256Hex: d.normalizedDatasetDigest, balanced: state.balanced,
          validationStatus: state.validationStatus, importState: d.importState, controlTotal: state.controlTotal,
          latestAcceptanceReceiptId: d.decision?.id ?? null, importedAt: d.importedAt.toISOString(), importedByUserId: d.importedByUserId };
      }));
    }
    const rows = await tx.clientLedgerBatch.findMany({ where: source, ...paging, orderBy: { id: 'asc' },
      include: { decision: { select: { id: true } } } });
    return result(await tx.clientLedgerBatch.count({ where: source }), rows.map(b => ({
      id: b.id, engagementId: b.engagementId, bookId: b.bookId, sourceKind: 'GL',
      profileVersion: b.profileVersion, parserVersion: b.parserVersion, rawFileSha256Hex: b.rawFileSha256,
      normalizedDatasetDigest: b.normalizedDatasetDigest, legalEntityKey: b.entity, currency: b.currency, rowCount: b.rowCount,
      // The single-file profile does not submit chunks. Its row count is separate from chunk counters.
      expectedChunkCount: 0, expectedTransactionCount: 0, expectedLineCount: 0,
      acceptedChunkCount: 0, acceptedTransactionCount: 0, acceptedLineCount: 0, status: b.importState,
      receiptReference: 'GL CSV v1 file SHA-256 ' + b.rawFileSha256, latestAcceptanceReceiptId: b.decision?.id ?? null,
      createdByUserId: b.importedByUserId, createdAt: b.importedAt.toISOString(),
    })));
  }, { isolationLevel: 'RepeatableRead', timeout: 15000 });
  const current = await resolveScope(db, actor, periodId, kind);
  if (JSON.stringify(scope) !== JSON.stringify(current)) throw new UiError(409, 'generation.stale');
  return response;
}

export function periodRecordScope(tx: Tx, actor: StaffSessionActor, periodId: string) {
  return resolveScope(tx, actor, periodId, 'record');
}

import { z } from 'zod';
import type { ClientReportingPeriod, Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { Decimal6 } from '../../platform/decimal6.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { lockStaffSession, requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { uiDate } from '../../platform/ui-scope.js';
import { packageValidationStatus } from '../reporting/public.js';
import { periodRecordScope } from './period-evidence.js';
import { date, requireClientWrite } from './period-ui.js';

type Tx = Prisma.TransactionClient;
const denied = () => new UiError(403, 'scope.denied');
const text = (max: number) => z.string().max(max).trim().min(1).refine(v => !v.includes('\0'));
const amount = z.string().max(60).regex(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/);
const request = z.strictObject({
  priorPeriodId: z.uuid().toLowerCase(), revision: z.string().regex(/^\d{1,19}$/).transform(v => BigInt(v))
    .refine(n => n > 0n && n <= 9223372036854775807n),
  code: text(50), basis: text(50), currency: z.string().regex(/^[a-zA-Z]{3}$/).toUpperCase(),
  start: z.string(), end: z.string(), reviewed: z.literal(true), evidence: text(2000),
  sourceHash: z.string().regex(/^[a-fA-F0-9]{64}$/).toLowerCase(), sourcePackageId: z.uuid().toLowerCase().nullish(),
  priorClosing: amount, currentOpening: amount,
});
function exact(raw: string) {
  const value = raw.replace(/^\+/, '').replace(/^\./, '0.').replace(/^-\./, '-0.').replace(/\.$/, '');
  if (/\.\d{6}\d*[1-9]/.test(value)) throw new UiError(400, 'reconciliation.rejected');
  return Decimal6.from(value);
}

async function packages(tx: Tx, prior: ClientReportingPeriod, engagements: string[], id?: string) {
  const items: { id: string; hash: string; currency: string }[] = [];
  let after: string | undefined;
  while (items.length <= 100) {
    const rows = await tx.financialPackage.findMany({ where: { id: id ?? (after ? { gt: after } : undefined),
      currency: prior.currency, build: { firmId: prior.firmId, clientId: prior.clientId,
        engagementId: { in: engagements }, mapping: { decision: { periodId: prior.id } },
        AND: [{ request: { path: ['periodStart'], equals: uiDate(prior.startDate) } },
          { request: { path: ['periodEnd'], equals: uiDate(prior.endDate) } }] } },
      orderBy: { id: 'asc' }, take: 101, select: { id: true, calculationHash: true, currency: true, supplementaryHash: true, validations: true } });
    for (const row of rows) {
      if (packageValidationStatus(row.supplementaryHash, row.validations) === 'VALIDATED')
        items.push({ id: row.id, hash: row.calculationHash, currency: row.currency });
    }
    if (rows.length < 101 || id) break;
    after = rows[100]!.id;
  }
  return items;
}

export async function rollforwardSources(actor: Actor, clientId: string, periodId: string) {
  const scope = await periodRecordScope(db, actor, periodId);
  if (scope.clientId !== clientId) throw denied();
  const prior = await db.clientReportingPeriod.findFirst({ where: { firmId: actor.firmId, clientId, id: periodId, status: 'CLOSED' } });
  if (!prior) throw denied();
  const items = await packages(db, prior, scope.engagements);
  if (String(prior.revision) !== scope.revision || JSON.stringify(scope) !== JSON.stringify(await periodRecordScope(db, actor, periodId))) throw denied();
  return { periodId, revision: scope.revision, items: items.slice(0, 100), hasMore: items.length > 100 };
}

export async function rollforward(actor: Actor, clientId: string, body: unknown) {
  const parsed = request.safeParse(body);
  if (!parsed.success) throw new UiError(400, 'request.invalid');
  const v = parsed.data;
  const startDate = date(v.start), endDate = date(v.end);
  const priorClosing = exact(v.priorClosing), currentOpening = exact(v.currentOpening);
  const residual = currentOpening.subtract(priorClosing);
  if ([priorClosing, currentOpening, residual].some(n => n.minor >= 10n ** 28n || n.minor <= -(10n ** 28n)))
    throw new UiError(400, 'reconciliation.rejected');
  const { firmId, userId } = actor;
  await requireClientWrite(db, actor, clientId);
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
    await lockStaffSession(tx, actor);
    await requireClientWrite(tx, actor, clientId);
    const scope = await periodRecordScope(tx, actor, v.priorPeriodId);
    if (scope.clientId !== clientId) throw denied();
    const prior = await tx.clientReportingPeriod.findFirstOrThrow({ where: { firmId, clientId, id: v.priorPeriodId } });
    if (prior.revision !== v.revision) throw new UiError(400, 'revision.stale');
    if (prior.status !== 'CLOSED') throw new UiError(400, 'gate.blocked');
    if (startDate <= prior.endDate || endDate < startDate || prior.currency !== v.currency) throw new UiError(400, 'mapping.invalid');
    const key = { firmId, clientId, periodCode: v.code, basis: v.basis };
    if (await tx.clientReportingPeriod.count({ where: key })) throw new UiError(400, 'idempotency.conflict');
    if (v.sourcePackageId && (await packages(tx, prior, scope.engagements, v.sourcePackageId))[0]?.hash !== v.sourceHash)
      throw new UiError(400, 'generation.stale');
    const creation = { createdAt: new Date(), createdByUserId: userId };
    const { id } = await tx.clientReportingPeriod.create({ data: { ...key, ...creation, startDate, endDate,
      currency: v.currency, priorPeriodId: prior.id }, select: { id: true } });
    const books = await tx.clientReportingBook.findMany({ where: { firmId, clientId, periodId: prior.id },
      select: { code: true, basis: true, inclusionRule: true, currency: true } });
    if (books.length) await tx.clientReportingBook.createMany({ data: books.map(book => ({ ...book, ...creation, firmId, clientId, periodId: id })) });
    const bridge = await tx.clientOpeningBridge.create({ data: { firmId, clientId, periodId: id, priorPeriodId: prior.id,
      priorRevision: prior.revision, sourcePackageId: v.sourcePackageId ?? null, sourceHash: v.sourceHash,
      priorClosing: priorClosing.toFixed(), currentOpening: currentOpening.toFixed(), residual: residual.toFixed(),
      evidence: v.evidence, actorId: userId } });
    await tx.auditEvent.createMany({ data: scope.engagements.map(engagementId => ({ engagementId, actorId: userId,
      action: 'CLIENT_PERIOD_ROLLFORWARD', payload: { clientId, periodId: id, priorPeriodId: prior.id, bridgeId: bridge.id } })) });
    await requireStaffSession(tx, actor);
    await requireClientWrite(tx, actor, clientId);
    if (JSON.stringify(scope) !== JSON.stringify(await periodRecordScope(tx, actor, prior.id))) throw denied();
    return { id };
  });
}

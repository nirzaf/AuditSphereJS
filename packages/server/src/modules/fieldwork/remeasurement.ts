import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { dotnetJsonHash } from '../../platform/dotnet-json.js';
import { hasCapability } from '../../platform/authorization.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { denied } from './period-journal.js';
import { requireIntakeScope } from './period-ui.js';
import { canEditTrialBalance } from './trial-balance-state.js';
import { remeasurementLineDigest } from './remeasurement-calculation.js';

type Tx = Prisma.TransactionClient;
const day = (d: Date) => d.toISOString().slice(0, 10);
const exceeded = () => new UiError(400, 'window.exceeded');

async function authority(tx: Tx, actor: Actor, engagementId: string) {
  if (!actor.staff) throw denied();
  const scope = await requireIntakeScope(tx, actor, engagementId, false);
  const manage = await hasCapability(tx, actor.userId, 'ADJUSTMENT_MANAGE', scope);
  if (!manage && !await hasCapability(tx, actor.userId, 'ADJUSTMENT_POST', scope)) throw denied();
  return { scope, manage };
}

async function choices(tx: Tx, actor: Actor, engagementId: string, periodId: string) {
  const { scope, manage } = await authority(tx, actor, engagementId);
  const { firmId, clientId } = scope;
  const period = await tx.clientReportingPeriod.findFirst({ where: { id: periodId, firmId, clientId } });
  if (!period) throw denied();
  const profile = await tx.accountingProfileRevision.findFirst({ where: { firmId, clientId }, orderBy: { revision: 'desc' } });
  if (!profile) throw new UiError(400, 'gate.blocked', 'Configure the client accounting profile and functional currency first.');
  const functionalCurrency = profile.currency;
  const engagement = await tx.engagement.findFirstOrThrow({ where: { id: engagementId, firmId, clientId },
    select: { state: true, client: { select: { status: true } }, holds: { where: { releasedAt: null }, take: 1, select: { id: true } } } });
  const canPrepare = manage && !engagement.holds.length && engagement.client.status !== 'ARCHIVED' &&
    canEditTrialBalance(engagement.state) && ['DRAFT', 'ACTIVE'].includes(period.status);
  const approved = { firmId, approval: { isNot: null } };
  const orderBy = [{ approval: { approvedAt: 'desc' } }, { id: 'asc' }] satisfies Prisma.CurrencyConfigurationOrderByWithRelationInput[];
  const sets = await tx.currencyConfiguration.findMany({ where: { ...approved, kind: 'SET', AND: [
    { OR: [{ effectiveFrom: { lte: period.endDate } }, { effectiveFrom: null, observations: { some: { rateDate: { lte: period.endDate } } } }] },
    { OR: [{ effectiveTo: { gte: period.endDate } }, { effectiveTo: null, observations: { some: { rateDate: { gte: period.endDate } } } }] },
  ] }, orderBy, take: 501 });
  const rules = await tx.currencyConfiguration.findMany({ where: { ...approved, kind: 'POLICY', functionalCurrency }, orderBy, take: 501 });
  if (sets.length > 500 || rules.length > 500) throw exceeded();
  const rates = await tx.currencyObservation.findMany({ where: { configurationId: { in: sets.map(s => s.id) } },
    orderBy: { id: 'asc' }, take: 50001 });
  if (rates.length > 50000) throw exceeded();
  const lines = await tx.clientLedgerLine.findMany({ where: { originalCurrency: { not: functionalCurrency },
    journal: { batch: { ...scope, periodId, importState: 'SEALED' } } },
    include: { journal: { select: { postingDate: true, stableJournalId: true, batch: { select: { normalizedDatasetDigest: true } } } } },
    orderBy: [{ journal: { postingDate: 'desc' } }, { journal: { stableJournalId: 'asc' } }, { stableLineId: 'asc' }, { id: 'asc' }], take: 501 });
  const reviewed = lines.map(l => ({ ...l, debit: l.debit.toFixed(6), credit: l.credit.toFixed(6),
    originalAmount: l.originalAmount.toFixed(6), functionalAmount: l.functionalAmount.toFixed(6) }));
  const baseRevision = dotnetJsonHash({ ...scope, user: actor.userId, epoch: actor.generation, periodId,
    end: day(period.endDate), revision: String(period.revision), profile: profile.profileId,
    profileRevision: String(profile.revision), functionalCurrency, sets, rules, rates, lines: reviewed.map(remeasurementLineDigest) });
  return { functionalCurrency, baseRevision, canPrepare, hasMoreLines: lines.length > 500,
    rateSets: sets.map(s => ({ id: s.id, label: s.code + ' v' + s.version + ' · ' + s.source })),
    policies: rules.map(p => ({ id: p.id, label: p.code + ' · ' + functionalCurrency + ' · closing CLOSING / historical HISTORICAL' })),
    glLines: reviewed.slice(0, 500).map(l => ({ id: l.id, currency: l.originalCurrency, originalAmount: l.originalAmount,
      functionalAmount: l.functionalAmount, label: day(l.journal.postingDate) + ' · ' + l.journal.stableJournalId + ' / ' + l.stableLineId + ' · ' + l.accountCode })) };
}

export async function remeasurementChoices(actor: Actor, engagementId: string, periodId: string) {
  const result = await db.$transaction(tx => choices(tx, actor, engagementId, periodId), { isolationLevel: 'RepeatableRead', timeout: 20000 });
  const current = await authority(db, actor, engagementId);
  if (result.canPrepare && !current.manage) throw denied();
  return result;
}

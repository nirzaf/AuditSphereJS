import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { uiDate } from '../../platform/ui-scope.js';
import { periodHandoffs, periodLifecycle, periodRecordScope } from '../fieldwork/public.js';
import { packageValidationStatus } from './package-validation.js';

export async function periodRecord(actor: StaffSessionActor, id: string) {
  const { scope, record } = await db.$transaction(async tx => {
    const scope = await periodRecordScope(tx, actor, id);
    const { firmId, clientId, engagements } = scope;
    const period = await tx.clientReportingPeriod.findFirstOrThrow({ where: { id, firmId, clientId },
      include: { client: { select: { name: true } }, books: { orderBy: { code: 'asc' }, take: 1, select: { code: true } } } });
    const latest = await tx.financialPackage.findFirst({
      where: { build: { firmId, clientId, engagementId: { in: engagements }, operation: { state: 'COMPLETED' },
        mapping: { decision: { periodId: id } } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, currency: true, supplementaryHash: true, validations: true, build: { select: {
        mapping: { select: { id: true, version: true, review: { select: { mappingId: true } } } },
      } } },
    });
    const mapping = latest?.build.mapping;
    if (mapping && !mapping.review) throw new UiError(403, 'scope.denied');
    // Each immutable build is revision one.
    return { scope, record: { id, clientId, clientName: period.client.name, ...await periodHandoffs(tx, scope),
      periodCode: period.periodCode, startDate: uiDate(period.startDate), endDate: uiDate(period.endDate),
      basis: period.basis, book: period.books[0]?.code ?? 'No book', currency: period.currency,
      status: period.status, revision: String(period.revision), priorPeriodId: period.priorPeriodId,
      packageId: latest?.id ?? null, packageLabel: latest
        ? packageValidationStatus(latest.supplementaryHash, latest.validations) + ' · v1 · ' + latest.currency : null,
      mappingId: mapping?.id ?? null, mappingLabel: mapping ? 'APPROVED · v' + mapping.version : null,
      lifecycle: await periodLifecycle(tx, actor, clientId, period),
      } };
  }, { isolationLevel: 'RepeatableRead' });
  const current = await periodRecordScope(db, actor, id);
  if (JSON.stringify(scope) !== JSON.stringify(current)) throw new UiError(409, 'generation.stale');
  return record;
}

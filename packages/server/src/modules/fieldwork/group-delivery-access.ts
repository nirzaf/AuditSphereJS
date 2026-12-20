import type { Prisma } from '../../generated/prisma/client.js';
import { hasCapability } from '../../platform/authorization.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { lockPeriodWork, requireIntakeScope } from './period-ui.js';

// Historical receipts may outlive the current package generation. They still carry source amounts.
export async function canReadGroupDelivery(tx: Prisma.TransactionClient, actor: StaffSessionActor, scopeId: string) {
  const pins = await tx.componentPin.findMany({ where: { scopeId, packageId: { not: null } }, orderBy: { clientId: 'asc' },
    select: { clientId: true, package: { select: { build: { select: { firmId: true, clientId: true, engagementId: true } } } } } });
  for (const pin of pins) {
    const source = pin.package?.build;
    if (!source || source.firmId !== actor.firmId || source.clientId !== pin.clientId) return false;
    try {
      await lockPeriodWork(tx, actor, source);
      const scope = await requireIntakeScope(tx, actor, source.engagementId, false);
      if (scope.clientId !== source.clientId || !await hasCapability(tx, actor.userId, 'ADJUSTMENT_MANAGE', scope)) return false;
    } catch (error) {
      if (error instanceof UiError && error.getStatus() === 403) return false;
      throw error;
    }
  }
  return true;
}

import { randomUUID } from 'node:crypto';
import type { db } from '@auditsphere/server';

/** Disposable fixture with no worker, committed lock or external observation. */
export async function overdueArchive(client: typeof db, scope: { firmId: string; clientId: string; engagementId: string }) {
  const dueAt = new Date(Date.now() - 86_400_000);
  await client.$transaction(async tx => {
    await tx.engagement.update({ where: { id: scope.engagementId, firmId: scope.firmId, clientId: scope.clientId },
      data: { state: 'COMPLIANCE_COUNTDOWN' } });
    await tx.scheduledDeadline.create({ data: { ...scope, eventType: 'compliance.archive_lock_60d',
      classification: 'ENFORCEMENT', dueAt, idempotencyKey: randomUUID(), payload: {} } });
  });
  return dueAt;
}

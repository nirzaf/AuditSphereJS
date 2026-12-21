// Spawned only against the disposable commercial mail integration database.
import assert from 'node:assert/strict';
import { db, deliverPendingCommercialMail } from '@auditsphere/server';

assert.equal(process.env.NODE_ENV, 'test');
assert.ok(['localhost', '127.0.0.1'].includes(new URL(process.env.DATABASE_URL!).hostname));
try {
  const [role] = await db.$queryRaw<unknown[]>`
    SELECT current_user::text AS login, rolsuper AS privileged,
      has_column_privilege(current_user, '"CommercialNotification"', 'recipient', 'SELECT') AS recipient,
      has_any_column_privilege(current_user, '"CommercialNotification"', 'UPDATE') AS mutation,
      has_any_column_privilege(current_user, '"CommercialMailDeliveryAttempt"', 'SELECT,UPDATE') AS attempts
    FROM pg_roles WHERE rolname = current_user`;
  assert.deepEqual(role, { login: 'auditsphere_worker', privileged: false, recipient: false, mutation: false, attempts: false });
  console.log(JSON.stringify(await deliverPendingCommercialMail(null)));
} finally {
  await db.$disconnect();
}

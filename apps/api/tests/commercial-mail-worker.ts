// Spawned only against the disposable commercial mail integration database.
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { CommercialMailDeliveryService, SystemClock, db } from '@auditsphere/server';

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
  const action = process.argv[2];
  const sent: string[] = [];
  const pass = await new CommercialMailDeliveryService(db, new SystemClock()).deliver(action === 'disabled' ? null : {
    async preflight() { if (action === 'preflight') throw new Error('Unavailable'); },
    async send(message) {
      const hash = createHash('sha256').update(JSON.stringify([message.recipients, message.subject, message.textBody]));
      for (const file of message.attachments ?? []) hash.update(file.bytes);
      sent.push(hash.digest('hex'));
      if (action === 'reject' || action === 'unknown')
        throw Object.assign(new Error('Fixture'), { code: action === 'reject' ? 'GRAPH_HTTP_400' : 'GRAPH_HTTP_503', definite: action === 'reject' });
      return { accepted: true, status: 202, receipt: 'restricted-accept' };
    },
  });
  console.log(JSON.stringify({ ...pass, sent }));
} finally {
  await db.$disconnect();
}

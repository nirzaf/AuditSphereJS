// API process for the disposable commercial mail integration fixture.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db, operatorCommandExecute, operatorCommandPreview } from '@auditsphere/server';

const [firmId, userId, operationId] = process.argv.slice(2);
assert.ok(firmId && userId && operationId);
assert.equal(process.env.NODE_ENV, 'test');
assert.ok(['localhost', '127.0.0.1'].includes(new URL(process.env.DATABASE_URL!).hostname));
try {
  const [role] = await db.$queryRaw<unknown[]>`
    SELECT current_user::text AS login, rolsuper AS privileged,
      has_any_column_privilege(current_user, '"CommercialNotification"', 'UPDATE') AS mutation,
      has_any_column_privilege(current_user, '"CommercialMailDeliveryAttempt"', 'INSERT,UPDATE') AS attempts
    FROM pg_roles WHERE rolname = current_user`;
  assert.deepEqual(role, { login: 'auditsphere_api', privileged: false, mutation: false, attempts: false });
  const actor = { firmId, userId, generation: '1' };
  const input = { operationId, action: 'RETRY' };
  const requestId = randomUUID();
  const preview = await operatorCommandPreview(actor, { requestId, input });
  const command = { requestId, input, reviewBasis: preview.reviewBasis, expectedRequestHash: preview.requestHash, reviewed: true };
  if (preview.canProceed) {
    const receipt = await operatorCommandExecute(actor, command);
    assert.deepEqual(await operatorCommandExecute(actor, command), receipt);
  } else {
    await assert.rejects(operatorCommandExecute(actor, command), (error: { getResponse?: () => { code: string } }) =>
      error.getResponse?.().code === 'operations.state');
  }
  console.log(JSON.stringify(preview.canProceed));
} finally {
  await db.$disconnect();
}

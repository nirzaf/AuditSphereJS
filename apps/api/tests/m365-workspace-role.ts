// Child process of the disposable workspace integration test. Each process
// loads the service with exactly one non-owner database login.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db, operatorCommandPreview, operatorCommandExecute, WorkspaceProvisioningService, microsoftGraph, provisionWorkspaceTarget, reviewWorkspaceTarget } from '@auditsphere/server';

const [action, firmId, userId, targetId, instant] = process.argv.slice(2);
assert.ok(action && firmId && userId && targetId && instant);
assert.equal(process.env.NODE_ENV, 'test');
assert.ok(['worker', 'client', 'throttle', 'verify', 'rearm'].includes(action));
assert.ok(['localhost', '127.0.0.1'].includes(new URL(process.env.DATABASE_URL!).hostname));
assert.equal(new URL(process.env.M365_GRAPH_ROOT!).hostname, '127.0.0.1');
const actor = { firmId, userId, generation: '0' };
const now = new Date(instant);
try {
  const [login] = await db.$queryRaw<unknown[]>`
    SELECT current_user::text AS login, rolsuper AS privileged,
      has_table_privilege(current_user, '"M365AdministrationEvent"', 'DELETE,TRUNCATE')
        OR has_any_column_privilege(current_user, '"M365AdministrationEvent"', 'UPDATE') AS rewrite,
      has_column_privilege(current_user, '"M365AdministrationEvent"', 'reason', 'SELECT') AS history,
      has_column_privilege(current_user, '"M365AdministrationEvent"', 'setupRequestId', 'INSERT') AS setup,
      has_column_privilege(current_user, '"ClientWorkspace"', 'manualRetryAt', 'UPDATE') AS manual,
      has_any_column_privilege(current_user, '"M365FolderTemplateVersion"', 'UPDATE') AS template,
      has_column_privilege(current_user, '"M365RepositoryBinding"', 'rootFolderId', 'UPDATE') AS retarget,
      has_column_privilege(current_user, '"ClientWorkspace"', 'acceptanceDecisionId', 'UPDATE') AS reassign,
      has_column_privilege(current_user, '"M365ConnectionRevision"', 'state', 'UPDATE') AS activate
    FROM pg_roles WHERE rolname = current_user`;
  assert.deepEqual(login, { login: action === 'worker' ? 'auditsphere_worker' : 'auditsphere_api',
    privileged: false, rewrite: false, history: false, setup: false, template: false, manual: action !== 'worker',
    retarget: false, reassign: false, activate: false });
  if (action === 'worker') {
    const result = await new WorkspaceProvisioningService(db, { now: () => now }, microsoftGraph).provisionPending(process.env);
    console.log(JSON.stringify(result));
  } else if (action === 'rearm') {
    const requestId = randomUUID(), input = { action: 'RETRY', operationId: targetId };
    const preview = await operatorCommandPreview(actor, { requestId, input });
    assert.ok(preview.canProceed);
    const command = { requestId, input, reviewBasis: preview.reviewBasis, expectedRequestHash: preview.requestHash, reviewed: true };
    const receipt = await operatorCommandExecute(actor, command);
    assert.deepEqual(await operatorCommandExecute(actor, command), receipt);
  } else {
    const engagement = action === 'verify';
    const review = await reviewWorkspaceTarget(actor, targetId, engagement, now);
    assert.equal(review.eligible, true);
    const request = provisionWorkspaceTarget(actor, { engagement, targetId, reviewToken: review.reviewToken,
      reason: 'Restricted login fixture' }, process.env, {}, now);
    if (action === 'throttle') {
      await assert.rejects(request, { code: 'gate.blocked' });
      assert.equal((await reviewWorkspaceTarget(actor, targetId, false, now)).eligible, false);
    } else {
      assert.equal((await request).state, engagement ? 'VERIFIED' : 'READY');
    }
  }
} finally { await db.$disconnect(); }

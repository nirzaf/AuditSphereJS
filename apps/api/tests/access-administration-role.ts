// Child process of the invitation integration test. It loads the services with
// only the provisioned auditsphere_api login and reports every refused step.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createStaffSession, db, recordOversightAccess, resolveStaffSession } from '@auditsphere/server';
import { access, overview } from '../../../packages/server/dist/modules/microsoft365/administration.js';
import { assignWithInvitation, copyableInvitation, markInvitationCopied } from '../../../packages/server/dist/modules/microsoft365/access-invitations.js';
import { previewAccess } from '../../../packages/server/dist/modules/microsoft365/access-assignment.js';
import { revokeAccess } from '../../../packages/server/dist/modules/microsoft365/access-revocation.js';
import { bindIdentity } from '../../../packages/server/dist/modules/microsoft365/identity-binding.js';
import { oversightAccessPage } from '../../../packages/server/dist/modules/microsoft365/oversight-access.js';

const [firmId, adminId] = process.argv.slice(2);
assert.ok(firmId && adminId);
assert.equal(process.env.NODE_ENV, 'test');
assert.ok(['localhost', '127.0.0.1'].includes(new URL(process.env.DATABASE_URL!).hostname));
const failures: string[] = [];
async function step<T>(name: string, work: () => Promise<T>): Promise<T | undefined> {
  try { return await work(); }
  catch (error) { failures.push(`${name}: ${error instanceof Error ? error.message.replace(/\s+/g, ' ').slice(-300) : String(error)}`); }
}
try {
  const [login] = await db.$queryRaw<unknown[]>`
    SELECT current_user::text AS login, rolsuper AS privileged,
      has_any_column_privilege(current_user, '"FirmIdentityBinding"', 'UPDATE') AS rebind,
      has_table_privilege(current_user, '"FirmIdentityBinding"', 'DELETE,TRUNCATE') AS unbind,
      has_table_privilege(current_user, '"UserAccessInvitation"', 'DELETE,TRUNCATE') AS forget,
      has_any_column_privilege(current_user, '"AdministratorOversightAccessEvent"', 'UPDATE') AS rewrite
    FROM pg_roles WHERE rolname = current_user`;
  assert.deepEqual(login, { login: 'auditsphere_api', privileged: false, rebind: false, unbind: false, forget: false, rewrite: false });
  const session = await step('session', async () => resolveStaffSession((await createStaffSession(adminId)).sessionToken));
  assert.ok(session, failures.join('\n'));
  await step('workspace', () => access(firmId));
  await step('overview', () => overview(session));
  const bound = await step('bind', () => bindIdentity(session, { tenantId: randomUUID(), subject: randomUUID(),
    email: 'restricted@example.test', displayName: 'Restricted login', userKind: 'Staff', source: 'APPROVED_ROSTER' }));
  if (bound) {
    const request = { userId: bound.userId, role: 'Staff', scopeKind: 'FIRM_WIDE', clientId: null, engagementId: null,
      groupId: null, replacesGrantId: null, effectiveFrom: null, expiresAt: null, reason: 'Restricted login review',
      confirmScopeExpansion: false };
    const preview = await step('preview', () => previewAccess(session, request));
    const assigned = preview && await step('assign', () => assignWithInvitation(session, {
      request: { ...request, confirmScopeExpansion: true }, reviewDigest: preview.digest, reviewed: true }));
    if (assigned) {
      await step('copyable', () => copyableInvitation(session, assigned.invitationId));
      await step('copied', () => markInvitationCopied(session, assigned.invitationId));
      await step('workspace-after', () => access(firmId));
      await step('revoke', () => revokeAccess(session, { grantId: assigned.roleGrantId, reviewed: true,
        groupGrant: false, reason: 'Restricted login fixture ends' }));
    }
  }
  await step('oversight-record', () => recordOversightAccess(session, { operation: 'firm.oversight', resourceKind: 'FIRM', resourceId: null }));
  await step('oversight-page', () => oversightAccessPage(session, {}));
  assert.deepEqual(failures, []);
  console.log(JSON.stringify({ ok: true }));
} finally { await db.$disconnect(); }

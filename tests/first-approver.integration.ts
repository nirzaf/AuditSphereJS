import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

// docs/parity D-P5: the user chose that a client-wide preparer adds a new engagement's first approver.
test('a client-wide preparer adds only the first approver of an unstaffed engagement', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_first_approver').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  try {
    const uri = container.getConnectionUri();
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env: { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri }, timeout: 60_000, stdio: 'pipe' });
    Object.assign(process.env, { NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri });
    const { db, assignEngagementStaff, hasCapability } = await import('@auditsphere/server');
    const firmId = randomUUID();
    const clientId = randomUUID();
    const otherClientId = randomUUID();
    const priorEngagementId = randomUUID();
    const newEngagementId = randomUUID();
    const secondNewEngagementId = randomUUID();
    const otherClientEngagementId = randomUUID();
    const preparerId = randomUUID();
    const partnerId = randomUUID();
    const secondPartnerId = randomUUID();
    const staffId = randomUUID();
    const engagementGrantOnlyId = randomUUID();
    const reviewerPreparerId = randomUUID();
    const expiredPreparerId = randomUUID();
    try {
      await db.firm.create({ data: { id: firmId, name: 'First approver firm' } });
      await db.client.createMany({ data: [
        { id: clientId, firmId, name: 'First approver client' },
        { id: otherClientId, firmId, name: 'Other client' },
      ] });
      await db.engagement.createMany({ data: [
        { id: priorEngagementId, firmId, clientId, name: 'Prior period' },
        { id: newEngagementId, firmId, clientId, name: 'New period' },
        { id: secondNewEngagementId, firmId, clientId, name: 'Second new period' },
        { id: otherClientEngagementId, firmId, clientId: otherClientId, name: 'Other client period' },
      ] });
      await db.user.createMany({ data: [preparerId, partnerId, secondPartnerId, engagementGrantOnlyId, expiredPreparerId].map((id) => ({ id, email: `${id}@first-approver.test`, role: 'APPROVER' }))
        .concat([{ id: staffId, email: `${staffId}@first-approver.test`, role: 'PREPARER' }, { id: reviewerPreparerId, email: `${reviewerPreparerId}@first-approver.test`, role: 'REVIEWER' }]) });
      // Client-wide preparation: a membership on the client whose role permits COMMERCIAL_MANAGE plus a client-scoped grant.
      await db.membership.createMany({ data: [preparerId, engagementGrantOnlyId, expiredPreparerId].map((userId) => ({ userId, firmId, clientId, engagementId: priorEngagementId, role: 'APPROVER' }))
        .concat([{ userId: reviewerPreparerId, firmId, clientId, engagementId: priorEngagementId, role: 'REVIEWER' }]) });
      await db.roleGrant.createMany({ data: [
        { userId: preparerId, capability: 'COMMERCIAL_MANAGE', firmId, clientId, grantedBy: preparerId },
        { userId: reviewerPreparerId, capability: 'COMMERCIAL_MANAGE', firmId, clientId, grantedBy: preparerId },
        { userId: engagementGrantOnlyId, capability: 'COMMERCIAL_MANAGE', firmId, clientId, engagementId: newEngagementId, grantedBy: preparerId },
        { userId: expiredPreparerId, capability: 'COMMERCIAL_MANAGE', firmId, clientId, grantedBy: preparerId, grantedAt: new Date(Date.now() - 120_000), expiresAt: new Date(Date.now() - 60_000) },
      ] });

      const approverBody = (userId: string, expectedVersion = 1) => ({
        idempotencyKey: randomUUID(),
        expectedVersion,
        userId,
        role: 'APPROVER',
        capabilities: ['ENGAGEMENT_READ', 'TEAM_ASSIGNMENT_MANAGE', 'LIFECYCLE_COMMAND'],
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        reason: 'Assign the engagement partner to the new period',
      });
      const denied = /not granted|requires an authorized staff role/i;

      await assert.rejects(assignEngagementStaff(preparerId, newEngagementId, { ...approverBody(staffId), role: 'PREPARER', capabilities: ['ENGAGEMENT_READ'] }), denied,
        'the preparer path adds an approver, not other team members');
      await assert.rejects(assignEngagementStaff(preparerId, newEngagementId, approverBody(preparerId)), /cannot change their own engagement assignment/,
        'a preparer cannot make themselves the approver');
      await assert.rejects(assignEngagementStaff(engagementGrantOnlyId, newEngagementId, approverBody(partnerId)), denied,
        'an engagement-scoped commercial grant is not client-wide preparation authority');
      await assert.rejects(assignEngagementStaff(reviewerPreparerId, newEngagementId, approverBody(partnerId)), denied,
        'a client role without the COMMERCIAL_MANAGE ceiling is not preparation authority');
      await assert.rejects(assignEngagementStaff(expiredPreparerId, newEngagementId, approverBody(partnerId)), denied,
        'an expired client grant gives no authority');
      await assert.rejects(assignEngagementStaff(preparerId, otherClientEngagementId, approverBody(partnerId)), denied,
        'preparation authority on one client does not reach another client');
      assert.equal(await db.membership.count({ where: { engagementId: newEngagementId } }), 0, 'refused requests leave the engagement unstaffed');

      const body = approverBody(partnerId);
      const first = await assignEngagementStaff(preparerId, newEngagementId, body);
      assert.deepEqual(await assignEngagementStaff(preparerId, newEngagementId, body), first, 'a retry returns the committed assignment');
      assert.equal((first as { version: number }).version, 2);
      assert.equal(await db.membership.findUnique({ where: { userId_engagementId: { userId: partnerId, engagementId: newEngagementId } } }).then((row) => row?.role), 'APPROVER');
      assert.equal(await db.membership.findUnique({ where: { userId_engagementId: { userId: preparerId, engagementId: newEngagementId } } }), null, 'the preparer gains no membership');
      const event = await db.auditEvent.findFirstOrThrow({ where: { engagementId: newEngagementId, actorId: preparerId } });
      assert.equal(event.action, 'ENGAGEMENT_FIRST_APPROVER_ASSIGNED');
      assert.equal((event.payload as { authority: string }).authority, 'CLIENT_PREPARATION');
      const scope = { firmId, clientId, engagementId: newEngagementId };
      assert.equal(await hasCapability(db, partnerId, 'TEAM_ASSIGNMENT_MANAGE', scope), true);
      assert.equal(await hasCapability(db, preparerId, 'ENGAGEMENT_READ', scope), false);

      await assert.rejects(assignEngagementStaff(preparerId, newEngagementId, approverBody(secondPartnerId, 2)), denied,
        'once an approver is assigned the preparer path closes');

      const staffed = await assignEngagementStaff(partnerId, newEngagementId, {
        ...approverBody(staffId, 2), role: 'PREPARER', capabilities: ['ENGAGEMENT_READ', 'FIELDWORK_WRITE'], reason: 'Add a preparer to the new period',
      });
      assert.equal((staffed as { version: number }).version, 3, 'the first approver staffs the rest of the team');
      assert.equal(await db.auditEvent.count({ where: { engagementId: newEngagementId, actorId: partnerId, action: 'ENGAGEMENT_STAFF_ASSIGNED' } }), 1);

      // An engagement with non-approver members but no approver still takes a first approver.
      await db.membership.create({ data: { userId: staffId, firmId, clientId, engagementId: secondNewEngagementId, role: 'PREPARER' } });
      await assignEngagementStaff(preparerId, secondNewEngagementId, approverBody(secondPartnerId));
      assert.equal(await db.membership.count({ where: { engagementId: secondNewEngagementId, role: 'APPROVER' } }), 1);

      // A partner cannot name themself, so a colleague who is on none of the client's teams can, by a commercial right that
      // covers the firm or names the client. It gives them no place on the engagement and no other change to its team.
      await db.membership.create({ data: { userId: staffId, firmId, clientId: otherClientId, engagementId: otherClientEngagementId, role: 'PREPARER' } });
      for (const grantedClientId of [null, otherClientId]) {
        const colleagueId = randomUUID(), engagementId = randomUUID();
        await db.engagement.create({ data: { id: engagementId, firmId, clientId: otherClientId, name: 'Further period' } });
        await db.user.create({ data: { id: colleagueId, email: `${colleagueId}@first-approver.test`, role: 'APPROVER' } });
        await assert.rejects(assignEngagementStaff(colleagueId, engagementId, approverBody(partnerId)), denied);
        await db.roleGrant.create({ data: { userId: colleagueId, capability: 'COMMERCIAL_MANAGE', firmId, clientId: grantedClientId, grantedBy: preparerId } });
        await assert.rejects(assignEngagementStaff(colleagueId, engagementId, { ...approverBody(staffId), role: 'PREPARER', capabilities: ['ENGAGEMENT_READ'] }), denied);
        const named = approverBody(partnerId);
        assert.deepEqual(await assignEngagementStaff(colleagueId, engagementId, named), await assignEngagementStaff(colleagueId, engagementId, named));
        const { action, payload } = await db.auditEvent.findFirstOrThrow({ where: { engagementId, actorId: colleagueId } });
        assert.deepEqual([action, (payload as { authority: string }).authority], ['ENGAGEMENT_FIRST_APPROVER_ASSIGNED', 'COMMERCIAL_RIGHT']);
        await assert.rejects(assignEngagementStaff(colleagueId, engagementId, approverBody(secondPartnerId, 2)), denied);
        assert.equal(await hasCapability(db, colleagueId, 'ENGAGEMENT_READ', { firmId, clientId: otherClientId, engagementId }), false);
      }
    } finally {
      await db.$disconnect();
    }
  } finally {
    await container.stop();
  }
});

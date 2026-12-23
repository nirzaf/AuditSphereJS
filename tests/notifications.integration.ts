import { assertUncertainOutcomes } from '../packages/server/tests/uncertain-outcomes.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const MAIL = { tenantId: randomUUID(), clientId: randomUUID(), clientSecret: 'private-test-secret', sender: 'notifications@example.test' };
const jwt = (claims: Record<string, unknown>) => `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;
const mailClaims = () => ({ tid: MAIL.tenantId, appid: MAIL.clientId, aud: 'https://graph.microsoft.com',
  exp: Math.floor(Date.now() / 1000) + 3600 });
const MAIL_TOKEN = jwt(mailClaims());
const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('[AC-44] [AC-45] role-routed notifications use durable snapshots, explicit retries and UNKNOWN reconciliation', { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('notifications').withUsername('notifications_owner').withPassword(randomBytes(24).toString('hex')).start();
  try {
    const databaseUrl = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'notifications-integration', DATABASE_URL: databaseUrl, MIGRATION_DATABASE_URL: databaseUrl };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 75_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const [database, notificationModule] = await Promise.all([
      import('../packages/server/src/platform/db.js'),
      import('../packages/server/src/platform/notifications.js'),
    ]);
    const { db } = database;
    try {
      const firmId = randomUUID(), clientId = randomUUID(), engagementId = randomUUID();
      const approverId = randomUUID(), billingId = randomUUID(), preparerId = randomUUID(), reviewerId = randomUUID(), adminId = randomUUID();
      await db.firm.create({ data: { id: firmId, name: 'Synthetic notification firm' } });
      await db.client.create({ data: { id: clientId, firmId, name: 'Synthetic notification client' } });
      await db.engagement.create({ data: { id: engagementId, firmId, clientId, name: 'Synthetic notification engagement' } });
      await db.user.createMany({ data: [
        { id: approverId, email: 'approver@fixture.test', role: 'APPROVER' },
        { id: billingId, email: 'billing@fixture.test', role: 'BILLING' },
        { id: preparerId, email: 'preparer@fixture.test', role: 'PREPARER' },
        { id: reviewerId, email: 'reviewer@fixture.test', role: 'REVIEWER' },
        { id: adminId, email: 'admin@fixture.test', role: 'ADMIN' },
      ] });
      await db.membership.createMany({ data: [
        { userId: approverId, firmId, clientId, engagementId, role: 'APPROVER' },
        { userId: billingId, firmId, clientId, engagementId, role: 'BILLING' },
        { userId: preparerId, firmId, clientId, engagementId, role: 'PREPARER' },
        { userId: reviewerId, firmId, clientId, engagementId, role: 'REVIEWER' },
      ] });
      await db.roleGrant.createMany({ data: [
        ...[approverId, billingId, preparerId, reviewerId].map(userId => ({ userId, capability: 'ENGAGEMENT_READ', firmId, clientId, engagementId, grantedBy: adminId })),
        { userId: approverId, capability: 'EXTERNAL_COMMUNICATION_SEND', firmId, clientId, engagementId, grantedBy: adminId },
        { userId: approverId, capability: 'EXTERNAL_COMMUNICATION_RECONCILE', firmId, clientId, engagementId, grantedBy: adminId },
        { userId: approverId, capability: 'EXTERNAL_COMMUNICATION_READ', firmId, clientId, engagementId, grantedBy: adminId },
        { userId: billingId, capability: 'EXTERNAL_COMMUNICATION_SEND', firmId, clientId, engagementId, grantedBy: adminId },
        { userId: billingId, capability: 'EXTERNAL_COMMUNICATION_RECONCILE', firmId, clientId, engagementId, grantedBy: adminId },
        { userId: billingId, capability: 'EXTERNAL_COMMUNICATION_READ', firmId, clientId, engagementId, grantedBy: adminId },
        { userId: reviewerId, capability: 'EXTERNAL_COMMUNICATION_READ', firmId, clientId, engagementId, grantedBy: adminId },
      ] });
      const scope = { firmId, clientId, engagementId };
      const contacts = [
        { id: randomUUID(), role: 'MD_GM' as const, email: 'managing-director@example.test', active: true, emailVerified: true, externalCommunicationAllowed: true },
        { id: randomUUID(), role: 'AUDIT_LIAISON' as const, email: ' Liaison@Example.test ', active: true, emailVerified: true, externalCommunicationAllowed: true },
        { id: randomUUID(), role: 'CFO_FD' as const, email: 'finance@example.test', active: true, emailVerified: true, externalCommunicationAllowed: true },
        { id: randomUUID(), role: 'AUDIT_LIAISON' as const, email: 'inactive@example.test', active: false, emailVerified: true, externalCommunicationAllowed: true },
        { id: randomUUID(), role: 'AUDIT_LIAISON' as const, email: 'unverified@example.test', active: true, emailVerified: false, externalCommunicationAllowed: true },
      ];
      // The dispatcher rechecks each frozen snapshot against current contact and routing rows at send time.
      await db.clientContact.createMany({ data: [
        { id: contacts[0]!.id, firmId, clientId, name: 'Managing director', email: contacts[0]!.email, role: 'MANAGING_DIRECTOR', isPrimary: true, createdBy: approverId },
        { id: contacts[1]!.id, firmId, clientId, name: 'Audit liaison', email: contacts[1]!.email.trim().toLowerCase(), role: 'AUDIT_LIAISON', isPrimary: true, createdBy: approverId },
        { id: contacts[2]!.id, firmId, clientId, name: 'Finance director', email: contacts[2]!.email, role: 'CFO_FD', isPrimary: true, createdBy: approverId },
      ] });
      await db.clientContactRouting.createMany({ data: [
        { firmId, clientId, clientContactId: contacts[0]!.id, purpose: 'COMMERCIAL', isPrimaryForPurpose: true, createdBy: approverId },
        { firmId, clientId, clientContactId: contacts[1]!.id, purpose: 'AUDIT_FIELDWORK', isPrimaryForPurpose: true, createdBy: approverId },
        { firmId, clientId, clientContactId: contacts[2]!.id, purpose: 'FINANCE', isPrimaryForPurpose: true, createdBy: approverId },
      ] });
      const create = (actorId: string, eventKey: string, eventType: 'PROPOSAL' | 'ENGAGEMENT_LETTER' | 'DELIVERABLES' | 'INVOICE' | 'PAYMENT_RECEIPT' | 'FEE_NOTE' | 'PBC_REQUEST' | 'CONFIRMATION' | 'HOLDING_LETTER') => db.$transaction(tx => notificationModule.createRoutedNotification(tx, {
        scope, actorId, eventKey, eventType, contacts, inAppUserIds: [billingId, reviewerId],
        title: `Synthetic ${eventType}`, body: 'Synthetic event body', subject: `Synthetic ${eventType}`, textBody: 'Synthetic mail body',
      }));

      const receipt = await create(approverId, 'pbc:event:001', 'PBC_REQUEST');
      assert.equal(receipt.status, 'QUEUED');
      const pbc = await db.outboundMessage.findFirstOrThrow({ where: { eventKey: 'pbc:event:001' } });
      assert.equal(pbc.recipientRole, 'AUDIT_LIAISON');
      assert.deepEqual(pbc.recipientSnapshot, [{ contactId: contacts[1]!.id, role: 'AUDIT_LIAISON', email: 'liaison@example.test' }]);
      const duplicate = await create(approverId, 'pbc:event:001', 'PBC_REQUEST');
      assert.equal(duplicate.created, false);
      assert.equal(await db.outboundMessage.count({ where: { engagementId, eventKey: 'pbc:event:001' } }), 1, 'reprocessing an event cannot create duplicate mail intent');
      assert.equal(await db.notification.count({ where: { engagementId, eventKey: 'pbc:event:001' } }), 2, 'inbox events are also unique per recipient');
      await assert.rejects(db.$transaction(tx => notificationModule.createRoutedNotification(tx, {
        scope, actorId: approverId, eventKey: 'pbc:event:001', eventType: 'PBC_REQUEST', contacts, inAppUserIds: [billingId],
        title: 'Different title', body: 'Synthetic event body', subject: 'Different subject', textBody: 'Synthetic mail body',
      })), /reused with different notification content/);
      await assert.rejects(db.outboundMessage.create({ data: {
        engagementId, createdBy: approverId, eventKey: 'invalid:snapshot:001', eventType: 'PAYMENT_RECEIPT', recipientRole: 'CFO_FD',
        recipientSnapshot: [{ contactId: randomUUID(), role: 'MD_GM', email: 'wrong-role@example.test' }], subject: 'Synthetic invalid snapshot', textBody: 'Must fail at the database boundary',
      } }), /outbound_recipient_snapshot_check/);

      const inbox = await notificationModule.listNotificationInbox(billingId, engagementId, true);
      assert.equal(inbox.length, 1);
      const read = await notificationModule.markNotificationRead(billingId, engagementId, inbox[0]!.id, 1);
      assert.equal(read.version, 2);
      await assert.rejects(notificationModule.markNotificationRead(billingId, engagementId, inbox[0]!.id, 1), /changed/);

      await assert.rejects(create(preparerId, 'prep:event:001', 'PAYMENT_RECEIPT'), /not granted/);
      assert.equal(await db.outboundMessage.count({ where: { eventKey: 'prep:event:001' } }), 0, 'preparers cannot start external dispatch');

      let sentCount = 0;
      const acceptedProvider = new notificationModule.GraphMailProvider(MAIL, async input => {
        if (String(input).includes('/oauth2/')) return new Response(JSON.stringify({ access_token: MAIL_TOKEN, expires_in: 3600 }), { status: 200 });
        sentCount++;
        return new Response(null, { status: 202, headers: { 'request-id': 'synthetic-graph-request' } });
      });
      const concurrentDispatches = await Promise.all([notificationModule.dispatchPendingNotifications(acceptedProvider), notificationModule.dispatchPendingNotifications(acceptedProvider)]);
      assert.equal(concurrentDispatches.reduce((count, result) => count + result.claimed, 0), 1, 'concurrent workers claim the durable intent once');
      assert.equal(concurrentDispatches.reduce((count, result) => count + result.accepted, 0), 1);
      assert.equal(sentCount, 1, 'provider sees one send despite concurrent scans');
      assert.equal((await db.outboundMessage.findUniqueOrThrow({ where: { id: pbc.id } })).status, 'SENT');

      await create(billingId, 'receipt:event:001', 'PAYMENT_RECEIPT');
      const failedProvider = new notificationModule.GraphMailProvider(MAIL, async input =>
        String(input).includes('/oauth2/') ? new Response(JSON.stringify({ access_token: MAIL_TOKEN, expires_in: 3600 }), { status: 200 }) : new Response(null, { status: 403 }),
      );
      const failure = await notificationModule.dispatchPendingNotifications(failedProvider);
      assert.deepEqual(failure, { claimed: 1, accepted: 0, failed: 1, unknown: 0, disabled: false });
      const failedMessage = await db.outboundMessage.findFirstOrThrow({ where: { eventKey: 'receipt:event:001' } });
      assert.equal(failedMessage.recipientRole, 'CFO_FD');
      assert.deepEqual(failedMessage.recipientSnapshot, [{ contactId: contacts[2]!.id, role: 'CFO_FD', email: 'finance@example.test' }]);
      assert.equal(failedMessage.status, 'FAILED');
      assert.equal(await db.outboundMessage.count({ where: { engagementId, eventKey: 'receipt:event:001' } }), 1);
      const retry = await notificationModule.retryFailedOutbound(billingId, engagementId, failedMessage.id, failedMessage.version, 'Confirmed provider rejection');
      assert.equal(retry.status, 'QUEUED');
      assert.equal((await notificationModule.dispatchPendingNotifications(acceptedProvider)).accepted, 1);
      assert.equal(await db.outboundMessage.count({ where: { engagementId, eventKey: 'receipt:event:001' } }), 1, 'a manual retry reuses the same event record');

      await create(approverId, 'deliverable:event:001', 'DELIVERABLES');
      const deliverable = await db.outboundMessage.findFirstOrThrow({ where: { eventKey: 'deliverable:event:001' } });
      assert.equal(deliverable.recipientRole, 'MD_GM');
      assert.deepEqual(deliverable.recipientSnapshot, [{ contactId: contacts[0]!.id, role: 'MD_GM', email: 'managing-director@example.test' }]);
      const ambiguousProvider = new notificationModule.GraphMailProvider(MAIL, async input =>
        String(input).includes('/oauth2/') ? new Response(JSON.stringify({ access_token: MAIL_TOKEN, expires_in: 3600 }), { status: 200 }) : new Response(null, { status: 503 }),
      );
      assert.deepEqual(await notificationModule.dispatchPendingNotifications(ambiguousProvider), { claimed: 1, accepted: 0, failed: 0, unknown: 1, disabled: false });
      const unknown = await db.outboundMessage.findFirstOrThrow({ where: { eventKey: 'deliverable:event:001' } });
      assert.equal(unknown.status, 'UNKNOWN');
      await assertUncertainOutcomes(db, { operations: 0, engagement: 1, commercial: 0 });
      assert.equal((await notificationModule.dispatchPendingNotifications(acceptedProvider)).claimed, 0, 'unknown provider outcomes are never automatically replayed');
      const reconciled = await notificationModule.reconcileUnknownOutbound(approverId, engagementId, unknown.id, unknown.version, 'SENT', 'ticket:synthetic-mail-trace-001', 'Provider trace confirms acceptance');
      assert.equal(reconciled.status, 'RECONCILED_SENT');
      await assertUncertainOutcomes(db, { operations: 0, engagement: 0, commercial: 0 });
      assert.equal((await db.deliveryAttempt.findFirstOrThrow({ where: { outboundMessageId: unknown.id } })).state, 'RECONCILED_SENT');
      assert.equal(await db.outboundMessageAction.count({ where: { outboundMessageId: failedMessage.id, action: 'MANUAL_RETRY', actorId: billingId, reason: 'Confirmed provider rejection' } }), 1, 'manual retry decision and reason are retained append-only');
      assert.equal(await db.outboundMessageAction.count({ where: { outboundMessageId: unknown.id, action: 'RECONCILE', actorId: approverId, evidenceReference: 'ticket:synthetic-mail-trace-001' } }), 1, 'reconciliation actor and evidence are retained append-only');

      // A requester who loses the send capability after queueing fails the message definitively, before any provider call.
      await create(billingId, 'receipt:event:002', 'PAYMENT_RECEIPT');
      await db.roleGrant.updateMany({ where: { userId: billingId, capability: 'EXTERNAL_COMMUNICATION_SEND' }, data: { revokedAt: new Date(), revokedBy: adminId } });
      const sentBeforeRevocation = sentCount;
      assert.deepEqual(await notificationModule.dispatchPendingNotifications(acceptedProvider), { claimed: 1, accepted: 0, failed: 1, unknown: 0, disabled: false });
      assert.equal(sentCount, sentBeforeRevocation);
      const revokedRequester = await db.outboundMessage.findFirstOrThrow({ where: { eventKey: 'receipt:event:002' } });
      assert.deepEqual([revokedRequester.status, revokedRequester.failureCode], ['FAILED', 'MAIL_REQUESTER_AUTHORITY_CHANGED']);

      await create(approverId, 'stale:event:001', 'PBC_REQUEST');
      let releaseSend!: (response: Response) => void;
      let notifyStarted!: () => void;
      const sendStarted = new Promise<void>(resolve => { notifyStarted = resolve; });
      const slowProvider = new notificationModule.GraphMailProvider(MAIL, async input => {
        if (String(input).includes('/oauth2/')) return new Response(JSON.stringify({ access_token: MAIL_TOKEN, expires_in: 3600 }), { status: 200 });
        notifyStarted();
        return new Promise<Response>(resolve => { releaseSend = resolve; });
      });
      const lateDispatch = notificationModule.dispatchPendingNotifications(slowProvider);
      await sendStarted;
      assert.equal((await notificationModule.dispatchPendingNotifications(null, { now: new Date(Date.now() + 91_000) })).unknown, 1, 'expired send lease is conservatively made UNKNOWN');
      releaseSend(new Response(null, { status: 202 }));
      assert.equal((await lateDispatch).accepted, 0, 'late provider response cannot overwrite a reconciled/expired claim');
      assert.equal((await db.outboundMessage.findFirstOrThrow({ where: { eventKey: 'stale:event:001' } })).status, 'UNKNOWN');
      assert.equal((await notificationModule.listOutboundMessages(reviewerId, engagementId)).length, 5);

      // Simulate losing the attempt write after Graph accepts. The disposable database must retain
      // the original claim for lease recovery, never a SENT message with a STARTED attempt.
      const interruptedKey = 'pbc:receipt:interrupted';
      await create(approverId, interruptedKey, 'PBC_REQUEST');
      let submissionsBeforeRecovery = 0;
      const interruptedReceipt = new notificationModule.GraphMailProvider(MAIL, async input => {
        if (String(input).includes('/oauth2/')) return Response.json({ access_token: MAIL_TOKEN, expires_in: 3600 });
        submissionsBeforeRecovery++;
        return new Response(null, { status: 202, headers: { 'request-id': 'synthetic-interrupted-receipt' } });
      });
      await db.$executeRaw`ALTER TABLE "DeliveryAttempt" ADD CONSTRAINT "fixture_receipt_fault"
        CHECK ("providerReceipt" IS DISTINCT FROM 'synthetic-interrupted-receipt') NOT VALID`;
      try {
        await assert.rejects(notificationModule.dispatchPendingNotifications(interruptedReceipt), /fixture_receipt_fault/);
      } finally {
        await db.$executeRaw`ALTER TABLE "DeliveryAttempt" DROP CONSTRAINT "fixture_receipt_fault"`;
      }
      const readInterrupted = () => db.outboundMessage.findFirstOrThrow({
        where: { engagementId, eventKey: interruptedKey }, include: { attempts: true },
      });
      const pending = await readInterrupted();
      assert.deepEqual([pending.status, pending.providerReceipt, pending.deliveredAt, pending.attempts.map(a => a.state)],
        ['SENDING', null, null, ['STARTED']]);
      assert.ok(pending.claimExpiresAt);
      const expired = await notificationModule.dispatchPendingNotifications(interruptedReceipt, { now: pending.claimExpiresAt });
      assert.deepEqual(expired, { claimed: 0, accepted: 0, failed: 0, unknown: 1, disabled: false });
      const lost = await readInterrupted();
      assert.deepEqual([lost.status, lost.attempts.map(a => a.state)], ['UNKNOWN', ['UNKNOWN']]);
      await notificationModule.reconcileUnknownOutbound(approverId, engagementId, lost.id, lost.version, 'SENT', 'ticket:receipt-confirmed', 'Provider confirmed the synthetic receipt');
      const recovered = await readInterrupted();
      assert.deepEqual([recovered.status, recovered.attempts.map(a => a.state)], ['RECONCILED_SENT', ['RECONCILED_SENT']]);
      assert.equal((await notificationModule.dispatchPendingNotifications(interruptedReceipt)).claimed, 0);
      assert.equal(submissionsBeforeRecovery, 1);

      // A failure before sendMail cannot have submitted a message. Retain the attempt and require explicit retry.
      for (const [kind, failureCode] of [
        ['timeout', 'GRAPH_AUTH_TIMEOUT'], ['network', 'GRAPH_AUTH_UNAVAILABLE'],
        ['audience', 'GRAPH_MAIL_TOKEN_MISMATCH'], ['expired', 'GRAPH_MAIL_TOKEN_MISMATCH'],
        ['lifetime', 'GRAPH_AUTH_RESPONSE_INVALID'],
        ['malformed', 'GRAPH_AUTH_RESPONSE_INVALID'], ['incomplete', 'GRAPH_AUTH_RESPONSE_INVALID'],
      ] as const) {
        const eventKey = 'pbc:preflight:' + kind;
        await create(approverId, eventKey, 'PBC_REQUEST');
        let submissions = 0;
        const unavailable = new notificationModule.GraphMailProvider(MAIL, async input => {
          if (!String(input).includes('/oauth2/')) { submissions++; return new Response(null, { status: 202 }); }
          if (kind === 'timeout') throw new DOMException('Simulated timeout', 'TimeoutError');
          if (kind === 'network') throw new Error('Private transport detail');
          if (kind === 'audience') return Response.json({ access_token: jwt({ ...mailClaims(), aud: randomUUID() }), expires_in: 3600 });
          if (kind === 'expired') return Response.json({ access_token: jwt({ ...mailClaims(), exp: Math.floor(Date.now() / 1000) }), expires_in: 3600 });
          if (kind === 'lifetime') return Response.json({ access_token: MAIL_TOKEN, expires_in: 0 });
          return new Response(kind === 'malformed' ? '{' : '{}');
        });
        const result = await notificationModule.dispatchPendingNotifications(unavailable);
        assert.equal(submissions, 0);
        assert.deepEqual([result.failed, result.unknown], [1, 0], kind);
        const message = await db.outboundMessage.findFirstOrThrow({ where: { engagementId, eventKey } });
        assert.deepEqual([message.status, message.failureCode, message.unknownAt], ['FAILED', failureCode, null]);
        assert.equal((await notificationModule.dispatchPendingNotifications(acceptedProvider)).claimed, 0);
        await notificationModule.retryFailedOutbound(approverId, engagementId, message.id, message.version, 'Provider available again');
        assert.equal((await notificationModule.dispatchPendingNotifications(acceptedProvider)).accepted, 1);
        const attempts = await db.deliveryAttempt.findMany({ where: { outboundMessageId: message.id },
          orderBy: { sequence: 'asc' }, select: { state: true, failureCode: true } });
        assert.deepEqual(attempts, [{ state: 'FAILED', failureCode }, { state: 'SENT', failureCode: null }]);
      }

      await create(approverId, 'pbc:submission:timeout', 'PBC_REQUEST');
      const interrupted = new notificationModule.GraphMailProvider(MAIL, async input => {
        if (String(input).includes('/oauth2/')) return Response.json({ access_token: MAIL_TOKEN, expires_in: 3600 });
        throw new DOMException('Simulated timeout', 'TimeoutError');
      });
      assert.equal((await notificationModule.dispatchPendingNotifications(interrupted)).unknown, 1);
      const uncertain = await db.outboundMessage.findFirstOrThrow({ where: { engagementId, eventKey: 'pbc:submission:timeout' } });
      assert.deepEqual([uncertain.status, uncertain.failureCode], ['UNKNOWN', 'GRAPH_TIMEOUT_UNKNOWN']);
      await assert.rejects(notificationModule.retryFailedOutbound(approverId, engagementId, uncertain.id, uncertain.version,
        'Delivery not confirmed'), /definitively failed/);
      assert.equal((await notificationModule.dispatchPendingNotifications(acceptedProvider)).claimed, 0);

      // A proxy's unexpected success or redirect cannot establish rejection of a submission.
      for (const status of [200, 201, 204, 307]) {
        const eventKey = `pbc:submission:unexpected:${status}`;
        await create(approverId, eventKey, 'PBC_REQUEST');
        let submissions = 0;
        const unexpected = new notificationModule.GraphMailProvider(MAIL, async (input, init) => {
          if (String(input).includes('/oauth2/')) return Response.json({ access_token: MAIL_TOKEN, expires_in: 3600 });
          assert.equal(init?.redirect, 'error');
          submissions++;
          return new Response(null, { status, headers: { 'request-id': 'synthetic-unconfirmed' } });
        });
        assert.deepEqual(await notificationModule.dispatchPendingNotifications(unexpected),
          { claimed: 1, accepted: 0, failed: 0, unknown: 1, disabled: false });
        const message = await db.outboundMessage.findFirstOrThrow({ where: { engagementId, eventKey }, include: { attempts: true } });
        assert.deepEqual([message.status, message.failureCode, message.attempts.map(a => a.state)],
          ['UNKNOWN', `GRAPH_HTTP_${status}`, ['UNKNOWN']]);
        await assert.rejects(notificationModule.retryFailedOutbound(approverId, engagementId, message.id, message.version,
          'Unconfirmed submission'), /definitively failed/);
        assert.equal((await notificationModule.dispatchPendingNotifications(unexpected)).claimed, 0);
        const resolved = await notificationModule.reconcileUnknownOutbound(approverId, engagementId, message.id, message.version,
          'SENT', `ticket:synthetic-confirmed-${status}`, 'Independent provider trace confirms acceptance');
        assert.equal(resolved.status, 'RECONCILED_SENT');
        assert.equal(submissions, 1);
      }

      // An evidenced non-send can be retried, but another timeout needs a separate decision.
      const firstDecision = await notificationModule.reconcileUnknownOutbound(approverId, engagementId, uncertain.id,
        uncertain.version, 'NOT_SENT', 'ticket:first-timeout', 'Provider confirms no submission');
      await notificationModule.retryFailedOutbound(approverId, engagementId, uncertain.id, firstDecision.version,
        'Retry after verified non-send');
      assert.equal((await notificationModule.dispatchPendingNotifications(interrupted)).unknown, 1);
      const again = await db.outboundMessage.findUniqueOrThrow({ where: { id: uncertain.id } });
      const secondDecision = await notificationModule.reconcileUnknownOutbound(approverId, engagementId, again.id,
        again.version, 'SENT', 'ticket:second-timeout', 'Provider confirms the second submission');
      assert.equal(secondDecision.status, 'RECONCILED_SENT');
      const resolvedAgain = await db.outboundMessage.findUniqueOrThrow({ where: { id: again.id },
        include: { attempts: { orderBy: { sequence: 'asc' } } } });
      assert.deepEqual(resolvedAgain.reconciliation, again.reconciliation);
      assert.deepEqual(resolvedAgain.attempts.map(a => a.state), ['RECONCILED_NOT_SENT', 'RECONCILED_SENT']);
      const decisions = await db.outboundMessageAction.findMany({ where: { outboundMessageId: again.id, action: 'RECONCILE' },
        orderBy: { evidenceReference: 'asc' } });
      assert.deepEqual(decisions.map(d => [d.outcome, d.evidenceReference]),
        [['NOT_SENT', 'ticket:first-timeout'], ['SENT', 'ticket:second-timeout']]);

      // Simulate a retained failure produced by the earlier provider classification.
      await create(approverId, 'pbc:legacy:submission', 'PBC_REQUEST');
      const legacy = new notificationModule.GraphMailProvider(MAIL, async input => {
        if (String(input).includes('/oauth2/')) return Response.json({ access_token: MAIL_TOKEN, expires_in: 3600 });
        throw Object.assign(new Error('Historical classification'), { code: 'GRAPH_HTTP_204', definite: true });
      });
      assert.equal((await notificationModule.dispatchPendingNotifications(legacy)).failed, 1);
      const historical = await db.outboundMessage.findFirstOrThrow({ where: { engagementId, eventKey: 'pbc:legacy:submission' } });
      await assert.rejects(notificationModule.retryFailedOutbound(approverId, engagementId, historical.id, historical.version,
        'Cannot prove rejection'), /definitively failed/);
      assert.equal((await notificationModule.dispatchPendingNotifications(acceptedProvider)).claimed, 0);

      // Include the earlier expired lease and the ambiguous historical failure once each.
      await assertUncertainOutcomes(db, { operations: 0, engagement: 2, commercial: 0 });

      // A retry already queued by an older build must not reach the provider.
      await db.outboundMessage.update({ where: { id: historical.id },
        data: { status: 'QUEUED', failureCode: null, version: { increment: 1 } } });
      const beforeLegacyRetry = sentCount;
      assert.equal((await notificationModule.dispatchPendingNotifications(acceptedProvider)).unknown, 1);
      assert.equal(sentCount, beforeLegacyRetry);
      const held = await db.outboundMessage.findUniqueOrThrow({ where: { id: historical.id } });
      assert.deepEqual([held.status, held.failureCode], ['UNKNOWN', 'GRAPH_HTTP_204']);
      await assertUncertainOutcomes(db, { operations: 0, engagement: 2, commercial: 0 });
      await notificationModule.reconcileUnknownOutbound(approverId, engagementId, held.id, held.version,
        'SENT', 'ticket:historical', 'Provider confirms the original submission');

      await assertUncertainOutcomes(db, { operations: 0, engagement: 1, commercial: 0 });

      // AC-44: revoking the routed contact after queueing fails the send definitively, before the provider call.
      await create(approverId, 'recipient:event:001', 'DELIVERABLES');
      await db.clientContact.update({ where: { id: contacts[0]!.id }, data: { isActive: false } });
      const sentBeforeRecipientRevocation = sentCount;
      assert.deepEqual(await notificationModule.dispatchPendingNotifications(acceptedProvider), { claimed: 1, accepted: 0, failed: 1, unknown: 0, disabled: false });
      assert.equal(sentCount, sentBeforeRecipientRevocation, 'a revoked routed contact is never sent to from the frozen snapshot');
      const revokedRecipient = await db.outboundMessage.findFirstOrThrow({ where: { eventKey: 'recipient:event:001' } });
      assert.deepEqual([revokedRecipient.status, revokedRecipient.failureCode], ['FAILED', 'MAIL_RECIPIENT_AUTHORITY_CHANGED']);
      assert.equal((await db.deliveryAttempt.findFirstOrThrow({ where: { outboundMessageId: revokedRecipient.id } })).state, 'FAILED');
      assert.equal((await notificationModule.dispatchPendingNotifications(acceptedProvider)).claimed, 0, 'the failed message is not retried automatically');

      // Revoking the routed purpose after queueing also refuses the send, not only deactivating the contact.
      await create(approverId, 'recipient:event:002', 'PAYMENT_RECEIPT');
      await db.clientContactRouting.updateMany({ where: { clientContactId: contacts[2]!.id, purpose: 'FINANCE' }, data: { revokedAt: new Date(), revokedBy: approverId, revocationReason: 'Finance director changed' } });
      const sentBeforeRoutingRevocation = sentCount;
      assert.deepEqual(await notificationModule.dispatchPendingNotifications(acceptedProvider), { claimed: 1, accepted: 0, failed: 1, unknown: 0, disabled: false });
      assert.equal(sentCount, sentBeforeRoutingRevocation, 'a revoked routing blocks the frozen snapshot');
      const revokedRouting = await db.outboundMessage.findFirstOrThrow({ where: { eventKey: 'recipient:event:002' } });
      assert.deepEqual([revokedRouting.status, revokedRouting.failureCode], ['FAILED', 'MAIL_RECIPIENT_AUTHORITY_CHANGED']);

      // [AC-44] Verify every remaining role-routed message kind freezes a recipient snapshot and
      // fails closed as MAIL_RECIPIENT_AUTHORITY_CHANGED when its routed contact is deactivated.
      // Restore an active FINANCE routing row for contacts[2] because revoked routings are immutable.
      await db.clientContact.update({ where: { id: contacts[2]!.id }, data: { isActive: true } });
      await db.clientContactRouting.create({
        data: { id: randomUUID(), firmId, clientId, clientContactId: contacts[2]!.id, purpose: 'FINANCE', isPrimaryForPurpose: true, createdBy: approverId },
      });
      for (const [kind, contactIndex] of [
        ['PROPOSAL', 0],
        ['ENGAGEMENT_LETTER', 0],
        ['HOLDING_LETTER', 0],
        ['INVOICE', 2],
        ['FEE_NOTE', 2],
        ['CONFIRMATION', 1],
      ] as const) {
        const contact = contacts[contactIndex]!;
        await db.clientContact.update({ where: { id: contact.id }, data: { isActive: true } });
        const key = `ac44:kind:${kind.toLowerCase()}`;
        const issuer = approverId;
        await create(issuer, key, kind);
        const queued = await db.outboundMessage.findFirstOrThrow({ where: { eventKey: key } });
        const snap = queued.recipientSnapshot as { contactId: string; role: string; email: string }[];
        assert.equal(snap.length, 1, `${kind} must freeze one authorized recipient snapshot`);
        assert.equal(snap[0]!.contactId, contact.id);
        await db.clientContact.update({ where: { id: contact.id }, data: { isActive: false } });
        const beforeSend: number = sentCount;
        const dispatch = await notificationModule.dispatchPendingNotifications(acceptedProvider);
        assert.deepEqual([dispatch.claimed, dispatch.accepted, dispatch.failed, dispatch.unknown], [1, 0, 1, 0], `${kind} must block revoked recipient`);
        assert.equal(sentCount, beforeSend, `${kind} must never call provider after revocation`);
        const failedRow = await db.outboundMessage.findUniqueOrThrow({ where: { id: queued.id } });
        assert.deepEqual([failedRow.status, failedRow.failureCode], ['FAILED', 'MAIL_RECIPIENT_AUTHORITY_CHANGED']);
      }
      // Each condition of the recipient check alone makes the frozen recipient stale, and undoing it makes it current again.
      const at = new Date(), later = new Date(at.getTime() + 86_400_000 * 2), earlier = new Date(at.getTime() - 86_400_000 * 2);
      const liaison = contacts[1]!, routing = await db.clientContactRouting.findFirstOrThrow({ where: { clientContactId: liaison.id, purpose: 'AUDIT_FIELDWORK', revokedAt: null } });
      await db.clientContact.update({ where: { id: liaison.id }, data: { isActive: true } });
      await create(approverId, 'ac44:conditions', 'CONFIRMATION');
      const probe = await db.outboundMessage.findFirstOrThrow({ where: { eventKey: 'ac44:conditions' } });
      const current = () => notificationModule.recipientSnapshotsCurrent(probe.id, at);
      const original = await db.clientContact.findUniqueOrThrow({ where: { id: liaison.id }, select: { email: true, role: true, isPrimary: true, isActive: true, validFrom: true, validTo: true } });
      assert.equal(await current(), true);
      for (const change of [{ email: 'someone.else@example.test' }, { role: 'CFO_FD', isPrimary: false }, { isActive: false }, { validFrom: later }, { validTo: earlier }]) {
        await db.clientContact.update({ where: { id: liaison.id }, data: change });
        assert.equal(await current(), false, JSON.stringify(change));
        await db.clientContact.update({ where: { id: liaison.id }, data: original });
        assert.equal(await current(), true);
      }
      // The routing keeps its dates, so the check itself is asked for another day.
      await db.clientContactRouting.update({ where: { id: routing.id }, data: { revokedAt: at, revokedBy: approverId, revocationReason: 'Replaced by a dated routing' } });
      assert.equal(await current(), false);
      await db.clientContactRouting.create({ data: { id: randomUUID(), firmId, clientId, clientContactId: liaison.id, purpose: 'AUDIT_FIELDWORK',
        isPrimaryForPurpose: true, createdBy: approverId, effectiveFrom: at, effectiveTo: at } });
      assert.equal(await current(), true);
      assert.equal(await notificationModule.recipientSnapshotsCurrent(probe.id, later), false);
      assert.equal(await notificationModule.recipientSnapshotsCurrent(probe.id, earlier), false);
      assert.equal(await notificationModule.recipientSnapshotsCurrent(randomUUID(), at), false, 'an unknown message has no current recipient');
      await assert.rejects(notificationModule.reconcileUnknownOutbound(preparerId, engagementId, unknown.id, reconciled.version, 'NOT_SENT', 'ticket:synthetic-mail-trace-002', 'Not authorized for reconciliation'), /not granted/);
    } finally { await db.$disconnect(); }
  } finally { await container.stop(); }
});

test('recipient snapshot routing validates role, consent and email before it is frozen', async () => {
  const { snapshotAuthorizedRecipients, configuredGraphMailProvider } = await import('../packages/server/src/platform/notifications.js');
  const recipients = snapshotAuthorizedRecipients('PAYMENT_RECEIPT', [
    { id: 'contact-cfo', role: 'CFO_FD', email: ' CFO@Example.test ', active: true, emailVerified: true, externalCommunicationAllowed: true },
    { id: 'wrong-role', role: 'AUDIT_LIAISON', email: 'liaison@example.test', active: true, emailVerified: true, externalCommunicationAllowed: true },
    { id: 'unapproved', role: 'CFO_FD', email: 'blocked@example.test', active: true, emailVerified: true, externalCommunicationAllowed: false },
    { id: 'bad-email', role: 'CFO_FD', email: 'unsafe <x@example.test>', active: true, emailVerified: true, externalCommunicationAllowed: true },
  ]);
  assert.deepEqual(recipients, [{ contactId: 'contact-cfo', role: 'CFO_FD', email: 'cfo@example.test' }]);
  assert.equal(configuredGraphMailProvider({ NOTIFICATION_PROVIDER: 'disabled' }), null);
  assert.throws(() => configuredGraphMailProvider({ NOTIFICATION_PROVIDER: 'graph' }), /not configured/);
  assert.throws(() => snapshotAuthorizedRecipients('PBC_REQUEST', []), /No verified, authorized AUDIT_LIAISON/);
  const provider = new (await import('../packages/server/src/platform/notifications.js')).GraphMailProvider(MAIL, async input =>
    String(input).includes('/oauth2/') ? new Response(JSON.stringify({ access_token: MAIL_TOKEN, expires_in: 3600 }), { status: 200 }) : new Response(null, { status: 202 }),
  );
  const accepted = await provider.send({ recipients, subject: 'Synthetic receipt', textBody: 'A plain-text acceptance message' });
  assert.equal(accepted.status, 202);
  assert.match(accepted.receipt!, /^[0-9a-f-]{36}$/i, 'the client correlation ID remains available if Graph omits request-id');
  // Send-time gate: a token with any application role means a tenant-wide grant, and nothing reaches sendMail.
  const { GraphMailProvider } = await import('../packages/server/src/platform/notifications.js');
  for (const [claims, code] of [
    [{ tid: MAIL.tenantId, appid: MAIL.clientId, roles: ['Mail.Send'] }, 'GRAPH_MAIL_TENANT_WIDE'],
    [{ tid: MAIL.tenantId, appid: MAIL.clientId, azp: randomUUID() }, 'GRAPH_MAIL_TOKEN_MISMATCH'],
    [{ tid: MAIL.tenantId, appid: null, azp: MAIL.clientId }, 'GRAPH_MAIL_TOKEN_MISMATCH'],
    [{ tid: MAIL.tenantId, appid: MAIL.clientId, scp: 'Mail.Send' }, 'GRAPH_MAIL_TOKEN_MISMATCH'],
    [{ tid: MAIL.tenantId, appid: MAIL.clientId, idtyp: 'user' }, 'GRAPH_MAIL_TOKEN_MISMATCH'],
    [{ tid: randomUUID(), appid: MAIL.clientId }, 'GRAPH_MAIL_TOKEN_MISMATCH'],
    [{ tid: MAIL.tenantId, appid: randomUUID() }, 'GRAPH_MAIL_TOKEN_MISMATCH'],
  ] as const) {
    const sends: string[] = [];
    const gated = new GraphMailProvider(MAIL, async input => {
      if (String(input).includes('/oauth2/')) return new Response(JSON.stringify({ access_token: jwt({ aud: mailClaims().aud, exp: mailClaims().exp, ...claims }), expires_in: 3600 }), { status: 200 });
      sends.push(String(input));
      return new Response(null, { status: 202 });
    });
    await assert.rejects(gated.send({ recipients, subject: 'Gated', textBody: 'Never sent' }), (error: { code?: string; definite?: boolean }) => error.code === code && error.definite === true);
    assert.deepEqual(sends, []);
  }
  const scoped = new GraphMailProvider(MAIL, async input =>
    String(input).includes('/oauth2/') ? new Response(JSON.stringify({ access_token: jwt({ aud: '00000003-0000-0000-c000-000000000000', exp: mailClaims().exp, tid: MAIL.tenantId.toUpperCase(), azp: MAIL.clientId, roles: [] }), expires_in: 3600 }), { status: 200 }) : new Response(null, { status: 202 }));
  assert.equal((await scoped.send({ recipients, subject: 'Scoped', textBody: 'Exchange-scoped sender' })).status, 202);
});

test('Graph mail preflight bounds cached authorization by both supplied lifetimes', async () => {
  const { GraphMailProvider } = await import('../packages/server/src/platform/notifications.js');
  for (const [claimSeconds, expiresIn, expectedCalls] of [[30, 3600, 2], [3600, 30, 2], [3600, 3600, 1]] as const) {
    let exchanges = 0;
    const provider = new GraphMailProvider(MAIL, async () => {
      exchanges++;
      return Response.json({ access_token: jwt({ ...mailClaims(), exp: Math.floor(Date.now() / 1000) + claimSeconds }), expires_in: expiresIn });
    });
    await provider.preflight();
    await provider.preflight();
    assert.equal(exchanges, expectedCalls);
  }
  for (const patch of [{ exp: undefined }, { nbf: mailClaims().exp }, { nbf: 'invalid' }, { aud: undefined }]) {
    const provider = new GraphMailProvider(MAIL, async () =>
      Response.json({ access_token: jwt({ ...mailClaims(), ...patch }), expires_in: 3600 }));
    await assert.rejects(provider.preflight(), { code: 'GRAPH_MAIL_TOKEN_MISMATCH', definite: true });
  }
});

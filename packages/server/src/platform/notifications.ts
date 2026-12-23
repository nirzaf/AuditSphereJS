import { randomUUID } from 'node:crypto';
import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { graphTokenExpiry, matchesGraphApplication } from './graph-application.js';
import { db } from './db.js';
import { hasCapability, requireCapability, type Scope } from './authorization.js';

export type ContactRole = 'MD_GM' | 'CFO_FD' | 'AUDIT_LIAISON';
export type NotificationEvent = 'PROPOSAL' | 'ENGAGEMENT_LETTER' | 'DELIVERABLES' | 'INVOICE' | 'PAYMENT_RECEIPT' | 'FEE_NOTE' | 'PBC_REQUEST' | 'CONFIRMATION' | 'HOLDING_LETTER';
export type AuthorizedContact = { id: string; role: ContactRole; email: string; active: boolean; emailVerified: boolean; externalCommunicationAllowed: boolean };
export type RecipientSnapshot = { contactId: string; role: ContactRole; email: string };

const routedRole: Record<NotificationEvent, ContactRole> = {
  PROPOSAL: 'MD_GM', ENGAGEMENT_LETTER: 'MD_GM', DELIVERABLES: 'MD_GM', HOLDING_LETTER: 'MD_GM',
  INVOICE: 'CFO_FD', PAYMENT_RECEIPT: 'CFO_FD', FEE_NOTE: 'CFO_FD',
  PBC_REQUEST: 'AUDIT_LIAISON', CONFIRMATION: 'AUDIT_LIAISON',
};
const inboxKind: Record<NotificationEvent, string> = {
  PROPOSAL: 'PROPOSAL', ENGAGEMENT_LETTER: 'LETTER', DELIVERABLES: 'LETTER', HOLDING_LETTER: 'LETTER',
  INVOICE: 'INVOICE', PAYMENT_RECEIPT: 'PAYMENT_RECEIPT', FEE_NOTE: 'FEE_NOTE', PBC_REQUEST: 'PBC_REQUEST', CONFIRMATION: 'CONFIRMATION',
};

/** The correspondence-routing purpose and stored contact role that authorize each dispatch role. */
const routedPurpose: Record<ContactRole, string> = { MD_GM: 'COMMERCIAL', CFO_FD: 'FINANCE', AUDIT_LIAISON: 'AUDIT_FIELDWORK' };
const routedContactRole: Record<ContactRole, string> = { MD_GM: 'MANAGING_DIRECTOR', CFO_FD: 'CFO_FD', AUDIT_LIAISON: 'AUDIT_LIAISON' };

/** Select recipients only from server-resolved, active, verified contact-role records. */
export function snapshotAuthorizedRecipients(eventType: NotificationEvent, contacts: readonly AuthorizedContact[]): RecipientSnapshot[] {
  const role = routedRole[eventType];
  const unique = new Map<string, RecipientSnapshot>();
  for (const contact of contacts) {
    if (contact.role !== role || !contact.active || !contact.emailVerified || !contact.externalCommunicationAllowed) continue;
    const email = contact.email.trim().toLowerCase();
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) || email.length > 320) continue;
    unique.set(email, { contactId: contact.id, role, email });
  }
  if (!unique.size) throw new ConflictException(`No verified, authorized ${role} contact is configured for this event`);
  return [...unique.values()].sort((a, b) => a.email.localeCompare(b.email));
}

/** Read and validate the frozen recipient snapshot before it is used for a provider call. */
export function snapshotRecipients(value: Prisma.JsonValue): RecipientSnapshot[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) return null;
  const recipients: RecipientSnapshot[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const row = entry as Record<string, unknown>;
    const { contactId, role, email } = row;
    if (typeof contactId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(contactId)) return null;
    if (role !== 'MD_GM' && role !== 'CFO_FD' && role !== 'AUDIT_LIAISON') return null;
    if (typeof email !== 'string' || email.length === 0 || email.length > 320 || email !== email.trim().toLowerCase()) return null;
    recipients.push({ contactId: contactId.toLowerCase(), role, email });
  }
  return recipients;
}

/**
 * Source mail handlers recheck the recipient immediately before delivery. The frozen snapshot is only a
 * prior choice: every snapshotted contact must still be an active contact in the same firm and client,
 * still carry the mapped dispatch role, still match the frozen email and still hold an active routing
 * for the mapped purpose on the day of the attempt. Contact and routing rows are locked FOR SHARE so a
 * revocation racing this check either commits first (and is seen) or waits for the dispatch decision.
 */
export async function recipientSnapshotsCurrent(engagementId: string, recipients: readonly RecipientSnapshot[], now: Date): Promise<boolean> {
  if (!recipients.length) return false;
  const engagement = await db.engagement.findUnique({ where: { id: engagementId }, select: { firmId: true, clientId: true } });
  if (!engagement) return false;
  const { firmId, clientId } = engagement;
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const ordered = [...recipients].sort((a, b) => a.contactId.localeCompare(b.contactId));
  return db.$transaction(async tx => {
    for (const recipient of ordered) {
      await tx.$queryRaw`SELECT c.id FROM "ClientContact" c WHERE c.id = ${recipient.contactId}::uuid AND c."firmId" = ${firmId}::uuid AND c."clientId" = ${clientId}::uuid FOR SHARE`;
      await tx.$queryRaw`SELECT r.id FROM "ClientContactRouting" r WHERE r."firmId" = ${firmId}::uuid AND r."clientId" = ${clientId}::uuid AND r."clientContactId" = ${recipient.contactId}::uuid AND r.purpose = ${routedPurpose[recipient.role]} FOR SHARE`;
    }
    const contacts = await tx.clientContact.findMany({
      where: { firmId, clientId, id: { in: ordered.map(recipient => recipient.contactId) } },
      select: { id: true, email: true, role: true, isActive: true, validFrom: true, validTo: true },
    });
    const routes = await tx.clientContactRouting.findMany({
      where: { firmId, clientId, clientContactId: { in: ordered.map(recipient => recipient.contactId) }, revokedAt: null,
        AND: [{ OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: day } }] }, { OR: [{ effectiveTo: null }, { effectiveTo: { gte: day } }] }] },
      select: { clientContactId: true, purpose: true },
    });
    return ordered.every(recipient => {
      const contact = contacts.find(candidate => candidate.id === recipient.contactId);
      return !!contact && contact.isActive && contact.role === routedContactRole[recipient.role] &&
        contact.email.trim().toLowerCase() === recipient.email &&
        (!contact.validFrom || contact.validFrom <= now) && (!contact.validTo || contact.validTo >= now) &&
        routes.some(route => route.clientContactId === recipient.contactId && route.purpose === routedPurpose[recipient.role]);
    });
  });
}

export type CreateRoutedNotification = {
  scope: Scope; actorId: string; eventKey: string; eventType: NotificationEvent;
  contacts: readonly AuthorizedContact[]; inAppUserIds: readonly string[]; title: string; body: string; subject: string; textBody: string;
};

/** Call inside the originating business transaction; event key makes retries idempotent. */
export async function createRoutedNotification(tx: Prisma.TransactionClient, input: CreateRoutedNotification) {
  await requireCapability(tx, input.actorId, 'EXTERNAL_COMMUNICATION_SEND', input.scope);
  const title = input.title.trim(); const body = input.body.trim(); const subject = input.subject.trim(); const textBody = input.textBody.trim();
  if (!input.eventKey.trim() || input.eventKey.length > 200 || !title || title.length > 200 || !body || body.length > 2000 || !subject || subject.length > 300 || !textBody || textBody.length > 20_000) throw new ConflictException('Notification content is outside the supported limits');
  const existing = await tx.outboundMessage.findUnique({ where: { engagementId_eventKey: { engagementId: input.scope.engagementId, eventKey: input.eventKey } }, select: { id: true, status: true, version: true, eventType: true, subject: true, textBody: true } });
  if (existing) {
    if (existing.eventType !== input.eventType || existing.subject !== subject || existing.textBody !== textBody) throw new ConflictException('Event key was reused with different notification content');
    return { id: existing.id, status: existing.status, version: existing.version, created: false };
  }
  const recipients = snapshotAuthorizedRecipients(input.eventType, input.contacts);
  const memberships = input.inAppUserIds.length ? await tx.membership.findMany({ where: { userId: { in: [...new Set(input.inAppUserIds)] }, engagementId: input.scope.engagementId, firmId: input.scope.firmId, clientId: input.scope.clientId }, select: { userId: true } }) : [];
  const id = randomUUID();
  await tx.outboundMessage.create({ data: {
    id, engagementId: input.scope.engagementId, createdBy: input.actorId, eventKey: input.eventKey, eventType: input.eventType,
    recipientRole: routedRole[input.eventType], recipientSnapshot: recipients as unknown as Prisma.InputJsonValue,
    subject, textBody, provider: 'GRAPH', status: 'QUEUED',
  } });
  await tx.outboundMessageAction.create({ data: { outboundMessageId: id, actorId: input.actorId, action: 'CREATED', reason: `Business event ${input.eventType} queued` } });
  if (memberships.length) await tx.notification.createMany({ data: memberships.map(({ userId }) => ({
    engagementId: input.scope.engagementId, recipientUserId: userId, eventKey: input.eventKey,
    kind: inboxKind[input.eventType], title, body,
  })), skipDuplicates: true });
  return { id, status: 'QUEUED', version: 1, created: true };
}

/**
 * Send-time gate (source MailAuthorizationRuntimeGate, docs/parity D-P60). The mail application may send only through
 * Exchange role-based access for applications, which scopes Mail.Send to the configured sender and puts no role in the
 * token. A token for another tenant or application, or one that carries any application role, means the application
 * holds a tenant-wide grant, so nothing is sent: a definite refusal that never reaches sendMail.
 */
export function mailTokenGate(token: string, config: { tenantId: string; clientId: string }): number {
  let claims: Record<string, unknown> = {};
  try { claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<string, unknown>; } catch { /* refused below */ }
  const expires = claims && graphTokenExpiry(claims);
  if (expires === null || typeof claims?.tid !== 'string' || claims.tid.toLowerCase() !== config.tenantId.toLowerCase()
    || !matchesGraphApplication(claims, config.clientId)) {
    throw Object.assign(new Error('Graph mail token is not valid for the configured application, tenant, audience or time'), { code: 'GRAPH_MAIL_TOKEN_MISMATCH', definite: true });
  }
  if (claims.roles !== undefined && !(Array.isArray(claims.roles) && claims.roles.length === 0)) {
    throw Object.assign(new Error('The mail application holds a tenant-wide permission; scope Mail.Send to the sender in Exchange instead'), { code: 'GRAPH_MAIL_TENANT_WIDE', definite: true });
  }
  return expires;
}

export type GraphSendResult = { accepted: true; status: number; receipt: string | null };
export type MailAttachment = { name: string; contentType: string; bytes: Uint8Array };
/** Graph accepts at most a 4 MB sendMail request; keep inline attachments well inside it once base64-encoded. */
export const MAX_INLINE_ATTACHMENT_BYTES = 2_900_000;
function validAttachment(attachment: MailAttachment) {
  const name = attachment.name.trim(); const contentType = attachment.contentType.trim();
  if (!name || name.length > 255 || /[\\/\u0000-\u001f]/u.test(name) || !/^[\w.+-]+\/[\w.+-]+$/u.test(contentType) ||
      attachment.bytes.length === 0 || attachment.bytes.length > MAX_INLINE_ATTACHMENT_BYTES)
    throw Object.assign(new Error('Mail attachment is outside the supported bounds'), { code: 'GRAPH_ATTACHMENT_INVALID', definite: true });
  return { '@odata.type': '#microsoft.graph.fileAttachment', name, contentType, contentBytes: Buffer.from(attachment.bytes).toString('base64') };
}
export class GraphMailProvider {
  private token?: { value: string; expires: number };
  constructor(private readonly config: { tenantId: string; clientId: string; clientSecret: string; sender: string }, private readonly request: typeof fetch = fetch) {
    if (!config.tenantId || !config.clientId || !config.clientSecret || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(config.sender)) throw new Error('Invalid Graph notification provider configuration');
  }
  private async accessToken() {
    if (this.token && this.token.expires > Date.now() + 60_000) return this.token.value;
    // No sendMail request has started. Only this phase can classify transport loss as definitely unsent.
    let response: Response;
    try {
      response = await this.request(`https://login.microsoftonline.com/${encodeURIComponent(this.config.tenantId)}/oauth2/v2.0/token`, {
        method: 'POST', body: new URLSearchParams({ client_id: this.config.clientId, client_secret: this.config.clientSecret, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }),
        redirect: 'error', signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      const code = error instanceof DOMException && error.name === 'TimeoutError' ? 'GRAPH_AUTH_TIMEOUT' : 'GRAPH_AUTH_UNAVAILABLE';
      throw Object.assign(new Error('Graph authentication unavailable'), { code, definite: true });
    }
    if (!response.ok) throw Object.assign(new Error('Graph authentication rejected'), { code: `GRAPH_AUTH_${response.status}`, definite: true });
    const payload = await response.json().catch(() => null) as { access_token?: string; expires_in?: number } | null;
    if (typeof payload?.access_token !== 'string' || !payload.access_token || typeof payload.expires_in !== 'number' || !Number.isSafeInteger(payload.expires_in) || payload.expires_in <= 0)
      throw Object.assign(new Error('Graph authentication response invalid'), { code: 'GRAPH_AUTH_RESPONSE_INVALID', definite: true });
    const expires = mailTokenGate(payload.access_token, this.config);
    this.token = { value: payload.access_token, expires: Math.min(expires, Date.now() + payload.expires_in * 1000) };
    return this.token.value;
  }
  /** Acquire and gate the mail token before a caller commits a dispatch, so a local authorization failure never reads as a send. */
  async preflight(): Promise<void> { await this.accessToken(); }
  async send(message: { recipients: readonly { email: string }[]; subject: string; textBody: string; attachments?: readonly MailAttachment[] }): Promise<GraphSendResult> {
    const attachments = (message.attachments ?? []).map(validAttachment);
    const token = await this.accessToken();
    const correlationId = randomUUID();
    const response = await this.request(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(this.config.sender)}/sendMail`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'client-request-id': correlationId, 'return-client-request-id': 'true' },
      body: JSON.stringify({ message: { subject: message.subject, body: { contentType: 'Text', content: message.textBody }, toRecipients: message.recipients.map(({ email }) => ({ emailAddress: { address: email } })),
        ...(attachments.length ? { attachments } : {}) }, saveToSentItems: true }),
      redirect: 'error', signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 202) return { accepted: true, status: 202, receipt: (response.headers.get('request-id') ?? correlationId).slice(0, 500) };
    // Only an explicit client error establishes rejection. Unexpected success and
    // redirect responses after submission require reconciliation before any resend.
    if (response.status < 400 || response.status >= 500)
      throw Object.assign(new Error('Graph notification outcome is ambiguous'), { code: `GRAPH_HTTP_${response.status}`, definite: false });
    throw Object.assign(new Error('Graph rejected the notification'), { code: `GRAPH_HTTP_${response.status}`, definite: true });
  }
}

export function configuredGraphMailProvider(env = process.env): GraphMailProvider | null {
  if ((env.NOTIFICATION_PROVIDER ?? 'disabled') === 'disabled') return null;
  if (env.NOTIFICATION_PROVIDER !== 'graph') throw new ServiceUnavailableException('Notification provider is not configured');
  try {
    return new GraphMailProvider({ tenantId: env.M365_MAIL_TENANT_ID ?? '', clientId: env.M365_MAIL_CLIENT_ID ?? '', clientSecret: env.M365_MAIL_CLIENT_SECRET ?? '', sender: env.M365_NOTIFICATION_SENDER ?? '' });
  } catch { throw new ServiceUnavailableException('Graph notification provider is not configured'); }
}

export function errorClassification(error: unknown): { code: string; definite: boolean } {
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') return { code: /^[A-Z0-9_.:-]{1,120}$/.test(error.code) ? error.code : 'GRAPH_PROVIDER_FAILURE', definite: 'definite' in error && error.definite === true };
  // Network failures and aborts after sendMail begins cannot prove that Graph did not accept mail.
  return { code: error instanceof DOMException && error.name === 'TimeoutError' ? 'GRAPH_TIMEOUT_UNKNOWN' : 'GRAPH_NETWORK_UNKNOWN', definite: false };
}

type ClaimedMessage = { id: string; engagementId: string; createdBy: string; eventKey: string; recipientSnapshot: Prisma.JsonValue; subject: string; textBody: string; version: number; attemptCount: number; claimToken: string };

async function expireStaleNotifications(now: Date, batchSize: number) {
  return db.$transaction(async tx => {
    const stale = await tx.outboundMessage.findMany({ where: { status: 'SENDING', claimExpiresAt: { lte: now } }, take: batchSize, orderBy: { claimExpiresAt: 'asc' }, select: { id: true, version: true, attemptCount: true } });
    let expired = 0;
    for (const message of stale) {
      const updated = await tx.outboundMessage.updateMany({ where: { id: message.id, status: 'SENDING', version: message.version }, data: { status: 'UNKNOWN', failureCode: 'GRAPH_OUTCOME_UNKNOWN', unknownAt: now, claimToken: null, claimExpiresAt: null, version: { increment: 1 } } });
      if (updated.count) {
        await tx.deliveryAttempt.updateMany({ where: { outboundMessageId: message.id, sequence: message.attemptCount, state: 'STARTED' }, data: { state: 'UNKNOWN', failureCode: 'GRAPH_OUTCOME_UNKNOWN', completedAt: now } });
        expired++;
      }
    }
    return expired;
  });
}

async function claimMessages(now: Date): Promise<ClaimedMessage[]> {
  return db.$transaction(async tx => {
    // Claim one send at a time so the 90-second lease cannot expire while messages wait behind a slow provider call.
    const queued = await tx.outboundMessage.findMany({ where: { status: 'QUEUED' }, take: 1, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    const claimed: ClaimedMessage[] = [];
    for (const message of queued) {
      const claimToken = randomUUID(); const expires = new Date(now.getTime() + 90_000);
      const result = await tx.outboundMessage.updateMany({ where: { id: message.id, status: 'QUEUED', version: message.version }, data: { status: 'SENDING', attemptCount: { increment: 1 }, claimToken, claimExpiresAt: expires, version: { increment: 1 } } });
      if (!result.count) continue;
      const attemptCount = message.attemptCount + 1;
      await tx.deliveryAttempt.create({ data: { outboundMessageId: message.id, sequence: attemptCount, state: 'STARTED', startedAt: now } });
      claimed.push({ id: message.id, engagementId: message.engagementId, createdBy: message.createdBy, eventKey: message.eventKey, recipientSnapshot: message.recipientSnapshot, subject: message.subject, textBody: message.textBody, version: message.version + 1, attemptCount, claimToken });
    }
    return claimed;
  });
}

export async function dispatchPendingNotifications(provider: GraphMailProvider | null, options: { now?: Date; batchSize?: number } = {}) {
  const now = options.now ?? new Date(); const batchSize = options.batchSize ?? 20;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) throw new TypeError('Notification batch size must be 1..100');
  const staleUnknown = await expireStaleNotifications(now, batchSize);
  if (!provider) return { claimed: 0, accepted: 0, failed: 0, unknown: staleUnknown, disabled: true };
  const messages = await claimMessages(now); let accepted = 0; let failed = 0; let unknown = staleUnknown;
  for (const message of messages) {
    let outcome: 'SENT' | 'FAILED' | 'UNKNOWN'; let status: number | null = null; let receipt: string | null = null; let failureCode: string | null = null;
    try {
      // A retry queued before the classification fix must not submit the same message again.
      if (message.attemptCount > 1) {
        const prior = await db.deliveryAttempt.findUniqueOrThrow({
          where: { outboundMessageId_sequence: { outboundMessageId: message.id, sequence: message.attemptCount - 1 } },
          select: { state: true, failureCode: true },
        });
        if (prior.state === 'FAILED' && ambiguousGraphSubmission(prior.failureCode))
          throw Object.assign(new Error('Previous submission requires reconciliation'), { code: prior.failureCode, definite: false });
      }
      // Source mail handlers recheck authority immediately before delivery: a requester who has since lost the
      // send capability for this engagement fails the message definitively, before any provider call.
      const engagement = await db.engagement.findUnique({ where: { id: message.engagementId }, select: { firmId: true, clientId: true } });
      if (!engagement || !(await hasCapability(db, message.createdBy, 'EXTERNAL_COMMUNICATION_SEND', { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: message.engagementId })))
        throw Object.assign(new Error('The requester no longer holds external communication authority'), { code: 'MAIL_REQUESTER_AUTHORITY_CHANGED', definite: true });
      const recipients = snapshotRecipients(message.recipientSnapshot);
      if (!recipients || !(await recipientSnapshotsCurrent(message.engagementId, recipients, new Date())))
        throw Object.assign(new Error('A snapshot recipient no longer holds the routed contact authority'), { code: 'MAIL_RECIPIENT_AUTHORITY_CHANGED', definite: true });
      const result = await provider.send({ recipients, subject: message.subject, textBody: message.textBody });
      outcome = 'SENT'; status = result.status; receipt = result.receipt;
    } catch (error) {
      const classified = errorClassification(error); outcome = classified.definite ? 'FAILED' : 'UNKNOWN'; failureCode = classified.code;
    }
    const completedAt = new Date();
    // Keep provider I/O outside the transaction. If the attempt cannot be finalized, roll back
    // the message update too so the original lease can expire into UNKNOWN without a resend.
    const recorded = await db.$transaction(async tx => {
      const updated = await tx.outboundMessage.updateMany({
        where: { id: message.id, status: 'SENDING', claimToken: message.claimToken, version: message.version },
        data: { status: outcome, providerReceipt: outcome === 'SENT' ? receipt : null, failureCode,
          unknownAt: outcome === 'UNKNOWN' ? completedAt : null, deliveredAt: outcome === 'SENT' ? completedAt : null,
          claimToken: null, claimExpiresAt: null, version: { increment: 1 } },
      });
      if (!updated.count) return false;
      await tx.deliveryAttempt.update({
        where: { outboundMessageId_sequence: { outboundMessageId: message.id, sequence: message.attemptCount }, state: 'STARTED' },
        data: { state: outcome, providerStatus: status, providerReceipt: receipt, failureCode, completedAt },
      });
      return true;
    });
    if (!recorded) continue;
    if (outcome === 'SENT') accepted++; else if (outcome === 'FAILED') failed++; else unknown++;
  }
  return { claimed: messages.length, accepted, failed, unknown, disabled: false };
}

export async function listNotificationInbox(actorId: string, engagementId: string, unreadOnly = false) {
  const membership = await db.membership.findUnique({ where: { userId_engagementId: { userId: actorId, engagementId } }, include: { engagement: { select: { firmId: true, clientId: true } } } });
  if (!membership) throw new NotFoundException('Engagement not found');
  await requireCapability(db, actorId, 'ENGAGEMENT_READ', { firmId: membership.engagement.firmId, clientId: membership.engagement.clientId, engagementId });
  return db.notification.findMany({ where: { engagementId, recipientUserId: actorId, ...(unreadOnly ? { readAt: null } : {}) }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 100 });
}

export async function markNotificationRead(actorId: string, engagementId: string, notificationId: string, expectedVersion: number) {
  const row = await db.notification.findFirst({ where: { id: notificationId, engagementId, recipientUserId: actorId }, include: { membership: { include: { engagement: { select: { firmId: true, clientId: true } } } } } });
  if (!row) throw new NotFoundException('Notification not found');
  await requireCapability(db, actorId, 'ENGAGEMENT_READ', { firmId: row.membership.engagement.firmId, clientId: row.membership.engagement.clientId, engagementId });
  if (row.version !== expectedVersion) throw new ConflictException('Notification changed; reload before marking it read');
  if (row.readAt) return { id: row.id, readAt: row.readAt.toISOString(), version: row.version };
  const readAt = new Date();
  const changed = await db.notification.updateMany({ where: { id: notificationId, engagementId, recipientUserId: actorId, version: expectedVersion, readAt: null }, data: { readAt, version: { increment: 1 } } });
  if (!changed.count) throw new ConflictException('Notification changed; reload before marking it read');
  return { id: row.id, readAt: readAt.toISOString(), version: expectedVersion + 1 };
}

async function outboundForActor(actorId: string, engagementId: string, id: string, capability: 'EXTERNAL_COMMUNICATION_READ' | 'EXTERNAL_COMMUNICATION_SEND' | 'EXTERNAL_COMMUNICATION_RECONCILE') {
  const row = await db.outboundMessage.findFirst({ where: { id, engagementId }, include: { engagement: { select: { firmId: true, clientId: true } } } });
  if (!row) throw new NotFoundException('Outbound message not found');
  await requireCapability(db, actorId, capability, { firmId: row.engagement.firmId, clientId: row.engagement.clientId, engagementId });
  return row;
}

export async function listOutboundMessages(actorId: string, engagementId: string) {
  const membership = await db.membership.findUnique({ where: { userId_engagementId: { userId: actorId, engagementId } }, include: { engagement: { select: { firmId: true, clientId: true } } } });
  if (!membership) throw new NotFoundException('Engagement not found');
  await requireCapability(db, actorId, 'EXTERNAL_COMMUNICATION_READ', { firmId: membership.engagement.firmId, clientId: membership.engagement.clientId, engagementId });
  return db.outboundMessage.findMany({ where: { engagementId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 100, select: { id: true, eventKey: true, eventType: true, recipientRole: true, status: true, version: true, attemptCount: true, providerReceipt: true, failureCode: true, createdAt: true, updatedAt: true } });
}

// Older adapters classified unexpected submission responses as definite rejections.
export function ambiguousGraphSubmission(code: string | null) {
  return code !== null && /^GRAPH_HTTP_[23][0-9]{2}$/.test(code);
}

export async function retryFailedOutbound(actorId: string, engagementId: string, id: string, expectedVersion: number, reason: string) {
  const row = await outboundForActor(actorId, engagementId, id, 'EXTERNAL_COMMUNICATION_SEND');
  if (row.status !== 'FAILED' || ambiguousGraphSubmission(row.failureCode) || row.version !== expectedVersion || !reason.trim()) throw new ConflictException('Only a current, definitively failed message can be manually retried with a reason');
  await db.$transaction(async tx => {
    const changed = await tx.outboundMessage.updateMany({ where: { id, status: 'FAILED', version: expectedVersion }, data: { status: 'QUEUED', failureCode: null, version: { increment: 1 } } });
    if (!changed.count) throw new ConflictException('Outbound message changed; reload before retrying');
    await tx.outboundMessageAction.create({ data: { outboundMessageId: id, actorId, action: 'MANUAL_RETRY', reason: reason.trim() } });
  });
  return { id, status: 'QUEUED', version: expectedVersion + 1 };
}

export async function reconcileUnknownOutbound(actorId: string, engagementId: string, id: string, expectedVersion: number, outcome: 'SENT' | 'NOT_SENT', evidenceReference: string, reason: string) {
  const row = await outboundForActor(actorId, engagementId, id, 'EXTERNAL_COMMUNICATION_RECONCILE');
  if (row.status !== 'UNKNOWN' || row.version !== expectedVersion || !evidenceReference.trim() || !reason.trim()) throw new ConflictException('Only a current unknown message can be reconciled with evidence and a reason');
  const now = new Date(); const status = outcome === 'SENT' ? 'RECONCILED_SENT' : 'FAILED';
  // The message's first receipt is immutable. Each decision also has its own retained action.
  const reconciliation = row.reconciliation === null ? { outcome, evidenceReference: evidenceReference.trim(), reason: reason.trim(), reconciledBy: actorId, reconciledAt: now.toISOString() } : undefined;
  await db.$transaction(async tx => {
    const changed = await tx.outboundMessage.updateMany({ where: { id, status: 'UNKNOWN', version: expectedVersion }, data: { status, failureCode: outcome === 'NOT_SENT' ? 'RECONCILED_NOT_SENT' : null, unknownAt: null, deliveredAt: outcome === 'SENT' ? now : null, ...(reconciliation && { reconciliation }), version: { increment: 1 } } });
    if (!changed.count) throw new ConflictException('Outbound message changed; reload before reconciling');
    const currentAttempt = await tx.deliveryAttempt.findFirst({ where: { outboundMessageId: id, state: 'UNKNOWN' }, orderBy: { sequence: 'desc' }, select: { sequence: true } });
    if (currentAttempt) await tx.deliveryAttempt.updateMany({ where: { outboundMessageId: id, sequence: currentAttempt.sequence, state: 'UNKNOWN' }, data: { state: outcome === 'SENT' ? 'RECONCILED_SENT' : 'RECONCILED_NOT_SENT', completedAt: now } });
    await tx.outboundMessageAction.create({ data: { outboundMessageId: id, actorId, action: 'RECONCILE', outcome, reason: reason.trim(), evidenceReference: evidenceReference.trim() } });
  });
  return { id, status, version: expectedVersion + 1 };
}

// Delivery of queued commercial emails: proposal dispatches, settlement receipts and payment vouchers
// (source CommercialMailDeliveryHandler and CommercialMailDiscovery, AuditSphere 1f452b1).
//
// The transaction that marks a notification DISPATCHED is the dispatch-authorization boundary. Inside it the
// retained artifact is checked against the frozen offer hash and the recipient's current authority is checked
// against the frozen contact, routing and address. A change committed before that transaction blocks the send
// with a stable code; a later change does not retarget an attempt that was already authorized. No transaction
// or lock spans the provider call. A provider receipt is terminal, a definite refusal is REJECTED, and an
// ambiguous outcome or an attempt whose lease expired (a crash mid-send) is UNKNOWN: nothing is resent blind.
import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { mailAddress } from '../../platform/mail-address.js';
import { errorClassification, MAX_INLINE_ATTACHMENT_BYTES, type GraphSendResult, type MailAttachment } from '../../platform/notifications.js';
import { resolveRecipient } from './fee-payments-ui.js';

type Tx = Prisma.TransactionClient;
type Notification = Prisma.CommercialNotificationGetPayload<object>;

export type CommercialMailProvider = {
  preflight(): Promise<void>;
  send(message: { recipients: readonly { email: string }[]; subject: string; textBody: string; attachments?: readonly MailAttachment[] }): Promise<GraphSendResult>;
};

export type CommercialMailPass = { claimed: number; accepted: number; rejected: number; unknown: number; blocked: number; deferred: number; disabled: boolean };

/** Lease on a STARTED attempt: token acquisition and the send each time out after 30 seconds. */
export const COMMERCIAL_MAIL_LEASE_MS = 90_000;

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const sameAddress = (current: string | null | undefined, frozen: string | null | undefined) => {
  const a = mailAddress(current ?? ''); const b = mailAddress(frozen ?? '');
  return !!a && !!b && a.toLowerCase() === b.toLowerCase();
};
const utcDay = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

type Authorized = { attachment: MailAttachment | null } | { refused: string };

async function artifact(tx: Tx, mail: Notification): Promise<Authorized> {
  if (!mail.documentId) return mail.kind === 'PROPOSAL' ? { refused: 'COMMERCIAL_MAIL_ARTIFACT_MISSING' } : { attachment: null };
  const document = await tx.commercialDocument.findFirst({ where: { firmId: mail.firmId, id: mail.documentId } });
  const offer = (mail.offerSha256 ?? '').toLowerCase();
  if (!document || document.bytes.length === 0 || !document.fileName.trim() || !document.contentType.trim() || !offer ||
      document.sha256Hex.toLowerCase() !== offer || sha256(document.bytes) !== offer ||
      (mail.kind === 'PROPOSAL' && (document.kind !== 'QUOTATION' || document.proposalId !== mail.proposalId ||
        document.quotationVersionId !== mail.quotationVersionId)))
    return { refused: 'COMMERCIAL_MAIL_ARTIFACT_MISMATCH' };
  if (document.bytes.length > MAX_INLINE_ATTACHMENT_BYTES) return { refused: 'COMMERCIAL_MAIL_ATTACHMENT_TOO_LARGE' };
  return { attachment: { name: document.fileName, contentType: document.contentType, bytes: document.bytes } };
}

/** Source ProposalRecipientAuthorityIsCurrentAsync: the designated COMMERCIAL route, or the prospect's own primary contact. */
async function proposalRecipientIsCurrent(tx: Tx, mail: Notification, now: Date): Promise<boolean> {
  if (!mail.proposalId) return false;
  const proposal = await tx.opportunityProposal.findFirst({ where: { firmId: mail.firmId, id: mail.proposalId }, select: { practiceClientId: true, opportunityId: true } });
  const opportunity = proposal ? await tx.opportunity.findFirst({ where: { firmId: mail.firmId, id: proposal.opportunityId }, select: { practiceClientId: true, leadId: true } }) : null;
  if (!proposal || !opportunity) return false;

  if (mail.recipientAuthorityBasis === 'PROSPECT_PRIMARY_CONTACT') {
    if (mail.practiceClientId || proposal.practiceClientId || opportunity.practiceClientId || mail.recipientContactId || mail.recipientRoutingId) return false;
    const lead = await tx.lead.findFirst({ where: { firmId: mail.firmId, id: opportunity.leadId }, select: { contactEmail: true } });
    return sameAddress(lead?.contactEmail, mail.recipient);
  }

  const clientId = mail.practiceClientId;
  if (mail.recipientAuthorityBasis !== 'CLIENT_COMMERCIAL_ROUTING' || !clientId || !mail.recipientContactId || !mail.recipientRoutingId ||
      (proposal.practiceClientId ?? opportunity.practiceClientId) !== clientId) return false;
  // Take the routing and contact rows before reading them, so a revocation racing this check either commits
  // first (and is seen) or waits for the dispatch to commit.
  await tx.$queryRaw`SELECT r.id FROM "ClientContactRouting" r JOIN "ClientContact" c ON c.id = r."clientContactId"
    WHERE r."firmId" = ${mail.firmId}::uuid AND r."clientId" = ${clientId}::uuid AND r.purpose = 'COMMERCIAL' FOR SHARE OF r, c`;
  const today = utcDay(now);
  const routes = await tx.clientContactRouting.findMany({
    where: {
      firmId: mail.firmId, clientId, purpose: 'COMMERCIAL', revokedAt: null,
      AND: [{ OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: today } }] }, { OR: [{ effectiveTo: null }, { effectiveTo: { gte: today } }] }],
      contact: { firmId: mail.firmId, clientId, isActive: true,
        AND: [{ OR: [{ validFrom: null }, { validFrom: { lte: now } }] }, { OR: [{ validTo: null }, { validTo: { gte: now } }] }] },
    },
    select: { id: true, isPrimaryForPurpose: true, contact: { select: { id: true, email: true } } },
  });
  const usable = routes.filter(route => /\S/u.test(route.contact.email));
  const primaries = usable.filter(route => route.isPrimaryForPurpose);
  const designated = usable.length === 1 ? usable[0] : usable.length > 1 && primaries.length === 1 ? primaries[0] : undefined;
  return !!designated && designated.id === mail.recipientRoutingId && designated.contact.id === mail.recipientContactId &&
    sameAddress(designated.contact.email, mail.recipient);
}

/** Source PaymentRecipientAuthorityIsCurrentAsync: resolved only through the retained artifact's own fee agreement. */
async function paymentRecipientIsCurrent(tx: Tx, mail: Notification): Promise<boolean> {
  if (!mail.practiceClientId || !mail.documentId) return false;
  const settlement = mail.kind === 'RECEIPT';
  if (settlement ? !mail.feeMilestoneId : !mail.receiptId) return false;
  const document = await tx.commercialDocument.findFirst({
    where: { firmId: mail.firmId, id: mail.documentId, kind: settlement ? 'PAYMENT_RECEIPT' : 'PAYMENT_VOUCHER' },
    select: { proposalId: true, quotationVersionId: true, feeMilestoneId: true, receiptId: true },
  });
  if (!document?.feeMilestoneId || (settlement ? document.feeMilestoneId !== mail.feeMilestoneId : document.receiptId !== mail.receiptId)) return false;
  const milestone = await tx.feeMilestone.findFirst({ where: { firmId: mail.firmId, id: document.feeMilestoneId }, select: { agreementId: true } });
  const agreement = milestone ? await tx.engagementFeeAgreement.findFirst({ where: { firmId: mail.firmId, id: milestone.agreementId } }) : null;
  if (!agreement || agreement.practiceClientId !== mail.practiceClientId || document.proposalId !== agreement.proposalId ||
      document.quotationVersionId !== agreement.quotationVersionId) return false;
  await tx.$queryRaw`SELECT r.id FROM "ClientContactRouting" r JOIN "ClientContact" c ON c.id = r."clientContactId"
    WHERE r."firmId" = ${mail.firmId}::uuid AND r."clientId" = ${mail.practiceClientId}::uuid AND r.purpose = 'FINANCE' FOR SHARE OF r, c`;
  // The same finance route, client primary contact and prospect fallback that queued the email. A changed recipient
  // blocks this immutable notification; it is never retargeted.
  const recipient = await resolveRecipient(tx, mail.firmId, agreement);
  if (!recipient || !sameAddress(recipient.email, mail.recipient)) return false;
  // Legacy queues froze only the mailbox: never invent route identities, but still require that address now.
  if (!mail.recipientContactId && !mail.recipientRoutingId && !mail.recipientAuthorityBasis) return true;
  return mail.recipientContactId === recipient.contactId && mail.recipientRoutingId === recipient.routingId &&
    mail.recipientAuthorityBasis === recipient.basis;
}

async function authorize(tx: Tx, mail: Notification, now: Date): Promise<Authorized> {
  if (!['PROPOSAL', 'RECEIPT', 'PAYMENT_VOUCHER'].includes(mail.kind)) return { refused: 'COMMERCIAL_MAIL_KIND_UNSUPPORTED' };
  if (!mail.recipient.trim() || !mail.subject.trim() || !mailAddress(mail.recipient)) return { refused: 'COMMERCIAL_MAIL_SCOPE_OR_STATE_CONFLICT' };
  const retained = await artifact(tx, mail);
  if ('refused' in retained) return retained;
  const current = mail.kind === 'PROPOSAL' ? await proposalRecipientIsCurrent(tx, mail, now) : await paymentRecipientIsCurrent(tx, mail);
  return current ? retained : { refused: 'COMMERCIAL_MAIL_RECIPIENT_AUTHORITY_CHANGED' };
}

/** The dispatch-time decision for one notification, for diagnostics and tests; it writes nothing. */
export async function commercialMailAuthority(tx: Tx, firmId: string, notificationId: string, now: Date): Promise<{ attachmentSha256: string | null } | { refused: string }> {
  const mail = await tx.commercialNotification.findFirst({ where: { firmId, id: notificationId } });
  if (!mail) return { refused: 'COMMERCIAL_MAIL_SCOPE_OR_STATE_CONFLICT' };
  const decision = await authorize(tx, mail, now);
  return 'refused' in decision ? decision : { attachmentSha256: decision.attachment ? sha256(decision.attachment.bytes) : null };
}

/** An attempt whose lease ran out may or may not have reached the provider: it becomes UNKNOWN, never a resend. */
export async function expireStaleCommercialMail(now: Date, batchSize = 20): Promise<number> {
  const stale = await db.commercialMailDeliveryAttempt.findMany({ where: { state: 'STARTED', leaseExpiresAt: { lte: now } },
    orderBy: { leaseExpiresAt: 'asc' }, take: batchSize, select: { id: true, firmId: true, notificationId: true } });
  let expired = 0;
  for (const attempt of stale) {
    await db.$transaction(async tx => {
      const changed = await tx.commercialMailDeliveryAttempt.updateMany({ where: { id: attempt.id, state: 'STARTED' },
        data: { state: 'UNKNOWN', code: 'COMMERCIAL_MAIL_OUTCOME_UNKNOWN', completedAt: now } });
      if (!changed.count) return;
      await tx.commercialNotification.updateMany({ where: { firmId: attempt.firmId, id: attempt.notificationId, deliveryState: 'DISPATCHED' },
        data: { deliveryState: 'UNKNOWN' } });
      expired++;
    });
  }
  return expired;
}

type Plan = { attemptId: string; mail: Notification; attachment: MailAttachment | null };

/**
 * One bounded pass: expire stale attempts, then authorize and send the oldest queued commercial email that has
 * never been attempted or that an operator re-armed. Only one email is claimed per pass so a slow provider cannot outlive the lease of others.
 */
export async function deliverPendingCommercialMail(provider: CommercialMailProvider | null, options: { now?: () => Date } = {}): Promise<CommercialMailPass> {
  const clock = options.now ?? (() => new Date());
  const pass: CommercialMailPass = { claimed: 0, accepted: 0, rejected: 0, unknown: 0, blocked: 0, deferred: 0, disabled: !provider };
  pass.unknown += await expireStaleCommercialMail(clock());
  if (!provider) return pass;
  // A never-attempted queued email, or one whose latest refused attempt an operator re-armed (source
  // OperationCommandWorkspace Retry); a refused attempt without a re-arm is never repeated by itself.
  const [candidate] = await db.$queryRaw<{ id: string; firmId: string }[]>`
    SELECT n.id::text AS id, n."firmId"::text AS "firmId" FROM "CommercialNotification" n
    WHERE (n."deliveryState" = 'QUEUED' AND NOT EXISTS (SELECT 1 FROM "CommercialMailDeliveryAttempt" a
             WHERE a."firmId" = n."firmId" AND a."notificationId" = n.id))
       OR (n."deliveryState" IN ('QUEUED', 'REJECTED') AND EXISTS (SELECT 1 FROM "CommercialMailRearm" r
             WHERE r."firmId" = n."firmId" AND r."notificationId" = n.id AND r."afterSequence" = (
               SELECT max(a."sequence") FROM "CommercialMailDeliveryAttempt" a WHERE a."firmId" = n."firmId" AND a."notificationId" = n.id)))
    ORDER BY n."createdAt", n.id LIMIT 1`;
  if (!candidate) return pass;
  // A local token or authorization failure proves no sendMail request was made: nothing is written, the email
  // stays queued and the next pass tries again.
  try { await provider.preflight(); } catch { pass.deferred++; return pass; }

  const plan = await db.$transaction(async (tx): Promise<Plan | 'blocked' | null> => {
    await tx.$queryRaw`SELECT id FROM "CommercialNotification" WHERE "firmId" = ${candidate.firmId}::uuid AND id = ${candidate.id}::uuid FOR UPDATE`;
    const mail = await tx.commercialNotification.findFirst({ where: { firmId: candidate.firmId, id: candidate.id } });
    if (!mail) return null;
    const latest = await tx.commercialMailDeliveryAttempt.findFirst({ where: { firmId: mail.firmId, notificationId: mail.id }, orderBy: { sequence: 'desc' } });
    const rearmed = !!latest && !!await tx.commercialMailRearm.findFirst({ where: { firmId: mail.firmId, notificationId: mail.id, afterSequence: latest.sequence } });
    if (latest ? !rearmed || !['QUEUED', 'REJECTED'].includes(mail.deliveryState) : mail.deliveryState !== 'QUEUED') return null;
    const sequence = (latest?.sequence ?? 0) + 1;
    const startedAt = clock();
    const decision = await authorize(tx, mail, startedAt);
    if ('refused' in decision) {
      // Source OperationBlockedException before DISPATCHED: the email stays QUEUED and is not attempted again
      // until an operator acts; the attempt records why.
      await tx.commercialMailDeliveryAttempt.create({ data: { id: randomUUID(), firmId: mail.firmId, notificationId: mail.id, sequence,
        state: 'BLOCKED', code: decision.refused, startedAt, leaseExpiresAt: new Date(startedAt.getTime() + 1), completedAt: startedAt } });
      return 'blocked';
    }
    const changed = await tx.commercialNotification.updateMany({ where: { firmId: mail.firmId, id: mail.id, deliveryState: mail.deliveryState },
      data: { deliveryState: 'DISPATCHED' } });
    if (changed.count !== 1) return null;
    const attemptId = randomUUID();
    await tx.commercialMailDeliveryAttempt.create({ data: { id: attemptId, firmId: mail.firmId, notificationId: mail.id, sequence,
      state: 'STARTED', startedAt, leaseExpiresAt: new Date(startedAt.getTime() + COMMERCIAL_MAIL_LEASE_MS) } });
    return { attemptId, mail, attachment: decision.attachment };
  });
  if (plan === null) return pass;
  pass.claimed++;
  if (plan === 'blocked') { pass.blocked++; return pass; }

  let outcome: 'ACCEPTED' | 'REJECTED' | 'UNKNOWN'; let receipt: string | null = null; let code: string | null = null;
  try {
    const result = await provider.send({ recipients: [{ email: plan.mail.recipient }], subject: plan.mail.subject, textBody: plan.mail.body,
      ...(plan.attachment ? { attachments: [plan.attachment] } : {}) });
    outcome = 'ACCEPTED'; receipt = result.receipt;
  } catch (error) {
    const classified = errorClassification(error);
    outcome = classified.definite ? 'REJECTED' : 'UNKNOWN'; code = classified.code;
  }
  const completedAt = clock();
  const recorded = await db.$transaction(async tx => {
    const finished = await tx.commercialMailDeliveryAttempt.updateMany({ where: { id: plan.attemptId, state: 'STARTED' },
      data: { state: outcome, code, providerReceipt: receipt, completedAt } });
    if (!finished.count) return false; // the lease expired first: the outcome stays UNKNOWN for reconciliation
    await tx.commercialNotification.updateMany({ where: { firmId: plan.mail.firmId, id: plan.mail.id, deliveryState: 'DISPATCHED' },
      data: outcome === 'ACCEPTED' ? { deliveryState: 'PROVIDER_ACCEPTED', deliveredAt: completedAt } : { deliveryState: outcome } });
    return true;
  });
  if (!recorded) return pass;
  if (outcome === 'ACCEPTED') pass.accepted++; else if (outcome === 'REJECTED') pass.rejected++; else pass.unknown++;
  return pass;
}

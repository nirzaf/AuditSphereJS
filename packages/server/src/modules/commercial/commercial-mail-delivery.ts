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
import { mailAddress } from '../../platform/mail-address.js';
import { errorClassification, MAX_INLINE_ATTACHMENT_BYTES, type GraphSendResult, type MailAttachment } from '../../platform/notifications.js';
import { paymentRecipient } from './fee-payments-ui.js';
import { Inject, Injectable } from '@nestjs/common';
import { DATABASE } from '../../platform/data.module.js';
import type { Database } from '../../platform/data.module.js';
import { CLOCK } from '../../platform/clock.js';
import type { Clock } from '../../platform/clock.js';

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
type Contact = { id: string; email: string };
type Facts = {
  mail: Pick<Notification, 'id' | 'firmId' | 'kind' | 'recipient' | 'subject' | 'body' | 'documentId' | 'offerSha256' |
    'proposalId' | 'quotationVersionId' | 'recipientAuthorityBasis' | 'recipientRoutingId' | 'recipientContactId' |
    'practiceClientId' | 'feeMilestoneId' | 'receiptId'>;
  document: Pick<Prisma.CommercialDocumentGetPayload<object>, 'kind' | 'proposalId' | 'quotationVersionId' |
    'feeMilestoneId' | 'receiptId' | 'fileName' | 'contentType' | 'sha256Hex'>;
  attachment: Uint8Array | null;
  authority: {
    opportunityId: string | null; proposalClient: string | null; opportunityClient: string | null;
    agreementClient: string | null; leadEmail: string | null; primary: Contact | null;
    routes: { id: string; isPrimaryForPurpose: boolean; contact: Contact }[];
  };
};

type Authorized = { attachment: MailAttachment | null } | { refused: string };

function artifact({ mail, document, attachment }: Facts): Authorized {
  if (!mail.documentId) return mail.kind === 'PROPOSAL' ? { refused: 'COMMERCIAL_MAIL_ARTIFACT_MISSING' } : { attachment: null };
  const offer = (mail.offerSha256 ?? '').toLowerCase();
  if (!attachment?.length || !document.fileName.trim() || !document.contentType.trim() || !offer ||
      document.sha256Hex.toLowerCase() !== offer || sha256(attachment) !== offer ||
      (mail.kind === 'PROPOSAL' && (document.kind !== 'QUOTATION' || document.proposalId !== mail.proposalId ||
        document.quotationVersionId !== mail.quotationVersionId)))
    return { refused: 'COMMERCIAL_MAIL_ARTIFACT_MISMATCH' };
  if (attachment.length > MAX_INLINE_ATTACHMENT_BYTES) return { refused: 'COMMERCIAL_MAIL_ATTACHMENT_TOO_LARGE' };
  return { attachment: { name: document.fileName, contentType: document.contentType, bytes: attachment } };
}

/** Source ProposalRecipientAuthorityIsCurrentAsync: the designated COMMERCIAL route, or the prospect's own primary contact. */
function proposalRecipientIsCurrent({ mail, authority }: Facts): boolean {
  if (!mail.proposalId || !authority.opportunityId) return false;
  if (mail.recipientAuthorityBasis === 'PROSPECT_PRIMARY_CONTACT') {
    if (mail.practiceClientId || authority.proposalClient || authority.opportunityClient || mail.recipientContactId || mail.recipientRoutingId) return false;
    return sameAddress(authority.leadEmail, mail.recipient);
  }
  if (mail.recipientAuthorityBasis !== 'CLIENT_COMMERCIAL_ROUTING' || !mail.practiceClientId || !mail.recipientContactId || !mail.recipientRoutingId ||
      (authority.proposalClient ?? authority.opportunityClient) !== mail.practiceClientId) return false;
  const { routes } = authority;
  const usable = routes.filter(route => /\S/u.test(route.contact.email));
  const primaries = usable.filter(route => route.isPrimaryForPurpose);
  const designated = usable.length === 1 ? usable[0] : usable.length > 1 && primaries.length === 1 ? primaries[0] : undefined;
  return !!designated && designated.id === mail.recipientRoutingId && designated.contact.id === mail.recipientContactId &&
    sameAddress(designated.contact.email, mail.recipient);
}

/** Source PaymentRecipientAuthorityIsCurrentAsync: resolved only through the retained artifact's own fee agreement. */
function paymentRecipientIsCurrent({ mail, document, authority }: Facts): boolean {
  if (!mail.practiceClientId || !mail.documentId || !document.feeMilestoneId || authority.agreementClient !== mail.practiceClientId) return false;
  if (mail.kind === 'RECEIPT'
    ? document.kind !== 'PAYMENT_RECEIPT' || document.feeMilestoneId !== mail.feeMilestoneId
    : document.kind !== 'PAYMENT_VOUCHER' || !mail.receiptId || document.receiptId !== mail.receiptId) return false;
  const recipient = paymentRecipient(authority.routes, authority.primary, authority.leadEmail);
  if (!recipient || !sameAddress(recipient.email, mail.recipient)) return false;
  // Legacy queues froze only the mailbox: never invent route identities, but still require that address now.
  if (!mail.recipientContactId && !mail.recipientRoutingId && !mail.recipientAuthorityBasis) return true;
  return mail.recipientContactId === recipient.contactId && mail.recipientRoutingId === recipient.routingId &&
    mail.recipientAuthorityBasis === recipient.basis;
}

function authorize(facts: Facts): Authorized {
  const { mail } = facts;
  if (!['PROPOSAL', 'RECEIPT', 'PAYMENT_VOUCHER'].includes(mail.kind)) return { refused: 'COMMERCIAL_MAIL_KIND_UNSUPPORTED' };
  if (!mail.recipient.trim() || !mail.subject.trim() || !mailAddress(mail.recipient)) return { refused: 'COMMERCIAL_MAIL_SCOPE_OR_STATE_CONFLICT' };
  const retained = artifact(facts);
  if ('refused' in retained) return retained;
  const current = mail.kind === 'PROPOSAL' ? proposalRecipientIsCurrent(facts) : paymentRecipientIsCurrent(facts);
  return current ? retained : { refused: 'COMMERCIAL_MAIL_RECIPIENT_AUTHORITY_CHANGED' };
}

/** The dispatch-time decision for one notification, for diagnostics and tests; it writes nothing. */
export async function commercialMailAuthority(tx: Tx, firmId: string, notificationId: string, now: Date): Promise<{ attachmentSha256: string | null } | { refused: string }> {
  const [facts] = await tx.$queryRaw<Facts[]>`
    SELECT * FROM public.commercial_mail_facts_for(${notificationId}::uuid, ${now}::timestamptz) WHERE mail->>'firmId' = ${firmId}`;
  if (!facts) return { refused: 'COMMERCIAL_MAIL_SCOPE_OR_STATE_CONFLICT' };
  const decision = authorize(facts);
  return 'refused' in decision ? decision : { attachmentSha256: decision.attachment ? sha256(decision.attachment.bytes) : null };
}

type Plan = { attemptId: string; mail: Facts['mail']; attachment: MailAttachment | null };

/** Delivery of queued commercial email through the provider it is handed. */
@Injectable()
export class CommercialMailDeliveryService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** An attempt whose lease ran out may or may not have reached the provider: it becomes UNKNOWN, never a resend. */
  async expireStale(now: Date, batchSize = 20): Promise<number> {
    const [row] = await this.database.$queryRaw<{ expired: number }[]>`
      SELECT public.expire_commercial_mail(${now}::timestamptz, ${batchSize}::integer) AS expired`;
    return row!.expired;
  }

  /**
   * One bounded pass: expire stale attempts, then authorize and send the oldest queued commercial email that has
   * never been attempted or that an operator re-armed. Only one email is claimed per pass so a slow provider cannot outlive the lease of others.
   */
  async deliver(provider: CommercialMailProvider | null): Promise<CommercialMailPass> {
    const clock = () => this.clock.now();
    const pass: CommercialMailPass = { claimed: 0, accepted: 0, rejected: 0, unknown: 0, blocked: 0, deferred: 0, disabled: !provider };
    pass.unknown += await this.expireStale(clock());
    if (!provider) return pass;
    // A never-attempted queued email, or one whose latest refused attempt an operator re-armed (source
    // OperationCommandWorkspace Retry); a refused attempt without a re-arm is never repeated by itself.
    const [candidate] = await this.database.$queryRaw<{ id: string | null }[]>`SELECT public.next_commercial_mail() AS id`;
    const id = candidate?.id;
    if (!id) return pass;
    // A local token or authorization failure proves no sendMail request was made: nothing is written, the email
    // stays queued and the next pass tries again.
    try { await provider.preflight(); } catch { pass.deferred++; return pass; }

    const plan = await this.database.$transaction(async (tx): Promise<Plan | 'blocked' | null> => {
      const startedAt = clock();
      const [facts] = await tx.$queryRaw<Facts[]>`SELECT * FROM public.lock_commercial_mail(${id}::uuid)`;
      if (!facts) return null;
      const decision = authorize(facts);
      const attemptId = randomUUID();
      const refusal = 'refused' in decision ? decision.refused : null;
      const [result] = await tx.$queryRaw<{ started: boolean }[]>`
        SELECT public.start_commercial_mail(${id}::uuid, ${attemptId}::uuid, ${startedAt}::timestamptz, ${refusal}::text) AS started`;
      if (!result?.started) return null;
      return 'refused' in decision ? 'blocked' : { attemptId, mail: facts.mail, attachment: decision.attachment };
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
    const [result] = await this.database.$queryRaw<{ recorded: boolean }[]>`
      SELECT public.finish_commercial_mail(${plan.attemptId}::uuid, ${outcome}::text, ${receipt}::text,
        ${code}::text, ${completedAt}::timestamptz) AS recorded`;
    if (!result?.recorded) return pass; // expiry won the race
    if (outcome === 'ACCEPTED') pass.accepted++; else if (outcome === 'REJECTED') pass.rejected++; else pass.unknown++;
    return pass;
  }
}

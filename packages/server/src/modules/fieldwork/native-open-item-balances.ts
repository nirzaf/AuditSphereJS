import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { UiError } from '../../platform/ui-errors.js';

type NativeOpenItemScope = Readonly<{ firmId: string; clientId: string; periodId: string; startDate: Date; endDate: Date; currency: string }>;
type OriginRow = { kind: 'SALES' | 'PURCHASE'; openItemId: string; sourceDocumentId: string; counterpartyId: string;
  counterpartyName: string | null; currency: string; originalAmount: string; dueDate: string;
  accountingDate: string | null; valid: boolean | null };

const malformed = () => new UiError(400,'request.invalid');
const blocked = () => new UiError(400,'gate.blocked');
const protectedState = () => new UiError(400,'protected-state.denied');
const date = z.iso.date().refine(x => !x.startsWith('0000'));
const maxInteractiveRows = 1000;

// Scope/feature authority, covering period selection and repeatable-read transaction are supplied by the controller.
// This is the posted invoice-only principal slice: no opening-party inserts, allocation, credit, or firm ledger.
export async function readNativeInvoiceOpenItemBalances(tx: Prisma.TransactionClient, scope: NativeOpenItemScope, asOf: unknown) {
  const parsed = date.safeParse(asOf);
  if (!parsed.success) throw malformed();
  const asOfDate = parsed.data, start = scope.startDate.toISOString().slice(0,10), end = scope.endDate.toISOString().slice(0,10);
  if (asOfDate < start || asOfDate > end) throw blocked();
  const opening = await tx.nativeOperationalOpeningBalance.findFirst({
    where: { firmId:scope.firmId,clientId:scope.clientId,periodId:scope.periodId },
    select: { currency:true,asOfDate:true,manifestSha256:true,approval:{select:{manifestSha256:true}} },
  });
  if (opening && (!opening.approval || opening.approval.manifestSha256 !== opening.manifestSha256 ||
    opening.currency !== scope.currency || opening.asOfDate.toISOString().slice(0,10) !== start)) throw blocked();

  // LEFT joins leave any broken linkage visible for refusal instead of making an incomplete report look empty.
  const rows = await tx.$queryRaw<OriginRow[]>`
    SELECT oi.kind,oi.id AS "openItemId",oi."invoiceId" AS "sourceDocumentId",oi."partyId" AS "counterpartyId",
      CASE oi.kind WHEN 'SALES' THEN d.snapshot->'customer'->>'displayName' WHEN 'PURCHASE' THEN d.snapshot->>'supplierName' END COLLATE "C" AS "counterpartyName",
      oi.currency,oi."originalAmount"::text AS "originalAmount",oi."dueDate"::text AS "dueDate",
      d."accountingDate"::text AS "accountingDate",
      (a.id IS NOT NULL AND s.id IS NOT NULL AND d.id IS NOT NULL AND a."postingSequence">0 AND
        a."actorId"<>s."actorId" AND a."journalRevision"=s."journalSubmittedRevision"+1 AND
        a."createdAt"=oi."postedAt" AND oi."invoiceId"=s."invoiceId" AND oi."journalId"=s."journalId" AND
        oi."chartVersionId"=s."chartVersionId" AND oi."controlRoleId"=s."controlRoleId" AND
        oi."partyId"=d."partyId" AND oi."periodId"=d."periodId" AND oi.currency=d.currency AND
        oi."originalAmount"=d.gross AND oi."dueDate"=d."dueDate" AND
        EXISTS(SELECT 1 FROM "NativeOperationalPostedLedgerLine" l WHERE
          (l."firmId",l."clientId",l."periodId",l."journalId",l."invoiceId",l."invoiceSubmissionId",l."postingSequence",l."accountId",l.currency)=
          (oi."firmId",oi."clientId",oi."periodId",oi."journalId",oi."invoiceId",oi."submissionId",a."postingSequence",oi."controlAccountId",oi.currency)
          AND ((oi.kind='SALES' AND l."sourceType"='SALES_INVOICE' AND l.debit=oi."originalAmount" AND l.credit=0) OR
               (oi.kind='PURCHASE' AND l."sourceType"='PURCHASE_INVOICE' AND l.credit=oi."originalAmount" AND l.debit=0)))) AS valid
    FROM "NativeOperationalInvoiceOpenItem" oi
    LEFT JOIN "NativeOperationalInvoiceApproval" a ON
      (a."firmId",a."clientId",a.kind,a."submissionId",a.id)=(oi."firmId",oi."clientId",oi.kind,oi."submissionId",oi."approvalId")
    LEFT JOIN "NativeOperationalInvoiceSubmission" s ON
      (s."firmId",s."clientId",s.kind,s.id)=(oi."firmId",oi."clientId",oi.kind,oi."submissionId")
    LEFT JOIN "NativeOperationalInvoiceDraft" d ON
      (d."firmId",d."clientId",d.kind,d.id,d.revision,d."invoiceId")=(s."firmId",s."clientId",s.kind,s."draftId",s."draftRevision",s."invoiceId")
    WHERE (oi."firmId",oi."clientId",oi."periodId")=(${scope.firmId}::uuid,${scope.clientId}::uuid,${scope.periodId}::uuid)
      AND (d."accountingDate" IS NULL OR d."accountingDate"<=${asOfDate}::date)
    ORDER BY "counterpartyName",oi."dueDate",oi.id
    LIMIT ${maxInteractiveRows+1}`;
  if (rows.length > maxInteractiveRows) throw blocked();
  return rows.map(row => {
    if (!row.valid || !row.counterpartyName?.trim() || !row.accountingDate || row.accountingDate < start ||
      row.currency !== scope.currency || !/^(?:0|[1-9]\d{0,12})\.\d{6}$/.test(row.originalAmount) ||
      row.originalAmount === '0.000000' || !date.safeParse(row.dueDate).success || !['SALES','PURCHASE'].includes(row.kind)) throw protectedState();
    return { nativeInvoiceOnly: true as const, kind: row.kind === 'SALES' ? 'SALES_INVOICE' as const : 'PURCHASE_INVOICE' as const,
      openItemId: row.openItemId, sourceDocumentId: row.sourceDocumentId, counterpartyId: row.counterpartyId,
      counterpartyName: row.counterpartyName, currency: row.currency, originalAmount: row.originalAmount,
      appliedAmount: '0.000000', openAmount: row.originalAmount, dueDate: row.dueDate, asOfDate,
      status: row.dueDate < asOfDate ? 'OVERDUE' as const : 'OUTSTANDING' as const };
  });
}

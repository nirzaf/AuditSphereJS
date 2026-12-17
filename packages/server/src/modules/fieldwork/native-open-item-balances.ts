import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { UiError } from '../../platform/ui-errors.js';

type NativeOpenItemScope = Readonly<{ firmId: string; clientId: string; periodId: string; startDate: Date; endDate: Date; currency: string }>;
type OriginRow = { kind: 'SALES' | 'PURCHASE'; isCredit: boolean; originalOpenItemId: string | null; openItemId: string; sourceDocumentId: string; counterpartyId: string;
  counterpartyName: string | null; currency: string; originalAmount: string; dueDate: string | null;
  allocationVisible: boolean; appliedAmount: string; openAmount: string; accountingDate: string | null; valid: boolean | null };

const malformed = () => new UiError(400,'request.invalid');
const blocked = () => new UiError(400,'gate.blocked');
const protectedState = () => new UiError(400,'protected-state.denied');
const date = z.iso.date().refine(x => !x.startsWith('0000'));
const maxInteractiveRows = 1000;

// Scope/feature authority, covering period selection and repeatable-read transaction are supplied by the controller.
// Posted native invoices and unapplied credits only, not allocations or a firm ledger.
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
    WITH invoice_items AS (SELECT false AS "isCredit",NULL::uuid AS "originalOpenItemId",oi.kind,oi.id AS "openItemId",oi."invoiceId" AS "sourceDocumentId",oi."partyId" AS "counterpartyId",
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
    ), credit_items AS (
      SELECT true AS "isCredit",oi."originalOpenItemId",oi.kind,oi.id AS "openItemId",oi."creditNoteId" AS "sourceDocumentId",
        oi."partyId" AS "counterpartyId",
        CASE oi.kind WHEN 'SALES' THEN d.snapshot->'customer'->>'displayName'
          WHEN 'PURCHASE' THEN d.snapshot->>'supplierName' END COLLATE "C" AS "counterpartyName",
        oi.currency,oi."originalAmount"::text AS "originalAmount",NULL::text AS "dueDate",
        oi."postingDate"::text AS "accountingDate",
        (ca.id IS NOT NULL AND cs.id IS NOT NULL AND p.id IS NOT NULL AND oa.id IS NOT NULL AND d.id IS NOT NULL
          AND ca."postingSequence">oa."postingSequence" AND ca."actorId"<>cs."actorId"
          AND ca."journalRevision"=cs."journalSubmittedRevision"+1 AND ca."createdAt"=oi."postedAt"
          AND (oi."creditNoteId",oi."journalId",oi."originalInvoiceId",oi."originalOpenItemId",oi."partyId",oi."periodId",
            oi."controlRoleId",oi."controlAccountId",oi."chartVersionId",oi.currency,oi."postingDate") IS NOT DISTINCT FROM
            (cs."creditNoteId",cs."journalId",p."invoiceId",p.id,p."partyId",p."periodId",p."controlRoleId",p."controlAccountId",
            p."chartVersionId",p.currency,cs."postingDate")
          AND oi."postingDate">=d."accountingDate" AND oi."originalAmount"=cs.amount AND oi."originalAmount">0 AND oi."originalAmount"<=p."originalAmount" AND (SELECT count(*) FROM "NativeOperationalPostedLedgerLine" l WHERE (l."firmId",l."clientId",l."periodId",l."journalId",l."creditNoteId",l."creditSubmissionId",l."postingSequence",l."postedRevision",
              l."accountId",l.currency,l."postingDate")=(oi."firmId",oi."clientId",oi."periodId",oi."journalId",oi."creditNoteId",oi."submissionId",
              ca."postingSequence",ca."journalRevision",oi."controlAccountId",oi.currency,oi."postingDate")
            AND ((oi.kind='SALES' AND oi.direction='CREDIT' AND l."sourceType"='SALES_CREDIT_NOTE' AND l.credit=oi."originalAmount" AND l.debit=0) OR
              (oi.kind='PURCHASE' AND oi.direction='DEBIT' AND l."sourceType"='PURCHASE_CREDIT_NOTE' AND l.debit=oi."originalAmount" AND l.credit=0)))=1) AS valid
      FROM "NativeOperationalCreditOpenItem" oi
      LEFT JOIN "NativeOperationalCreditApproval" ca ON
        (ca."firmId",ca."clientId",ca.kind,ca."submissionId",ca.id)=(oi."firmId",oi."clientId",oi.kind,oi."submissionId",oi."approvalId")
      LEFT JOIN "NativeOperationalCreditSubmission" cs ON
        (cs."firmId",cs."clientId",cs.kind,cs.id)=(oi."firmId",oi."clientId",oi.kind,oi."submissionId")
      LEFT JOIN "NativeOperationalInvoiceOpenItem" p ON
        (p."firmId",p."clientId",p.kind,p.id,p."submissionId",p."approvalId")=
        (oi."firmId",oi."clientId",oi.kind,oi."originalOpenItemId",cs."originalSubmissionId",cs."originalApprovalId")
      LEFT JOIN "NativeOperationalInvoiceApproval" oa ON
        (oa."firmId",oa."clientId",oa.kind,oa.id,oa."submissionId")=(p."firmId",p."clientId",p.kind,p."approvalId",p."submissionId")
      LEFT JOIN "NativeOperationalInvoiceSubmission" os ON
        (os."firmId",os."clientId",os.kind,os.id)=(p."firmId",p."clientId",p.kind,p."submissionId")
      LEFT JOIN "NativeOperationalInvoiceDraft" d ON
        (d."firmId",d."clientId",d.kind,d.id,d.revision,d."invoiceId")=(os."firmId",os."clientId",os.kind,os."draftId",os."draftRevision",os."invoiceId")
      WHERE (oi."firmId",oi."clientId",oi."periodId")=(${scope.firmId}::uuid,${scope.clientId}::uuid,${scope.periodId}::uuid)
        AND oi."postingDate"<=${asOfDate}::date
    ), missing_credit AS (
      SELECT true AS "isCredit",s."originalOpenItemId",s.kind,s.id AS "openItemId",s."creditNoteId" AS "sourceDocumentId",
        s."partyId" AS "counterpartyId",NULL::text COLLATE "C" AS "counterpartyName",s.currency,
        s.amount::text AS "originalAmount",NULL::text AS "dueDate",s."postingDate"::text AS "accountingDate",false AS valid
      FROM "NativeOperationalCreditApproval" a JOIN "NativeOperationalCreditSubmission" s ON
        (s."firmId",s."clientId",s.kind,s.id)=(a."firmId",a."clientId",a.kind,a."submissionId")
      WHERE (s."firmId",s."clientId",s."periodId")=(${scope.firmId}::uuid,${scope.clientId}::uuid,${scope.periodId}::uuid)
        AND s."postingDate"<=${asOfDate}::date AND NOT EXISTS (
          SELECT FROM "NativeOperationalCreditOpenItem" ci WHERE
            (ci."firmId",ci."clientId",ci.kind,ci."submissionId",ci."approvalId",ci."periodId")=
            (a."firmId",a."clientId",a.kind,a."submissionId",a.id,s."periodId"))
    ), items AS (SELECT * FROM invoice_items UNION ALL SELECT * FROM credit_items UNION ALL SELECT * FROM missing_credit)
    , visible_effects AS MATERIALIZED (
      SELECT e."sourceItemId",e."targetOpenItemId",e."signedAmount"
      FROM "NativeOpenItemAllocationEffect" e
      JOIN items source ON source."openItemId"=e."sourceItemId" AND source."isCredit" AND source.valid
        AND e."sourceKind"=CASE WHEN source.kind='SALES' THEN 'SALES_CREDIT' ELSE 'PURCHASE_CREDIT' END
      JOIN items target ON target."openItemId"=e."targetOpenItemId" AND NOT target."isCredit" AND target.valid AND source.kind=target.kind AND source."originalOpenItemId"=target."openItemId"
        AND e."targetKind"=CASE WHEN target.kind='SALES' THEN 'SALES_INVOICE' ELSE 'PURCHASE_INVOICE' END
      WHERE (e."firmId",e."clientId",e."periodId")=(${scope.firmId}::uuid,${scope.clientId}::uuid,${scope.periodId}::uuid)
        AND source."counterpartyId"=target."counterpartyId" AND source.currency=target.currency
    ), legs AS (
      SELECT true AS "isCredit","sourceItemId" AS id,"signedAmount" FROM visible_effects
      UNION ALL SELECT false,"targetOpenItemId","signedAmount" FROM visible_effects
    ), applied AS MATERIALIZED (
      SELECT "isCredit",id,sum("signedAmount") AS total FROM legs GROUP BY "isCredit",id
    )
    SELECT i.*,EXISTS(SELECT FROM visible_effects) AS "allocationVisible",
      trunc(coalesce(a.total,0),6)::numeric::text AS "appliedAmount",
      trunc(i."originalAmount"::numeric-coalesce(a.total,0),6)::numeric::text AS "openAmount"
    FROM items i LEFT JOIN applied a ON (a."isCredit",a.id)=(i."isCredit",i."openItemId")
    ORDER BY i."counterpartyName" COLLATE "C",i."dueDate" NULLS LAST,i."openItemId"
    LIMIT ${maxInteractiveRows+1}`;
  if (rows.length > maxInteractiveRows) throw blocked();
  const hasCredits=rows.some(row=>row.isCredit);
  return rows.map(row => {
    if (!row.valid || !row.counterpartyName?.trim() || !row.accountingDate || row.accountingDate < start ||
      row.currency !== scope.currency || !/^(?:0|[1-9]\d{0,12})\.\d{6}$/.test(row.originalAmount) ||
      row.originalAmount === '0.000000' ||
      !/^(?:0|[1-9]\d{0,12})\.\d{6}$/.test(row.appliedAmount) ||
      !/^(?:0|[1-9]\d{0,12})\.\d{6}$/.test(row.openAmount) || (row.isCredit ? row.dueDate !== null : !date.safeParse(row.dueDate).success) || !['SALES','PURCHASE'].includes(row.kind)) throw protectedState();
    return { ...(hasCredits ? { nativeInvoiceOnly:false as const,nativeInvoiceAndCreditOnly:true as const } : { nativeInvoiceOnly:true as const }),
      kind: row.isCredit ? (row.kind === 'SALES' ? 'SALES_CREDIT' as const : 'PURCHASE_CREDIT' as const) :
        (row.kind === 'SALES' ? 'SALES_INVOICE' as const : 'PURCHASE_INVOICE' as const),
      openItemId: row.openItemId, sourceDocumentId: row.sourceDocumentId, counterpartyId: row.counterpartyId,
      counterpartyName: row.counterpartyName, currency: row.currency, originalAmount: row.originalAmount,
      ...(row.isCredit ? {originalOpenItemId:row.originalOpenItemId} : {}),
      ...(row.allocationVisible ? {nativeLinkedAllocationOnly:true as const,allocationBasis:'CURRENT_APPROVED_NATIVE_LINKED_ALLOCATIONS_ON_VISIBLE_PRINCIPALS' as const} : {}),
      appliedAmount: row.appliedAmount, openAmount: row.openAmount, dueDate: row.dueDate, asOfDate,
      status: row.openAmount==='0.000000' ? 'CREDITED' as const :
        row.dueDate !== null && row.dueDate < asOfDate ? 'OVERDUE' as const :
        row.appliedAmount!=='0.000000' ? 'PARTIAL' as const : 'OUTSTANDING' as const };
  });
}

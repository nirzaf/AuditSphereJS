import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { UiError } from '../../platform/ui-errors.js';

type Tx = Prisma.TransactionClient;
export type NativeInvoiceControlScope = Readonly<{
  firmId: string; clientId: string; periodId: string; periodCode: string;
  currency: string; startDate: Date; endDate: Date;
}>;
type ControlRow = {
  role: 'AR' | 'AP'; accountId: string; accountCode: string; accountName: string;
  ledgerBalance: string; openItemBalance: string; difference: string; openItemCount: number;
  status: 'RECONCILED' | 'UNRECONCILED';
};
type Result = {
  authenticatedBasis: boolean; hasCredits: boolean; hasAllocations: boolean; hasOpening: boolean; unsupportedOpening: boolean;
  invalidRoleOrPosting: boolean; unmatched: bigint; rowCount: bigint; accounts: unknown;
};
const isoDate = z.iso.date().refine(value => !value.startsWith('0000'));
const exact = z.string().regex(/^-?\d+\.\d{6}$/);
const accountRows = z.array(z.strictObject({
  role: z.enum(['AR', 'AP']), accountId: z.guid(), accountCode: z.string().min(1), accountName: z.string().min(1),
  ledgerBalance: exact, openItemBalance: exact, difference: exact, openItemCount: z.number().int().nonnegative(),
  status: z.enum(['RECONCILED', 'UNRECONCILED']),
})).max(10000);
const dateOnly = (date: Date) => Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : '';

/** Requires the controller's client-wide read authority and one repeatable-read snapshot.
 * This opt-in book supports no imported control balance, allocation or settlement.
 * Both sums are reconstructed independently with each logical invoice pinned to one actual control leg.
 */
export async function readNativeInvoiceControlReconciliation(tx: Tx, scope: NativeInvoiceControlScope, asOf: string) {
  const start = dateOnly(scope.startDate), end = dateOnly(scope.endDate);
  if (!isoDate.safeParse(asOf).success) throw new UiError(400, 'request.invalid');
  if (!start || !end || asOf < start || asOf > end) throw new UiError(400, 'gate.blocked');

  const [result] = await tx.$queryRaw<Result[]>`
    WITH basis AS MATERIALIZED (
      SELECT p.id,p."firmId",p."clientId",p."nativeProfileId",p."profileRevision",p."mandateId",p."startDate",p."endDate",p.currency
      FROM "NativeBookkeepingPeriod" p
      JOIN "AccountingProfileRevision" f ON (f."firmId",f."clientId",f."profileId",f.revision,f.currency)=
        (p."firmId",p."clientId",p."nativeProfileId",p."profileRevision",p.currency)
      WHERE (p."firmId",p."clientId",p.id,p."periodCode",p.currency,p."startDate",p."endDate")=
        (${scope.firmId}::uuid,${scope.clientId}::uuid,${scope.periodId}::uuid,${scope.periodCode},${scope.currency},${start}::date,${end}::date)
        AND p.status='DRAFT' AND f."sourceMode"='NATIVE_BOOKKEEPING' AND f."nativeAcceptanceDecisionId" IS NOT NULL
        AND NOT EXISTS (SELECT FROM "ClientReportingPeriod" x WHERE (x."firmId",x."clientId")=(p."firmId",p."clientId"))
    ),
    roles AS MATERIALIZED (
      SELECT r.id,r."accountId",r.role,r."chartVersionId",r."effectiveFrom",r."effectiveTo",d.id AS "decisionId",
        a."accountCode",a."accountName",
        coalesce(d."actorId"<>r."actorId" AND r."profileRevision"=p."profileRevision" AND r."mandateId"=p."mandateId"
        AND c.status='APPROVED' AND c."publicationDigest"=r."chartPublicationDigest" AND c."publishedAt" IS NOT NULL
        AND a.status='ACTIVE' AND a."isPosting"
        AND a."accountType"=CASE WHEN r.role='AR' THEN 'ASSET' ELSE 'LIABILITY' END,false) AS valid
      FROM basis p JOIN "NativeClientAccountRoleConfiguration" r ON (r."firmId",r."clientId")=(p."firmId",p."clientId")
      JOIN "NativeClientAccountRoleDecision" d ON (d."firmId",d."clientId",d."configurationId")=(r."firmId",r."clientId",r.id)
      LEFT JOIN "ClientLedgerChart" c ON (c."firmId",c."clientId",c.id)=(r."firmId",r."clientId",r."chartVersionId")
      LEFT JOIN "ClientLedgerAccount" a ON (a."firmId",a."clientId",a."chartId",a.id)=(r."firmId",r."clientId",r."chartVersionId",r."accountId")
      WHERE r.role IN ('AR','AP') AND d.decision='APPROVE'
        AND r."effectiveFrom" <= ${asOf}::date AND (r."effectiveTo" IS NULL OR r."effectiveTo">=p."startDate")
    ),
    opening AS MATERIALIZED (
      SELECT o.id,o.lines,
        coalesce(a."manifestSha256"=o."manifestSha256" AND a."actorId"<>o."actorId"
          AND o."asOfDate"=p."startDate" AND o.currency=p.currency AND o."profileRevision"=p."profileRevision",false) AS valid
      FROM basis p JOIN "NativeOperationalOpeningBalance" o ON (o."firmId",o."clientId",o."periodId")=(p."firmId",p."clientId",p.id)
      LEFT JOIN "NativeOperationalOpeningApproval" a ON (a."firmId",a."clientId",a."periodId",a."openingId")=(o."firmId",o."clientId",o."periodId",o.id)
    ),
    posted_controls AS MATERIALIZED (
      SELECT l."firmId",l."clientId",l."periodId",l."journalId",l."invoiceId",l."invoiceSubmissionId",l."creditNoteId",l."creditSubmissionId",l."postingSequence",l."postedRevision",
        l."accountId",l."accountCode",l."accountName",l."postingDate",l."sourceType",l.currency,l.debit,l.credit,
        r.id AS "roleId",r."decisionId",r.role
      FROM basis p JOIN "NativeOperationalPostedLedgerLine" l ON (l."firmId",l."clientId",l."periodId")=(p."firmId",p."clientId",p.id)
      JOIN roles r ON r."accountId"=l."accountId" AND l."postingDate">=r."effectiveFrom"
        AND (r."effectiveTo" IS NULL OR r."effectiveTo">=l."postingDate")
      WHERE l."postingDate" BETWEEN p."startDate" AND ${asOf}::date
    ),
    invoices AS MATERIALIZED (
      SELECT s.id AS "submissionId",s."invoiceId",s."journalId",s.kind,s."controlRoleId",s."controlRoleDecisionId",
        a.id AS "approvalId",a."postingSequence",a."journalRevision",a."createdAt",
        d."partyId",d."periodId",d."chartVersionId",d."accountingDate",d."dueDate",d.gross,d.currency,
        r."accountId",r.role,r."accountCode",r."accountName",
        coalesce(r.valid AND r."decisionId"=s."controlRoleDecisionId" AND r."chartVersionId"=d."chartVersionId"
          AND r."effectiveFrom"<=d."accountingDate" AND (r."effectiveTo" IS NULL OR r."effectiveTo">=d."accountingDate")
          AND r.role=CASE WHEN s.kind='SALES' THEN 'AR' ELSE 'AP' END
          AND s."actorId"<>a."actorId" AND s."journalSubmittedRevision"+1=a."journalRevision"
          AND d."nativeProfileId"=p."nativeProfileId" AND d."profileRevision"=p."profileRevision" AND d.currency=p.currency
          AND d."accountingDate">=p."startDate" AND d.gross>0,false) AS valid
      FROM basis p JOIN "NativeOperationalInvoiceApproval" a ON (a."firmId",a."clientId")=(p."firmId",p."clientId")
      JOIN "NativeOperationalInvoiceSubmission" s ON (s."firmId",s."clientId",s.kind,s.id)=(a."firmId",a."clientId",a.kind,a."submissionId")
      JOIN "NativeOperationalInvoiceDraft" d ON (d."firmId",d."clientId",d.kind,d."invoiceId",d.id,d.revision)=
        (s."firmId",s."clientId",s.kind,s."invoiceId",s."draftId",s."draftRevision")
      LEFT JOIN roles r ON r.id=s."controlRoleId"
      WHERE d."periodId"=p.id AND d."accountingDate"<=${asOf}::date
    ),
    open_proof AS MATERIALIZED (
      SELECT o.id AS "openItemId",o.kind,o."partyId",o.currency,o."submissionId",o."controlAccountId" AS "accountId",i.role,o."originalAmount",
        i.valid AND (o."approvalId",o."invoiceId",o."journalId",o.kind,o."partyId",o."periodId",o."controlRoleId",o."controlAccountId",
          o."chartVersionId",o.currency,o."originalAmount",o."dueDate",o."postedAt") IS NOT DISTINCT FROM
        (i."approvalId",i."invoiceId",i."journalId",i.kind,i."partyId",i."periodId",i."controlRoleId",i."accountId",
          i."chartVersionId",i.currency,i.gross,i."dueDate",i."createdAt") AS valid
      FROM basis p JOIN "NativeOperationalInvoiceOpenItem" o ON (o."firmId",o."clientId",o."periodId")=(p."firmId",p."clientId",p.id)
      JOIN invoices i ON i."submissionId"=o."submissionId"
    ),
    credits AS MATERIALIZED (
      SELECT oi.id AS "openItemId",oi."originalOpenItemId",oi.kind,oi."partyId",oi."submissionId",oi."controlAccountId" AS "accountId",r.role,-oi."originalAmount" AS "signedOpen",oi."creditNoteId",oi."journalId",oi."postingDate",oi.currency,
        ca."postingSequence",ca."journalRevision",oi."controlRoleId",cs."controlRoleDecisionId",r."accountCode",r."accountName",
        coalesce(ca.id IS NOT NULL AND cs.id IS NOT NULL AND p.id IS NOT NULL AND oa.id IS NOT NULL AND d.id IS NOT NULL
          AND ca."postingSequence">oa."postingSequence" AND ca."actorId"<>cs."actorId"
          AND ca."journalRevision"=cs."journalSubmittedRevision"+1 AND ca."createdAt"=oi."postedAt"
          AND (oi."creditNoteId",oi."journalId",oi."originalInvoiceId",oi."originalOpenItemId",oi."partyId",oi."periodId",
            oi."controlRoleId",oi."controlAccountId",oi."chartVersionId",oi.currency,oi."postingDate") IS NOT DISTINCT FROM
            (cs."creditNoteId",cs."journalId",p."invoiceId",p.id,p."partyId",p."periodId",p."controlRoleId",p."controlAccountId",
            p."chartVersionId",p.currency,cs."postingDate")
          AND oi."postingDate">=d."accountingDate" AND oi."originalAmount"=cs.amount AND oi."originalAmount">0 AND oi."originalAmount"<=p."originalAmount" AND r.valid AND r."decisionId"=cs."controlRoleDecisionId" AND
        r."chartVersionId"=oi."chartVersionId" AND r."accountId"=oi."controlAccountId" AND
        r.role=CASE WHEN oi.kind='SALES' THEN 'AR' ELSE 'AP' END
        AND oi."postingDate" BETWEEN r."effectiveFrom" AND coalesce(r."effectiveTo",p0."endDate")
        AND (SELECT count(*) FROM posted_controls l WHERE l."roleId"=r.id
          AND (l."firmId",l."clientId",l."periodId",l."journalId",l."creditNoteId",l."creditSubmissionId",l."postingSequence",l."postedRevision",
              l."accountId",l.currency,l."postingDate")=(oi."firmId",oi."clientId",oi."periodId",oi."journalId",oi."creditNoteId",oi."submissionId",
              ca."postingSequence",ca."journalRevision",oi."controlAccountId",oi.currency,oi."postingDate")
            AND ((oi.kind='SALES' AND oi.direction='CREDIT' AND l."sourceType"='SALES_CREDIT_NOTE' AND l.credit=oi."originalAmount" AND l.debit=0) OR
              (oi.kind='PURCHASE' AND oi.direction='DEBIT' AND l."sourceType"='PURCHASE_CREDIT_NOTE' AND l.debit=oi."originalAmount" AND l.credit=0)))=1,false) AS valid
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
      JOIN basis p0 ON (p0."firmId",p0."clientId",p0.id,p0.currency)=(oi."firmId",oi."clientId",oi."periodId",oi.currency)
      LEFT JOIN roles r ON r.id=oi."controlRoleId"
      WHERE oi."postingDate" BETWEEN p0."startDate" AND ${asOf}::date
    ),
    missing_credit AS (
      SELECT a."submissionId" FROM basis p0
      JOIN "NativeOperationalCreditSubmission" s ON
        (s."firmId",s."clientId",s."periodId")=(p0."firmId",p0."clientId",p0.id)
      JOIN "NativeOperationalCreditApproval" a ON
        (a."firmId",a."clientId",a.kind,a."submissionId")=(s."firmId",s."clientId",s.kind,s.id)
      WHERE s."postingDate"<=${asOf}::date AND NOT EXISTS (SELECT FROM credits c WHERE c."submissionId"=s.id AND c.valid)
    ),
    proven_ledger AS MATERIALIZED (
      SELECT l.*,CASE WHEN l."sourceType" IN ('SALES_CREDIT_NOTE','PURCHASE_CREDIT_NOTE') THEN
        l."invoiceId" IS NULL AND l."invoiceSubmissionId" IS NULL AND EXISTS (
          SELECT FROM credits c WHERE c."submissionId"=l."creditSubmissionId" AND c."accountId"=l."accountId"
            AND c.role=l.role AND c.valid
            AND (l."creditNoteId",l."journalId",l."postingSequence",l."postedRevision",l."postingDate",l.currency,
                  l."roleId",l."decisionId",l."accountCode",l."accountName")
             =(c."creditNoteId",c."journalId",c."postingSequence",c."journalRevision",c."postingDate",c.currency,
                 c."controlRoleId",c."controlRoleDecisionId",c."accountCode",c."accountName")
            AND CASE WHEN l.role='AR' THEN l."sourceType"='SALES_CREDIT_NOTE' AND l.credit=-c."signedOpen" AND l.debit=0
                      ELSE l."sourceType"='PURCHASE_CREDIT_NOTE' AND l.debit=-c."signedOpen" AND l.credit=0 END)
        ELSE l."creditNoteId" IS NULL AND l."creditSubmissionId" IS NULL AND i.valid AND (l."invoiceId",l."journalId",l."postingSequence",l."postedRevision",l."roleId",l."decisionId",
        l."accountId",l."accountCode",l."accountName",l.currency,l."postingDate",l."sourceType") IS NOT DISTINCT FROM
        (i."invoiceId",i."journalId",i."postingSequence",i."journalRevision",i."controlRoleId",i."controlRoleDecisionId",
        i."accountId",i."accountCode",i."accountName",i.currency,i."accountingDate",
        CASE WHEN i.kind='SALES' THEN 'SALES_INVOICE' ELSE 'PURCHASE_INVOICE' END)
        AND CASE WHEN l.role='AR' THEN l.debit=i.gross AND l.credit=0 ELSE l.credit=i.gross AND l.debit=0 END END AS valid
      FROM posted_controls l LEFT JOIN invoices i ON i."submissionId"=l."invoiceSubmissionId"
    ),
    unmatched AS (
      SELECT i."submissionId" FROM invoices i WHERE NOT i.valid OR NOT EXISTS (
        SELECT FROM open_proof o WHERE o."submissionId"=i."submissionId" AND o.valid)
        OR 1<>(SELECT count(*) FROM proven_ledger l WHERE l."invoiceSubmissionId"=i."submissionId" AND l.valid)
    ),
    ledger_accounts AS (
      SELECT role,"accountId",sum(CASE WHEN role='AR' THEN debit-credit ELSE credit-debit END) AS amount
      FROM proven_ledger GROUP BY role,"accountId"
    ),
    visible_effects AS MATERIALIZED (
      SELECT e."sourceItemId",e."targetOpenItemId",e."signedAmount"
      FROM basis b JOIN "NativeOpenItemAllocationEffect" e ON
        (e."firmId",e."clientId",e."periodId")=(b."firmId",b."clientId",b.id)
      JOIN credits source ON source."openItemId"=e."sourceItemId" AND source.valid
        AND e."sourceKind"=CASE WHEN source.kind='SALES' THEN 'SALES_CREDIT' ELSE 'PURCHASE_CREDIT' END
      JOIN open_proof target ON target."openItemId"=e."targetOpenItemId" AND target.valid AND target.kind=source.kind AND source."originalOpenItemId"=target."openItemId"
        AND e."targetKind"=CASE WHEN target.kind='SALES' THEN 'SALES_INVOICE' ELSE 'PURCHASE_INVOICE' END
      WHERE (source."partyId",source.currency,source.role,source."accountId")=
        (target."partyId",target.currency,target.role,target."accountId")
    ), effect_legs AS (
      SELECT true AS "isCredit","sourceItemId" AS id,"signedAmount" FROM visible_effects
      UNION ALL SELECT false,"targetOpenItemId","signedAmount" FROM visible_effects
    ), effect_amount AS MATERIALIZED (
      SELECT "isCredit",id,sum("signedAmount") AS total FROM effect_legs GROUP BY "isCredit",id
    ), item_amounts AS (
      SELECT false AS "isCredit","openItemId",role,"accountId","originalAmount" AS principal FROM open_proof WHERE valid
      UNION ALL SELECT true,"openItemId",role,"accountId",-"signedOpen" FROM credits WHERE valid
    ), outstanding AS MATERIALIZED (
      SELECT i.*,i.principal-coalesce(a.total,0) AS amount,coalesce(a.total,0) AS applied
      FROM item_amounts i LEFT JOIN effect_amount a ON (i."isCredit",i."openItemId")=(a."isCredit",a.id)
    ), open_accounts AS (
      SELECT role,"accountId",sum(CASE WHEN "isCredit" THEN -amount ELSE amount END) AS amount,
        count(*) FILTER(WHERE amount>0) AS n
      FROM outstanding GROUP BY role,"accountId"
    ),
    keys AS (
      SELECT role,"accountId" FROM ledger_accounts UNION SELECT role,"accountId" FROM open_accounts
      UNION SELECT role,"accountId" FROM roles WHERE valid AND ("effectiveTo" IS NULL OR "effectiveTo">=${asOf}::date)
    ),
    amounts AS (
      SELECT k.role,k."accountId",r."accountCode",r."accountName",coalesce(l.amount,0) AS ledger,
        coalesce(o.amount,0) AS outstanding,coalesce(o.n,0) AS n
      FROM keys k LEFT JOIN ledger_accounts l USING (role,"accountId") LEFT JOIN open_accounts o USING (role,"accountId")
      JOIN LATERAL (SELECT r."accountCode",r."accountName" FROM roles r WHERE
        (r.role,r."accountId")=(k.role,k."accountId") ORDER BY r."effectiveFrom" DESC,r.id LIMIT 1) r ON true
      ORDER BY k.role COLLATE "C",r."accountCode" COLLATE "C",k."accountId"
      LIMIT 10001
    )
    SELECT EXISTS(SELECT FROM basis) AS "authenticatedBasis", EXISTS(SELECT FROM credits) AS "hasCredits", EXISTS(SELECT FROM visible_effects) AS "hasAllocations", EXISTS(SELECT FROM opening) AS "hasOpening",
      EXISTS(SELECT FROM opening o WHERE NOT o.valid OR
        EXISTS(SELECT FROM jsonb_array_elements(o.lines) l JOIN roles r ON r."accountId"=(l.value->>'accountId')::uuid
          WHERE (l.value->>'debit')::numeric<>0 OR (l.value->>'credit')::numeric<>0)) AS "unsupportedOpening",
      (EXISTS(SELECT FROM roles r WHERE NOT r.valid)
        OR EXISTS(SELECT FROM proven_ledger l WHERE l.valid IS DISTINCT FROM true)
        OR EXISTS(SELECT FROM open_proof o WHERE NOT o.valid)
        OR EXISTS(SELECT FROM outstanding o WHERE o.applied<0 OR o.amount<0)
        OR EXISTS(SELECT FROM credits c WHERE NOT c.valid) OR EXISTS(SELECT FROM missing_credit)
        OR EXISTS(SELECT FROM basis p JOIN "NativeOperationalInvoiceOpenItem" o ON (o."firmId",o."clientId",o."periodId")=(p."firmId",p."clientId",p.id)
          LEFT JOIN "NativeOperationalInvoiceSubmission" s ON (s."firmId",s."clientId",s.kind,s.id)=(o."firmId",o."clientId",o.kind,o."submissionId")
          LEFT JOIN "NativeOperationalInvoiceDraft" d ON (d."firmId",d."clientId",d.kind,d.id)=(s."firmId",s."clientId",s.kind,s."draftId")
          WHERE d.id IS NULL OR d."periodId"<>p.id)) AS "invalidRoleOrPosting",
      (SELECT count(*) FROM unmatched) AS unmatched, (SELECT count(*) FROM amounts) AS "rowCount",
      coalesce((SELECT jsonb_agg(jsonb_build_object('role',role,'accountId',"accountId",'accountCode',"accountCode",'accountName',"accountName",
         'ledgerBalance',trunc(ledger,6)::text,'openItemBalance',trunc(outstanding,6)::text,'difference',trunc(ledger-outstanding,6)::text,
         'openItemCount',n,'status',CASE WHEN ledger=outstanding THEN 'RECONCILED' ELSE 'UNRECONCILED' END)
         ORDER BY role COLLATE "C","accountCode" COLLATE "C","accountId") FROM amounts),'[]'::jsonb) AS accounts
  `;
  if (!result?.authenticatedBasis || result.unsupportedOpening || result.invalidRoleOrPosting ||
      result.unmatched !== 0n || result.rowCount === 0n || result.rowCount > 10000n) throw new UiError(400, 'gate.blocked');
  const parsed = accountRows.safeParse(result.accounts);
  if (!parsed.success || BigInt(parsed.data.length) !== result.rowCount) throw new UiError(400, 'gate.blocked');
  const accounts: ControlRow[] = parsed.data;
  return {
    ...(result.hasCredits ? {nativeInvoiceOnly:false as const,nativeInvoiceAndCreditOnly:true as const} : {nativeInvoiceOnly:true as const}), clientId: scope.clientId, periodId: scope.periodId, periodCode: scope.periodCode,
    currency: scope.currency, asOfDate: asOf, ledgerBasis: 'POSTED_NATIVE_CLIENT_JOURNALS_TO_AS_OF_DATE' as const,
    ...(result.hasAllocations ? {nativeLinkedAllocationOnly:true as const} : {}),
    allocationBasis: result.hasAllocations ? 'CURRENT_APPROVED_NATIVE_LINKED_ALLOCATIONS_ON_VISIBLE_PRINCIPALS' as const : 'NO_SETTLEMENTS_SUPPORTED' as const,
    openingDetailStatus: result.hasOpening ? 'AGGREGATE_OPENING_DETAIL_NOT_INCLUDED' as const : 'NO_APPROVED_OPENING' as const,
    unlinkedOpenItemCount: 0, accounts, reconciled: accounts.every(x => x.status === 'RECONCILED'),
  };
}

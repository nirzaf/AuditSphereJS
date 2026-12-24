// Fees a client still owes for an earlier year (R23-D01, docs/parity D-P76).
import { Prisma } from '../../generated/prisma/client.js';
import { AccountingDate } from '../../platform/clock.js';

type Scope = { firmId: string; clientId: string; engagementId: string };
export type PriorFee = { invoiceId: string; invoiceNumber: string; dueDate: string | null; currency: string; outstanding: string };

/**
 * Posted invoices of the client that belong to other work than this engagement, are not paid and are past their
 * approved due date in Qatar. An invoice without an approved due date counts too: nobody can show that it is not due.
 * Work for the same or a later period is not an earlier year.
 */
export async function overduePriorFees(tx: Prisma.TransactionClient, scope: Scope, at = new Date()): Promise<PriorFee[]> {
  const today = AccountingDate.fromDohaInstant(at).toISO();
  const rows = await tx.$queryRaw<{ invoiceId: string; invoiceNumber: string; dueDate: Date | null; currency: string; outstanding: Prisma.Decimal }[]>`
    WITH current AS (SELECT "periodEnd" FROM "Engagement" WHERE id = ${scope.engagementId}::uuid AND "firmId" = ${scope.firmId}::uuid),
    fees AS (
      SELECT i.id AS "invoiceId", i."invoiceNumber", i.currency::text, i."postedAt", e.id AS "engagementId", e."periodEnd",
        (SELECT t."dueDate" FROM "BillingInvoicePaymentTermsRevision" t WHERE t."firmId" = i."firmId" AND t."invoiceId" = i.id AND t.status = 'APPROVED' ORDER BY t.revision DESC LIMIT 1) AS "dueDate",
        i.total
          - COALESCE((SELECT sum(a.amount - COALESCE((SELECT sum(r.amount) FROM "BillingReceiptAllocationReversal" r WHERE r."firmId" = a."firmId" AND r."receiptAllocationId" = a.id AND r.status = 'APPROVED'), 0))
              FROM "BillingReceiptAllocation" a WHERE a."firmId" = i."firmId" AND a."invoiceId" = i.id), 0)
          - COALESCE((SELECT sum(c.amount) FROM "BillingCreditNote" c WHERE c."firmId" = i."firmId" AND c."invoiceId" = i.id AND c.status = 'ISSUED'), 0) AS outstanding
      FROM "BillingInvoice" i JOIN "BillingAccount" b ON b."firmId" = i."firmId" AND b.id = i."billingAccountId"
      LEFT JOIN "FeeMilestone" m ON m."firmId" = i."firmId" AND m."invoiceId" = i.id
      LEFT JOIN "EngagementFeeAgreement" g ON g."firmId" = m."firmId" AND g.id = m."agreementId"
      LEFT JOIN "Engagement" e ON e."firmId" = g."firmId" AND e.id = g."engagementId"
      WHERE i."firmId" = ${scope.firmId}::uuid AND b."clientId" = ${scope.clientId}::uuid AND i.status IN ('POSTED', 'SENT')
      UNION ALL
      SELECT v.id, v.number::text, v.currency::text, v."issuedAt", v."engagementId", e."periodEnd", v."dueOn", v.amount
        - COALESCE((SELECT sum(p.amount) FROM "InvoicePayment" p WHERE p."invoiceId" = v.id), 0)
      FROM "EngagementInvoice" v JOIN "Engagement" e ON e.id = v."engagementId"
      WHERE v."firmId" = ${scope.firmId}::uuid AND v."clientId" = ${scope.clientId}::uuid AND v.status = 'ISSUED'
    )
    SELECT f."invoiceId", f."invoiceNumber", f."dueDate", f.currency, f.outstanding FROM fees f, current
    WHERE f.outstanding > 0 AND f."engagementId" IS DISTINCT FROM ${scope.engagementId}::uuid
      AND (f."periodEnd" IS NULL OR current."periodEnd" IS NULL OR f."periodEnd" < current."periodEnd")
      AND (f."dueDate" IS NULL OR f."dueDate" < ${today}::date)
    ORDER BY f."postedAt", f."invoiceId" LIMIT 200`;
  return rows.map(row => ({ ...row, dueDate: row.dueDate?.toISOString().slice(0, 10) ?? null, outstanding: row.outstanding.toFixed(6) }));
}

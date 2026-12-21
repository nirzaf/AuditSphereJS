import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';

const INVOICE_NUMBER = 'SYN-RECOVERY-AR';
const cases = [
  { currency: 'QAR', total: '9007199254740.991231', receipt: '0.333333', reversal: '0.111111', credit: '0.000001', outstanding: '9007199254740.769008' },
  { currency: 'USD', total: '1.000005', receipt: '0.100004', reversal: '0.010003', credit: '0.000002', outstanding: '0.910002' },
] as const;

/** Seed only a legal retained shape supported on both sides of the local schema upgrade. */
export async function seedPreUpgradeReceivables(client: Client) {
  const owners = (await client.query<{ firmId: string; id: string }>('SELECT "firmId", id FROM "Client" ORDER BY id')).rows;
  assert.equal(owners.length, cases.length);
  for (const [index, { firmId, id: clientId }] of owners.entries()) {
    const { currency, total, receipt, reversal, credit } = cases[index];
    const [maker, reviewer, accountId, invoiceId, lineId, receiptId, allocationId, reversalId, creditId, approvedTermsId, rejectedTermsId] =
      Array.from({ length: 11 }, () => randomUUID());
    await client.query(`INSERT INTO "User" (id,email,role) VALUES ($1,$3,'BILLING'),($2,$4,'BILLING')`,
      [maker, reviewer, `${maker}@example.invalid`, `${reviewer}@example.invalid`]);
    await client.query(`INSERT INTO "BillingAccount"(id,"firmId","clientId",currency,"createdAt")
      VALUES ($1,$2,$3,$4,TIMESTAMPTZ '2026-12-13T09:00:00Z')`, [accountId, firmId, clientId, currency]);
    await client.query(`INSERT INTO "BillingInvoice" (id,"firmId","billingAccountId","invoiceNumber",currency,subtotal,tax,total,
      status,"createdByUserId","createdAt","approvedByUserId","approvedAt","postedAt")
      VALUES ($1,$2,$3,$4,$5,$6,0,$6,'POSTED',$7,TIMESTAMPTZ '2026-12-13T09:00:00Z',$8,TIMESTAMPTZ '2026-12-13T10:00:00Z',
        TIMESTAMPTZ '2026-12-13T10:00:00.123441Z')`, [invoiceId, firmId, accountId, INVOICE_NUMBER, currency, total, maker, reviewer]);
    await client.query(`INSERT INTO "BillingInvoiceLine"(id,"firmId","invoiceId",description,quantity,"unitPrice","lineTotal")
      VALUES ($1,$2,$3,'Synthetic finance history',1,$4,$4)`, [lineId, firmId, invoiceId, total]);
    await client.query(`INSERT INTO "BillingReceipt" (id,"firmId","billingAccountId",amount,currency,reference,"recordedByUserId","receivedAt")
      VALUES ($1,$2,$3,$4,$5,'Synthetic receipt',$6,TIMESTAMPTZ '2026-12-14T08:00:00.123442Z')`, [receiptId, firmId, accountId, receipt, currency, maker]);
    await client.query(`INSERT INTO "BillingReceiptAllocation" (id,"firmId","receiptId","invoiceId",amount,"createdAt")
      VALUES ($1,$2,$3,$4,$5,TIMESTAMPTZ '2026-12-14T09:00:00.123443Z')`, [allocationId, firmId, receiptId, invoiceId, receipt]);
    await client.query(`INSERT INTO "BillingReceiptAllocationReversal" (id,"firmId","receiptAllocationId",revision,amount,reference,reason,
      status,"submittedByUserId","submittedAt","reviewedByUserId","reviewedAt","reviewReason")
      VALUES ($1,$2,$3,1,$4,'Synthetic reversal','Reconciled partial return','APPROVED',$5,TIMESTAMPTZ '2026-12-15T08:00:00Z',
        $6,TIMESTAMPTZ '2026-12-15T09:00:00.123444Z','Agrees to retained records')`, [reversalId, firmId, allocationId, reversal, maker, reviewer]);
    await client.query(`INSERT INTO "BillingCreditNote"(id,"firmId","billingAccountId","invoiceId","noteNumber",currency,amount,
      reason,"createdByUserId","createdAt") VALUES ($1,$2,$3,$4,'SYN-RECOVERY-CREDIT',$5,$6,'Synthetic agreed credit',$7,
        TIMESTAMPTZ '2026-12-16T09:00:00.123445Z')`, [creditId, firmId, accountId, invoiceId, currency, credit, maker]);
    await client.query(`INSERT INTO "BillingInvoicePaymentTermsRevision"(id,"firmId","invoiceId",revision,"dueDate",basis,
      "termsDescription","evidenceReference",status,"submittedByUserId","submittedAt","reviewedByUserId","reviewedAt","reviewReason") VALUES
      ($1,$3,$4,1,DATE '2027-01-12','CONTRACTUAL_DUE_DATE','Original terms','Synthetic retained terms','APPROVED',$5,
        TIMESTAMPTZ '2026-12-13T11:00:00Z',$6,TIMESTAMPTZ '2026-12-13T12:00:00.123446Z','Matches retained terms'),
      ($2,$3,$4,2,DATE '2027-02-12','REVIEWED_TERMS_SNAPSHOT','Proposed extension','Synthetic extension request','REJECTED',$5,
        TIMESTAMPTZ '2026-12-16T10:00:00Z',$6,TIMESTAMPTZ '2026-12-16T11:00:00.123447Z','Evidence does not support the extension')`,
    [approvedTermsId, rejectedTermsId, firmId, invoiceId, maker, reviewer]);
  }
}

// Timestamp/NUMERIC columns cross the JS boundary as text, so the witness cannot lose microseconds or decimal places.
const utc = 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"';
type RecoveryRow = {
  firmId: string; clientId: string; clientName: string; invoiceNumber: string; currency: string;
  accountId: string; invoiceId: string; lineId: string; receiptId: string; allocationId: string; reversalId: string; creditId: string;
  total: string; receipt: string; reversal: string; credit: string; outstanding: string; effectiveDue: string; postedAt: string;
  allocationAt: string; reversalAt: string; creditAt: string; terms: [string, string, string, string, string, string, string][];
};

export async function capturePreUpgradeReceivables(client: Client) {
  const { rows } = await client.query<RecoveryRow>(`SELECT i."firmId", b."clientId", c.name AS "clientName", i."invoiceNumber", i.currency,
    b.id AS "accountId", i.id AS "invoiceId", l.id AS "lineId", r.id AS "receiptId", a.id AS "allocationId",
    v.id AS "reversalId", n.id AS "creditId", i.total::text, a.amount::text AS receipt, v.amount::text AS reversal, n.amount::text AS credit,
    (i.total - a.amount + v.amount - n.amount)::text AS outstanding,
    to_char(i."postedAt" AT TIME ZONE 'UTC',$2) AS "postedAt", to_char(a."createdAt" AT TIME ZONE 'UTC',$2) AS "allocationAt",
    to_char(v."reviewedAt" AT TIME ZONE 'UTC',$2) AS "reversalAt", to_char(n."createdAt" AT TIME ZONE 'UTC',$2) AS "creditAt",
    terms.history AS terms, terms."effectiveDue"
    FROM "BillingInvoice" i JOIN "BillingAccount" b ON (b."firmId",b.id)=(i."firmId",i."billingAccountId")
    JOIN "Client" c ON (c."firmId",c.id)=(b."firmId",b."clientId")
    JOIN "BillingInvoiceLine" l ON (l."firmId",l."invoiceId")=(i."firmId",i.id) AND l."lineTotal"=i.total
    JOIN "BillingReceiptAllocation" a ON (a."firmId",a."invoiceId")=(i."firmId",i.id)
    JOIN "BillingReceipt" r ON (r."firmId",r.id)=(a."firmId",a."receiptId") AND r."billingAccountId"=b.id
      AND r.amount=a.amount AND r.currency=i.currency AND r.status='RECORDED'
    JOIN "BillingReceiptAllocationReversal" v ON (v."firmId",v."receiptAllocationId")=(a."firmId",a.id) AND v.status='APPROVED'
    JOIN "BillingCreditNote" n ON (n."firmId",n."invoiceId")=(i."firmId",i.id) AND n."billingAccountId"=b.id
      AND n.currency=i.currency AND n.status='ISSUED'
    CROSS JOIN LATERAL (SELECT json_agg(json_build_array(t.id::text,t.revision::text,t.status,t."dueDate"::text,
        t."submittedByUserId"::text,t."reviewedByUserId"::text,to_char(t."reviewedAt" AT TIME ZONE 'UTC',$2)) ORDER BY t.revision) AS history,
      (array_agg(t."dueDate"::text ORDER BY t.revision DESC) FILTER (WHERE t.status='APPROVED'))[1] AS "effectiveDue"
      FROM "BillingInvoicePaymentTermsRevision" t WHERE (t."firmId",t."invoiceId")=(i."firmId",i.id)
    ) terms WHERE i."invoiceNumber"=$1 AND i.status='POSTED' ORDER BY i.currency`, [INVOICE_NUMBER, utc]);
  assert.deepEqual(rows.map(({ currency, total, receipt, reversal, credit, outstanding }) => ({ currency, total, receipt, reversal, credit, outstanding })), cases);
  assert.equal(new Set(rows.map(row => row.firmId)).size, 2);
  assert.equal(new Set(rows.map(row => row.clientId)).size, 2);
  for (const row of rows) {
    assert.equal(row.clientName, 'Same name');
    assert.equal(row.invoiceNumber, INVOICE_NUMBER);
    assert.equal(row.effectiveDue, '2027-01-12');
    assert.deepEqual([row.postedAt, row.allocationAt, row.reversalAt, row.creditAt], [
      '2026-12-13T10:00:00.123441Z', '2026-12-14T09:00:00.123443Z', '2026-12-15T09:00:00.123444Z', '2026-12-16T09:00:00.123445Z',
    ]);
    assert.deepEqual(row.terms.map(([, revision, status, dueDate, , , reviewedAt]) => [revision, status, dueDate, reviewedAt]), [
      ['1', 'APPROVED', '2027-01-12', '2026-12-13T12:00:00.123446Z'],
      ['2', 'REJECTED', '2027-02-12', '2026-12-16T11:00:00.123447Z'],
    ]);
    for (const [, , , , maker, reviewer] of row.terms) assert.notEqual(maker, reviewer);
  }
  return rows;
}

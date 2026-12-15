-- Automatic fee invoice drafting (source AutomaticFeeInvoiceHandler and AutomaticFeeInvoiceDiscovery, docs/parity D-P16):
-- when the worker policy is switched on, one durable operation per fee milestone and standing authority drafts the
-- milestone's invoice under a captured firm-wide finance manager, approved by a different firm-wide Partner. Drafts only:
-- review, posting and mail stay separate. An operation leaves QUEUED once, either COMPLETED with its invoice or blocked
-- with a reason, and is never deleted.

CREATE TABLE "FeeInvoiceDraftOperation" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "engagementId" UUID,
    "agreementId" UUID NOT NULL,
    "milestoneId" UUID NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "financeUserId" UUID NOT NULL,
    "approverUserId" UUID NOT NULL,
    "idempotencyKey" VARCHAR(200) NOT NULL,
    "status" VARCHAR(32) NOT NULL DEFAULT 'QUEUED',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "blockedCode" VARCHAR(120),
    "invoiceId" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    "completedAt" TIMESTAMPTZ(6),
    CONSTRAINT "FeeInvoiceDraftOperation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FeeInvoiceDraftOperation_values_check" CHECK (
      "kind" IN ('ADVANCE','BALANCE') AND "financeUserId" <> "approverUserId" AND "attemptCount" >= 0
      AND length(trim("idempotencyKey")) > 0
      AND (("status" = 'QUEUED' AND "blockedCode" IS NULL AND "invoiceId" IS NULL AND "completedAt" IS NULL)
        OR ("status" = 'COMPLETED' AND "blockedCode" IS NULL AND "invoiceId" IS NOT NULL AND "completedAt" IS NOT NULL)
        OR ("status" IN ('AUTHORIZATION_BLOCKED','BLOCKED','DEAD_LETTER') AND length(trim("blockedCode")) > 0
            AND "invoiceId" IS NULL AND "completedAt" IS NOT NULL))
    )
);
CREATE UNIQUE INDEX "FeeInvoiceDraftOperation_firmId_id_key" ON "FeeInvoiceDraftOperation"("firmId", "id");
CREATE UNIQUE INDEX "FeeInvoiceDraftOperation_idempotency_key" ON "FeeInvoiceDraftOperation"("firmId", "idempotencyKey");
CREATE INDEX "FeeInvoiceDraftOperation_milestone_idx" ON "FeeInvoiceDraftOperation"("firmId", "milestoneId");
CREATE INDEX "FeeInvoiceDraftOperation_queued_idx" ON "FeeInvoiceDraftOperation"("firmId", "createdAt", "id") WHERE "status" = 'QUEUED';
ALTER TABLE "FeeInvoiceDraftOperation" ADD CONSTRAINT "FeeInvoiceDraftOperation_agreement_fkey" FOREIGN KEY ("firmId", "agreementId") REFERENCES "EngagementFeeAgreement"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "FeeInvoiceDraftOperation" ADD CONSTRAINT "FeeInvoiceDraftOperation_milestone_fkey" FOREIGN KEY ("firmId", "milestoneId") REFERENCES "FeeMilestone"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "FeeInvoiceDraftOperation" ADD CONSTRAINT "FeeInvoiceDraftOperation_client_fkey" FOREIGN KEY ("firmId", "clientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "FeeInvoiceDraftOperation" ADD CONSTRAINT "FeeInvoiceDraftOperation_invoice_fkey" FOREIGN KEY ("firmId", "invoiceId") REFERENCES "BillingInvoice"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "FeeInvoiceDraftOperation" ADD CONSTRAINT "FeeInvoiceDraftOperation_finance_fkey" FOREIGN KEY ("financeUserId") REFERENCES "User"("id") ON DELETE RESTRICT;
ALTER TABLE "FeeInvoiceDraftOperation" ADD CONSTRAINT "FeeInvoiceDraftOperation_approver_fkey" FOREIGN KEY ("approverUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

-- An operation's identity never changes; it leaves QUEUED once and is retained.
CREATE FUNCTION guard_fee_invoice_draft_operation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Fee invoice draft operations are retained'; END IF;
  IF OLD."status" <> 'QUEUED' OR NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."clientId" <> OLD."clientId"
     OR NEW."engagementId" IS DISTINCT FROM OLD."engagementId" OR NEW."agreementId" <> OLD."agreementId"
     OR NEW."milestoneId" <> OLD."milestoneId" OR NEW."kind" <> OLD."kind" OR NEW."financeUserId" <> OLD."financeUserId"
     OR NEW."approverUserId" <> OLD."approverUserId" OR NEW."idempotencyKey" <> OLD."idempotencyKey"
     OR NEW."createdAt" <> OLD."createdAt" OR NEW."attemptCount" < OLD."attemptCount" THEN
    RAISE EXCEPTION 'A fee invoice draft operation leaves QUEUED once and its identity never changes';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER fee_invoice_draft_operation_guard BEFORE UPDATE OR DELETE ON "FeeInvoiceDraftOperation"
FOR EACH ROW EXECUTE FUNCTION guard_fee_invoice_draft_operation();

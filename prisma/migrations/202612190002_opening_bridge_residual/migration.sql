-- AC-16: a roll-forward may open with a documented residual. Preserve the exact residual and
-- its review state; reconciling it is an independent review action, not a reason to refuse the
-- roll-forward itself. Existing receipts were created while the amounts had to be equal.

ALTER TABLE "ClientPeriodRollforwardReceipt"
  DROP CONSTRAINT "ClientPeriodRollforwardReceipt_check";

ALTER TABLE "ClientPeriodRollforwardReceipt"
  ADD COLUMN "residual" numeric(20, 6) NOT NULL DEFAULT 0,
  ADD COLUMN "status" varchar(20) NOT NULL DEFAULT 'RECONCILED';

ALTER TABLE "ClientPeriodRollforwardReceipt"
  ALTER COLUMN "residual" DROP DEFAULT,
  ALTER COLUMN "status" DROP DEFAULT,
  ADD CONSTRAINT "client_rollforward_residual_chk" CHECK ("residual" = "currentOpening" - "priorClosing"),
  ADD CONSTRAINT "client_rollforward_status_chk" CHECK ("status" IN ('RECONCILED', 'UNEXPLAINED') AND ("status" = 'RECONCILED') = ("residual" = 0));

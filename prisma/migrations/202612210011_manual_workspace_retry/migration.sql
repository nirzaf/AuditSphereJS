-- Manual requests may precede activation and have no background operation.
ALTER TABLE "ClientWorkspace" ADD COLUMN "manualRetryAt" timestamptz(6);

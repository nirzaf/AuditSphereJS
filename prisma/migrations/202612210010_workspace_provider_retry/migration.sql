-- Keep the provider's not-before time independent of the worker's claim timestamp.
ALTER TABLE background_operations ADD COLUMN "providerRetryAt" timestamptz(6),
  ADD CONSTRAINT workspace_provider_retry_scope CHECK (
    "providerRetryAt" IS NULL OR
    (type = 'ProvisionEngagementWorkspace.v1' AND state IN ('QUEUED', 'FAILED', 'CANCELLED'))
  );

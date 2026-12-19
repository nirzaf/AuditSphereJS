BEGIN;

-- AC-17: append-only disposition records for client audit adjustment journals:
--   1. INCORPORATED_IN_PUBLICATION: marks a posted adjustment already reflected in a revised
--      published trial balance so adjustedBalances excludes it and never double-counts it.
--   2. MANAGEMENT_REFUSED: records management's refusal reason and the auditor's conclusion
--      for a draft unadjusted difference; blocks subsequent posting and feeds the unadjusted
--      differences schedule.
CREATE TABLE "AdjustmentJournalDisposition" (
  id uuid PRIMARY KEY CHECK (id <> '00000000-0000-0000-0000-000000000000'),
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "journalId" uuid NOT NULL,
  kind varchar(40) NOT NULL CHECK (kind IN ('INCORPORATED_IN_PUBLICATION', 'MANAGEMENT_REFUSED')),
  "publicationId" uuid,
  "managementReason" varchar(2000),
  "auditConclusion" varchar(2000) NOT NULL CHECK ("auditConclusion" ~ '[^[:space:]]' AND "auditConclusion" !~ '^[[:space:]]|[[:space:]]$'),
  "recordedBy" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "recordedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT "adj_journal_disposition_kind_key" UNIQUE ("firmId", "clientId", "engagementId", "journalId", kind),
  CONSTRAINT "adj_journal_disposition_journal_fk" FOREIGN KEY ("firmId", "clientId", "engagementId", "journalId")
    REFERENCES "AdjustmentJournal"("firmId", "clientId", "engagementId", id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "adj_journal_disposition_pub_fk" FOREIGN KEY ("firmId", "clientId", "engagementId", "publicationId")
    REFERENCES "BalancePublication"("firmId", "clientId", "engagementId", id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "adj_journal_disposition_incorporated_check" CHECK (
    kind <> 'INCORPORATED_IN_PUBLICATION' OR "publicationId" IS NOT NULL
  ),
  CONSTRAINT "adj_journal_disposition_refused_check" CHECK (
    kind <> 'MANAGEMENT_REFUSED'
    OR ("publicationId" IS NULL AND "managementReason" IS NOT NULL AND "managementReason" ~ '[^[:space:]]' AND "managementReason" !~ '^[[:space:]]|[[:space:]]$')
  )
);

CREATE INDEX "adj_journal_disposition_lookup_idx"
  ON "AdjustmentJournalDisposition" ("firmId", "clientId", "engagementId", kind, "recordedAt");

CREATE TRIGGER adjustment_journal_disposition_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "AdjustmentJournalDisposition"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

DO $adj_journal_disposition_grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_api') THEN
    GRANT SELECT, INSERT ON "AdjustmentJournalDisposition" TO auditsphere_api;
  END IF;
END;
$adj_journal_disposition_grants$;

COMMIT;

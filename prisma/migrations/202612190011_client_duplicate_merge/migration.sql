BEGIN;

-- AC-50: append-only duplicate client / profile merge proposal and independent approval log.
-- Source client, engagements, contacts, proposals and audit history remain intact under
-- sourceClientId; approval marks the source client status = 'ARCHIVED' (reusing existing
-- status <> 'ARCHIVED' write guards) and advances inputGeneration on both records so stale
CREATE TABLE "ClientDuplicateMerge" (
  id uuid PRIMARY KEY CHECK (id <> '00000000-0000-0000-0000-000000000000'),
  "firmId" uuid NOT NULL REFERENCES "Firm"(id) ON DELETE RESTRICT,
  "mergeGroupId" uuid NOT NULL CHECK ("mergeGroupId" <> '00000000-0000-0000-0000-000000000000'),
  revision integer NOT NULL CHECK (revision > 0),
  "sourceClientId" uuid NOT NULL,
  "targetClientId" uuid NOT NULL,
  status varchar(24) NOT NULL CHECK (status IN ('PROPOSED', 'APPROVED_MERGED', 'REJECTED')),
  "proposedBy" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "decidedBy" uuid REFERENCES "User"(id) ON DELETE RESTRICT,
  reason varchar(2000) NOT NULL CHECK (reason ~ '[^[:space:]]' AND reason !~ '^[[:space:]]|[[:space:]]$'),
  rationale varchar(2000),
  "sourceSnapshotJson" jsonb NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT "client_dup_merge_distinct_clients_check" CHECK ("sourceClientId" <> "targetClientId"),
  CONSTRAINT "client_dup_merge_group_revision_key" UNIQUE ("firmId", "mergeGroupId", revision),
  CONSTRAINT "client_dup_merge_source_fk" FOREIGN KEY ("firmId", "sourceClientId")
    REFERENCES "Client"("firmId", id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "client_dup_merge_target_fk" FOREIGN KEY ("firmId", "targetClientId")
    REFERENCES "Client"("firmId", id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "client_dup_merge_decision_check" CHECK (
    status NOT IN ('APPROVED_MERGED', 'REJECTED')
    OR ("decidedBy" IS NOT NULL AND "decidedBy" <> "proposedBy" AND rationale IS NOT NULL AND rationale ~ '[^[:space:]]' AND rationale !~ '^[[:space:]]|[[:space:]]$')
  )
);

CREATE UNIQUE INDEX "client_duplicate_merge_source_committed_key"
  ON "ClientDuplicateMerge" ("firmId", "sourceClientId")
  WHERE status = 'APPROVED_MERGED';

CREATE INDEX "client_duplicate_merge_target_idx"
  ON "ClientDuplicateMerge" ("firmId", "targetClientId", status, "createdAt");

CREATE TRIGGER client_duplicate_merge_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "ClientDuplicateMerge"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

DO $client_duplicate_merge_grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_api') THEN
    GRANT SELECT, INSERT ON "ClientDuplicateMerge" TO auditsphere_api;
  END IF;
END;
$client_duplicate_merge_grants$;

COMMIT;

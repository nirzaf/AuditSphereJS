BEGIN;

-- AC-23: append-only confirmation response reliability, difference review, and non-critical
-- alternative-procedure evidence linked to NativeManualConfirmationCase.
CREATE TABLE "NativeConfirmationResponseReview" (
  id uuid PRIMARY KEY CHECK (id <> '00000000-0000-0000-0000-000000000000'),
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "caseId" uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  outcome varchar(40) NOT NULL CHECK (
    outcome IN (
      'NO_RESPONSE',
      'RETURNED_RELIABLE',
      'RETURNED_UNRELIABLE',
      'DIFFERENCE_REVIEWED',
      'ALTERNATIVE_PROCEDURES_REVIEWED'
    )
  ),
  reliable boolean NOT NULL,
  "confirmedAmount" numeric(19,6),
  "differenceAmount" numeric(19,6),
  "alternativeEvidenceRef" varchar(500),
  rationale varchar(2000) NOT NULL CHECK (rationale ~ '[^[:space:]]' AND rationale !~ '^[[:space:]]|[[:space:]]$'),
  "preparerId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "reviewerId" uuid REFERENCES "User"(id) ON DELETE RESTRICT,
  "recordedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT "native_confirmation_response_review_revision_key" UNIQUE ("firmId","clientId","engagementId","caseId",revision),
  CONSTRAINT "native_confirmation_response_review_case_fk" FOREIGN KEY ("firmId","clientId","engagementId","caseId")
    REFERENCES "NativeManualConfirmationCase"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "native_confirmation_response_review_independent_check" CHECK (
    outcome NOT IN ('RETURNED_RELIABLE','DIFFERENCE_REVIEWED','ALTERNATIVE_PROCEDURES_REVIEWED')
    OR ("reviewerId" IS NOT NULL AND "reviewerId" <> "preparerId")
  ),
  CONSTRAINT "native_confirmation_response_review_alternative_ref_check" CHECK (
    outcome <> 'ALTERNATIVE_PROCEDURES_REVIEWED'
    OR ("alternativeEvidenceRef" IS NOT NULL AND "alternativeEvidenceRef" ~ '[^[:space:]]')
  )
);

CREATE INDEX "native_confirmation_response_review_lookup_idx"
  ON "NativeConfirmationResponseReview" ("firmId","clientId","engagementId","caseId",revision);

CREATE TRIGGER native_confirmation_response_review_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeConfirmationResponseReview"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

DO $native_confirmation_response_review_grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_api') THEN
    GRANT SELECT, INSERT ON "NativeConfirmationResponseReview" TO auditsphere_api;
  END IF;
END;
$native_confirmation_response_review_grants$;

COMMIT;

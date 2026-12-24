-- The documents that the client receives with a release, as they were on that day (docs/parity D-P104).
BEGIN;
CREATE TABLE "AuditReleaseDocument" (
 "releaseId" uuid NOT NULL,
 ordinal integer NOT NULL CHECK (ordinal BETWEEN 1 AND 20),
 "firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "fileName" varchar(120) NOT NULL CHECK ("fileName"~'^[a-z0-9][a-z0-9-]*\.(pdf|docx)$'),
 sha256 char(64) NOT NULL CHECK (sha256~'^[a-f0-9]{64}$'),
 content bytea NOT NULL CHECK (octet_length(content)>0),
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY ("releaseId",ordinal),
 CONSTRAINT audit_release_document_name_key UNIQUE ("releaseId","fileName"),
 CONSTRAINT audit_release_document_release_fkey FOREIGN KEY ("firmId","clientId","engagementId","releaseId")
  REFERENCES "AuditDeliverableRelease"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 CONSTRAINT audit_release_document_bytes CHECK (sha256=encode(sha256(content),'hex'))
);
CREATE TRIGGER audit_release_document_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "AuditReleaseDocument"
 FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_transition_mutation();
CREATE TRIGGER closed_file_read_only BEFORE INSERT OR UPDATE OR DELETE ON "AuditReleaseDocument"
 FOR EACH ROW EXECUTE FUNCTION public.refuse_closed_file_change();
COMMIT;

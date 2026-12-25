-- A finding, and so a point of the management letter, names the exact version of the working paper behind it.
BEGIN;
CREATE TABLE "AuditFindingPaper" (
 id uuid PRIMARY KEY,
 "firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"findingId" uuid NOT NULL,
 "procedureId" uuid NOT NULL,revision integer NOT NULL,
 "linkedBy" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
 "linkedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT audit_finding_paper_finding_fkey FOREIGN KEY ("firmId","clientId","engagementId","findingId")
  REFERENCES "NativeAuditFinding"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 CONSTRAINT audit_finding_paper_procedure_fkey FOREIGN KEY ("firmId","clientId","engagementId","procedureId")
  REFERENCES "AuditWorkprogramProcedure"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 CONSTRAINT audit_finding_paper_version_fkey FOREIGN KEY ("procedureId",revision)
  REFERENCES "AuditWorkprogramProcedureEvent"("procedureId",revision) ON DELETE RESTRICT,
 CONSTRAINT audit_finding_paper_once UNIQUE ("findingId","procedureId",revision)
);
CREATE INDEX audit_finding_paper_engagement ON "AuditFindingPaper" ("firmId","clientId","engagementId","findingId");
CREATE TRIGGER audit_finding_paper_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "AuditFindingPaper" FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_transition_mutation();
CREATE TRIGGER closed_file_read_only BEFORE INSERT OR UPDATE OR DELETE ON "AuditFindingPaper" FOR EACH ROW EXECUTE FUNCTION public.refuse_closed_file_change();
COMMIT;

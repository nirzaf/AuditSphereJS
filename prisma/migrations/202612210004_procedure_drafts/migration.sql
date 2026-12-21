-- Private working text is separate from submitted, append-only procedure events.
CREATE TABLE "AuditProcedureDraft" (
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "procedureId" uuid NOT NULL,
  "ownerUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  "baseRevision" integer NOT NULL CHECK ("baseRevision" >= 0),
  version integer NOT NULL CHECK (version > 0),
  "workPerformed" varchar(8000) NOT NULL,
  "referenceText" varchar(14000) NOT NULL,
  conclusion varchar(4000) NOT NULL,
  notes varchar(4000) NOT NULL,
  PRIMARY KEY ("procedureId", "ownerUserId", "baseRevision"),
  CONSTRAINT procedure_draft_scope_fk FOREIGN KEY ("firmId", "clientId", "engagementId", "procedureId")
    REFERENCES "AuditWorkprogramProcedure"("firmId", "clientId", "engagementId", id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  CHECK (notes = '' OR ("workPerformed" = '' AND "referenceText" = '' AND conclusion = ''))
);

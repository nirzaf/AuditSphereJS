-- Historical catalogue and custom steps have no recorded assertion or reason.
ALTER TABLE "AuditWorkprogramProcedure"
  ADD COLUMN assertion varchar(250),
  ADD COLUMN "additionReason" varchar(2000),
  ADD CONSTRAINT custom_procedure_context CHECK (
    (assertion IS NULL AND "additionReason" IS NULL) OR
    ("isAdHoc" AND assertion IS NOT NULL AND "additionReason" IS NOT NULL
      AND length(btrim(assertion)) > 0 AND length(btrim("additionReason")) >= 10)
  );

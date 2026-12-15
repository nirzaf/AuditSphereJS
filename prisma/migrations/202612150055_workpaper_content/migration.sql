BEGIN;
CREATE TABLE "RetainedWorkpaperContent" (
  "workpaperId" UUID PRIMARY KEY REFERENCES "RetainedWorkpaper"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  "policyGeneration" BIGINT NOT NULL CHECK ("policyGeneration" > 0),
  record JSONB NOT NULL CHECK (jsonb_typeof(record) = 'object')
);
CREATE TABLE "RetainedWorkpaperDraft" (
  "workpaperId" UUID NOT NULL REFERENCES "RetainedWorkpaperContent"("workpaperId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  "ownerUserId" UUID NOT NULL,
  record JSONB NOT NULL CHECK (jsonb_typeof(record) = 'object'),
  PRIMARY KEY ("workpaperId", "ownerUserId")
);
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "RetainedWorkpaperContent" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "RetainedWorkpaperDraft" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;

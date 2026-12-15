BEGIN;
CREATE TABLE "WorkpaperCommand" (
  sequence BIGINT NOT NULL,
  "workpaperId" UUID NOT NULL REFERENCES "RetainedWorkpaperContent"("workpaperId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  "firmId" UUID NOT NULL,
  "actorId" UUID NOT NULL,
  "actorEpoch" TEXT NOT NULL,
  "requestId" UUID NOT NULL,
  "requestHash" CHAR(64) NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('SAVE_DRAFT','DISCARD_DRAFT','SUBMIT')),
  draft JSONB NOT NULL,
  submission JSONB,
  receipt JSONB NOT NULL,
  PRIMARY KEY ("workpaperId", sequence),
  CHECK (sequence > 0 AND (action = 'SUBMIT') = (submission IS NOT NULL))
);
CREATE UNIQUE INDEX "WorkpaperCommand_firmId_actorId_requestId_key" ON "WorkpaperCommand"("firmId","actorId","requestId");
CREATE INDEX "WorkpaperCommand_workpaperId_actorId_sequence_idx" ON "WorkpaperCommand"("workpaperId","actorId",sequence);
CREATE UNIQUE INDEX one_workpaper_submission ON "WorkpaperCommand"("workpaperId") WHERE action='SUBMIT';
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "WorkpaperCommand" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;

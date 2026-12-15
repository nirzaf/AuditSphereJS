BEGIN;
CREATE TABLE "PlanningReceipt" (
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL,
  "actorId" uuid NOT NULL, "actorEpoch" text NOT NULL, "requestId" uuid NOT NULL,
  "requestHash" char(64) NOT NULL CHECK ("requestHash" ~ '^[0-9a-f]{64}$'),
  action text NOT NULL CHECK (action IN ('ROUND_MATERIALITY','APPROVE_MATERIALITY')),
  receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt) = 'object'),
  PRIMARY KEY ("firmId","actorId","requestId"),
  FOREIGN KEY ("firmId","clientId","engagementId") REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT
);
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "PlanningReceipt"
FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;

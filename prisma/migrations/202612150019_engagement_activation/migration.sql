-- Partner activation is one retained event per scoped engagement. No historical activation is inferred.
CREATE UNIQUE INDEX activation_decision_identity ON "ClientAcceptanceDecision" ("firmId", "clientId", id);
CREATE TABLE "EngagementActivation" (
  id uuid PRIMARY KEY, "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL UNIQUE,
  "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "actorGeneration" varchar(19) NOT NULL, "requestId" uuid NOT NULL, "requestHash" char(64) NOT NULL,
  "reviewBasis" char(64) NOT NULL, "acceptanceDecisionId" uuid NOT NULL, "acceptancePath" text NOT NULL,
  "clientGeneration" bigint NOT NULL, "engagementGeneration" integer NOT NULL, "resultGeneration" integer NOT NULL,
  "activatedAt" timestamptz(3) NOT NULL, evidence jsonb NOT NULL,
  UNIQUE ("firmId","actorId","requestId"),
  FOREIGN KEY ("firmId","clientId","engagementId") REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT activation_decision_scope FOREIGN KEY ("firmId","clientId","acceptanceDecisionId")
    REFERENCES "ClientAcceptanceDecision"("firmId","clientId",id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CHECK ("engagementGeneration" > 0 AND "resultGeneration" = "engagementGeneration" + 1 AND "clientGeneration" > 0),
  CHECK ("requestHash" ~ '^[0-9a-f]{64}$' AND "reviewBasis" ~ '^[0-9a-f]{64}$'),
  CHECK ("acceptancePath" IN ('NEW_CLIENT','CONTINUANCE') AND jsonb_typeof(evidence) = 'object')
);
CREATE TRIGGER activation_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "EngagementActivation"
FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

CREATE TABLE "EngagementHold" (
  id uuid PRIMARY KEY, "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL,
  kind text NOT NULL, reason text NOT NULL, "createdAt" timestamptz(3) NOT NULL, "releasedAt" timestamptz(3),
  FOREIGN KEY ("firmId","clientId","engagementId") REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CHECK ("releasedAt" IS NULL OR "releasedAt" >= "createdAt")
);
CREATE INDEX "EngagementHold_firmId_engagementId_createdAt_idx" ON "EngagementHold"("firmId","engagementId","createdAt");

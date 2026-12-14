-- Requests for a service outside the supported catalogue, raised from a qualified lead, and one
-- final independent review of each (source UnlistedServiceRouteRequest and UnlistedServiceRouteDecision).
-- Both are retained records: a trigger refuses update and delete.
CREATE TABLE "UnlistedServiceRouteRequest" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "leadId" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "requestSha256" CHAR(64) NOT NULL,
    "requestedServiceName" VARCHAR(100) NOT NULL,
    "serviceSummary" VARCHAR(4000) NOT NULL,
    "prospectiveLegalName" VARCHAR(300) NOT NULL,
    "prospectiveRegistrationNumber" VARCHAR(64),
    "prospectiveJurisdiction" VARCHAR(100),
    "entityScope" VARCHAR(10000) NOT NULL,
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "submittedByUserId" UUID NOT NULL,
    "submittedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UnlistedServiceRouteRequest_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "UnlistedServiceRouteRequest_period_check" CHECK ("periodStart" <= "periodEnd"),
    CONSTRAINT "UnlistedServiceRouteRequest_hash_check" CHECK ("requestSha256" ~ '^[0-9a-f]{64}$')
);
CREATE UNIQUE INDEX "UnlistedServiceRouteRequest_firmId_requestId_key" ON "UnlistedServiceRouteRequest"("firmId", "requestId");
CREATE UNIQUE INDEX "UnlistedServiceRouteRequest_firmId_id_key" ON "UnlistedServiceRouteRequest"("firmId", "id");
CREATE INDEX "UnlistedServiceRouteRequest_lead_idx" ON "UnlistedServiceRouteRequest"("firmId", "leadId", "submittedAt" DESC, "id" DESC);
ALTER TABLE "UnlistedServiceRouteRequest" ADD CONSTRAINT "UnlistedServiceRouteRequest_lead_fkey" FOREIGN KEY ("firmId", "leadId") REFERENCES "Lead"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "UnlistedServiceRouteRequest" ADD CONSTRAINT "UnlistedServiceRouteRequest_submittedBy_fkey" FOREIGN KEY ("submittedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

CREATE TABLE "UnlistedServiceRouteDecision" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "serviceRouteRequestId" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "requestSha256" CHAR(64) NOT NULL,
    "decision" VARCHAR(30) NOT NULL,
    "rationale" VARCHAR(2000) NOT NULL,
    "decidedByUserId" UUID NOT NULL,
    "decidedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UnlistedServiceRouteDecision_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "UnlistedServiceRouteDecision_decision_check" CHECK ("decision" IN ('APPROVE_FOR_PROFILE', 'REJECT')),
    CONSTRAINT "UnlistedServiceRouteDecision_hash_check" CHECK ("requestSha256" ~ '^[0-9a-f]{64}$')
);
CREATE UNIQUE INDEX "UnlistedServiceRouteDecision_firmId_requestId_key" ON "UnlistedServiceRouteDecision"("firmId", "requestId");
-- One final disposition per request.
CREATE UNIQUE INDEX "UnlistedServiceRouteDecision_request_key" ON "UnlistedServiceRouteDecision"("firmId", "serviceRouteRequestId");
ALTER TABLE "UnlistedServiceRouteDecision" ADD CONSTRAINT "UnlistedServiceRouteDecision_request_fkey" FOREIGN KEY ("firmId", "serviceRouteRequestId") REFERENCES "UnlistedServiceRouteRequest"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "UnlistedServiceRouteDecision" ADD CONSTRAINT "UnlistedServiceRouteDecision_decidedBy_fkey" FOREIGN KEY ("decidedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

CREATE FUNCTION guard_unlisted_service_route_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Unlisted service requests and their reviews are retained records';
END;
$$;
CREATE TRIGGER unlisted_service_route_request_retained BEFORE UPDATE OR DELETE ON "UnlistedServiceRouteRequest"
FOR EACH ROW EXECUTE FUNCTION guard_unlisted_service_route_change();
CREATE TRIGGER unlisted_service_route_decision_retained BEFORE UPDATE OR DELETE ON "UnlistedServiceRouteDecision"
FOR EACH ROW EXECUTE FUNCTION guard_unlisted_service_route_change();

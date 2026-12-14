-- Lead workbench for the ported AuditSphere UI (source Lead owner, consent restrictions and
-- LeadActivityEvent). The UI's lead lifecycle is NEW, QUALIFIED, UNQUALIFIED and LOST; leads
-- recorded through the v1 API keep their PROFILED, PROPOSAL_ENTRY, REJECTED and CONVERTED states,
-- which the UI shows as NEW, QUALIFIED, UNQUALIFIED and QUALIFIED (decision D-P7).
-- The UI adds the in-person channel and its own lifecycle states beside the v1 states.
ALTER TABLE "Lead" DROP CONSTRAINT "Lead_source_check";
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_source_check" CHECK ("source" IN ('PHONE', 'WHATSAPP', 'EMAIL', 'WEB', 'REFERRAL', 'IN_PERSON'));
ALTER TABLE "Lead" DROP CONSTRAINT "Lead_status_check";
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_status_check" CHECK ("status" IN ('NEW', 'PROFILED', 'PROPOSAL_ENTRY', 'CONVERTED', 'REJECTED', 'QUALIFIED', 'UNQUALIFIED', 'LOST'));
ALTER TABLE "Lead" ADD COLUMN "ownerUserId" UUID;
ALTER TABLE "Lead" ADD COLUMN "consentRestrictions" TEXT;
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_firmId_id_key" UNIQUE ("firmId", "id");
CREATE INDEX "Lead_firmId_createdAt_idx" ON "Lead"("firmId", "createdAt" DESC, "id");

-- Append-only commercial activity for a lead. Optional fields are snapshots from the command that
-- produced the action; they never replace the current lead, opportunity, proposal or client.
CREATE TABLE "LeadActivity" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "leadId" UUID NOT NULL,
    "action" VARCHAR(64) NOT NULL,
    "occurredAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorUserId" UUID,
    "fromState" VARCHAR(40),
    "toState" VARCHAR(40),
    "sourceChannel" VARCHAR(40),
    "ownerUserId" UUID,
    "opportunityId" UUID,
    "serviceRoute" VARCHAR(100),
    "proposalId" UUID,
    "proposalRevision" BIGINT,
    "clientId" UUID,
    CONSTRAINT "LeadActivity_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "LeadActivity_action_check" CHECK ("action" IN ('LEAD_CREATED', 'LEAD_QUALIFIED', 'OPPORTUNITY_CREATED',
      'PROPOSAL_REVISION_CREATED', 'PROPOSAL_REVIEWED', 'PROPOSAL_MARKED_SENT', 'PROPOSAL_ACCEPTED', 'PROPOSAL_DECLINED', 'CLIENT_CONVERSION_LINKED'))
);
CREATE INDEX "LeadActivity_firmId_leadId_occurredAt_idx" ON "LeadActivity"("firmId", "leadId", "occurredAt" DESC, "id" DESC);
ALTER TABLE "LeadActivity" ADD CONSTRAINT "LeadActivity_lead_fkey" FOREIGN KEY ("firmId", "leadId") REFERENCES "Lead"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LeadActivity" ADD CONSTRAINT "LeadActivity_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

CREATE FUNCTION guard_lead_activity_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Lead activity is append-only';
END;
$$;
CREATE TRIGGER lead_activity_append_only BEFORE UPDATE OR DELETE ON "LeadActivity"
FOR EACH ROW EXECUTE FUNCTION guard_lead_activity_change();

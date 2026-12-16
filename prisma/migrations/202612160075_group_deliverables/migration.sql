BEGIN;
-- CreateTable
CREATE TABLE "GroupDeliverable" (
    "id" UUID NOT NULL,
    "scopeId" UUID NOT NULL,
    "runId" UUID NOT NULL,
    "runHash" CHAR(64) NOT NULL,
    "deliverableSha256" CHAR(64) NOT NULL,
    "deliverableJson" TEXT NOT NULL,
    "requestKey" UUID NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "GroupDeliverable_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GroupDeliveryAction" (
    "deliverableId" UUID NOT NULL,
    "scopeId" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "requestKey" UUID NOT NULL,
    "detail" TEXT NOT NULL,
    "actorId" UUID NOT NULL,
    "decidedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GroupDeliveryAction_pkey" PRIMARY KEY ("deliverableId","action")
);

-- CreateIndex
CREATE INDEX "GroupDeliverable_scopeId_createdAt_id_idx" ON "GroupDeliverable"("scopeId", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "GroupDeliverable_scopeId_requestKey_key" ON "GroupDeliverable"("scopeId", "requestKey");

-- CreateIndex
CREATE INDEX "GroupDeliveryAction_scopeId_action_decidedAt_deliverableId_idx" ON "GroupDeliveryAction"("scopeId", "action", "decidedAt" DESC, "deliverableId" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "GroupDeliveryAction_scopeId_action_requestKey_key" ON "GroupDeliveryAction"("scopeId", "action", "requestKey");

-- AddForeignKey
ALTER TABLE "GroupDeliverable" ADD CONSTRAINT "GroupDeliverable_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ConsolidationRun"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "GroupDeliverable" ADD CONSTRAINT "GroupDeliverable_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupDeliveryAction" ADD CONSTRAINT "GroupDeliveryAction_deliverableId_fkey" FOREIGN KEY ("deliverableId") REFERENCES "GroupDeliverable"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "GroupDeliveryAction" ADD CONSTRAINT "GroupDeliveryAction_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "GroupDeliverable" ADD CONSTRAINT valid_payload CHECK (
  "deliverableSha256" = encode(sha256(convert_to("deliverableJson",'UTF8')), 'hex')
  AND ("deliverableJson"::jsonb @> jsonb_build_object('formatVersion','GROUP_DELIVERABLE_V1',
    'scopeVersionId',"scopeId",'runId',"runId",'runHash',"runHash",'builtByUserId',"createdByUserId"))
  AND "runHash" = encode(sha256(convert_to("deliverableJson"::jsonb->>'inputManifest','UTF8')), 'hex')
  AND jsonb_typeof("deliverableJson"::jsonb->'inputManifest') IS NOT DISTINCT FROM 'string');
ALTER TABLE "GroupDeliveryAction" ADD CONSTRAINT valid_action CHECK (
  length(btrim(detail)) BETWEEN 1 AND CASE action WHEN 'ISSUE' THEN 100 WHEN 'ARCHIVE' THEN 2000 ELSE 0 END);

CREATE FUNCTION validate_group_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE maker uuid;
BEGIN
  IF TG_TABLE_NAME = 'GroupDeliverable' THEN
    PERFORM lock_current_perimeter(NEW."scopeId");
    IF NOT EXISTS (SELECT FROM "ConsolidationRun" r JOIN "RunApproval" a ON a."runId" = r.id
      WHERE r.id = NEW."runId" AND r."scopeId" = NEW."scopeId" AND r."runHash" = NEW."runHash"
        AND r."inputManifest" = NEW."deliverableJson"::jsonb->>'inputManifest')
      THEN RAISE EXCEPTION 'Approved run required'; END IF;
  ELSE
    SELECT r."createdByUserId" INTO maker FROM "GroupDeliverable" d JOIN "ConsolidationRun" r ON r.id = d."runId"
      WHERE d.id = NEW."deliverableId" AND d."scopeId" = NEW."scopeId";
    IF maker IS NULL THEN RAISE EXCEPTION 'Invalid deliverable scope'; END IF;
    IF NEW.action = 'ISSUE' THEN
      PERFORM lock_current_perimeter(NEW."scopeId");
      IF maker = NEW."actorId" THEN RAISE EXCEPTION 'Independent issuer required'; END IF;
    ELSIF NOT EXISTS (SELECT FROM "GroupDeliveryAction" WHERE "deliverableId" = NEW."deliverableId" AND action = 'ISSUE')
      THEN RAISE EXCEPTION 'Issue before archive'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER validate_delivery BEFORE INSERT ON "GroupDeliverable" FOR EACH ROW EXECUTE FUNCTION validate_group_delivery();
CREATE TRIGGER validate_action BEFORE INSERT ON "GroupDeliveryAction" FOR EACH ROW EXECUTE FUNCTION validate_group_delivery();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "GroupDeliverable" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "GroupDeliveryAction" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;

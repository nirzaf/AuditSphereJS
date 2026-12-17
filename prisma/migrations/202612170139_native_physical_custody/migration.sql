BEGIN;
ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
  'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE',
  'TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE','RISK_MANAGE','RISK_PARTNER_CLEAR',
  'REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND',
  'COMMERCIAL_MANAGE','PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD',
  'TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
  'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE','CONSOLIDATION_CREATE','ADJUSTMENT_MANAGEMENT_EVIDENCE','ANALYTICAL_PREPARATION','JOURNAL_RISK_ANALYZE','JOURNAL_RISK_RECORD','NATIVE_BOOKKEEPING_PROFILE','COUNTERPARTY_MANAGE','COUNTERPARTY_REVIEW','NATIVE_ACCOUNT_ROLE_MANAGE','NATIVE_ACCOUNT_ROLE_REVIEW','NATIVE_PERIOD_MANAGE','NATIVE_OPERATIONAL_JOURNAL_DRAFT','NATIVE_OPERATIONAL_JOURNAL_REVIEW','NATIVE_OPERATIONAL_JOURNAL_POST','NATIVE_OPERATIONAL_JOURNAL_REVERSE','NATIVE_OPERATIONAL_OPENING_PREPARE','NATIVE_OPERATIONAL_OPENING_APPROVE','NATIVE_INVOICE_DRAFT','NATIVE_INVOICE_SUBMIT','NATIVE_INVOICE_REVIEW','NATIVE_INVOICE_APPROVE','NATIVE_OPEN_ITEM_READ','NATIVE_FINDING_RESPOND','NATIVE_FINDING_DESIGNATE','NATIVE_POPULATION_REGISTER','NATIVE_CONFIRMATION_PREPARE','NATIVE_CONFIRMATION_APPROVE','NATIVE_CONFIRMATION_CRITICALITY','NATIVE_PHYSICAL_CUSTODY'
));

-- A descriptive, staff-only paper file register. It has no procedure, upload, evidence-approval or distribution path.
CREATE TABLE "NativePhysicalItem" (
 id uuid PRIMARY KEY CHECK (id<>'00000000-0000-0000-0000-000000000000'),
 "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL, "activationId" uuid NOT NULL,
 "engagementVersion" integer NOT NULL CHECK ("engagementVersion">0), "inputGeneration" bigint NOT NULL CHECK ("inputGeneration">0),
 "createdByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
 "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
 "fileIndex" varchar(40) COLLATE "C" NOT NULL CHECK ("fileIndex" COLLATE "C" ~ '^[ -~]{1,40}$'
  AND "fileIndex"=upper("fileIndex" COLLATE "C") AND "fileIndex"=btrim("fileIndex") AND "fileIndex"<>''),
 "boxReference" varchar(40) NOT NULL CHECK ("boxReference" ~ '[^[:space:]]' AND "boxReference" !~ '^[[:space:]]|[[:space:]]$'),
 description text NOT NULL CHECK (length(description) BETWEEN 1 AND 4000 AND description ~ '[^[:space:]]' AND description !~ '^[[:space:]]|[[:space:]]$'),
 "initialLocation" varchar(500) NOT NULL CHECK ("initialLocation" ~ '[^[:space:]]' AND "initialLocation" !~ '^[[:space:]]|[[:space:]]$'),
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_physical_item_exact_scope_key UNIQUE ("firmId","clientId","engagementId",id,"activationId"),
 CONSTRAINT native_physical_item_index_key UNIQUE ("firmId","clientId","engagementId","fileIndex"),
 CONSTRAINT native_physical_item_engagement_fk FOREIGN KEY ("firmId","clientId","engagementId") REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT,
 CONSTRAINT native_physical_item_activation_fk FOREIGN KEY ("firmId","clientId","engagementId","activationId")
  REFERENCES "EngagementActivation"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);
CREATE TABLE "NativePhysicalMovement" (
 id uuid PRIMARY KEY CHECK (id<>'00000000-0000-0000-0000-000000000000'),
 "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL, "itemId" uuid NOT NULL, "activationId" uuid NOT NULL,
 "engagementVersion" integer NOT NULL CHECK ("engagementVersion">0), "inputGeneration" bigint NOT NULL CHECK ("inputGeneration">0),
 "movedByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
 "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
 action varchar(10) NOT NULL CHECK (action IN ('REGISTER','MOVE')),
 "expectedRevision" bigint NOT NULL CHECK ("expectedRevision" BETWEEN 0 AND 9223372036854775806),
 "fromLocation" varchar(500), "toLocation" varchar(500) NOT NULL CHECK ("toLocation" ~ '[^[:space:]]' AND "toLocation" !~ '^[[:space:]]|[[:space:]]$'),
 revision bigint NOT NULL DEFAULT 0 CHECK (revision>0 AND revision-1="expectedRevision"),
 reason varchar(100) NOT NULL DEFAULT '',
 "movedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CHECK ((action='REGISTER' AND revision=1 AND "fromLocation" IS NULL AND reason='Registered')
 OR (action='MOVE' AND revision>1 AND "fromLocation" IS NOT NULL AND "fromLocation"<>"toLocation" AND reason='Moved from the fieldwork page')),
 CONSTRAINT native_physical_item_movement_revision_key UNIQUE ("firmId","clientId","engagementId","itemId",revision),
 CONSTRAINT native_physical_movement_item_fk FOREIGN KEY ("firmId","clientId","engagementId","itemId","activationId")
  REFERENCES "NativePhysicalItem"("firmId","clientId","engagementId",id,"activationId") ON DELETE RESTRICT
);

CREATE TRIGGER native_physical_item_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativePhysicalItem"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER native_physical_movement_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativePhysicalMovement"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

CREATE FUNCTION lock_native_physical_custody(p_firm uuid,p_client uuid,p_engagement uuid,p_actor uuid,p_epoch bigint)
 RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE permission text; at_time timestamptz; ctx jsonb;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' THEN
  RAISE EXCEPTION 'Physical custody requires a fresh locked basis' USING ERRCODE='23514'; END IF;
 PERFORM public.native_audit_finding_context(p_firm,p_client,p_engagement,p_actor,p_epoch);
 PERFORM id FROM public."Firm" WHERE id=p_firm FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Physical custody scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Client" WHERE ("firmId",id)=(p_firm,p_client) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Physical custody scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Engagement" WHERE ("firmId","clientId",id)=(p_firm,p_client,p_engagement) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Physical custody scope denied' USING ERRCODE='42501'; END IF;
 at_time:=clock_timestamp();
 PERFORM u.id FROM public."User" u JOIN public."Membership" m ON m."userId"=u.id AND m.role=u.role
 WHERE u.id=p_actor AND u.active AND u.role IN ('PREPARER','REVIEWER','APPROVER')
 AND (m."firmId",m."clientId",m."engagementId")=(p_firm,p_client,p_engagement) FOR SHARE OF u,m;
 IF NOT FOUND THEN RAISE EXCEPTION 'Physical custody scope denied' USING ERRCODE='42501'; END IF;
 FOREACH permission IN ARRAY ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','NATIVE_PHYSICAL_CUSTODY'] LOOP
  PERFORM g.id FROM public."RoleGrant" g WHERE g."userId"=p_actor AND g.capability=permission AND g."firmId"=p_firm
  AND (g."clientId"=p_client OR (g."clientId" IS NULL AND g."engagementId" IS NULL))
  AND (g."engagementId" IS NULL OR g."engagementId"=p_engagement)
  AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
  ORDER BY g.id LIMIT 1 FOR SHARE OF g;
  IF NOT FOUND THEN RAISE EXCEPTION 'Physical custody action authority denied' USING ERRCODE='42501'; END IF;
 END LOOP;
 ctx:=public.native_audit_finding_context(p_firm,p_client,p_engagement,p_actor,p_epoch);
 IF ctx->'professionalWorkBlocked' IS DISTINCT FROM 'false'::jsonb THEN
  RAISE EXCEPTION 'Physical custody work is blocked on this audit' USING ERRCODE='23514'; END IF;
 RETURN ctx;
END $$;

CREATE FUNCTION validate_native_physical_item() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE ctx jsonb;
BEGIN
 ctx:=public.lock_native_physical_custody(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."createdByUserId",NEW."actorEpoch");
 IF ctx->>'activationId' IS DISTINCT FROM NEW."activationId"::text
 OR ctx->>'engagementVersion' IS DISTINCT FROM NEW."engagementVersion"::text
 OR ctx->>'inputGeneration' IS DISTINCT FROM NEW."inputGeneration"::text
 THEN RAISE EXCEPTION 'Current physical custody basis changed' USING ERRCODE='40001'; END IF;
 IF NEW."fileIndex" COLLATE "C" !~ '^[ -~]{1,40}$' OR NEW."fileIndex"<>btrim(NEW."fileIndex") OR NEW."fileIndex"=''
 OR translate(NEW."boxReference"||NEW.description||NEW."initialLocation",chr(13)||chr(10)||chr(9),'') ~ '[[:cntrl:]]'
 THEN RAISE EXCEPTION 'Invalid normalized physical file metadata' USING ERRCODE='22023'; END IF;
 NEW."fileIndex":=upper(NEW."fileIndex" COLLATE "C");
 IF EXISTS (SELECT FROM public."NativePhysicalItem" f WHERE (f."firmId",f."clientId",f."engagementId",f."fileIndex")=
  (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."fileIndex")) THEN
  RAISE EXCEPTION 'Physical file index already registered' USING ERRCODE='23505'; END IF;
 NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;

CREATE FUNCTION validate_native_physical_movement() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; f public."NativePhysicalItem"%ROWTYPE; head public."NativePhysicalMovement"%ROWTYPE;
BEGIN
 ctx:=public.lock_native_physical_custody(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."movedByUserId",NEW."actorEpoch");
 IF ctx->>'activationId' IS DISTINCT FROM NEW."activationId"::text
 OR ctx->>'engagementVersion' IS DISTINCT FROM NEW."engagementVersion"::text
 OR ctx->>'inputGeneration' IS DISTINCT FROM NEW."inputGeneration"::text
 THEN RAISE EXCEPTION 'Current physical movement basis changed' USING ERRCODE='40001'; END IF;
 SELECT * INTO f FROM public."NativePhysicalItem" x WHERE (x."firmId",x."clientId",x."engagementId",x.id,x."activationId")=
 (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."itemId",NEW."activationId");
 IF NOT FOUND THEN RAISE EXCEPTION 'Physical file scope denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO head FROM public."NativePhysicalMovement" m WHERE (m."firmId",m."clientId",m."engagementId",m."itemId",m."activationId")=
 (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."itemId",NEW."activationId")
 ORDER BY m.revision DESC LIMIT 1;
 IF NEW.action='REGISTER' THEN
  IF FOUND OR NEW."expectedRevision"<>0 OR NEW."fromLocation" IS NOT NULL
  OR ROW(NEW."movedByUserId",NEW."actorEpoch",NEW."engagementVersion",NEW."inputGeneration",NEW."toLocation")
   IS DISTINCT FROM ROW(f."createdByUserId",f."actorEpoch",f."engagementVersion",f."inputGeneration",f."initialLocation")
  THEN RAISE EXCEPTION 'Physical file registration movement is already retained or inconsistent' USING ERRCODE='23514'; END IF;
  NEW.revision:=1;
  NEW.reason:='Registered';
  NEW."movedAt":=f."createdAt";
 ELSIF NEW.action='MOVE' THEN
  IF NOT FOUND OR head.revision IS DISTINCT FROM NEW."expectedRevision" OR NEW."fromLocation" IS DISTINCT FROM head."toLocation"
  THEN RAISE EXCEPTION 'Physical movement predecessor is stale' USING ERRCODE='40001'; END IF;
  IF head.revision=9223372036854775807 OR NEW."toLocation"=head."toLocation"
   OR translate(NEW."toLocation",chr(13)||chr(10)||chr(9),'') ~ '[[:cntrl:]]'
  THEN RAISE EXCEPTION 'A different valid destination is required' USING ERRCODE='22023'; END IF;
  NEW.revision:=head.revision+1;
  NEW.reason:='Moved from the fieldwork page';
  NEW."movedAt":=greatest(clock_timestamp(),head."movedAt");
 ELSE
  RAISE EXCEPTION 'Unsupported physical custody event' USING ERRCODE='22023';
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION retain_initial_native_physical_movement() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 INSERT INTO public."NativePhysicalMovement"
 (id,"firmId","clientId","engagementId","itemId","activationId","engagementVersion","inputGeneration","movedByUserId","actorEpoch",
  action,"expectedRevision","fromLocation","toLocation")
 VALUES (gen_random_uuid(),NEW."firmId",NEW."clientId",NEW."engagementId",NEW.id,NEW."activationId",NEW."engagementVersion",
 NEW."inputGeneration",NEW."createdByUserId",NEW."actorEpoch",'REGISTER',0,NULL,NEW."initialLocation");
 RETURN NULL;
END $$;
CREATE TRIGGER native_physical_item_validate BEFORE INSERT ON "NativePhysicalItem" FOR EACH ROW EXECUTE FUNCTION validate_native_physical_item();
CREATE TRIGGER native_physical_initial_movement AFTER INSERT ON "NativePhysicalItem" FOR EACH ROW EXECUTE FUNCTION retain_initial_native_physical_movement();
CREATE TRIGGER native_physical_movement_validate BEFORE INSERT ON "NativePhysicalMovement" FOR EACH ROW EXECUTE FUNCTION validate_native_physical_movement();

REVOKE ALL ON FUNCTION lock_native_physical_custody(uuid,uuid,uuid,uuid,bigint),validate_native_physical_item(),
 validate_native_physical_movement(),retain_initial_native_physical_movement() FROM PUBLIC;
-- API uses scoped SELECT + INSERT only; there are no worker, evidence-link, or provider grants here.
COMMIT;

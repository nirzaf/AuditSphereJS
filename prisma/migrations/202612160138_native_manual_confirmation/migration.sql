BEGIN;
ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
  'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE',
  'TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE','RISK_MANAGE','RISK_PARTNER_CLEAR',
  'REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND',
  'COMMERCIAL_MANAGE','PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD',
  'TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
  'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE','CONSOLIDATION_CREATE','ADJUSTMENT_MANAGEMENT_EVIDENCE','ANALYTICAL_PREPARATION','JOURNAL_RISK_ANALYZE','JOURNAL_RISK_RECORD','NATIVE_BOOKKEEPING_PROFILE','COUNTERPARTY_MANAGE','COUNTERPARTY_REVIEW','NATIVE_ACCOUNT_ROLE_MANAGE','NATIVE_ACCOUNT_ROLE_REVIEW','NATIVE_PERIOD_MANAGE','NATIVE_OPERATIONAL_JOURNAL_DRAFT','NATIVE_OPERATIONAL_JOURNAL_REVIEW','NATIVE_OPERATIONAL_JOURNAL_POST','NATIVE_OPERATIONAL_JOURNAL_REVERSE','NATIVE_OPERATIONAL_OPENING_PREPARE','NATIVE_OPERATIONAL_OPENING_APPROVE','NATIVE_INVOICE_DRAFT','NATIVE_INVOICE_SUBMIT','NATIVE_INVOICE_REVIEW','NATIVE_INVOICE_APPROVE','NATIVE_OPEN_ITEM_READ','NATIVE_FINDING_RESPOND','NATIVE_FINDING_DESIGNATE','NATIVE_POPULATION_REGISTER','NATIVE_CONFIRMATION_PREPARE','NATIVE_CONFIRMATION_APPROVE','NATIVE_CONFIRMATION_CRITICALITY'
));

-- A staff-only confirmation register. This migration has no dispatch, response, procedure, bank-source or closure facts.
CREATE TABLE "NativeManualConfirmationRegistration" (
 id uuid PRIMARY KEY CHECK (id<>'00000000-0000-0000-0000-000000000000'),
 "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL, "activationId" uuid NOT NULL,
 "engagementVersion" integer NOT NULL CHECK ("engagementVersion">0), "inputGeneration" bigint NOT NULL CHECK ("inputGeneration">0),
 "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT, "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
 "areaCode" varchar(20) NOT NULL CHECK ("areaCode" IN ('LEGAL','PAYABLES','RECEIVABLES')),
 currency varchar(3) NOT NULL CHECK (currency COLLATE "C" ~ '^[A-Z]{3}$'),
 "confirmationDate" date NOT NULL CHECK ("confirmationDate" BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
 "reviewToken" char(64) NOT NULL CHECK ("reviewToken" ~ '^[a-f0-9]{64}$'),
 reviewed boolean NOT NULL DEFAULT false CHECK (reviewed), items jsonb NOT NULL
   CHECK (jsonb_typeof(items)='array' AND octet_length(items::text)<=1700000),
 "caseCount" integer NOT NULL DEFAULT 0 CHECK ("caseCount" BETWEEN 1 AND 100),
 "totalBookedAmount" numeric(21,6) NOT NULL DEFAULT 0,
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_confirmation_registration_case_key UNIQUE ("firmId","clientId","engagementId",id,"areaCode",currency,"confirmationDate"),
 CONSTRAINT native_confirmation_registration_activation_fk FOREIGN KEY ("firmId","clientId","engagementId","activationId")
  REFERENCES "EngagementActivation"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);
CREATE INDEX native_confirmation_registration_scope_idx ON "NativeManualConfirmationRegistration" ("firmId","clientId","engagementId","createdAt",id);

CREATE TABLE "NativeManualConfirmationCase" (
 id uuid PRIMARY KEY CHECK (id<>'00000000-0000-0000-0000-000000000000'),
 "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL, "registrationId" uuid NOT NULL,
 ordinal integer NOT NULL CHECK (ordinal BETWEEN 1 AND 100),
 "areaCode" varchar(20) NOT NULL CHECK ("areaCode" IN ('LEGAL','PAYABLES','RECEIVABLES')),
 currency varchar(3) NOT NULL CHECK (currency COLLATE "C" ~ '^[A-Z]{3}$'),
 "confirmationDate" date NOT NULL CHECK ("confirmationDate" BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
 "sourceRecordId" varchar(200) COLLATE "C" NOT NULL,
 "bookedAmount" numeric(19,6) NOT NULL CHECK ("bookedAmount"<>'NaN'::numeric),
 respondent varchar(500) NOT NULL, "contactValidationSource" varchar(2000) NOT NULL,
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_confirmation_case_exact_key UNIQUE ("firmId","clientId","engagementId",id),
 CONSTRAINT native_confirmation_case_registration_ordinal UNIQUE ("registrationId",ordinal),
 CONSTRAINT native_confirmation_case_source_date_key UNIQUE ("firmId","clientId","engagementId","areaCode","sourceRecordId","confirmationDate"),
 CONSTRAINT native_confirmation_case_registration_fk FOREIGN KEY ("firmId","clientId","engagementId","registrationId","areaCode",currency,"confirmationDate")
  REFERENCES "NativeManualConfirmationRegistration"("firmId","clientId","engagementId",id,"areaCode",currency,"confirmationDate") ON DELETE RESTRICT
);
CREATE INDEX native_confirmation_case_order_idx ON "NativeManualConfirmationCase" ("firmId","clientId","engagementId","areaCode",respondent,id);

CREATE TABLE "NativeManualConfirmationAction" (
 id uuid PRIMARY KEY CHECK (id<>'00000000-0000-0000-0000-000000000000'),
 "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL, "caseId" uuid NOT NULL, "activationId" uuid NOT NULL,
 "engagementVersion" integer NOT NULL CHECK ("engagementVersion">0), "inputGeneration" bigint NOT NULL CHECK ("inputGeneration">0),
 "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT, "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
 "reviewToken" char(64) NOT NULL CHECK ("reviewToken" ~ '^[a-f0-9]{64}$'), reviewed boolean NOT NULL DEFAULT false CHECK (reviewed),
 action varchar(20) NOT NULL CHECK (action IN ('APPROVE','CRITICALITY')),
 critical boolean, rationale varchar(4000),
 revision bigint NOT NULL DEFAULT 0 CHECK (revision>1),
 snapshot jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(snapshot)='object' AND octet_length(snapshot::text)<=30000),
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CHECK ((action='APPROVE' AND critical IS NULL AND rationale IS NULL)
 OR (action='CRITICALITY' AND critical IS NOT NULL AND rationale IS NOT NULL AND rationale ~ '[^[:space:]]' AND rationale !~ '^[[:space:]]|[[:space:]]$')),
 CONSTRAINT native_confirmation_action_revision_key UNIQUE ("firmId","clientId","engagementId","caseId",revision),
 CONSTRAINT native_confirmation_action_case_fk FOREIGN KEY ("firmId","clientId","engagementId","caseId")
  REFERENCES "NativeManualConfirmationCase"("firmId","clientId","engagementId",id) ON DELETE RESTRICT,
 CONSTRAINT native_confirmation_action_activation_fk FOREIGN KEY ("firmId","clientId","engagementId","activationId")
  REFERENCES "EngagementActivation"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX native_confirmation_case_one_approval ON "NativeManualConfirmationAction" ("firmId","clientId","engagementId","caseId")
 WHERE action='APPROVE';
CREATE TRIGGER native_confirmation_registration_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeManualConfirmationRegistration"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER native_confirmation_case_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeManualConfirmationCase"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER native_confirmation_action_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeManualConfirmationAction"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

CREATE FUNCTION native_confirmation_register_context(p_firm uuid,p_client uuid,p_engagement uuid,p_actor uuid,p_epoch bigint)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE base jsonb; active boolean; can_prepare boolean; can_review boolean; can_critical boolean; n bigint;
  latest timestamptz; source_currency text;
BEGIN
 base:=public.native_audit_finding_context(p_firm,p_client,p_engagement,p_actor,p_epoch);
 SELECT e.currency INTO source_currency FROM public."Engagement" e WHERE (e."firmId",e."clientId",e.id)=(p_firm,p_client,p_engagement);
 IF source_currency IS NULL OR source_currency COLLATE "C" !~ '^[A-Z]{3}$' THEN
  RAISE EXCEPTION 'Exact engagement currency required for confirmation' USING ERRCODE='23514'; END IF;
 active:=base->'professionalWorkBlocked'='false'::jsonb
  AND public.native_audit_finding_granted(p_firm,p_client,p_engagement,p_actor,'FIELDWORK_WRITE');
 can_prepare:=active AND public.native_audit_finding_granted(p_firm,p_client,p_engagement,p_actor,'NATIVE_CONFIRMATION_PREPARE');
 can_review:=active AND base->>'staffRole' IN ('REVIEWER','APPROVER') AND public.native_audit_finding_granted(p_firm,p_client,p_engagement,p_actor,'NATIVE_CONFIRMATION_APPROVE');
 can_critical:=active AND base->>'staffRole'='APPROVER' AND public.native_audit_finding_granted(p_firm,p_client,p_engagement,p_actor,'NATIVE_CONFIRMATION_CRITICALITY');
 SELECT count(*),max(c."createdAt") INTO n,latest FROM public."NativeManualConfirmationCase" c
 WHERE (c."firmId",c."clientId",c."engagementId")=(p_firm,p_client,p_engagement);
 RETURN jsonb_build_object('createReviewToken',encode(sha256(convert_to(jsonb_build_array('native-pre-dispatch-confirmation-register-v1',
  p_firm,p_client,p_engagement,p_actor,p_epoch,
   base-ARRAY['responseBlockers','designationBlockers'],source_currency,n,
   to_char(latest AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),can_prepare,can_review,can_critical)::text,'UTF8')),'hex'),
  'canPrepare',can_prepare,'canReview',can_review,'canSetCriticality',can_critical,'currency',source_currency,
  'activationId',base->'activationId','engagementVersion',base->'engagementVersion','inputGeneration',base->'inputGeneration');
END $$;

CREATE FUNCTION native_confirmation_case_context(p_firm uuid,p_client uuid,p_engagement uuid,p_case uuid,p_actor uuid,p_epoch bigint)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE base jsonb; maker uuid; creation uuid; current_snapshot jsonb; can_approve boolean; can_critical boolean;
BEGIN
 base:=public.native_confirmation_register_context(p_firm,p_client,p_engagement,p_actor,p_epoch);
 SELECT c."registrationId",r."actorId" INTO creation,maker
 FROM public."NativeManualConfirmationCase" c JOIN public."NativeManualConfirmationRegistration" r
 ON (r."firmId",r."clientId",r."engagementId",r.id,r."areaCode",r.currency,r."confirmationDate")=
 (c."firmId",c."clientId",c."engagementId",c."registrationId",c."areaCode",c.currency,c."confirmationDate")
 WHERE (c."firmId",c."clientId",c."engagementId",c.id)=(p_firm,p_client,p_engagement,p_case)
 AND r."activationId"=(base->>'activationId')::uuid;
 IF NOT FOUND THEN RAISE EXCEPTION 'Confirmation case scope denied' USING ERRCODE='42501'; END IF;
 SELECT a.snapshot INTO current_snapshot FROM public."NativeManualConfirmationAction" a WHERE
 (a."firmId",a."clientId",a."engagementId",a."caseId")=(p_firm,p_client,p_engagement,p_case)
 ORDER BY a.revision DESC LIMIT 1;
 IF NOT FOUND THEN current_snapshot:=jsonb_build_object('revision','1','status','DRAFT','critical',false,'criticalityRationale',NULL); END IF;
 can_approve:=base->'canReview'='true'::jsonb AND current_snapshot->>'status'='DRAFT' AND maker<>p_actor;
 can_critical:=base->'canSetCriticality'='true'::jsonb;
 RETURN jsonb_build_object('reviewToken',encode(sha256(convert_to(jsonb_build_array('native-pre-dispatch-confirmation-case-v1',
 p_firm,p_client,p_engagement,p_case,creation,maker,p_actor,p_epoch,base,current_snapshot,can_approve,can_critical)::text,'UTF8')),'hex'),
 'current',current_snapshot,'canApprove',can_approve,'canSetCriticality',can_critical,'preparedByMe',maker=p_actor,
 'activationId',base->'activationId','engagementVersion',base->'engagementVersion','inputGeneration',base->'inputGeneration');
END $$;

CREATE FUNCTION lock_native_confirmation_write(p_firm uuid,p_client uuid,p_engagement uuid,p_actor uuid,p_epoch bigint,p_action text)
 RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE permission text; needed text; seat text; at_time timestamptz;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' THEN
  RAISE EXCEPTION 'Confirmation writes require a fresh locked basis' USING ERRCODE='23514'; END IF;
 PERFORM public.native_confirmation_register_context(p_firm,p_client,p_engagement,p_actor,p_epoch);
 PERFORM id FROM public."Firm" WHERE id=p_firm FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Confirmation scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Client" WHERE ("firmId",id)=(p_firm,p_client) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Confirmation scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Engagement" WHERE ("firmId","clientId",id)=(p_firm,p_client,p_engagement) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Confirmation scope denied' USING ERRCODE='42501'; END IF;
 at_time:=clock_timestamp();
 SELECT u.role INTO seat FROM public."User" u JOIN public."Membership" m ON m."userId"=u.id AND m.role=u.role
 WHERE u.id=p_actor AND u.active AND (m."firmId",m."clientId",m."engagementId")=(p_firm,p_client,p_engagement)
 AND u.role IN ('PREPARER','REVIEWER','APPROVER') FOR SHARE OF u,m;
 needed:=CASE p_action WHEN 'PREPARE' THEN 'NATIVE_CONFIRMATION_PREPARE' WHEN 'APPROVE' THEN 'NATIVE_CONFIRMATION_APPROVE'
 WHEN 'CRITICALITY' THEN 'NATIVE_CONFIRMATION_CRITICALITY' ELSE NULL END;
 IF seat IS NULL OR needed IS NULL OR (p_action='APPROVE' AND seat='PREPARER') OR (p_action='CRITICALITY' AND seat<>'APPROVER')
 THEN RAISE EXCEPTION 'Confirmation action authority denied' USING ERRCODE='42501'; END IF;
 FOREACH permission IN ARRAY ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE',needed] LOOP
  PERFORM g.id FROM public."RoleGrant" g WHERE g."userId"=p_actor AND g.capability=permission AND g."firmId"=p_firm
  AND (g."clientId"=p_client OR (g."clientId" IS NULL AND g."engagementId" IS NULL))
  AND (g."engagementId" IS NULL OR g."engagementId"=p_engagement)
  AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
  ORDER BY g.id LIMIT 1 FOR SHARE OF g;
  IF NOT FOUND THEN RAISE EXCEPTION 'Confirmation action authority denied' USING ERRCODE='42501'; END IF;
 END LOOP;
END $$;

CREATE FUNCTION validate_native_manual_confirmation_registration() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; item jsonb; canonical jsonb:='[]'::jsonb; src text; resp text; contact text; amount_text text;
  amount numeric; total numeric:=0; seen text[]:=ARRAY[]::text[];
BEGIN
 IF NOT NEW.reviewed OR NEW.items IS NULL OR jsonb_typeof(NEW.items)<>'array' OR octet_length(NEW.items::text)>1700000
 THEN RAISE EXCEPTION 'Reviewed, bounded confirmation items required' USING ERRCODE='22023'; END IF;
 IF jsonb_array_length(NEW.items) NOT BETWEEN 1 AND 100
 THEN RAISE EXCEPTION 'One to one hundred confirmation cases required' USING ERRCODE='22023'; END IF;
 PERFORM public.lock_native_confirmation_write(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorId",NEW."actorEpoch",'PREPARE');
 ctx:=public.native_confirmation_register_context(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorId",NEW."actorEpoch");
 IF ctx->>'createReviewToken' IS DISTINCT FROM NEW."reviewToken"::text OR ctx->>'activationId' IS DISTINCT FROM NEW."activationId"::text
 OR ctx->>'engagementVersion' IS DISTINCT FROM NEW."engagementVersion"::text OR ctx->>'inputGeneration' IS DISTINCT FROM NEW."inputGeneration"::text
 THEN RAISE EXCEPTION 'Confirmation register basis changed' USING ERRCODE='40001'; END IF;
 IF ctx->'canPrepare' IS DISTINCT FROM 'true'::jsonb THEN
  RAISE EXCEPTION 'Current engagement preparation gate blocked' USING ERRCODE='23514'; END IF;
 IF ctx->>'currency' IS DISTINCT FROM NEW.currency THEN
  RAISE EXCEPTION 'Confirmation currency must match current native audit' USING ERRCODE='23514'; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(NEW.items) LOOP
  IF jsonb_typeof(item)<>'object' OR NOT (item ?& ARRAY['sourceRecordId','bookedAmount','respondent','contactValidationSource'])
   OR item - ARRAY['sourceRecordId','bookedAmount','respondent','contactValidationSource'] <> '{}'::jsonb
   OR jsonb_typeof(item->'sourceRecordId')<>'string' OR jsonb_typeof(item->'bookedAmount')<>'string'
   OR jsonb_typeof(item->'respondent')<>'string' OR jsonb_typeof(item->'contactValidationSource')<>'string'
  THEN RAISE EXCEPTION 'Only exact typed manual confirmation items are accepted' USING ERRCODE='22023'; END IF;
  src:=item->>'sourceRecordId'; resp:=item->>'respondent'; contact:=item->>'contactValidationSource'; amount_text:=item->>'bookedAmount';
  IF length(src) NOT BETWEEN 1 AND 200 OR length(resp) NOT BETWEEN 1 AND 500 OR length(contact) NOT BETWEEN 1 AND 2000
   OR src !~ '[^[:space:]]' OR resp !~ '[^[:space:]]' OR contact !~ '[^[:space:]]'
   OR src ~ '^[[:space:]]|[[:space:]]$' OR resp ~ '^[[:space:]]|[[:space:]]$' OR contact ~ '^[[:space:]]|[[:space:]]$'
   OR translate(src||resp||contact,chr(13)||chr(10)||chr(9),'') ~ '[[:cntrl:]]'
   OR amount_text !~ '^-?[0-9]{1,13}\.[0-9]{6}$'
  THEN RAISE EXCEPTION 'Bounded confirmation metadata and exact signed money required' USING ERRCODE='22023'; END IF;
  IF src COLLATE "C"=ANY(seen) THEN RAISE EXCEPTION 'Duplicate source identity in confirmation batch' USING ERRCODE='22023'; END IF;
  IF EXISTS (SELECT FROM public."NativeManualConfirmationCase" c WHERE
   (c."firmId",c."clientId",c."engagementId",c."areaCode",c."sourceRecordId",c."confirmationDate")=
   (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."areaCode",src COLLATE "C",NEW."confirmationDate"))
  THEN RAISE EXCEPTION 'Confirmation source and date already retained' USING ERRCODE='23505'; END IF;
  amount:=amount_text::numeric; total:=total+amount;
  seen:=array_append(seen,src);
  canonical:=canonical||jsonb_build_array(jsonb_build_object('sourceRecordId',src,'bookedAmount',trunc(amount,6)::text,
    'respondent',resp,'contactValidationSource',contact));
 END LOOP;
 NEW.items:=canonical;
 NEW."caseCount":=jsonb_array_length(canonical);
 NEW."totalBookedAmount":=total;
 NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;

CREATE FUNCTION verify_native_manual_confirmation_case() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE reg public."NativeManualConfirmationRegistration"%ROWTYPE; item jsonb;
BEGIN
 SELECT * INTO reg FROM public."NativeManualConfirmationRegistration" r WHERE
 (r."firmId",r."clientId",r."engagementId",r.id,r."areaCode",r.currency,r."confirmationDate")=
 (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."registrationId",NEW."areaCode",NEW.currency,NEW."confirmationDate");
 IF NOT FOUND OR NEW.ordinal<1 OR NEW.ordinal>reg."caseCount" OR NEW."createdAt" IS DISTINCT FROM reg."createdAt"
 THEN RAISE EXCEPTION 'Confirmation case must match its retained registration' USING ERRCODE='23514'; END IF;
 item:=reg.items->(NEW.ordinal-1);
 IF ROW(item->>'sourceRecordId',(item->>'bookedAmount')::numeric,item->>'respondent',item->>'contactValidationSource')
 IS DISTINCT FROM ROW(NEW."sourceRecordId",NEW."bookedAmount",NEW.respondent,NEW."contactValidationSource")
 THEN RAISE EXCEPTION 'Confirmation case differs from its exact reviewed input' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION retain_native_manual_confirmation_cases() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 INSERT INTO public."NativeManualConfirmationCase"
 (id,"firmId","clientId","engagementId","registrationId",ordinal,"areaCode",currency,"confirmationDate","sourceRecordId","bookedAmount",respondent,"contactValidationSource","createdAt")
 SELECT gen_random_uuid(),NEW."firmId",NEW."clientId",NEW."engagementId",NEW.id,i.ordinality::int,NEW."areaCode",NEW.currency,
  NEW."confirmationDate",i.value->>'sourceRecordId',(i.value->>'bookedAmount')::numeric,i.value->>'respondent',
  i.value->>'contactValidationSource',NEW."createdAt" FROM jsonb_array_elements(NEW.items) WITH ORDINALITY i;
 RETURN NULL;
END $$;

CREATE FUNCTION validate_native_manual_confirmation_action() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; prior jsonb; next_state jsonb; head_revision bigint;
BEGIN
 IF NOT NEW.reviewed OR NEW.action NOT IN ('APPROVE','CRITICALITY')
 THEN RAISE EXCEPTION 'Explicit reviewed pre-dispatch confirmation action required' USING ERRCODE='22023'; END IF;
 PERFORM public.lock_native_confirmation_write(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorId",NEW."actorEpoch",NEW.action);
 ctx:=public.native_confirmation_case_context(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."caseId",NEW."actorId",NEW."actorEpoch");
 IF ctx->>'reviewToken' IS DISTINCT FROM NEW."reviewToken"::text OR ctx->>'activationId' IS DISTINCT FROM NEW."activationId"::text
 OR ctx->>'engagementVersion' IS DISTINCT FROM NEW."engagementVersion"::text OR ctx->>'inputGeneration' IS DISTINCT FROM NEW."inputGeneration"::text
 THEN RAISE EXCEPTION 'Confirmation case basis changed' USING ERRCODE='40001'; END IF;
 prior:=ctx->'current';
 head_revision:=(prior->>'revision')::bigint;
 IF head_revision=9223372036854775807 THEN RAISE EXCEPTION 'Confirmation revision limit reached' USING ERRCODE='23514'; END IF;
 NEW.revision:=head_revision+1;
 next_state:=prior||jsonb_build_object('revision',NEW.revision::text);
 IF NEW.action='APPROVE' THEN
  IF ctx->'preparedByMe'='true'::jsonb THEN RAISE EXCEPTION 'The preparer cannot approve the same confirmation' USING ERRCODE='42501'; END IF;
  IF ctx->'canApprove' IS DISTINCT FROM 'true'::jsonb THEN
   RAISE EXCEPTION 'Only a current draft can receive independent approval' USING ERRCODE='23514'; END IF;
  IF NEW.critical IS NOT NULL OR NEW.rationale IS NOT NULL THEN
   RAISE EXCEPTION 'Approval does not change criticality' USING ERRCODE='22023'; END IF;
  next_state:=next_state||jsonb_build_object('status','APPROVED');
 ELSE
  IF ctx->'canSetCriticality' IS DISTINCT FROM 'true'::jsonb THEN
   RAISE EXCEPTION 'Current criticality decision gate blocked' USING ERRCODE='23514'; END IF;
  IF NEW.critical IS NULL OR NEW.rationale IS NULL OR NEW.rationale !~ '[^[:space:]]'
   OR NEW.rationale ~ '^[[:space:]]|[[:space:]]$' OR translate(NEW.rationale,chr(13)||chr(10)||chr(9),'') ~ '[[:cntrl:]]'
  THEN RAISE EXCEPTION 'Provide exact criticality decision and rationale' USING ERRCODE='22023'; END IF;
  next_state:=next_state||jsonb_build_object('critical',NEW.critical,'criticalityRationale',NEW.rationale);
 END IF;
 NEW.snapshot:=next_state;
 NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;

CREATE TRIGGER native_confirmation_register_validate BEFORE INSERT ON "NativeManualConfirmationRegistration" FOR EACH ROW
 EXECUTE FUNCTION validate_native_manual_confirmation_registration();
CREATE TRIGGER native_confirmation_register_cases AFTER INSERT ON "NativeManualConfirmationRegistration" FOR EACH ROW
 EXECUTE FUNCTION retain_native_manual_confirmation_cases();
CREATE TRIGGER native_confirmation_case_validate BEFORE INSERT ON "NativeManualConfirmationCase" FOR EACH ROW
 EXECUTE FUNCTION verify_native_manual_confirmation_case();
CREATE TRIGGER native_confirmation_action_validate BEFORE INSERT ON "NativeManualConfirmationAction" FOR EACH ROW
 EXECUTE FUNCTION validate_native_manual_confirmation_action();
REVOKE ALL ON FUNCTION native_confirmation_register_context(uuid,uuid,uuid,uuid,bigint),
 native_confirmation_case_context(uuid,uuid,uuid,uuid,uuid,bigint),
 lock_native_confirmation_write(uuid,uuid,uuid,uuid,bigint,text),
 validate_native_manual_confirmation_registration(),verify_native_manual_confirmation_case(),
 retain_native_manual_confirmation_cases(),validate_native_manual_confirmation_action() FROM PUBLIC;
-- API grants are provisioned separately; no worker ownership or default capabilities.
COMMIT;

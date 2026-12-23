BEGIN;

-- R23-D05: bank and custodian confirmations join the register, and the firm's default Critical types start as Critical.
-- Cases registered before this migration keep the criticality they had.
ALTER TABLE "NativeManualConfirmationRegistration" DROP CONSTRAINT "NativeManualConfirmationRegistration_areaCode_check",
  ADD CONSTRAINT native_confirmation_registration_area_check CHECK ("areaCode" IN ('CASH_BANK','INVESTMENTS','LEGAL','PAYABLES','RECEIVABLES'));
ALTER TABLE "NativeManualConfirmationCase" DROP CONSTRAINT "NativeManualConfirmationCase_areaCode_check",
  ADD CONSTRAINT native_confirmation_case_area_check CHECK ("areaCode" IN ('CASH_BANK','INVESTMENTS','LEGAL','PAYABLES','RECEIVABLES')),
  ADD COLUMN "criticalByDefault" boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.native_confirmation_case_context(p_firm uuid,p_client uuid,p_engagement uuid,p_case uuid,p_actor uuid,p_epoch bigint)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE base jsonb; maker uuid; creation uuid; critical_default boolean; current_snapshot jsonb; can_approve boolean; can_critical boolean;
BEGIN
 base:=public.native_confirmation_register_context(p_firm,p_client,p_engagement,p_actor,p_epoch);
 SELECT c."registrationId",r."actorId",c."criticalByDefault" INTO creation,maker,critical_default
 FROM public."NativeManualConfirmationCase" c JOIN public."NativeManualConfirmationRegistration" r
 ON (r."firmId",r."clientId",r."engagementId",r.id,r."areaCode",r.currency,r."confirmationDate")=
 (c."firmId",c."clientId",c."engagementId",c."registrationId",c."areaCode",c.currency,c."confirmationDate")
 WHERE (c."firmId",c."clientId",c."engagementId",c.id)=(p_firm,p_client,p_engagement,p_case)
 AND r."activationId"=(base->>'activationId')::uuid;
 IF NOT FOUND THEN RAISE EXCEPTION 'Confirmation case scope denied' USING ERRCODE='42501'; END IF;
 SELECT a.snapshot INTO current_snapshot FROM public."NativeManualConfirmationAction" a WHERE
 (a."firmId",a."clientId",a."engagementId",a."caseId")=(p_firm,p_client,p_engagement,p_case)
 ORDER BY a.revision DESC LIMIT 1;
 IF NOT FOUND THEN current_snapshot:=jsonb_build_object('revision','1','status','DRAFT','critical',critical_default,
  'criticalityRationale',CASE WHEN critical_default THEN 'Critical by default under firm policy.' END); END IF;
 can_approve:=base->'canReview'='true'::jsonb AND current_snapshot->>'status'='DRAFT' AND maker<>p_actor;
 can_critical:=base->'canSetCriticality'='true'::jsonb;
 RETURN jsonb_build_object('reviewToken',encode(sha256(convert_to(jsonb_build_array('native-pre-dispatch-confirmation-case-v1',
 p_firm,p_client,p_engagement,p_case,creation,maker,p_actor,p_epoch,base,current_snapshot,can_approve,can_critical)::text,'UTF8')),'hex'),
 'current',current_snapshot,'canApprove',can_approve,'canSetCriticality',can_critical,'preparedByMe',maker=p_actor,
 'activationId',base->'activationId','engagementVersion',base->'engagementVersion','inputGeneration',base->'inputGeneration');
END $$;

CREATE OR REPLACE FUNCTION public.verify_native_manual_confirmation_case() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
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
 -- R23-D05: banks and facilities, custodian investments and lawyers start as Critical. The Partner may lower one before it is approved.
 NEW."criticalByDefault":=NEW."areaCode" IN ('CASH_BANK','INVESTMENTS','LEGAL');
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.validate_native_manual_confirmation_action() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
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
  -- R23-D05: a request approved for sending keeps its Critical status.
  IF NOT NEW.critical AND prior->'critical'='true'::jsonb AND prior->>'status'='APPROVED' THEN
   RAISE EXCEPTION 'A Critical confirmation approved for sending stays Critical' USING ERRCODE='23514'; END IF;
  next_state:=next_state||jsonb_build_object('critical',NEW.critical,'criticalityRationale',NEW.rationale);
 END IF;
 NEW.snapshot:=next_state;
 NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;

-- A missing Critical reply blocks only an unmodified opinion. The Partner may instead record its effect on the opinion (ISA 705)
-- for the exact unresolved cases. A modified opinion then still needs the quality review that R23-D09 makes mandatory.
ALTER TABLE "AuditPartnerClearance"
  ADD COLUMN "unresolvedCriticalCaseIds" uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN "opinionEffect" varchar(20),
  ADD COLUMN "opinionEffectRationale" varchar(2000),
  ADD CONSTRAINT audit_partner_clearance_opinion_effect_check CHECK (
    CASE WHEN "criticalConfirmationsCleared"
      THEN cardinality("unresolvedCriticalCaseIds")=0 AND "opinionEffect" IS NULL AND "opinionEffectRationale" IS NULL
      ELSE cardinality("unresolvedCriticalCaseIds")>0 AND "opinionEffect" IS NOT NULL AND "opinionEffect" IN ('QUALIFIED','DISCLAIMER')
        AND "opinionEffectRationale" IS NOT NULL AND length(btrim("opinionEffectRationale"))>=10 END);

COMMIT;

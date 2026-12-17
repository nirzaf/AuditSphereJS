BEGIN;
ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
  'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE',
  'TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE','RISK_MANAGE','RISK_PARTNER_CLEAR',
  'REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND',
  'COMMERCIAL_MANAGE','PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD',
  'TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
  'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE','CONSOLIDATION_CREATE','ADJUSTMENT_MANAGEMENT_EVIDENCE','ANALYTICAL_PREPARATION','JOURNAL_RISK_ANALYZE','JOURNAL_RISK_RECORD','NATIVE_BOOKKEEPING_PROFILE','COUNTERPARTY_MANAGE','COUNTERPARTY_REVIEW','NATIVE_ACCOUNT_ROLE_MANAGE','NATIVE_ACCOUNT_ROLE_REVIEW','NATIVE_PERIOD_MANAGE','NATIVE_OPERATIONAL_JOURNAL_DRAFT','NATIVE_OPERATIONAL_JOURNAL_REVIEW','NATIVE_OPERATIONAL_JOURNAL_POST','NATIVE_OPERATIONAL_JOURNAL_REVERSE','NATIVE_OPERATIONAL_OPENING_PREPARE','NATIVE_OPERATIONAL_OPENING_APPROVE','NATIVE_INVOICE_DRAFT','NATIVE_INVOICE_SUBMIT','NATIVE_INVOICE_REVIEW','NATIVE_INVOICE_APPROVE','NATIVE_OPEN_ITEM_READ','NATIVE_FINDING_RESPOND','NATIVE_FINDING_DESIGNATE'
));

ALTER TABLE "EngagementActivation" ADD CONSTRAINT native_finding_exact_activation_key UNIQUE ("firmId","clientId","engagementId",id);

CREATE TABLE "NativeAuditFinding" (
 id uuid PRIMARY KEY CHECK (id<>'00000000-0000-0000-0000-000000000000'),
 "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL,
 "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT, "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
 "activationId" uuid NOT NULL, "engagementVersion" integer NOT NULL CHECK ("engagementVersion">0),
 "inputGeneration" bigint NOT NULL CHECK ("inputGeneration">0),
 "findingType" varchar(100) NOT NULL CHECK ("findingType" ~ '[^[:space:]]' AND "findingType" !~ '^[[:space:]]|[[:space:]]$'),
 "impactDescription" text NOT NULL CHECK (length("impactDescription") BETWEEN 1 AND 20000
  AND "impactDescription" ~ '[^[:space:]]' AND "impactDescription" !~ '^[[:space:]]|[[:space:]]$'),
 "monetaryAmount" numeric CHECK ("monetaryAmount" IS NULL OR
  ("monetaryAmount" BETWEEN 0 AND 9999999999999.999999 AND scale("monetaryAmount")<=6)),
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_finding_scope_key UNIQUE ("firmId","clientId","engagementId",id),
 CONSTRAINT native_finding_activation_scope_key UNIQUE ("firmId","clientId","engagementId",id,"activationId"),
 CONSTRAINT native_finding_engagement_fk FOREIGN KEY ("firmId","clientId","engagementId") REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT,
 CONSTRAINT native_finding_activation_fk FOREIGN KEY ("firmId","clientId","engagementId","activationId")
  REFERENCES "EngagementActivation"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);
CREATE INDEX native_finding_engagement_history_idx ON "NativeAuditFinding" ("firmId","clientId","engagementId","createdAt",id);

CREATE TABLE "NativeAuditFindingAmendment" (
 id uuid PRIMARY KEY CHECK (id<>'00000000-0000-0000-0000-000000000000'),
 "amendmentId" uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE CHECK ("amendmentId"<>id),
 "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL, "findingId" uuid NOT NULL,
 "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT, "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
 "activationId" uuid NOT NULL, "engagementVersion" integer NOT NULL CHECK ("engagementVersion">0),
 "inputGeneration" bigint NOT NULL CHECK ("inputGeneration">0),
 "requestId" uuid NOT NULL CHECK ("requestId"<>'00000000-0000-0000-0000-000000000000'),
 "requestHash" char(64) NOT NULL CHECK ("requestHash" ~ '^[a-f0-9]{64}$'),
 "reviewBasis" char(64) NOT NULL CHECK ("reviewBasis" ~ '^[a-f0-9]{64}$'),
 action varchar(40) NOT NULL CHECK (action IN ('RECORD_RESPONSE','DESIGNATE_MANAGEMENT_LETTER','UNDESIGNATE_MANAGEMENT_LETTER')),
 "expectedRevision" bigint NOT NULL CHECK ("expectedRevision" BETWEEN 1 AND 9223372036854775806),
 "resultRevision" bigint NOT NULL DEFAULT 0 CHECK ("resultRevision">1 AND "resultRevision"-1="expectedRevision"),
 reviewed boolean NOT NULL DEFAULT false CHECK (reviewed),
 fields jsonb NOT NULL CHECK (jsonb_typeof(fields)='object' AND octet_length(fields::text)<=120000),
 "before" jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof("before")='object' AND octet_length("before"::text)<=250000),
 "after" jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof("after")='object' AND octet_length("after"::text)<=250000),
 preview jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(preview)='object' AND octet_length(preview::text)<=350000),
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_finding_actor_request_key UNIQUE ("firmId","actorId","requestId"),
 CONSTRAINT native_finding_result_revision_key UNIQUE ("firmId","clientId","engagementId","findingId","resultRevision"),
 CONSTRAINT native_finding_amendment_origin_fk FOREIGN KEY ("firmId","clientId","engagementId","findingId","activationId")
  REFERENCES "NativeAuditFinding"("firmId","clientId","engagementId",id,"activationId") ON DELETE RESTRICT
);
CREATE TRIGGER native_audit_finding_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeAuditFinding"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER native_audit_finding_amendment_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeAuditFindingAmendment"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

CREATE FUNCTION native_audit_finding_granted(p_firm uuid,p_client uuid,p_engagement uuid,p_actor uuid,p_capability text)
 RETURNS boolean LANGUAGE sql STABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public."RoleGrant" g WHERE g."userId"=p_actor AND g."firmId"=p_firm AND g.capability=p_capability
   AND (g."clientId"=p_client OR (g."clientId" IS NULL AND g."engagementId" IS NULL))
   AND (g."engagementId" IS NULL OR g."engagementId"=p_engagement)
   AND g."grantedAt"<=statement_timestamp() AND g."revokedAt" IS NULL
   AND (g."expiresAt" IS NULL OR g."expiresAt">statement_timestamp()))
$$;

-- Authority fingerprint and explicit blockers bind a retained activation/current generation to actual scope.
CREATE FUNCTION native_audit_finding_context(p_firm uuid,p_client uuid,p_engagement uuid,p_actor uuid,p_epoch bigint)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE staff_role text; ctx record; has_hold boolean; write_ok boolean; respond boolean; designate boolean;
  response_blockers jsonb:='[]'; designation_blockers jsonb:='[]'; blockers jsonb:='[]';
BEGIN
 SELECT u.role INTO staff_role FROM public."User" u JOIN public."Membership" m ON m."userId"=u.id AND m.role=u.role
 WHERE u.id=p_actor AND u.active AND (m."firmId",m."clientId",m."engagementId")=(p_firm,p_client,p_engagement)
 AND u.role IN ('PREPARER','REVIEWER','APPROVER');
 IF NOT FOUND OR p_epoch IS DISTINCT FROM coalesce((SELECT floor(extract(epoch FROM (max(i."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint
   FROM public."IdentitySessionRevocation" i WHERE i."userId"=p_actor),0)
 OR NOT public.native_audit_finding_granted(p_firm,p_client,p_engagement,p_actor,'ENGAGEMENT_READ')
 THEN RAISE EXCEPTION 'Finding scope denied' USING ERRCODE='42501'; END IF;
 SELECT e.version,e.state,e."periodStart",e."periodEnd",e.currency,c.status,c."inputGeneration",
        a.id AS "activationId",a."reviewBasis" AS "activationBasis",
        i.id AS "intentId",i.state AS "intentState",i."updatedAt" AS "intentUpdated"
 INTO ctx
 FROM public."Engagement" e JOIN public."Client" c ON (c."firmId",c.id)=(e."firmId",e."clientId")
 JOIN public."EngagementActivation" a ON (a."firmId",a."clientId",a."engagementId")=(e."firmId",e."clientId",e.id)
 LEFT JOIN public."ClientPortalIntent" i ON (i."firmId",i."clientId",i."activatedEngagementId")=(e."firmId",e."clientId",e.id)
 WHERE (e."firmId",e."clientId",e.id)=(p_firm,p_client,p_engagement) AND e."serviceRoute"='FinancialStatementAudit';
 IF NOT FOUND OR ctx."periodStart" IS NULL OR ctx."periodEnd" IS NULL OR ctx."periodStart">ctx."periodEnd"
 THEN RAISE EXCEPTION 'Exact native audit finding basis unavailable' USING ERRCODE='23514'; END IF;
 has_hold:=EXISTS (SELECT FROM public."EngagementHold" h WHERE (h."firmId",h."clientId",h."engagementId")=
  (p_firm,p_client,p_engagement) AND h."releasedAt" IS NULL);
 write_ok:=public.native_audit_finding_granted(p_firm,p_client,p_engagement,p_actor,'FIELDWORK_WRITE');
 respond:=write_ok AND public.native_audit_finding_granted(p_firm,p_client,p_engagement,p_actor,'NATIVE_FINDING_RESPOND');
 designate:=write_ok AND staff_role='APPROVER' AND public.native_audit_finding_granted(p_firm,p_client,p_engagement,p_actor,'NATIVE_FINDING_DESIGNATE');
 IF has_hold THEN blockers:=jsonb_build_array('An unreleased hold blocks professional work.');
 ELSIF ctx.state NOT IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW','PARTNER_APPROVAL')
 OR ctx.status<>'ACTIVE' OR ctx."intentState" IS DISTINCT FROM 'READY_TO_INVITE' OR ctx."intentId" IS NULL
 THEN blockers:=jsonb_build_array('Professional work is blocked on this native audit.'); END IF;
 IF NOT respond THEN response_blockers:=jsonb_build_array('Current response authority is required.'); END IF;
 IF NOT designate THEN designation_blockers:=jsonb_build_array('Current approver designation authority is required.'); END IF;
 RETURN jsonb_build_object('activationId',ctx."activationId",'activationBasis',ctx."activationBasis",
 'engagementVersion',ctx.version,'state',ctx.state,'clientStatus',ctx.status,'inputGeneration',ctx."inputGeneration"::text,
 'intentId',ctx."intentId",'intentState',ctx."intentState",'intentUpdated',to_char(ctx."intentUpdated" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
 'staffRole',staff_role,'responseBlockers',response_blockers||blockers,'designationBlockers',designation_blockers||blockers,
 'professionalWorkBlocked',jsonb_array_length(blockers)>0);
END $$;

CREATE FUNCTION native_audit_finding_state(p_firm uuid,p_client uuid,p_engagement uuid,p_finding uuid,p_actor uuid,p_epoch bigint)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; f public."NativeAuditFinding"%ROWTYPE; current_snapshot jsonb; max_rev bigint;
 response_blockers jsonb; designation_blockers jsonb;
BEGIN
 ctx:=public.native_audit_finding_context(p_firm,p_client,p_engagement,p_actor,p_epoch);
 SELECT * INTO f FROM public."NativeAuditFinding" x WHERE (x."firmId",x."clientId",x."engagementId",x.id)=
   (p_firm,p_client,p_engagement,p_finding) AND x."activationId"=(ctx->>'activationId')::uuid;
 IF NOT FOUND THEN RAISE EXCEPTION 'Finding scope denied' USING ERRCODE='42501'; END IF;
 SELECT a."after",a."resultRevision" INTO current_snapshot,max_rev FROM public."NativeAuditFindingAmendment" a
 WHERE (a."firmId",a."clientId",a."engagementId",a."findingId",a."activationId")=(p_firm,p_client,p_engagement,p_finding,f."activationId")
 ORDER BY a."resultRevision" DESC LIMIT 1;
 IF NOT FOUND THEN
  max_rev:=1;
  current_snapshot:=jsonb_build_object('findingId',f.id,'clientId',f."clientId",'engagementId',f."engagementId",'revision','1',
   'createdByUserId',f."actorId",'findingType',f."findingType",'impactDescription',f."impactDescription",
   'monetaryAmount',trunc(f."monetaryAmount",6)::text,'corrected',false,'managementResponse',NULL,'status','OPEN',
   'letterDesignatedAt',NULL,'letterDesignatedByUserId',NULL,'letterRecommendation',NULL,
   'createdAt',to_char(f."createdAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
 END IF;
 response_blockers:=ctx->'responseBlockers';
 designation_blockers:=ctx->'designationBlockers';
 IF max_rev=9223372036854775807 THEN
  response_blockers:=response_blockers||jsonb_build_array('The finding revision limit has been reached.');
  designation_blockers:=designation_blockers||jsonb_build_array('The finding revision limit has been reached.');
 END IF;
 RETURN jsonb_build_object('finding',current_snapshot,
  'reviewBasis',encode(sha256(convert_to(jsonb_build_array('native-finding-reviewed-state-v1',p_firm,p_client,p_engagement,
    p_finding,p_actor,p_epoch,ctx,current_snapshot,response_blockers,designation_blockers)::text,'UTF8')),'hex'),
  'canRecordResponse',jsonb_array_length(response_blockers)=0,'canDesignate',jsonb_array_length(designation_blockers)=0,
  'responseBlockers',response_blockers,'designationBlockers',designation_blockers);
END $$;

-- Canonical JSON admits only source-recognized text and the corresponding mutually exclusive fields.
CREATE FUNCTION native_audit_finding_canonical_fields(p_fields jsonb) RETURNS jsonb
 LANGUAGE plpgsql IMMUTABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE act text; response jsonb; designation jsonb; body text;
BEGIN
 IF jsonb_typeof(p_fields)<>'object' OR p_fields - ARRAY['action','response','designation'] <> '{}'::jsonb
 OR octet_length(p_fields::text)>120000 THEN RAISE EXCEPTION 'Invalid bounded finding fields' USING ERRCODE='22023'; END IF;
 act:=p_fields->>'action';
 response:=nullif(p_fields->'response','null'::jsonb); designation:=nullif(p_fields->'designation','null'::jsonb);
 IF act='RECORD_RESPONSE' AND designation IS NULL AND jsonb_typeof(response)='object'
  AND response ?& ARRAY['managementResponse','corrected'] AND response-ARRAY['managementResponse','corrected']='{}'::jsonb
  AND jsonb_typeof(response->'managementResponse')='string' AND jsonb_typeof(response->'corrected')='boolean' THEN
  body:=response->>'managementResponse';
  IF length(body) BETWEEN 1 AND 20000 AND body ~ '[^[:space:]]' AND body !~ '^[[:space:]]|[[:space:]]$'
    AND translate(body,chr(13)||chr(10)||chr(9),'') !~ '[[:cntrl:]]' THEN
    RETURN jsonb_build_object('action',act,'response',jsonb_build_object('managementResponse',body,'corrected',response->'corrected'),'designation',NULL);
  END IF;
 ELSIF act='DESIGNATE_MANAGEMENT_LETTER' AND response IS NULL AND jsonb_typeof(designation)='object'
  AND designation ? 'recommendation' AND designation-'recommendation'='{}'::jsonb AND jsonb_typeof(designation->'recommendation')='string' THEN
  body:=designation->>'recommendation';
  IF length(body) BETWEEN 1 AND 2000 AND body ~ '[^[:space:]]' AND body !~ '^[[:space:]]|[[:space:]]$'
    AND translate(body,chr(13)||chr(10)||chr(9),'') !~ '[[:cntrl:]]' THEN
    RETURN jsonb_build_object('action',act,'response',NULL,'designation',jsonb_build_object('recommendation',body));
  END IF;
 ELSIF act='UNDESIGNATE_MANAGEMENT_LETTER' AND response IS NULL AND designation IS NULL THEN
  RETURN jsonb_build_object('action',act,'response',NULL,'designation',NULL);
 END IF;
 RAISE EXCEPTION 'Invalid exact finding action and fields' USING ERRCODE='22023';
END $$;

CREATE FUNCTION native_audit_finding_preview(p_firm uuid,p_client uuid,p_engagement uuid,p_finding uuid,p_actor uuid,p_epoch bigint,
 p_request uuid,p_expected bigint,p_basis text,p_fields jsonb)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE current_state jsonb; before_snapshot jsonb; canonical jsonb; blockers jsonb; act text; summary text;
BEGIN
 IF p_request IS NULL OR p_request='00000000-0000-0000-0000-000000000000' OR p_expected IS NULL
 OR p_expected NOT BETWEEN 1 AND 9223372036854775806 OR p_basis IS NULL OR p_basis !~ '^[a-f0-9]{64}$' OR p_fields IS NULL
 THEN RAISE EXCEPTION 'Finding request and exact revision required' USING ERRCODE='22023'; END IF;
 canonical:=public.native_audit_finding_canonical_fields(p_fields);
 act:=canonical->>'action';
 current_state:=public.native_audit_finding_state(p_firm,p_client,p_engagement,p_finding,p_actor,p_epoch);
 before_snapshot:=current_state->'finding';
 IF current_state->>'reviewBasis' IS DISTINCT FROM p_basis OR before_snapshot->>'revision' IS DISTINCT FROM p_expected::text
 THEN RAISE EXCEPTION 'Finding or authorization basis changed' USING ERRCODE='40001'; END IF;
 blockers:=CASE WHEN act='RECORD_RESPONSE' THEN current_state->'responseBlockers' ELSE current_state->'designationBlockers' END;
 summary:=CASE act WHEN 'RECORD_RESPONSE' THEN 'Record the exact management response and correction status without reaching an audit conclusion.'
 WHEN 'DESIGNATE_MANAGEMENT_LETTER' THEN 'Retain this finding and recommendation for management-letter consideration. No letter is generated.'
 ELSE 'Remove the current management-letter designation while retaining its history.' END;
 RETURN jsonb_build_object('requestId',p_request,'expectedRevision',p_expected::text,'reviewBasis',p_basis,
  'requestHash',encode(sha256(convert_to(jsonb_build_array('native-finding-request-v1',
   p_firm,p_client,p_engagement,p_finding,p_actor,p_epoch,p_request,p_expected::text,p_basis,canonical)::text,'UTF8')),'hex'),
  'canonicalInput',canonical,'before',before_snapshot,'nextRevision',(p_expected+1)::text,
  'canProceed',jsonb_array_length(blockers)=0,'blockers',blockers,'summary',summary);
END $$;

CREATE FUNCTION lock_native_audit_finding_write(p_firm uuid,p_client uuid,p_engagement uuid,p_actor uuid,p_epoch bigint,p_action text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; needed text; permission text; at_time timestamptz; staff_role text;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' THEN
  RAISE EXCEPTION 'Finding write requires fresh locked authority' USING ERRCODE='23514'; END IF;
 -- Authenticate the proposed scoped actor before taking the established firm-client-engagement locks.
 PERFORM public.native_audit_finding_context(p_firm,p_client,p_engagement,p_actor,p_epoch);
 PERFORM id FROM public."Firm" WHERE id=p_firm FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Finding scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Client" WHERE ("firmId",id)=(p_firm,p_client) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Finding scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Engagement" WHERE ("firmId","clientId",id)=(p_firm,p_client,p_engagement) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Finding scope denied' USING ERRCODE='42501'; END IF;
 at_time:=clock_timestamp();
 SELECT u.role INTO staff_role FROM public."User" u JOIN public."Membership" m ON m."userId"=u.id AND m.role=u.role
 WHERE u.id=p_actor AND u.active AND (m."firmId",m."clientId",m."engagementId")=(p_firm,p_client,p_engagement)
 AND u.role IN ('PREPARER','REVIEWER','APPROVER') FOR SHARE OF u,m;
 needed:=CASE WHEN p_action IN ('CREATE','RECORD_RESPONSE') THEN 'NATIVE_FINDING_RESPOND' ELSE 'NATIVE_FINDING_DESIGNATE' END;
 IF staff_role IS NULL OR (needed='NATIVE_FINDING_DESIGNATE' AND staff_role<>'APPROVER')
 THEN RAISE EXCEPTION 'Finding action authority denied' USING ERRCODE='42501'; END IF;
 FOREACH permission IN ARRAY ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE',needed] LOOP
  PERFORM g.id FROM public."RoleGrant" g WHERE g."userId"=p_actor AND g.capability=permission AND g."firmId"=p_firm
  AND (g."clientId"=p_client OR (g."clientId" IS NULL AND g."engagementId" IS NULL))
  AND (g."engagementId" IS NULL OR g."engagementId"=p_engagement)
  AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
  ORDER BY g.id LIMIT 1 FOR SHARE OF g;
  IF NOT FOUND THEN RAISE EXCEPTION 'Finding action authority denied' USING ERRCODE='42501'; END IF;
 END LOOP;
 ctx:=public.native_audit_finding_context(p_firm,p_client,p_engagement,p_actor,p_epoch);
 IF ctx->'professionalWorkBlocked' IS DISTINCT FROM 'false'::jsonb THEN
  RAISE EXCEPTION 'Professional work is blocked for this native finding' USING ERRCODE='23514'; END IF;
 RETURN ctx;
END $$;

CREATE FUNCTION validate_native_audit_finding_creation() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE ctx jsonb;
BEGIN
 ctx:=public.lock_native_audit_finding_write(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorId",NEW."actorEpoch",'CREATE');
 IF ctx->>'activationId' IS DISTINCT FROM NEW."activationId"::text
 OR ctx->>'engagementVersion' IS DISTINCT FROM NEW."engagementVersion"::text
 OR ctx->>'inputGeneration' IS DISTINCT FROM NEW."inputGeneration"::text
 THEN RAISE EXCEPTION 'Finding creation basis is stale' USING ERRCODE='40001'; END IF;
 IF translate(NEW."findingType",chr(13)||chr(10)||chr(9),'') ~ '[[:cntrl:]]'
 OR translate(NEW."impactDescription",chr(13)||chr(10)||chr(9),'') ~ '[[:cntrl:]]'
 THEN RAISE EXCEPTION 'Invalid finding description' USING ERRCODE='22023'; END IF;
 NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;

CREATE FUNCTION validate_native_audit_finding_amendment() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; fresh jsonb; canonical jsonb; snapshot jsonb; before_snapshot jsonb; utc_time text; corrected boolean;
BEGIN
 IF NOT NEW.reviewed OR NEW.action NOT IN ('RECORD_RESPONSE','DESIGNATE_MANAGEMENT_LETTER','UNDESIGNATE_MANAGEMENT_LETTER')
 THEN RAISE EXCEPTION 'Explicit finding review required' USING ERRCODE='22023'; END IF;
 canonical:=public.native_audit_finding_canonical_fields(NEW.fields);
 IF canonical->>'action' IS DISTINCT FROM NEW.action
 THEN RAISE EXCEPTION 'Exact finding action and fields required' USING ERRCODE='22023'; END IF;
 ctx:=public.lock_native_audit_finding_write(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorId",NEW."actorEpoch",NEW.action);
 IF ctx->>'activationId' IS DISTINCT FROM NEW."activationId"::text
 OR ctx->>'engagementVersion' IS DISTINCT FROM NEW."engagementVersion"::text
 OR ctx->>'inputGeneration' IS DISTINCT FROM NEW."inputGeneration"::text
 THEN RAISE EXCEPTION 'Finding action basis is stale' USING ERRCODE='40001'; END IF;
 PERFORM id FROM public."NativeAuditFinding" f WHERE (f."firmId",f."clientId",f."engagementId",f.id,f."activationId")=
 (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."findingId",NEW."activationId");
 IF NOT FOUND THEN RAISE EXCEPTION 'Finding scope denied' USING ERRCODE='42501'; END IF;
 -- The dedicated firm/client/engagement lock already serializes immutable finding writers.
 fresh:=public.native_audit_finding_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."findingId",NEW."actorId",NEW."actorEpoch",
  NEW."requestId",NEW."expectedRevision",NEW."reviewBasis"::text,canonical);
 IF fresh->>'requestHash' IS DISTINCT FROM NEW."requestHash"::text
 THEN RAISE EXCEPTION 'Changed reviewed finding intent' USING ERRCODE='23505'; END IF;
 IF fresh->'canProceed' IS DISTINCT FROM 'true'::jsonb
 THEN RAISE EXCEPTION 'Finding action is blocked under current authority' USING ERRCODE='23514'; END IF;
 NEW."createdAt":=clock_timestamp();
 utc_time:=to_char(NEW."createdAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
 before_snapshot:=fresh->'before';
 NEW."resultRevision":=NEW."expectedRevision"+1;
 snapshot:=before_snapshot||jsonb_build_object('revision',NEW."resultRevision"::text);
 IF NEW.action='RECORD_RESPONSE' THEN
  corrected:=(canonical->'response'->>'corrected')::boolean;
  snapshot:=snapshot||jsonb_build_object('managementResponse',canonical->'response'->>'managementResponse',
   'corrected',corrected,'status',CASE WHEN corrected THEN 'CORRECTED' ELSE 'EVALUATED' END);
 ELSIF NEW.action='DESIGNATE_MANAGEMENT_LETTER' THEN
  snapshot:=snapshot||jsonb_build_object('letterDesignatedAt',utc_time,'letterDesignatedByUserId',NEW."actorId",
   'letterRecommendation',canonical->'designation'->>'recommendation');
 ELSE
  snapshot:=snapshot||jsonb_build_object('letterDesignatedAt',NULL,'letterDesignatedByUserId',NULL,'letterRecommendation',NULL);
 END IF;
 NEW."amendmentId":=gen_random_uuid();
 NEW.fields:=canonical;
 NEW."before":=before_snapshot;
 NEW."after":=snapshot;
 NEW.preview:=fresh;
 RETURN NEW;
END $$;

CREATE TRIGGER native_audit_finding_creation_validate BEFORE INSERT ON "NativeAuditFinding"
 FOR EACH ROW EXECUTE FUNCTION validate_native_audit_finding_creation();
CREATE TRIGGER native_audit_finding_amendment_validate BEFORE INSERT ON "NativeAuditFindingAmendment"
 FOR EACH ROW EXECUTE FUNCTION validate_native_audit_finding_amendment();

REVOKE ALL ON FUNCTION native_audit_finding_granted(uuid,uuid,uuid,uuid,text),
 native_audit_finding_context(uuid,uuid,uuid,uuid,bigint),
 native_audit_finding_state(uuid,uuid,uuid,uuid,uuid,bigint),
 native_audit_finding_canonical_fields(jsonb),
 native_audit_finding_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,bigint,text,jsonb),
 lock_native_audit_finding_write(uuid,uuid,uuid,uuid,bigint,text),
 validate_native_audit_finding_creation(),validate_native_audit_finding_amendment() FROM PUBLIC;
-- Runtime grants are provisioned by the application: no new defaults, worker rights or service invitations.
COMMIT;

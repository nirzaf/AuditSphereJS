BEGIN;
ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
 'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE',
 'TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE','RISK_MANAGE','RISK_PARTNER_CLEAR',
 'REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND',
 'COMMERCIAL_MANAGE','PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD',
 'TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
 'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE','CONSOLIDATION_CREATE','ADJUSTMENT_MANAGEMENT_EVIDENCE','ANALYTICAL_PREPARATION',
 'JOURNAL_RISK_ANALYZE','JOURNAL_RISK_RECORD','NATIVE_BOOKKEEPING_PROFILE','COUNTERPARTY_MANAGE','COUNTERPARTY_REVIEW',
 'NATIVE_ACCOUNT_ROLE_MANAGE','NATIVE_ACCOUNT_ROLE_REVIEW','NATIVE_PERIOD_MANAGE','NATIVE_OPERATIONAL_JOURNAL_DRAFT',
 'NATIVE_OPERATIONAL_JOURNAL_REVIEW','NATIVE_OPERATIONAL_JOURNAL_POST','NATIVE_OPERATIONAL_JOURNAL_REVERSE',
 'NATIVE_OPERATIONAL_OPENING_PREPARE','NATIVE_OPERATIONAL_OPENING_APPROVE','NATIVE_INVOICE_DRAFT',
 'NATIVE_INVOICE_SUBMIT','NATIVE_INVOICE_REVIEW','NATIVE_INVOICE_APPROVE','NATIVE_OPEN_ITEM_READ','NATIVE_FINDING_RESPOND',
 'NATIVE_FINDING_DESIGNATE','NATIVE_POPULATION_REGISTER','NATIVE_CONFIRMATION_PREPARE','NATIVE_CONFIRMATION_APPROVE',
 'NATIVE_CONFIRMATION_CRITICALITY','NATIVE_PHYSICAL_CUSTODY','NATIVE_PRACTICE_FORECAST_READ','NATIVE_CREDIT_SUBMIT','NATIVE_CREDIT_REVIEW',
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT','NATIVE_LEDGER_CAPTURE','WORKPAPER_RESERVE','WORKPAPER_RESERVE_BREAK','NATIVE_PERIOD_READINESS','NATIVE_MANUAL_PROCEDURE_AUTHOR','NATIVE_MANUAL_PROCEDURE_PUBLISH'
));
CREATE TABLE "NativeManualProcedureDefinition" (
 id uuid PRIMARY KEY,
 "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL,
 "activationId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 "engagementVersion" int NOT NULL DEFAULT 0, "inputGeneration" bigint NOT NULL DEFAULT 0, revision int NOT NULL DEFAULT 1 CHECK(revision=1),
 code varchar(39) NOT NULL CHECK(code~'^MANUAL-[A-Z0-9][A-Z0-9-]{0,31}$'),
 title varchar(200) NOT NULL, wording varchar(4000) NOT NULL, rationale varchar(2000) NOT NULL,
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "actorSessionId" uuid NOT NULL, "actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),
 "requestId" uuid NOT NULL, reviewed boolean NOT NULL CHECK(reviewed), "reviewBasis" char(64) NOT NULL CHECK("reviewBasis"~'^[0-9a-f]{64}$'),
 "intentHash" char(64) NOT NULL DEFAULT '', "contentHash" char(64) NOT NULL DEFAULT '',
 "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT native_manual_procedure_definition_scope_key UNIQUE("firmId","clientId","engagementId",id),
 CONSTRAINT native_manual_procedure_definition_request_key UNIQUE("firmId","clientId","engagementId","actorUserId","requestId"),
 CONSTRAINT native_manual_procedure_definition_activation_fkey FOREIGN KEY("firmId","clientId","engagementId","activationId")
  REFERENCES "EngagementActivation"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CONSTRAINT native_manual_procedure_definition_code_key UNIQUE("firmId","clientId","engagementId","activationId","engagementVersion","inputGeneration",code),
 CONSTRAINT native_manual_procedure_definition_engagement_fkey FOREIGN KEY("firmId","clientId","engagementId")
   REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CHECK("engagementVersion">0 AND "inputGeneration">0 AND "intentHash"~'^[0-9a-f]{64}$' AND "contentHash"~'^[0-9a-f]{64}$')
);

CREATE TABLE "NativeManualProcedureDecision" (
 id uuid PRIMARY KEY,
 "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL, "definitionId" uuid NOT NULL,
 "activationId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 "engagementVersion" int NOT NULL DEFAULT 0, "inputGeneration" bigint NOT NULL DEFAULT 0,
 kind varchar(10) NOT NULL CHECK(kind IN ('PUBLISH','APPLICABLE')),
 "publicationId" uuid REFERENCES "NativeManualProcedureDecision"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 rationale varchar(2000) NOT NULL,
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "actorSessionId" uuid NOT NULL, "actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),
 "requestId" uuid NOT NULL, reviewed boolean NOT NULL CHECK(reviewed), "reviewBasis" char(64) NOT NULL CHECK("reviewBasis"~'^[0-9a-f]{64}$'),
 "intentHash" char(64) NOT NULL DEFAULT '', "contentHash" char(64) NOT NULL DEFAULT '',
 "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT native_manual_procedure_decision_definition_fkey FOREIGN KEY("firmId","clientId","engagementId","definitionId")
  REFERENCES "NativeManualProcedureDefinition"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CONSTRAINT native_manual_procedure_decision_kind_key UNIQUE("definitionId",kind),
 CONSTRAINT native_manual_procedure_decision_request_key UNIQUE("firmId","clientId","engagementId","actorUserId","requestId"),
 CONSTRAINT native_manual_procedure_decision_activation_fkey FOREIGN KEY("firmId","clientId","engagementId","activationId")
  REFERENCES "EngagementActivation"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CHECK(("publicationId" IS NOT NULL)=(kind='APPLICABLE')),
 CHECK("engagementVersion">0 AND "inputGeneration">0 AND "intentHash"~'^[0-9a-f]{64}$' AND "contentHash"~'^[0-9a-f]{64}$')
);

CREATE FUNCTION native_manual_procedure_hash(v jsonb) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT encode(sha256(convert_to(v::text,'UTF8')),'hex')
$$;

CREATE FUNCTION native_manual_procedure_text(s text,n int,one_line boolean) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT length(s) BETWEEN 1 AND n AND s=btrim(s,E' \t\n\r')
 AND (CASE WHEN one_line THEN s ELSE translate(s,chr(13)||chr(10)||chr(9),'') END) !~ '[[:cntrl:]]'
$$;

CREATE FUNCTION native_manual_procedure_authority(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,mode text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE allowed_role text; session_created timestamp; ctx jsonb; required text[]; perm text; t timestamp;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' OR mode IS NULL OR mode NOT IN ('AUTHOR','REVIEW')
 THEN RAISE EXCEPTION 'A current locked procedure context is required' USING ERRCODE='23514'; END IF;
 allowed_role:=CASE WHEN mode='AUTHOR' THEN 'PREPARER' ELSE 'APPROVER' END;
 PERFORM id FROM public."Firm" WHERE id=f FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Procedure scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Client" WHERE ("firmId",id)=(f,c) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Procedure scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Engagement" WHERE ("firmId","clientId",id)=(f,c,g) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Procedure scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."User" WHERE id=u AND active AND role=allowed_role FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Procedure actor denied' USING ERRCODE='42501'; END IF;
 SELECT q."createdAt" INTO session_created FROM public."StaffSession" q WHERE (q.id,q."userId")=(s,u)
  AND q."revokedAt" IS NULL AND q."expiresAt">(clock_timestamp() AT TIME ZONE 'UTC') FOR SHARE;
 IF NOT FOUND OR EXISTS(SELECT FROM public."IdentitySessionRevocation" x WHERE x."userId"=u AND session_created<x."revokedBefore")
 THEN RAISE EXCEPTION 'Procedure session unavailable' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public."Membership" m WHERE (m."firmId",m."clientId",m."engagementId",m."userId",m.role)=(f,c,g,u,allowed_role) FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Procedure seat denied' USING ERRCODE='42501'; END IF;
 required:=CASE WHEN mode='AUTHOR' THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','NATIVE_MANUAL_PROCEDURE_AUTHOR']
 ELSE ARRAY['ENGAGEMENT_READ','REVIEW_RESOLVE','NATIVE_MANUAL_PROCEDURE_PUBLISH'] END;
 t:=clock_timestamp() AT TIME ZONE 'UTC';
 FOREACH perm IN ARRAY required LOOP
  PERFORM a.id FROM public."RoleGrant" a WHERE (a."firmId",a."userId",a.capability)=(f,u,perm)
   AND (a."clientId"=c OR (a."clientId" IS NULL AND a."engagementId" IS NULL))
   AND (a."engagementId" IS NULL OR a."engagementId"=g)
   AND a."grantedAt"<=t AND a."revokedAt" IS NULL AND (a."expiresAt" IS NULL OR a."expiresAt">t)
   ORDER BY a.id LIMIT 1 FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Procedure action denied' USING ERRCODE='42501'; END IF;
 END LOOP;
 ctx:=public.native_audit_finding_context(f,c,g,u,e);
 IF ctx->'professionalWorkBlocked' IS DISTINCT FROM 'false'::jsonb OR ctx->>'state' NOT IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW')
 THEN RAISE EXCEPTION 'Professional work is blocked on this native audit' USING ERRCODE='23514'; END IF;
 RETURN jsonb_build_object('firmId',f,'clientId',c,'engagementId',g,'activationId',ctx->'activationId',
  'activationBasis',ctx->'activationBasis','engagementVersion',ctx->'engagementVersion','inputGeneration',ctx->'inputGeneration',
  'state',ctx->'state','intentId',ctx->'intentId','intentUpdated',ctx->'intentUpdated');
END $$;

CREATE FUNCTION native_manual_procedure_author_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,r uuid,cd text,ttl text,w text,why text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; payload jsonb; ch text; ih text;
BEGIN
 ctx:=public.native_manual_procedure_authority(f,c,g,u,s,e,'AUTHOR');
 IF r IS NULL OR cd IS NULL OR cd !~ '^MANUAL-[A-Z0-9][A-Z0-9-]{0,31}$' OR
  public.native_manual_procedure_text(ttl,200,true) IS DISTINCT FROM TRUE OR
  public.native_manual_procedure_text(w,4000,false) IS DISTINCT FROM TRUE OR
  public.native_manual_procedure_text(why,2000,false) IS DISTINCT FROM TRUE
 THEN RAISE EXCEPTION 'Invalid manual procedure definition' USING ERRCODE='22023'; END IF;
 payload:=jsonb_build_object('code',cd,'title',ttl,'wording',w,'rationale',why);
 ch:=public.native_manual_procedure_hash(jsonb_build_array('audit.manual-procedure.content.v1',payload));
 ih:=public.native_manual_procedure_hash(jsonb_build_array('audit.manual-procedure.author-intent.v1',f,c,g,u,r,payload));
 RETURN (ctx-'activationBasis'-'intentId'-'intentUpdated')||payload||jsonb_build_object('kind','AUTHOR','requestId',r,
  'revision',1,'contentHash',ch,'intentHash',ih,'reviewBasis',
  public.native_manual_procedure_hash(jsonb_build_array('audit.manual-procedure.author-review.v1',ctx,u,s,e::text,ih,ch)));
END $$;

CREATE FUNCTION native_manual_procedure_decision_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,r uuid,d uuid,k text,p uuid,why text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; orig public."NativeManualProcedureDefinition"%ROWTYPE; pub public."NativeManualProcedureDecision"%ROWTYPE; payload jsonb; ih text;
BEGIN
 ctx:=public.native_manual_procedure_authority(f,c,g,u,s,e,'REVIEW');
 IF r IS NULL OR d IS NULL OR k IS NULL OR k NOT IN ('PUBLISH','APPLICABLE') OR (p IS NOT NULL) IS DISTINCT FROM (k='APPLICABLE')
 OR public.native_manual_procedure_text(why,2000,false) IS DISTINCT FROM TRUE
 THEN RAISE EXCEPTION 'Invalid manual procedure decision' USING ERRCODE='22023'; END IF;
 SELECT * INTO orig FROM public."NativeManualProcedureDefinition" x WHERE (x."firmId",x."clientId",x."engagementId",x.id)=(f,c,g,d);
 IF NOT FOUND OR orig."actorUserId"=u THEN
  RAISE EXCEPTION 'An independent approver for the exact procedure is required' USING ERRCODE='42501'; END IF;
 IF (orig."activationId"::text,orig."engagementVersion"::text,orig."inputGeneration"::text)
 IS DISTINCT FROM (ctx->>'activationId',ctx->>'engagementVersion',ctx->>'inputGeneration')
 THEN RAISE EXCEPTION 'The definition was authored against an earlier engagement basis' USING ERRCODE='40001'; END IF;
 IF k='APPLICABLE' THEN
  SELECT * INTO pub FROM public."NativeManualProcedureDecision" x WHERE
   (x."firmId",x."clientId",x."engagementId",x."definitionId",x.id,x.kind)=(f,c,g,d,p,'PUBLISH')
   AND (x."activationId",x."engagementVersion",x."inputGeneration",x."contentHash")=
    (orig."activationId",orig."engagementVersion",orig."inputGeneration",orig."contentHash");
  IF NOT FOUND THEN RAISE EXCEPTION 'The exact independently published definition is required' USING ERRCODE='40001'; END IF;
 END IF;
 payload:=jsonb_build_object('definitionId',d,'kind',k,'publicationId',p,'rationale',why);
 ih:=public.native_manual_procedure_hash(jsonb_build_array('audit.manual-procedure.decision-intent.v1',f,c,g,u,r,payload));
 RETURN (ctx-'activationBasis'-'intentId'-'intentUpdated')||payload||jsonb_build_object('requestId',r,'revision',orig.revision,
  'code',orig.code,'title',orig.title,'wording',orig.wording,'definitionRationale',orig.rationale,'contentHash',orig."contentHash",'intentHash',ih,
  'reviewBasis',public.native_manual_procedure_hash(jsonb_build_array('audit.manual-procedure.decision-review.v1',
      ctx,u,s,e::text,ih,orig."contentHash",pub."reviewBasis")));
END $$;

CREATE FUNCTION retain_native_manual_procedure_author() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE preview jsonb;
BEGIN
 preview:=public.native_manual_procedure_author_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",
  NEW."actorSessionId",NEW."actorEpoch",NEW."requestId",NEW.code,NEW.title,NEW.wording,NEW.rationale);
 IF NOT NEW.reviewed OR NEW."reviewBasis" IS DISTINCT FROM preview->>'reviewBasis'
 THEN RAISE EXCEPTION 'Manual procedure definition review is stale' USING ERRCODE='40001'; END IF;
 IF EXISTS(SELECT FROM public."NativeManualProcedureDecision" x
  WHERE (x."firmId",x."clientId",x."engagementId",x."actorUserId",x."requestId")=
        (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",NEW."requestId"))
 THEN RAISE EXCEPTION 'The actor already used this request key in this engagement' USING ERRCODE='23505'; END IF;
 NEW."activationId":=(preview->>'activationId')::uuid;
 NEW."engagementVersion":=(preview->>'engagementVersion')::int;
 NEW."inputGeneration":=(preview->>'inputGeneration')::bigint;
 NEW."contentHash":=preview->>'contentHash';
 NEW."intentHash":=preview->>'intentHash';
 NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;

CREATE FUNCTION retain_native_manual_procedure_decision() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE preview jsonb;
BEGIN
 preview:=public.native_manual_procedure_decision_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",
  NEW."actorSessionId",NEW."actorEpoch",NEW."requestId",NEW."definitionId",NEW.kind,NEW."publicationId",NEW.rationale);
 IF NOT NEW.reviewed OR NEW."reviewBasis" IS DISTINCT FROM preview->>'reviewBasis'
 THEN RAISE EXCEPTION 'Manual procedure decision review is stale' USING ERRCODE='40001'; END IF;
 IF EXISTS(SELECT FROM public."NativeManualProcedureDefinition" x
  WHERE (x."firmId",x."clientId",x."engagementId",x."actorUserId",x."requestId")=
        (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",NEW."requestId"))
 THEN RAISE EXCEPTION 'The actor already used this request key in this engagement' USING ERRCODE='23505'; END IF;
 NEW."activationId":=(preview->>'activationId')::uuid;
 NEW."engagementVersion":=(preview->>'engagementVersion')::int;
 NEW."inputGeneration":=(preview->>'inputGeneration')::bigint;
 NEW."contentHash":=preview->>'contentHash';
 NEW."intentHash":=preview->>'intentHash';
 NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION native_manual_procedure_hash(jsonb),native_manual_procedure_text(text,int,boolean),
 native_manual_procedure_authority(uuid,uuid,uuid,uuid,uuid,bigint,text),
 native_manual_procedure_author_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,text,text,text),
 native_manual_procedure_decision_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid,text,uuid,text),
 retain_native_manual_procedure_author(),retain_native_manual_procedure_decision() FROM PUBLIC;

CREATE TRIGGER native_manual_procedure_author BEFORE INSERT ON "NativeManualProcedureDefinition"
 FOR EACH ROW EXECUTE FUNCTION retain_native_manual_procedure_author();
CREATE TRIGGER native_manual_procedure_decide BEFORE INSERT ON "NativeManualProcedureDecision"
 FOR EACH ROW EXECUTE FUNCTION retain_native_manual_procedure_decision();
CREATE TRIGGER native_manual_procedure_definition_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeManualProcedureDefinition"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER native_manual_procedure_decision_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeManualProcedureDecision"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;

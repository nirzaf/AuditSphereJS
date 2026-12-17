BEGIN;
ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
 'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE','TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE',
 'RISK_MANAGE','RISK_PARTNER_CLEAR','REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND','COMMERCIAL_MANAGE',
 'PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD','TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
 'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE','CONSOLIDATION_CREATE','ADJUSTMENT_MANAGEMENT_EVIDENCE','ANALYTICAL_PREPARATION','JOURNAL_RISK_ANALYZE','JOURNAL_RISK_RECORD','NATIVE_BOOKKEEPING_PROFILE',
 'COUNTERPARTY_MANAGE','COUNTERPARTY_REVIEW','NATIVE_ACCOUNT_ROLE_MANAGE','NATIVE_ACCOUNT_ROLE_REVIEW','NATIVE_PERIOD_MANAGE','NATIVE_OPERATIONAL_JOURNAL_DRAFT','NATIVE_OPERATIONAL_JOURNAL_REVIEW','NATIVE_OPERATIONAL_JOURNAL_POST',
 'NATIVE_OPERATIONAL_JOURNAL_REVERSE','NATIVE_OPERATIONAL_OPENING_PREPARE','NATIVE_OPERATIONAL_OPENING_APPROVE','NATIVE_INVOICE_DRAFT','NATIVE_INVOICE_SUBMIT','NATIVE_INVOICE_REVIEW','NATIVE_INVOICE_APPROVE','NATIVE_OPEN_ITEM_READ',
 'NATIVE_FINDING_RESPOND','NATIVE_FINDING_DESIGNATE','NATIVE_POPULATION_REGISTER','NATIVE_CONFIRMATION_PREPARE','NATIVE_CONFIRMATION_APPROVE','NATIVE_CONFIRMATION_CRITICALITY','NATIVE_PHYSICAL_CUSTODY','NATIVE_PRACTICE_FORECAST_READ',
 'NATIVE_CREDIT_SUBMIT','NATIVE_CREDIT_REVIEW','NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT','NATIVE_LEDGER_CAPTURE','WORKPAPER_RESERVE',
 'WORKPAPER_RESERVE_BREAK','NATIVE_PERIOD_READINESS','NATIVE_MANUAL_PROCEDURE_AUTHOR','NATIVE_MANUAL_PROCEDURE_PUBLISH','NATIVE_MANUAL_RESULT_SUBMIT','NATIVE_MANUAL_RESULT_REVIEW','NATIVE_GOING_CONCERN_PREPARE','NATIVE_GOING_CONCERN_REVIEW',
 'NATIVE_VARIANCE_PREPARE','NATIVE_VARIANCE_REVIEW','NATIVE_MANUAL_NOTE_REVIEW','NATIVE_MANUAL_NOTE_RESPOND','NATIVE_PROCEDURE_INBOX','NATIVE_QUALITATIVE_RISK_PREPARE','NATIVE_QUALITATIVE_RISK_APPROVE','NATIVE_PORTAL_JOURNAL_PUBLISH',
 'NATIVE_SUPPLEMENTAL_REVIEW_POINT','NATIVE_PBC_PUBLISH','NATIVE_PBC_STAGE_PDF','NATIVE_PBC_DELEGATION_APPROVE','NATIVE_PBC_VERIFY_SIMULATED','NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_PLAN','NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_MANAGE','NATIVE_EXTERNAL_PERIOD_READ',
 'NATIVE_DIFFERENCE_PREPARE','NATIVE_DIFFERENCE_REVIEW','NATIVE_DIFFERENCE_PARTNER','NATIVE_TB_SCHEDULE_PREPARE','NATIVE_TB_SCHEDULE_REVIEW','NATIVE_TB_ITEM_LIMITATION_PREPARE','NATIVE_TB_ITEM_LIMITATION_REVIEW','NATIVE_MANAGEMENT_LETTER_PREPARE',
 'NATIVE_MANAGEMENT_LETTER_SHARE','NATIVE_REPRESENTATION_PREPARE','NATIVE_REPRESENTATION_DISCLOSE','NATIVE_REPRESENTATION_SCAN_VERIFY','NATIVE_BANK_SCHEDULE_PREPARE','NATIVE_BANK_SCHEDULE_REVIEW','NATIVE_GL_CUTOFF_PREPARE','NATIVE_GL_CUTOFF_REVIEW',
 'NATIVE_BANK_SOURCE_APPROVE','NATIVE_CONTROLLED_LIBRARY_READ','NATIVE_CONTROLLED_LIBRARY_MANAGE'
));

CREATE TABLE public."NativeControlledCataloguePolicy" (
 id uuid PRIMARY KEY, "firmId" uuid NOT NULL REFERENCES public."Firm"(id),
 "programCode" varchar(64) NOT NULL CHECK ("programCode"~'^NATIVE-INDEPENDENT-[A-Z0-9-]{1,45}$'),
 reference varchar(160) NOT NULL CHECK (reference~'^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$'),
 "sourceHash" char(64) NOT NULL CHECK ("sourceHash"~'^[a-f0-9]{64}$'),"contentDigest" char(64) NOT NULL CHECK ("contentDigest"~'^[a-f0-9]{64}$'),
 "manifestText" text NOT NULL CHECK (octet_length("manifestText") BETWEEN 2 AND 262144),
 "effectiveFrom" timestamptz(6) NOT NULL,"validUntil" timestamptz(6) NOT NULL,
 "authorizedByUserId" uuid NOT NULL REFERENCES public."User"(id),
 "reviewedByUserId" uuid NOT NULL REFERENCES public."User"(id),
 "installedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 UNIQUE ("firmId",id),UNIQUE ("firmId",reference),UNIQUE ("firmId","sourceHash"),
 CHECK ("effectiveFrom"<"validUntil" AND "validUntil"<="effectiveFrom"+interval '366 days'),
 CHECK ("authorizedByUserId"<>"reviewedByUserId")
);
CREATE TABLE public."NativeControlledCataloguePolicyRevocation" (
 "firmId" uuid NOT NULL,"policyId" uuid PRIMARY KEY,"revokedByUserId" uuid NOT NULL REFERENCES public."User"(id),
 reason varchar(200) NOT NULL CHECK (reason=btrim(reason) AND length(reason)>0),
 "revokedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 UNIQUE ("firmId","policyId"),
 FOREIGN KEY ("firmId","policyId") REFERENCES public."NativeControlledCataloguePolicy"("firmId",id)
);
CREATE TABLE public."NativeControlledCatalogueVersion" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"policyId" uuid NOT NULL,
 version varchar(100) NOT NULL CHECK(version~'^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$'),
 "versionKey" varchar(100) NOT NULL CHECK("versionKey"=lower(version)),
 "createdByUserId" uuid NOT NULL REFERENCES public."User"(id),"createdAt" timestamptz(6) NOT NULL,
 UNIQUE ("firmId",id),UNIQUE ("firmId","policyId",id),UNIQUE ("firmId","policyId","versionKey"),
 FOREIGN KEY ("firmId","policyId") REFERENCES public."NativeControlledCataloguePolicy"("firmId",id)
);
CREATE TABLE public."NativeControlledCatalogueProcedure" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"versionId" uuid NOT NULL,
 "sourceProcedureId" varchar(80) NOT NULL,"sectionNumber" int NOT NULL,"sectionTitle" varchar(200) NOT NULL,
 ordinal int NOT NULL,"sourceWording" text NOT NULL,
 UNIQUE ("firmId","versionId","sourceProcedureId"),UNIQUE ("firmId","versionId","sectionNumber",ordinal),
 FOREIGN KEY ("firmId","versionId") REFERENCES public."NativeControlledCatalogueVersion"("firmId",id)
);
CREATE TABLE public."NativeControlledCatalogueCommand" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"policyId" uuid NOT NULL,"versionId" uuid NOT NULL,
 action varchar(10) NOT NULL CHECK(action IN ('PREPARE','PUBLISH')),
 "actorUserId" uuid NOT NULL REFERENCES public."User"(id),"actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),
 "commandId" uuid NOT NULL,fields jsonb NOT NULL, result jsonb NOT NULL,"recordedAt" timestamptz(6) NOT NULL,
 UNIQUE ("firmId","actorUserId","commandId"),
 UNIQUE ("firmId","versionId",action),
 FOREIGN KEY ("firmId","policyId","versionId") REFERENCES public."NativeControlledCatalogueVersion"("firmId","policyId",id)
);
CREATE TRIGGER ctl_catalogue_policy_retain BEFORE UPDATE OR DELETE OR TRUNCATE ON public."NativeControlledCataloguePolicy" FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_transition_mutation();
CREATE TRIGGER ctl_catalogue_revoke_retain BEFORE UPDATE OR DELETE OR TRUNCATE ON public."NativeControlledCataloguePolicyRevocation" FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_transition_mutation();
CREATE TRIGGER ctl_catalogue_version_retain BEFORE UPDATE OR DELETE OR TRUNCATE ON public."NativeControlledCatalogueVersion" FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_transition_mutation();
CREATE TRIGGER ctl_catalogue_procedure_retain BEFORE UPDATE OR DELETE OR TRUNCATE ON public."NativeControlledCatalogueProcedure" FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_transition_mutation();
CREATE TRIGGER ctl_catalogue_command_retain BEFORE UPDATE OR DELETE OR TRUNCATE ON public."NativeControlledCatalogueCommand" FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_transition_mutation();

CREATE FUNCTION public.native_ctl_catalogue_grant(f uuid,u uuid,cap text,t timestamptz) RETURNS boolean LANGUAGE sql VOLATILE SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM public."RoleGrant" g WHERE g."firmId"=f AND g."userId"=u AND g.capability=cap
 AND g."clientId" IS NULL AND g."engagementId" IS NULL AND g."revokedAt" IS NULL AND g."grantedAt"<=(t AT TIME ZONE 'UTC')
 AND (g."expiresAt" IS NULL OR g."expiresAt">(t AT TIME ZONE 'UTC')))
$$;
CREATE FUNCTION public.native_ctl_catalogue_manager(f uuid,u uuid,t timestamptz) RETURNS boolean LANGUAGE sql VOLATILE SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM public."User" us WHERE us.id=u AND us.active AND us.role='APPROVER')
  AND public.native_ctl_catalogue_grant(f,u,'NATIVE_CONTROLLED_LIBRARY_READ',t)
  AND public.native_ctl_catalogue_grant(f,u,'NATIVE_CONTROLLED_LIBRARY_MANAGE',t)
  AND (SELECT count(*)=1 AND bool_and(grade='ENGAGEMENT_PARTNER') FROM public."PracticeStaffGradeAssignment" g
   WHERE g."firmId"=f AND g."userId"=u AND g."effectiveFrom"<=(t AT TIME ZONE 'UTC')::date
    AND (g."effectiveTo" IS NULL OR g."effectiveTo">(t AT TIME ZONE 'UTC')::date))
$$;
CREATE FUNCTION public.native_ctl_catalogue_actor(f uuid,u uuid,s uuid,e bigint,manage boolean)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE t timestamptz:=clock_timestamp();
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public."User" a WHERE a.id=u AND a.active AND a.role IN ('APPROVER','REVIEWER','PREPARER'))
 OR e IS DISTINCT FROM (SELECT COALESCE(floor(extract(epoch FROM (max("revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint,0)
   FROM public."IdentitySessionRevocation" WHERE "userId"=u)
 OR NOT EXISTS(SELECT 1 FROM public."StaffSession" ss WHERE ss.id=s AND ss."userId"=u AND ss."revokedAt" IS NULL
   AND ss."expiresAt">(t AT TIME ZONE 'UTC')
   AND NOT EXISTS (SELECT FROM public."IdentitySessionRevocation" i
    WHERE i."userId"=u AND i."revokedBefore">ss."createdAt"))
 OR NOT public.native_ctl_catalogue_grant(f,u,'NATIVE_CONTROLLED_LIBRARY_READ',t)
 OR (manage AND NOT public.native_ctl_catalogue_manager(f,u,t))
 THEN RAISE EXCEPTION 'Independent catalogue authorization required' USING ERRCODE='42501'; END IF;
END $$;

CREATE FUNCTION public.native_ctl_catalogue_manifest(raw text) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE j json; r json; b jsonb; items jsonb:='[]'; i int; sn int; ord int; source text; title text; wording text;
 last_sn int:=0; last_ord int:=0; last_title text; seen text[]:='{}';
BEGIN
 IF raw IS NULL OR octet_length(raw) NOT BETWEEN 2 AND 262144 THEN RAISE EXCEPTION 'Invalid manifest size' USING ERRCODE='22023'; END IF;
 j:=raw::json;
 IF json_typeof(j)<>'array' THEN RAISE EXCEPTION 'Invalid manifest root' USING ERRCODE='22023'; END IF;
 i:=json_array_length(j);
 IF i NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'Invalid manifest count' USING ERRCODE='22023'; END IF;
 FOR r IN SELECT value FROM json_array_elements(j) LOOP
  IF json_typeof(r)<>'object' THEN RAISE EXCEPTION 'Invalid manifest row' USING ERRCODE='22023'; END IF;
  b:=r::jsonb;
  IF (SELECT count(*) FROM json_each(r))<>5 OR NOT(b ?& ARRAY['sourceProcedureId','sectionNumber','sectionTitle','ordinal','sourceWording'])
    OR json_typeof(r->'sourceProcedureId')<>'string' OR json_typeof(r->'sectionNumber')<>'number' OR json_typeof(r->'sectionTitle')<>'string'
    OR json_typeof(r->'ordinal')<>'number' OR json_typeof(r->'sourceWording')<>'string'
    OR r->>'sectionNumber' !~ '^[0-9]{1,2}$' OR r->>'ordinal' !~ '^[0-9]{1,3}$'
  THEN RAISE EXCEPTION 'Invalid manifest fields' USING ERRCODE='22023'; END IF;
  source:=r->>'sourceProcedureId'; sn:=(r->>'sectionNumber')::int; title:=r->>'sectionTitle'; ord:=(r->>'ordinal')::int; wording:=r->>'sourceWording';
  IF source !~ '^LOCAL-[A-Z0-9][A-Z0-9._-]{0,72}$' OR source=ANY(seen)
    OR sn NOT BETWEEN 1 AND 20 OR ord NOT BETWEEN 1 AND 500 OR sn<last_sn
    OR (sn=last_sn AND (ord<>last_ord+1 OR title<>last_title)) OR (sn>last_sn AND ord<>1)
    OR title<>btrim(title) OR length(title) NOT BETWEEN 1 AND 200 OR title~'[[:cntrl:]]'
    OR wording<>btrim(wording) OR length(wording) NOT BETWEEN 1 AND 4000 OR regexp_replace(wording,E'[\n\r\t]','','g')~'[[:cntrl:]]'
  THEN RAISE EXCEPTION 'Invalid manifest order, identity or text' USING ERRCODE='22023'; END IF;
  last_sn:=sn; last_ord:=ord; last_title:=title; seen:=array_append(seen,source); items:=items||jsonb_build_array(b);
 END LOOP;
 RETURN items;
END $$;

CREATE FUNCTION public.native_ctl_catalogue_bytes(v text) RETURNS bytea LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
 SELECT int4send(octet_length(convert_to(v,'UTF8')))||convert_to(v,'UTF8')
$$;
CREATE FUNCTION public.native_ctl_catalogue_digest(rows jsonb) RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
 SELECT encode(sha256(string_agg(public.native_ctl_catalogue_bytes(x->>'sourceProcedureId')||int4send((x->>'sectionNumber')::int)
 ||public.native_ctl_catalogue_bytes(x->>'sectionTitle')||int4send((x->>'ordinal')::int)||public.native_ctl_catalogue_bytes(x->>'sourceWording'),
 ''::bytea ORDER BY ordinality)),'hex') FROM jsonb_array_elements(rows) WITH ORDINALITY AS t(x,ordinality)
$$;
CREATE FUNCTION public.native_ctl_catalogue_policy_guard() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE now_at timestamptz; data jsonb; subjects uuid[];
BEGIN
 PERFORM 1 FROM public."Firm" WHERE id=NEW."firmId" FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unknown catalogue firm' USING ERRCODE='42501'; END IF;
 IF TG_TABLE_NAME='NativeControlledCataloguePolicyRevocation' THEN
  subjects:=ARRAY[NEW."revokedByUserId"];
 ELSE subjects:=ARRAY[NEW."authorizedByUserId",NEW."reviewedByUserId"]; END IF;
 PERFORM 1 FROM public."User" WHERE id=ANY(subjects) ORDER BY id FOR SHARE;
 PERFORM 1 FROM public."RoleGrant" WHERE "firmId"=NEW."firmId" AND "userId"=ANY(subjects) ORDER BY id FOR SHARE;
 PERFORM 1 FROM public."PracticeStaffGradeAssignment" WHERE "firmId"=NEW."firmId" AND "userId"=ANY(subjects) ORDER BY id FOR SHARE;
 now_at:=clock_timestamp();
 IF TG_TABLE_NAME='NativeControlledCataloguePolicyRevocation' THEN
  IF NOT public.native_ctl_catalogue_manager(NEW."firmId",NEW."revokedByUserId",now_at) THEN
   RAISE EXCEPTION 'Current catalogue revocation authority required' USING ERRCODE='42501'; END IF;
  NEW."revokedAt":=now_at; RETURN NEW;
 END IF;
 IF NEW."validUntil"<=now_at OR NEW."authorizedByUserId"=NEW."reviewedByUserId"
 OR NOT public.native_ctl_catalogue_manager(NEW."firmId",NEW."authorizedByUserId",now_at)
 OR NOT public.native_ctl_catalogue_manager(NEW."firmId",NEW."reviewedByUserId",now_at) THEN
  RAISE EXCEPTION 'Current independent policy approval required' USING ERRCODE='42501'; END IF;
 IF EXISTS(SELECT 1 FROM public."NativeControlledCataloguePolicy" p LEFT JOIN public."NativeControlledCataloguePolicyRevocation" rv
 ON rv."policyId"=p.id AND rv."firmId"=p."firmId" WHERE p."firmId"=NEW."firmId" AND rv."policyId" IS NULL
 AND tstzrange(p."effectiveFrom",p."validUntil",'[)')&&tstzrange(NEW."effectiveFrom",NEW."validUntil",'[)'))
 THEN RAISE EXCEPTION 'Overlapping independent catalogue policy' USING ERRCODE='23505'; END IF;
 data:=public.native_ctl_catalogue_manifest(NEW."manifestText");
 IF NEW."sourceHash" IS DISTINCT FROM encode(sha256(convert_to(NEW."manifestText",'UTF8')),'hex')
 OR NEW."contentDigest" IS DISTINCT FROM public.native_ctl_catalogue_digest(data)
 THEN RAISE EXCEPTION 'Catalogue manifest pin mismatch' USING ERRCODE='23514'; END IF;
 NEW."installedAt":=now_at;
 RETURN NEW;
END $$;
CREATE TRIGGER ctl_policy_guard BEFORE INSERT ON public."NativeControlledCataloguePolicy" FOR EACH ROW EXECUTE FUNCTION public.native_ctl_catalogue_policy_guard();
CREATE TRIGGER ctl_policy_revoke_guard BEFORE INSERT ON public."NativeControlledCataloguePolicyRevocation" FOR EACH ROW EXECUTE FUNCTION public.native_ctl_catalogue_policy_guard();

CREATE FUNCTION public.native_ctl_catalogue_policy(f uuid) RETURNS public."NativeControlledCataloguePolicy"
 LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE p public."NativeControlledCataloguePolicy"%ROWTYPE; now_at timestamptz:=clock_timestamp(); data jsonb;
BEGIN
 SELECT x.* INTO STRICT p FROM public."NativeControlledCataloguePolicy" x WHERE x."firmId"=f
 AND x."effectiveFrom"<=now_at AND x."validUntil">now_at
 AND NOT EXISTS(SELECT 1 FROM public."NativeControlledCataloguePolicyRevocation" rv WHERE rv."firmId"=f AND rv."policyId"=x.id);
 data:=public.native_ctl_catalogue_manifest(p."manifestText");
 IF p."sourceHash" IS DISTINCT FROM encode(sha256(convert_to(p."manifestText",'UTF8')),'hex')
  OR p."contentDigest" IS DISTINCT FROM public.native_ctl_catalogue_digest(data)
 THEN RAISE EXCEPTION 'Current independent catalogue manifest mismatch' USING ERRCODE='23514'; END IF;
 RETURN p;
EXCEPTION WHEN no_data_found THEN RAISE EXCEPTION 'No active independent catalogue' USING ERRCODE='P0002';
WHEN too_many_rows THEN RAISE EXCEPTION 'Multiple active independent catalogues' USING ERRCODE='23514';
END $$;

CREATE FUNCTION public.native_ctl_catalogue_metadata(p public."NativeControlledCataloguePolicy") RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('id',p.id,'reference',p.reference,'sourceHash',p."sourceHash",'contentDigest',p."contentDigest",
 'effectiveFrom',p."effectiveFrom",'validUntil',p."validUntil",'programCode',p."programCode")
$$;
CREATE FUNCTION public.native_ctl_catalogue_retained(f uuid,v uuid,p public."NativeControlledCataloguePolicy") RETURNS jsonb
 LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE rows jsonb;
BEGIN
 SELECT jsonb_agg(to_jsonb(x)-ARRAY['id','firmId','versionId'] ORDER BY "sectionNumber",ordinal,"sourceProcedureId") INTO rows
  FROM public."NativeControlledCatalogueProcedure" x WHERE "firmId"=f AND "versionId"=v;
 IF rows IS DISTINCT FROM public.native_ctl_catalogue_manifest(p."manifestText")
 OR public.native_ctl_catalogue_digest(rows) IS DISTINCT FROM p."contentDigest"::text
 THEN RAISE EXCEPTION 'Retained catalogue is not the complete approved manifest' USING ERRCODE='23514'; END IF;
 RETURN rows;
END $$;
CREATE FUNCTION public.native_ctl_catalogue_version_view(f uuid,v public."NativeControlledCatalogueVersion",
 p public."NativeControlledCataloguePolicy", approval public."NativeControlledCatalogueCommand") RETURNS jsonb
 LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('programVersionId',v.id,'version',v.version,'status',CASE WHEN approval.id IS NULL THEN 'DRAFT' ELSE 'PUBLISHED' END,
 'sourceHash',p."sourceHash",'contentDigest',p."contentDigest",'procedureCount',jsonb_array_length(public.native_ctl_catalogue_retained(f,v.id,p)),
 'createdByUserId',v."createdByUserId",'approvedByUserId',approval."actorUserId",
 'publicationReviewReference',approval.fields->>'publicationReviewReference','createdAt',v."createdAt",'approvedAt',approval."recordedAt")
$$;

CREATE FUNCTION public.native_ctl_catalogue_read(f uuid,u uuid,s uuid,e bigint,k text,v uuid,section int,term text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE p public."NativeControlledCataloguePolicy"%ROWTYPE; sv public."NativeControlledCatalogueVersion"%ROWTYPE;
 vers public."NativeControlledCatalogueVersion"%ROWTYPE; published public."NativeControlledCatalogueCommand"%ROWTYPE; prepared public."NativeControlledCatalogueCommand"%ROWTYPE;
 vv jsonb; selected jsonb:=NULL; section_rows jsonb:='[]'; versions jsonb:='[]'; result jsonb; item_rows jsonb; maxn int:=0;
 can_manage boolean; total int; title text;
BEGIN
 PERFORM public.native_ctl_catalogue_actor(f,u,s,e,false);
 p:=public.native_ctl_catalogue_policy(f);
 can_manage:=public.native_ctl_catalogue_manager(f,u,clock_timestamp());
 IF k='SECTION' THEN
  IF section IS NULL OR section NOT BETWEEN 1 AND 20 OR (term IS NOT NULL AND (length(term)>200 OR term~'[[:cntrl:]]')) THEN
   RAISE EXCEPTION 'Invalid catalogue section query' USING ERRCODE='22023'; END IF;
  SELECT * INTO sv FROM public."NativeControlledCatalogueVersion" WHERE "firmId"=f AND "policyId"=p.id AND id=v;
  IF NOT FOUND THEN RAISE EXCEPTION 'Catalogue version scope denied' USING ERRCODE='42501'; END IF;
  PERFORM public.native_ctl_catalogue_retained(f,sv.id,p);
  SELECT * INTO prepared FROM public."NativeControlledCatalogueCommand" WHERE "firmId"=f AND "policyId"=p.id AND "versionId"=sv.id AND action='PREPARE';
  IF prepared.id IS NULL OR prepared."actorUserId"<>sv."createdByUserId" OR prepared.fields->>'sourceHash' IS DISTINCT FROM p."sourceHash"::text
   THEN RAISE EXCEPTION 'Catalogue preparation receipt unavailable' USING ERRCODE='23514'; END IF;
  SELECT * INTO published FROM public."NativeControlledCatalogueCommand" WHERE "firmId"=f AND "policyId"=p.id AND "versionId"=sv.id AND action='PUBLISH';
  IF published.id IS NOT NULL AND (published."actorUserId"=sv."createdByUserId"
    OR published.fields->>'expectedContentDigest' IS DISTINCT FROM p."contentDigest"::text)
   THEN RAISE EXCEPTION 'Catalogue independent publication evidence unavailable' USING ERRCODE='23514'; END IF;
  SELECT min("sectionTitle"),count(*) FILTER(WHERE term IS NULL OR strpos("sourceProcedureId",term)>0 OR strpos("sourceWording",term)>0)
  INTO title,total FROM public."NativeControlledCatalogueProcedure" WHERE "firmId"=f AND "versionId"=v AND "sectionNumber"=section;
  IF title IS NULL THEN RAISE EXCEPTION 'Independent catalogue section absent' USING ERRCODE='P0002'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('procedureId',x.id,'sourceProcedureId',x."sourceProcedureId",'sectionNumber',x."sectionNumber",
   'sectionTitle',x."sectionTitle",'ordinal',x.ordinal,'sourceWording',x."sourceWording",'applicabilityCondition',NULL,'expectedEvidence',NULL) ORDER BY x.ordinal),'[]'::jsonb)
  INTO item_rows FROM (SELECT * FROM public."NativeControlledCatalogueProcedure" WHERE "firmId"=f AND "versionId"=v AND "sectionNumber"=section
    AND (term IS NULL OR strpos("sourceProcedureId",term)>0 OR strpos("sourceWording",term)>0) ORDER BY ordinal LIMIT 100) x;
  result:=jsonb_build_object('programVersionId',v,'sectionNumber',section,'sectionTitle',title,'items',item_rows,'totalCount',total,'page',1,'pageSize',100);
 ELSIF k='LIBRARY' THEN
  IF term IS NOT NULL AND term!~'^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$' THEN RAISE EXCEPTION 'Invalid catalogue version selector' USING ERRCODE='22023'; END IF;
  SELECT x.* INTO sv FROM public."NativeControlledCatalogueVersion" x WHERE x."firmId"=f AND x."policyId"=p.id
   ORDER BY (term IS NOT NULL AND x."versionKey"=lower(term)) DESC,
     (EXISTS(SELECT 1 FROM public."NativeControlledCatalogueCommand" c WHERE c."firmId"=f AND c."policyId"=p.id AND c."versionId"=x.id AND c.action='PUBLISH')) DESC,
     x."createdAt" DESC,x.id DESC LIMIT 1;
  FOR vers IN SELECT * FROM public."NativeControlledCatalogueVersion" WHERE "firmId"=f AND "policyId"=p.id ORDER BY "createdAt" DESC,id DESC LIMIT 101 LOOP
   maxn:=maxn+1;
   IF maxn>100 THEN RAISE EXCEPTION 'Catalogue version window exceeded' USING ERRCODE='23514'; END IF;
   SELECT * INTO prepared FROM public."NativeControlledCatalogueCommand" WHERE "firmId"=f AND "policyId"=p.id AND "versionId"=vers.id AND action='PREPARE';
   IF prepared.id IS NULL OR prepared."actorUserId"<>vers."createdByUserId" OR prepared.fields->>'sourceHash' IS DISTINCT FROM p."sourceHash"::text
   THEN RAISE EXCEPTION 'Catalogue preparation receipt unavailable' USING ERRCODE='23514'; END IF;
   SELECT * INTO published FROM public."NativeControlledCatalogueCommand" WHERE "firmId"=f AND "policyId"=p.id AND "versionId"=vers.id AND action='PUBLISH';
   IF published.id IS NOT NULL AND (published."actorUserId"=vers."createdByUserId" OR published.fields->>'expectedContentDigest' IS DISTINCT FROM p."contentDigest"::text)
   THEN RAISE EXCEPTION 'Catalogue independent publication evidence unavailable' USING ERRCODE='23514'; END IF;
   vv:=public.native_ctl_catalogue_version_view(f,vers,p,published)||
    jsonb_build_object('programCode',p."programCode",'sectionCount',(SELECT count(DISTINCT "sectionNumber")
      FROM public."NativeControlledCatalogueProcedure" WHERE "firmId"=f AND "versionId"=vers.id));
   versions:=versions||jsonb_build_array(vv);
   IF vers.id=sv.id THEN selected:=vv; END IF;
  END LOOP;
  IF sv.id IS NOT NULL THEN
   SELECT COALESCE(jsonb_agg(jsonb_build_object('sectionNumber',"sectionNumber",'sectionTitle',"sectionTitle",'procedureCount',n,'assertions','[]'::jsonb)
    ORDER BY "sectionNumber"),'[]'::jsonb) INTO section_rows FROM (
     SELECT "sectionNumber","sectionTitle",count(*) n FROM public."NativeControlledCatalogueProcedure"
      WHERE "firmId"=f AND "versionId"=sv.id GROUP BY "sectionNumber","sectionTitle") q;
  END IF;
  result:=jsonb_build_object('canPrepare',can_manage AND maxn<100,'canPublish',can_manage,
   'canPublishSelected',can_manage AND COALESCE(selected->>'status'='DRAFT',false) AND COALESCE((selected->>'createdByUserId')::uuid<>u,false),
   'versions',versions,'selectedVersion',selected,'sections',section_rows);
 ELSE RAISE EXCEPTION 'Invalid catalogue read intent' USING ERRCODE='22023'; END IF;
 PERFORM public.native_ctl_catalogue_actor(f,u,s,e,false);
 IF can_manage IS DISTINCT FROM public.native_ctl_catalogue_manager(f,u,clock_timestamp())
 OR (public.native_ctl_catalogue_policy(f)).id IS DISTINCT FROM p.id THEN
  RAISE EXCEPTION 'Catalogue scope or policy changed' USING ERRCODE='40001'; END IF;
 RETURN result||jsonb_build_object('nativeIndependentCatalogueOnly',true,'policy',public.native_ctl_catalogue_metadata(p));
END $$;

CREATE FUNCTION public.native_ctl_catalogue_write(f uuid,u uuid,s uuid,e bigint,q uuid,k text,v uuid,reviewed boolean,fields jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE p public."NativeControlledCataloguePolicy"%ROWTYPE; vers public."NativeControlledCatalogueVersion"%ROWTYPE;
 old public."NativeControlledCatalogueCommand"%ROWTYPE; pub public."NativeControlledCatalogueCommand"%ROWTYPE;
 prepared public."NativeControlledCatalogueCommand"%ROWTYPE; row jsonb; result jsonb; name text; review_ref text; stamp timestamptz;
BEGIN
 PERFORM public.native_ctl_catalogue_actor(f,u,s,e,true);
 IF reviewed IS DISTINCT FROM true OR q IS NULL OR q='00000000-0000-0000-0000-000000000000'::uuid
  OR fields IS NULL OR jsonb_typeof(fields)<>'object'
 THEN RAISE EXCEPTION 'Explicit review of exact catalogue intent required' USING ERRCODE='22023'; END IF;
 PERFORM 1 FROM public."Firm" WHERE id=f FOR UPDATE;
 PERFORM 1 FROM public."User" WHERE id=u FOR SHARE;
 PERFORM 1 FROM public."RoleGrant" WHERE "firmId"=f AND "userId"=u ORDER BY id FOR SHARE;
 PERFORM 1 FROM public."PracticeStaffGradeAssignment" WHERE "firmId"=f AND "userId"=u ORDER BY id FOR SHARE;
 PERFORM 1 FROM public."StaffSession" WHERE id=s AND "userId"=u FOR SHARE;
 PERFORM public.native_ctl_catalogue_actor(f,u,s,e,true);
 p:=public.native_ctl_catalogue_policy(f);
 SELECT * INTO old FROM public."NativeControlledCatalogueCommand" WHERE "firmId"=f AND "actorUserId"=u AND "commandId"=q;
 IF old.id IS NOT NULL THEN
  IF old."actorSessionId"<>s OR old."actorEpoch"<>e OR old.action<>k OR old."policyId"<>p.id OR old.fields IS DISTINCT FROM fields
    OR (k='PUBLISH' AND old."versionId" IS DISTINCT FROM v) THEN RAISE EXCEPTION 'Catalogue command identity conflict' USING ERRCODE='23505'; END IF;
  PERFORM public.native_ctl_catalogue_retained(f,old."versionId",p);
  RETURN old.result;
 END IF;
 stamp:=clock_timestamp();
 IF k='PREPARE' THEN
  name:=fields->>'version';
  IF v IS NOT NULL OR (fields-ARRAY['version','sourceHash'])<>'{}'::jsonb OR jsonb_typeof(fields->'version') IS DISTINCT FROM 'string'
   OR jsonb_typeof(fields->'sourceHash') IS DISTINCT FROM 'string' OR name!~'^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$'
  THEN RAISE EXCEPTION 'Invalid catalogue preparation' USING ERRCODE='22023'; END IF;
  IF fields->>'sourceHash' IS DISTINCT FROM p."sourceHash"::text THEN RAISE EXCEPTION 'Current catalogue source changed' USING ERRCODE='40001'; END IF;
  IF (SELECT count(*) FROM public."NativeControlledCatalogueVersion" WHERE "firmId"=f AND "policyId"=p.id)>=100
  THEN RAISE EXCEPTION 'Catalogue version limit reached' USING ERRCODE='23514'; END IF;
  INSERT INTO public."NativeControlledCatalogueVersion" VALUES(gen_random_uuid(),f,p.id,name,lower(name),u,stamp) RETURNING * INTO vers;
  FOR row IN SELECT value FROM jsonb_array_elements(public.native_ctl_catalogue_manifest(p."manifestText")) LOOP
   INSERT INTO public."NativeControlledCatalogueProcedure" VALUES(gen_random_uuid(),f,vers.id,row->>'sourceProcedureId',(row->>'sectionNumber')::int,
    row->>'sectionTitle',(row->>'ordinal')::int,row->>'sourceWording');
  END LOOP;
 ELSIF k='PUBLISH' THEN
  review_ref:=fields->>'publicationReviewReference';
  IF v IS NULL OR (fields-ARRAY['programVersionId','expectedContentDigest','publicationReviewReference'])<>'{}'::jsonb
   OR fields->>'programVersionId' IS DISTINCT FROM v::text OR jsonb_typeof(fields->'expectedContentDigest') IS DISTINCT FROM 'string'
   OR jsonb_typeof(fields->'publicationReviewReference') IS DISTINCT FROM 'string' OR review_ref<>btrim(review_ref)
   OR length(review_ref) NOT BETWEEN 1 AND 200 OR review_ref~'[[:cntrl:]]'
  THEN RAISE EXCEPTION 'Invalid catalogue publication' USING ERRCODE='22023'; END IF;
  IF fields->>'expectedContentDigest' IS DISTINCT FROM p."contentDigest"::text THEN RAISE EXCEPTION 'Reviewed catalogue changed' USING ERRCODE='40001'; END IF;
  SELECT * INTO vers FROM public."NativeControlledCatalogueVersion" WHERE "firmId"=f AND "policyId"=p.id AND id=v;
  IF NOT FOUND OR vers."createdByUserId"=u THEN RAISE EXCEPTION 'Separate current publisher required' USING ERRCODE='42501'; END IF;
  SELECT * INTO prepared FROM public."NativeControlledCatalogueCommand" WHERE "firmId"=f AND "policyId"=p.id AND "versionId"=v AND action='PREPARE';
  IF prepared.id IS NULL OR prepared."actorUserId"<>vers."createdByUserId" OR prepared.fields->>'sourceHash' IS DISTINCT FROM p."sourceHash"::text
   THEN RAISE EXCEPTION 'Current prepared manifest receipt missing' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM public."NativeControlledCatalogueCommand" WHERE "firmId"=f AND "policyId"=p.id AND "versionId"=v AND action='PUBLISH')
   THEN RAISE EXCEPTION 'Catalogue already independently published' USING ERRCODE='23505'; END IF;
  pub.id:=gen_random_uuid();pub."actorUserId":=u;pub.fields:=fields;pub."recordedAt":=stamp;
 ELSE RAISE EXCEPTION 'Invalid catalogue action' USING ERRCODE='22023'; END IF;
 result:=public.native_ctl_catalogue_version_view(f,vers,p,pub)||
  jsonb_build_object('nativeIndependentCatalogueOnly',true,'policy',public.native_ctl_catalogue_metadata(p),'commandId',q);
 PERFORM public.native_ctl_catalogue_actor(f,u,s,e,true);
 IF (public.native_ctl_catalogue_policy(f)).id IS DISTINCT FROM p.id THEN
  RAISE EXCEPTION 'Current catalogue policy changed' USING ERRCODE='40001'; END IF;
 INSERT INTO public."NativeControlledCatalogueCommand" VALUES(COALESCE(pub.id,gen_random_uuid()),f,p.id,vers.id,k,u,s,e,q,fields,result,stamp);
 RETURN result;
END $$;

CREATE FUNCTION public.native_ctl_catalogue_receipt(f uuid,u uuid,s uuid,e bigint,q uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE p public."NativeControlledCataloguePolicy"%ROWTYPE; r public."NativeControlledCatalogueCommand"%ROWTYPE;
BEGIN
 PERFORM public.native_ctl_catalogue_actor(f,u,s,e,true);
 p:=public.native_ctl_catalogue_policy(f);
 SELECT * INTO r FROM public."NativeControlledCatalogueCommand" WHERE "firmId"=f AND "policyId"=p.id AND "actorUserId"=u
   AND "actorSessionId"=s AND "actorEpoch"=e AND "commandId"=q;
 IF r.id IS NOT NULL THEN PERFORM public.native_ctl_catalogue_retained(f,r."versionId",p); END IF;
 PERFORM public.native_ctl_catalogue_actor(f,u,s,e,true);
 IF (public.native_ctl_catalogue_policy(f)).id IS DISTINCT FROM p.id THEN RAISE EXCEPTION 'Current catalogue policy changed' USING ERRCODE='40001'; END IF;
 RETURN jsonb_build_object('found',r.id IS NOT NULL,'receipt',CASE WHEN r.id IS NULL THEN NULL ELSE
  jsonb_build_object('action',r.action,'commandId',r."commandId",'actorUserId',u,'actorEpoch',e::text,
   'policyId',p.id,'fields',r.fields,'result',r.result) END);
END $$;

REVOKE ALL ON FUNCTION public.native_ctl_catalogue_grant(uuid,uuid,text,timestamptz),public.native_ctl_catalogue_manager(uuid,uuid,timestamptz),
 public.native_ctl_catalogue_actor(uuid,uuid,uuid,bigint,boolean), public.native_ctl_catalogue_manifest(text),public.native_ctl_catalogue_bytes(text),
 public.native_ctl_catalogue_digest(jsonb),public.native_ctl_catalogue_policy_guard(),public.native_ctl_catalogue_policy(uuid),
 public.native_ctl_catalogue_metadata(public."NativeControlledCataloguePolicy"),
 public.native_ctl_catalogue_retained(uuid,uuid,public."NativeControlledCataloguePolicy"),
 public.native_ctl_catalogue_version_view(uuid,public."NativeControlledCatalogueVersion",public."NativeControlledCataloguePolicy",public."NativeControlledCatalogueCommand"),
 public.native_ctl_catalogue_read(uuid,uuid,uuid,bigint,text,uuid,int,text),public.native_ctl_catalogue_write(uuid,uuid,uuid,bigint,uuid,text,uuid,boolean,jsonb),
 public.native_ctl_catalogue_receipt(uuid,uuid,uuid,bigint,uuid) FROM PUBLIC;
COMMIT;

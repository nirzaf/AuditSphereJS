CREATE OR REPLACE FUNCTION public.native_ctl_catalogue_read(f uuid,u uuid,s uuid,e bigint,k text,v uuid,section int,term text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE p public."NativeControlledCataloguePolicy"%ROWTYPE; sv public."NativeControlledCatalogueVersion"%ROWTYPE;
 vers public."NativeControlledCatalogueVersion"%ROWTYPE; published public."NativeControlledCatalogueCommand"%ROWTYPE; prepared public."NativeControlledCatalogueCommand"%ROWTYPE;
 vv jsonb; selected jsonb:=NULL; section_rows jsonb:='[]'; versions jsonb:='[]'; result jsonb; item_rows jsonb; maxn int:=0;
 can_manage boolean; total int; title text; page_number int:=1;
BEGIN
 PERFORM public.native_ctl_catalogue_actor(f,u,s,e,false);
 p:=public.native_ctl_catalogue_policy(f);
 can_manage:=public.native_ctl_catalogue_manager(f,u,clock_timestamp());
 IF k='SECTION' OR k~'^SECTION:[1-5]$' THEN
  -- A manifest can contain up to 500 procedures. Preserve the existing page of 100,
  -- including SECTION for old callers; no signature or execute grants change.
  IF k<>'SECTION' THEN page_number:=right(k,1)::int; END IF;
  term:=NULLIF(btrim(term),'');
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
   'sectionTitle',x."sectionTitle",'ordinal',x.ordinal,'sourceWording',x."sourceWording",'applicabilityCondition',NULL,'expectedEvidence',NULL) ORDER BY x.ordinal,x."sourceProcedureId"),'[]'::jsonb)
  INTO item_rows FROM (SELECT * FROM public."NativeControlledCatalogueProcedure" WHERE "firmId"=f AND "versionId"=v AND "sectionNumber"=section
    AND (term IS NULL OR strpos("sourceProcedureId",term)>0 OR strpos("sourceWording",term)>0) ORDER BY ordinal,"sourceProcedureId" LIMIT 100 OFFSET ((page_number-1)*100)) x;
  result:=jsonb_build_object('programVersionId',v,'sectionNumber',section,'sectionTitle',title,'items',item_rows,'totalCount',total,'page',page_number,'pageSize',100);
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

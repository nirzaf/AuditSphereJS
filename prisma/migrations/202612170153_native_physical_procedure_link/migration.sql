BEGIN;

CREATE TABLE "NativePhysicalProcedureLink" (
 id uuid PRIMARY KEY,
 "firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"itemId" uuid NOT NULL,"definitionId" uuid NOT NULL,
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),
 "activationId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 "engagementVersion" int NOT NULL DEFAULT 0,"inputGeneration" bigint NOT NULL DEFAULT 0,
 "publicationId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000' REFERENCES "NativeManualProcedureDecision"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "applicabilityId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000' REFERENCES "NativeManualProcedureDecision"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "contentHash" char(64) NOT NULL DEFAULT '',
 "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT native_physical_procedure_link_pair_key UNIQUE("firmId","clientId","engagementId","itemId","definitionId"),
 CONSTRAINT native_physical_procedure_link_item_fkey FOREIGN KEY("firmId","clientId","engagementId","itemId","activationId")
  REFERENCES "NativePhysicalItem"("firmId","clientId","engagementId",id,"activationId") ON DELETE RESTRICT ON UPDATE NO ACTION,
 CONSTRAINT native_physical_procedure_link_definition_fkey FOREIGN KEY("firmId","clientId","engagementId","definitionId")
  REFERENCES "NativeManualProcedureDefinition"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CHECK("engagementVersion">0 AND "inputGeneration">0 AND "contentHash"~'^[0-9a-f]{64}$')
);

-- Only actors with a current custody grant and an independent existing right to see the
-- native supplemental definition may create or recover this descriptive association.
CREATE FUNCTION native_physical_procedure_basis(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,it uuid,def uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE staffrole text; ctx jsonb; t timestamp; perm text;
 d public."NativeManualProcedureDefinition"%ROWTYPE; a public."NativeManualProcedureDecision"%ROWTYPE;
BEGIN
 SELECT x.role INTO staffrole FROM public."User" x WHERE x.id=u AND x.active;
 IF staffrole IS NULL OR staffrole NOT IN ('PREPARER','APPROVER')
 THEN RAISE EXCEPTION 'Physical association scope denied' USING ERRCODE='42501'; END IF;
 ctx:=public.native_manual_procedure_authority(f,c,g,u,s,e,CASE WHEN staffrole='PREPARER' THEN 'AUTHOR' ELSE 'REVIEW' END);
 t:=clock_timestamp() AT TIME ZONE 'UTC';
 FOREACH perm IN ARRAY ARRAY['NATIVE_PHYSICAL_CUSTODY','FIELDWORK_WRITE'] LOOP
  PERFORM p.id FROM public."RoleGrant" p WHERE (p."firmId",p."userId",p.capability)=(f,u,perm) AND
   (p."clientId"=c OR (p."clientId" IS NULL AND p."engagementId" IS NULL)) AND (p."engagementId" IS NULL OR p."engagementId"=g)
   AND p."grantedAt"<=t AND p."revokedAt" IS NULL AND (p."expiresAt" IS NULL OR p."expiresAt">t)
  ORDER BY p.id LIMIT 1 FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Physical association authority denied' USING ERRCODE='42501'; END IF;
 END LOOP;
 IF NOT EXISTS(SELECT FROM public."NativePhysicalItem" x WHERE (x."firmId",x."clientId",x."engagementId",x.id)=(f,c,g,it))
 THEN RAISE EXCEPTION 'Physical custody scope denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO d FROM public."NativeManualProcedureDefinition" x WHERE (x."firmId",x."clientId",x."engagementId",x.id)=(f,c,g,def);
 IF NOT FOUND THEN RAISE EXCEPTION 'Supplemental procedure scope denied' USING ERRCODE='42501'; END IF;
 IF (d."activationId"::text,d."engagementVersion"::text,d."inputGeneration"::text)
  IS DISTINCT FROM (ctx->>'activationId',ctx->>'engagementVersion',ctx->>'inputGeneration') OR NOT EXISTS(
  SELECT FROM public."NativePhysicalItem" x WHERE (x."firmId",x."clientId",x."engagementId",x.id,x."activationId")=(f,c,g,it,d."activationId"))
 THEN RAISE EXCEPTION 'Physical item and supplemental procedure must share the current activation' USING ERRCODE='23514'; END IF;
 SELECT x.* INTO a FROM public."NativeManualProcedureDecision" x JOIN public."NativeManualProcedureDecision" p
  ON (p."firmId",p."clientId",p."engagementId",p."definitionId",p.id,p.kind)=(f,c,g,def,x."publicationId",'PUBLISH')
 WHERE (x."firmId",x."clientId",x."engagementId",x."definitionId",x.kind)=(f,c,g,def,'APPLICABLE')
  AND (x."activationId",x."engagementVersion",x."inputGeneration",x."contentHash")=(d."activationId",d."engagementVersion",d."inputGeneration",d."contentHash")
  AND (p."activationId",p."engagementVersion",p."inputGeneration",p."contentHash")=(d."activationId",d."engagementVersion",d."inputGeneration",d."contentHash")
  AND d."actorUserId" NOT IN (p."actorUserId",x."actorUserId");
 IF NOT FOUND THEN RAISE EXCEPTION 'The exact supplemental procedure must be independently published and applicable' USING ERRCODE='23514'; END IF;
 RETURN jsonb_build_object('nativePhysicalAssociationOnly',true,'activationId',d."activationId",
  'engagementVersion',d."engagementVersion",'inputGeneration',d."inputGeneration"::text,
  'publicationId',a."publicationId",'applicabilityId',a.id,'contentHash',d."contentHash");
END $$;

CREATE FUNCTION retain_native_physical_procedure_link() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE b jsonb;
BEGIN
 b:=public.native_physical_procedure_basis(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",
   NEW."actorSessionId",NEW."actorEpoch",NEW."itemId",NEW."definitionId");
 NEW."activationId":=(b->>'activationId')::uuid;
 NEW."engagementVersion":=(b->>'engagementVersion')::int;
 NEW."inputGeneration":=(b->>'inputGeneration')::bigint;
 NEW."publicationId":=(b->>'publicationId')::uuid;
 NEW."applicabilityId":=(b->>'applicabilityId')::uuid;
 NEW."contentHash":=b->>'contentHash';
 NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION native_physical_procedure_basis(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid),retain_native_physical_procedure_link() FROM PUBLIC;
CREATE TRIGGER native_physical_procedure_link_insert BEFORE INSERT ON "NativePhysicalProcedureLink" FOR EACH ROW EXECUTE FUNCTION retain_native_physical_procedure_link();
CREATE TRIGGER native_physical_procedure_link_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativePhysicalProcedureLink" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;

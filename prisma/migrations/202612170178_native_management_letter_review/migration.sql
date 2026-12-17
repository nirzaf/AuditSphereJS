BEGIN;
CREATE TABLE "NativeManagementLetterComment" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"reviewId" uuid NOT NULL,
 "actorUserId" uuid NOT NULL REFERENCES "PortalUser"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,"actorSessionId" uuid NOT NULL,
 "requestId" uuid NOT NULL,body varchar(4000) NOT NULL,"bodySha256" char(64) NOT NULL DEFAULT '',"createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_letter_comment_scope UNIQUE("firmId","clientId","engagementId",id),
 CONSTRAINT native_letter_comment_key UNIQUE("firmId","actorUserId","requestId"),
 CONSTRAINT native_letter_comment_review FOREIGN KEY("firmId","clientId","engagementId","reviewId")
  REFERENCES "NativeManagementLetterDisclosure"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CHECK("bodySha256"~'^[0-9a-f]{64}$')
);
CREATE TABLE "NativeManagementLetterResolution" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"commentId" uuid NOT NULL,
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,"actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL,
 "requestId" uuid NOT NULL,resolution varchar(4000) NOT NULL,reviewed boolean NOT NULL CHECK(reviewed),
 "reviewBasis" char(64) NOT NULL,"requestHash" char(64) NOT NULL,"receiptJson" jsonb NOT NULL DEFAULT '{}',
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_letter_resolution_once UNIQUE("commentId"),
 CONSTRAINT native_letter_resolution_request UNIQUE("firmId","clientId","engagementId","actorUserId","requestId"),
 CONSTRAINT native_letter_resolution_comment FOREIGN KEY("firmId","clientId","engagementId","commentId")
  REFERENCES "NativeManagementLetterComment"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CHECK("reviewBasis"~'^[0-9a-f]{64}$' AND "requestHash"~'^[0-9a-f]{64}$')
);
CREATE TABLE "NativeManagementLetterAcknowledgement" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"reviewId" uuid NOT NULL,
 "actorUserId" uuid NOT NULL REFERENCES "PortalUser"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,"actorSessionId" uuid NOT NULL,
 sha256 char(64) NOT NULL CHECK(sha256~'^[a-f0-9]{64}$'),reviewed boolean NOT NULL CHECK(reviewed),
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_letter_ack_once UNIQUE("reviewId"),
 CONSTRAINT native_letter_ack_review FOREIGN KEY("firmId","clientId","engagementId","reviewId")
  REFERENCES "NativeManagementLetterDisclosure"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION
);
CREATE INDEX native_letter_comments_scope ON "NativeManagementLetterComment"("firmId","clientId","engagementId","reviewId","createdAt",id);

CREATE FUNCTION native_management_letter_visible(f uuid,c uuid,g uuid,w uuid,m uuid,u uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT FROM public."NativeManagementLetterDisclosure" x
  JOIN public."NativeManagementLetterDraft" d ON (d."firmId",d."clientId",d."engagementId",d.id)=(f,c,g,x."draftId")
  CROSS JOIN LATERAL (SELECT public.native_management_letter_audience(f,c,g,x."membershipId") AS a) t
  WHERE (x."firmId",x."clientId",x."engagementId",x.id,x.action,x."membershipId",x."recipientUserId")=(f,c,g,w,'SHARE',m,u)
   AND (t.a->>'membershipVersion',t.a->>'receiptId',t.a->>'termsDigest')=(x."membershipVersion"::text,x."consentReceiptId"::text,x."termsDigest"::text)
   AND x."contentSha256"=d.sha256 AND d."sourceModel"=public.native_management_letter_model(f,c,g)
   AND NOT EXISTS(SELECT FROM public."NativeManagementLetterDisclosure" t WHERE t."reviewId"=x.id AND t.action='WITHDRAW'))
$$;
-- Keep the raw portal consent resolver private. This fixed-search-path entry point
-- authenticates the precise caller and checks current membership before returning any proof.
CREATE FUNCTION native_management_letter_client(f uuid,c uuid,g uuid,w uuid,u uuid,s uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE x public."NativeManagementLetterDisclosure"%ROWTYPE;
BEGIN
 PERFORM public.native_shared_pbc_context(f,c,g);
 SELECT * INTO x FROM public."NativeManagementLetterDisclosure" d
  WHERE (d."firmId",d."clientId",d."engagementId",d.id,d.action,d."recipientUserId")=(f,c,g,w,'SHARE',u);
 IF NOT FOUND OR NOT public.native_management_letter_visible(f,c,g,w,x."membershipId",u)
  OR public.native_portal_journal_member(f,c,g,x."membershipId",x."consentReceiptId",x."termsDigest",u,s) IS DISTINCT FROM x."membershipVersion"
 THEN RAISE EXCEPTION 'Current exact letter recipient and artifact required' USING ERRCODE='42501'; END IF;
 IF s IS NULL THEN RAISE EXCEPTION 'Current local portal session required' USING ERRCODE='42501'; END IF;
 RETURN x."contentSha256";
END $$;
CREATE FUNCTION native_management_letter_comment_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM public.native_management_letter_client(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."reviewId",NEW."actorUserId",NEW."actorSessionId");
 IF NEW."requestId"='00000000-0000-0000-0000-000000000000' OR public.native_manual_procedure_text(NEW.body,4000,false) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Bounded letter comment is required' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT FROM public."NativeManagementLetterAcknowledgement" x WHERE x."reviewId"=NEW."reviewId")
 THEN RAISE EXCEPTION 'This letter has already been acknowledged' USING ERRCODE='23514'; END IF;
 IF (SELECT count(*) FROM (SELECT 1 FROM public."NativeManagementLetterComment" x WHERE x."reviewId"=NEW."reviewId" LIMIT 100) z)>=100
 THEN RAISE EXCEPTION 'The native review thread limit was reached' USING ERRCODE='23514'; END IF;
 NEW."bodySha256":=encode(sha256(convert_to(NEW.body,'UTF8')),'hex');NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;

-- Keep the raw portal consent resolver private. This fixed-search-path entry point
-- authenticates the precise caller and checks current membership before returning any proof.
CREATE FUNCTION native_management_letter_resolve_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,r uuid,k uuid,wording text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; note public."NativeManagementLetterComment"%ROWTYPE;
 share public."NativeManagementLetterDisclosure"%ROWTYPE; basis text; draft_maker uuid;
BEGIN
 ctx:=public.native_management_letter_staff(f,c,g,u,s,e,'RESOLVE');
 IF r IS NULL OR r='00000000-0000-0000-0000-000000000000' OR
 public.native_manual_procedure_text(wording,4000,false) IS DISTINCT FROM true
 THEN RAISE EXCEPTION 'Exact bounded comment resolution required' USING ERRCODE='22023'; END IF;
 SELECT * INTO note FROM public."NativeManagementLetterComment" x WHERE (x."firmId",x."clientId",x."engagementId",x.id)=(f,c,g,k);
 IF NOT FOUND THEN RAISE EXCEPTION 'Comment scope denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO share FROM public."NativeManagementLetterDisclosure" x WHERE (x."firmId",x."clientId",x."engagementId",x.id,x.action)=(f,c,g,note."reviewId",'SHARE');
 IF NOT FOUND OR NOT public.native_management_letter_visible(f,c,g,share.id,share."membershipId",share."recipientUserId")
  OR public.native_portal_journal_member(f,c,g,share."membershipId",share."consentReceiptId",share."termsDigest",NULL,NULL) IS DISTINCT FROM share."membershipVersion"
 THEN RAISE EXCEPTION 'Exact current accessible letter review required' USING ERRCODE='42501'; END IF;
 SELECT "actorUserId" INTO draft_maker FROM public."NativeManagementLetterDraft" x WHERE (x."firmId",x."clientId",x."engagementId",x.id)=(f,c,g,share."draftId");
 IF draft_maker IS NULL OR draft_maker=u THEN RAISE EXCEPTION 'Independent staff resolution required' USING ERRCODE='42501'; END IF;
 IF EXISTS(SELECT FROM public."NativeManagementLetterResolution" x WHERE x."commentId"=k)
 OR EXISTS(SELECT FROM public."NativeManagementLetterAcknowledgement" x WHERE x."reviewId"=share.id)
 THEN RAISE EXCEPTION 'Comment is already resolved or closed' USING ERRCODE='40001'; END IF;
 basis:=public.native_manual_procedure_hash(jsonb_build_array('management-letter-resolution-v1',f,c,g,u,s,e,ctx,k,note."bodySha256",share.id,share."contentSha256",share."requestHash"));
 RETURN jsonb_build_object('nativeUnsignedManagementLetterOnly',true,'action','RESOLVE','requestId',r,'engagementId',g,'commentId',k,
  'reviewId',share.id,'deliverableId',share."draftId",'sha256',share."contentSha256",'body',note.body,'bodySha256',note."bodySha256",
  'resolution',wording,'reviewBasis',basis,'requestHash',public.native_manual_procedure_hash(jsonb_build_array('management-letter-resolution-v1',r,basis,wording)),
  'canProceed',true);
END $$;
CREATE FUNCTION native_management_letter_resolution_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE p jsonb;
BEGIN
 p:=public.native_management_letter_resolve_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",NEW."actorSessionId",
  NEW."actorEpoch",NEW."requestId",NEW."commentId",NEW.resolution);
 IF NOT NEW.reviewed OR NEW."reviewBasis" IS DISTINCT FROM p->>'reviewBasis' OR NEW."requestHash" IS DISTINCT FROM p->>'requestHash'
 THEN RAISE EXCEPTION 'Exact comment resolution preview changed' USING ERRCODE='40001'; END IF;
 NEW."createdAt":=clock_timestamp();
 NEW."receiptJson":=(p-'canProceed'-'body')||jsonb_build_object('id',NEW.id,'actorUserId',NEW."actorUserId",'status','RESOLVED','createdAt',NEW."createdAt");
 RETURN NEW;
END $$;
CREATE FUNCTION native_management_letter_ack_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE expected text;
BEGIN
 expected:=public.native_management_letter_client(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."reviewId",NEW."actorUserId",NEW."actorSessionId");
 IF NOT NEW.reviewed OR NEW.sha256 IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Exact shared artifact digest required' USING ERRCODE='40001'; END IF;
 IF EXISTS(SELECT FROM public."NativeManagementLetterComment" c
   WHERE (c."firmId",c."clientId",c."engagementId",c."reviewId")=(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."reviewId")
     AND NOT EXISTS(SELECT FROM public."NativeManagementLetterResolution" r WHERE (r."firmId",r."clientId",r."engagementId",r."commentId")=(c."firmId",c."clientId",c."engagementId",c.id)))
 THEN RAISE EXCEPTION 'Open comments must be resolved before acknowledging this draft' USING ERRCODE='23514'; END IF;
 NEW."createdAt":=clock_timestamp(); RETURN NEW;
END $$;
CREATE TRIGGER native_letter_comment_insert BEFORE INSERT ON "NativeManagementLetterComment" FOR EACH ROW EXECUTE FUNCTION native_management_letter_comment_insert();
CREATE TRIGGER native_letter_resolution_insert BEFORE INSERT ON "NativeManagementLetterResolution" FOR EACH ROW EXECUTE FUNCTION native_management_letter_resolution_insert();
CREATE TRIGGER native_letter_ack_insert BEFORE INSERT ON "NativeManagementLetterAcknowledgement" FOR EACH ROW EXECUTE FUNCTION native_management_letter_ack_insert();
CREATE TRIGGER native_letter_comment_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeManagementLetterComment" FOR EACH STATEMENT EXECUTE FUNCTION native_difference_immutable();
CREATE TRIGGER native_letter_resolution_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeManagementLetterResolution" FOR EACH STATEMENT EXECUTE FUNCTION native_difference_immutable();
CREATE TRIGGER native_letter_ack_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeManagementLetterAcknowledgement" FOR EACH STATEMENT EXECUTE FUNCTION native_difference_immutable();
REVOKE ALL ON "NativeManagementLetterComment","NativeManagementLetterResolution","NativeManagementLetterAcknowledgement" FROM PUBLIC;
REVOKE ALL ON FUNCTION native_management_letter_visible(uuid,uuid,uuid,uuid,uuid,uuid),
 native_management_letter_client(uuid,uuid,uuid,uuid,uuid,uuid),native_management_letter_resolve_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid,text),
 native_management_letter_comment_insert(),native_management_letter_resolution_insert(),native_management_letter_ack_insert() FROM PUBLIC;
COMMIT;

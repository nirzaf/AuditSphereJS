-- Native manual subsequent-event register; no procedure, evidence object, release, or imported lineage.
CREATE TABLE "NativeSubsequentEvent" (
  "id" uuid PRIMARY KEY CHECK ("id"<>'00000000-0000-0000-0000-000000000000'),
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL,
  "eventDate" date NOT NULL CHECK ("eventDate" BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  "description" text NOT NULL CHECK (length("description") BETWEEN 1 AND 4000 AND btrim("description")="description"),
  "recordedByUserId" uuid NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT "NativeSubsequentEvent_scope_key" UNIQUE ("firmId","clientId","engagementId","id"),
  CONSTRAINT "NativeSubsequentEvent_engagement_fkey" FOREIGN KEY ("firmId","clientId","engagementId")
    REFERENCES "Engagement"("firmId","clientId","id") ON DELETE RESTRICT
);
CREATE INDEX "NativeSubsequentEvent_list_idx" ON "NativeSubsequentEvent" ("firmId","clientId","engagementId","eventDate","id");
-- UTF-8 descriptions can exceed the B-tree entry limit. Colliding distinct descriptions fail closed.
CREATE UNIQUE INDEX "NativeSubsequentEvent_identity_key" ON "NativeSubsequentEvent"
 ("firmId","clientId","engagementId","eventDate",(public.digest("description",'sha256')));

CREATE TABLE "NativeSubsequentEventRevision" (
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL, "eventId" uuid NOT NULL,
  "revision" bigint NOT NULL CHECK ("revision">0),
  "action" text NOT NULL CHECK ("action" IN ('PREPARE','REVIEW')),
  "periodEndDate" date NOT NULL CHECK ("periodEndDate" BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  "classification" text NOT NULL CHECK ("classification" IN ('PENDING_ASSESSMENT','ADJUSTING','NON_ADJUSTING')),
  "adjustmentRequired" boolean NOT NULL, "disclosureRequired" boolean NOT NULL,
  "disclosureReference" text CHECK (length("disclosureReference") BETWEEN 1 AND 200 AND btrim("disclosureReference")="disclosureReference"),
  "rationale" text CHECK (length("rationale") BETWEEN 1 AND 4000 AND btrim("rationale")="rationale"),
  "currency" varchar(3) NOT NULL CHECK ("currency" ~ '^[A-Z]{3}$'),
  "financialEffect" numeric(19,6),
  "evidenceReferences" text[] NOT NULL CHECK (
    coalesce(array_ndims("evidenceReferences"),1)=1 AND coalesce(array_lower("evidenceReferences",1),1)=1
    AND array_position("evidenceReferences",NULL) IS NULL AND octet_length(to_json("evidenceReferences")::text)<=20000
  ),
  "recordedAt" timestamptz(6) NOT NULL,
  "reviewedByUserId" uuid REFERENCES "User"("id") ON DELETE RESTRICT,
  "reviewedAt" timestamptz(6), "reviewedRevision" bigint,
  CONSTRAINT "NativeSubsequentEventRevision_pkey" PRIMARY KEY ("firmId","clientId","engagementId","eventId","revision"),
  CONSTRAINT "NativeSubsequentEventRevision_origin_fkey" FOREIGN KEY ("firmId","clientId","engagementId","eventId")
    REFERENCES "NativeSubsequentEvent"("firmId","clientId","engagementId","id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK ("financialEffect" IS NULL OR "financialEffect"<>'NaN'::numeric),
  CHECK (
    ("classification"='PENDING_ASSESSMENT' OR "rationale" IS NOT NULL)
    AND ("classification"<>'ADJUSTING' OR "adjustmentRequired")
    AND ("classification"<>'NON_ADJUSTING' OR NOT "adjustmentRequired")
    AND (NOT "disclosureRequired" OR "disclosureReference" IS NOT NULL)
  ),
  CHECK (
    ("action"='PREPARE' AND "reviewedByUserId" IS NULL AND "reviewedAt" IS NULL AND "reviewedRevision" IS NULL)
    OR ("action"='REVIEW' AND "revision">1 AND "classification"<>'PENDING_ASSESSMENT'
      AND "reviewedByUserId" IS NOT NULL AND "reviewedAt" IS NOT NULL AND "reviewedAt">="recordedAt"
      AND "reviewedRevision" IS NOT NULL AND "reviewedRevision"="revision"-1)
  )
);

CREATE TABLE "NativeSubsequentEventReceipt" (
  "id" uuid PRIMARY KEY CHECK ("id"<>'00000000-0000-0000-0000-000000000000'),
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL, "eventId" uuid NOT NULL,
  "actorId" uuid NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
  "requestId" uuid NOT NULL CHECK ("requestId"<>'00000000-0000-0000-0000-000000000000'),
  "requestHash" varchar(64) NOT NULL CHECK ("requestHash" ~ '^[0-9a-f]{64}$'),
  "reviewBasis" varchar(64) NOT NULL CHECK ("reviewBasis" ~ '^[0-9a-f]{64}$'),
  "action" text NOT NULL CHECK ("action" IN ('PREPARE','REVIEW')),
  "expectedRevision" bigint NOT NULL CHECK ("expectedRevision">=0),
  "resultRevision" bigint NOT NULL CHECK ("resultRevision">0 AND "resultRevision"-1="expectedRevision"),
  "inputJson" text NOT NULL CHECK (octet_length("inputJson") BETWEEN 2 AND 120000 AND jsonb_typeof("inputJson"::jsonb)='object'),
  "previewJson" text NOT NULL CHECK (octet_length("previewJson") BETWEEN 2 AND 1000000 AND jsonb_typeof("previewJson"::jsonb)='object'),
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT "NativeSubsequentEventReceipt_actor_request_key" UNIQUE ("firmId","actorId","requestId"),
  CONSTRAINT "NativeSubsequentEventReceipt_result_key" UNIQUE ("firmId","clientId","engagementId","eventId","resultRevision"),
  CONSTRAINT "NativeSubsequentEventReceipt_result_fkey" FOREIGN KEY ("firmId","clientId","engagementId","eventId","resultRevision")
    REFERENCES "NativeSubsequentEventRevision"("firmId","clientId","engagementId","eventId","revision") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE FUNCTION native_subsequent_event_receipt_validate() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE basis public."Engagement"%ROWTYPE; origin public."NativeSubsequentEvent"%ROWTYPE;
  fact public."NativeSubsequentEventRevision"%ROWTYPE; predecessor public."NativeSubsequentEventRevision"%ROWTYPE;
  at_time timestamptz := clock_timestamp(); permission text; staff_role text;
  preview jsonb := NEW."previewJson"::jsonb;
  command jsonb := NEW."inputJson"::jsonb; fields jsonb;
BEGIN
  SELECT e.* INTO basis FROM public."Engagement" e
    JOIN public."Client" c ON (c."firmId",c.id)=(e."firmId",e."clientId")
   WHERE (e."firmId",e."clientId",e.id)=(NEW."firmId",NEW."clientId",NEW."engagementId")
     AND c.status='ACTIVE'
     AND e."serviceRoute"='FinancialStatementAudit'
     AND e.state IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW','PARTNER_APPROVAL')
     AND e."periodEnd" IS NOT NULL AND e."periodStart" IS NOT NULL
     AND EXISTS (SELECT 1 FROM public."EngagementActivation" a WHERE (a."firmId",a."clientId",a."engagementId")=(e."firmId",e."clientId",e.id))
     AND EXISTS (SELECT 1 FROM public."ClientPortalIntent" i WHERE (i."firmId",i."clientId",i."activatedEngagementId")=(e."firmId",e."clientId",e.id))
   FOR SHARE OF e,c;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public."EngagementHold" h WHERE
     (h."firmId",h."clientId",h."engagementId")=(NEW."firmId",NEW."clientId",NEW."engagementId") AND h."releasedAt" IS NULL)
  THEN RAISE EXCEPTION 'subsequent event needs an exact current unheld active audit' USING ERRCODE='23514'; END IF;
  SELECT u.role INTO staff_role FROM public."User" u JOIN public."Membership" m ON m."userId"=u.id
   WHERE u.id=NEW."actorId" AND u.active AND m.role=u.role
     AND (m."firmId",m."clientId",m."engagementId")=(NEW."firmId",NEW."clientId",NEW."engagementId")
   FOR SHARE OF u,m;
  IF staff_role IS NULL OR staff_role NOT IN ('PREPARER','REVIEWER','APPROVER') OR (NEW.action='REVIEW' AND staff_role='PREPARER') THEN
   RAISE EXCEPTION 'subsequent event needs an exact current staff seat' USING ERRCODE='23514';
  END IF;
  IF NEW."actorEpoch" IS DISTINCT FROM coalesce((SELECT floor(extract(epoch FROM (max(i."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint
     FROM public."IdentitySessionRevocation" i WHERE i."userId"=NEW."actorId"),0)
  THEN RAISE EXCEPTION 'subsequent event belongs to a stale staff session' USING ERRCODE='23514'; END IF;
  FOREACH permission IN ARRAY ARRAY['ENGAGEMENT_READ', CASE NEW.action WHEN 'REVIEW' THEN 'REVIEW_RESOLVE' ELSE 'FIELDWORK_WRITE' END] LOOP
    PERFORM g.id FROM public."RoleGrant" g WHERE g."userId"=NEW."actorId" AND g.capability=permission
      AND g."firmId"=NEW."firmId" AND (g."clientId"=NEW."clientId" OR (g."clientId" IS NULL AND g."engagementId" IS NULL))
      AND (g."engagementId" IS NULL OR g."engagementId"=NEW."engagementId")
      AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
     ORDER BY g.id LIMIT 1 FOR SHARE OF g;
    IF NOT FOUND THEN RAISE EXCEPTION 'subsequent event is missing exact current capability' USING ERRCODE='23514'; END IF;
  END LOOP;

  SELECT * INTO origin FROM public."NativeSubsequentEvent" e WHERE
    (e."firmId",e."clientId",e."engagementId",e.id)=(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."eventId")
    FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'subsequent event origin is outside exact scope' USING ERRCODE='23514'; END IF;
  SELECT * INTO fact FROM public."NativeSubsequentEventRevision" f WHERE
    (f."firmId",f."clientId",f."engagementId",f."eventId",f.revision)=
    (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."eventId",NEW."resultRevision");
  IF NOT FOUND OR fact.action<>NEW.action OR fact."periodEndDate"<>basis."periodEnd" OR fact.currency<>basis.currency
    OR origin."eventDate"<fact."periodEndDate" OR fact."recordedAt"<origin."createdAt"
    OR EXISTS (SELECT 1 FROM unnest(fact."evidenceReferences") AS refs(r) WHERE r !~ '[^[:space:]]' OR r<>btrim(r))
  THEN RAISE EXCEPTION 'subsequent event facts do not match the retained active basis' USING ERRCODE='23514'; END IF;

  IF preview->>'action' IS DISTINCT FROM NEW.action OR preview->>'requestId' IS DISTINCT FROM NEW."requestId"::text
    OR preview->>'requestHash' IS DISTINCT FROM NEW."requestHash" OR preview->>'reviewBasis' IS DISTINCT FROM NEW."reviewBasis"
    OR preview->'expectedRevision' IS DISTINCT FROM to_jsonb(NEW."expectedRevision"::text)
    OR preview->'canProceed' IS DISTINCT FROM 'true'::jsonb
  THEN RAISE EXCEPTION 'subsequent event receipt does not match its reviewed preview' USING ERRCODE='23514'; END IF;

  IF NEW.action='PREPARE' THEN
    fields := jsonb_build_object(
      'procedureId',NULL, 'periodEndDate',to_char(fact."periodEndDate",'YYYY-MM-DD'),
      'eventDate',to_char(origin."eventDate",'YYYY-MM-DD'),'description',origin.description,
      'classification',fact.classification,'adjustmentRequired',fact."adjustmentRequired",
      'disclosureRequired',fact."disclosureRequired",'disclosureReference',fact."disclosureReference",
      'rationale',fact.rationale,'currency',fact.currency,'financialEffect',fact."financialEffect"::text,
      'evidenceReferences',fact."evidenceReferences"
    );
  END IF;
  IF command IS DISTINCT FROM jsonb_build_object(
     'selectedRecordId', CASE WHEN NEW."expectedRevision"=0 THEN NULL ELSE NEW."eventId" END,
     'fields', fields)
   OR (NEW."expectedRevision"=0 AND preview->'currentRecord' IS DISTINCT FROM 'null'::jsonb)
   OR (NEW."expectedRevision">0 AND (
       preview#>>'{currentRecord,id}' IS DISTINCT FROM NEW."eventId"::text OR
       preview#>'{currentRecord,revision}' IS DISTINCT FROM to_jsonb(NEW."expectedRevision"::text)
     ))
  THEN RAISE EXCEPTION 'subsequent event receipt does not match its exact retained input' USING ERRCODE='23514'; END IF;

  IF NEW."expectedRevision">0 THEN
    SELECT f.* INTO predecessor FROM public."NativeSubsequentEventRevision" f
    JOIN public."NativeSubsequentEventReceipt" r ON
      (r."firmId",r."clientId",r."engagementId",r."eventId",r."resultRevision")=(f."firmId",f."clientId",f."engagementId",f."eventId",f.revision)
     WHERE (f."firmId",f."clientId",f."engagementId",f."eventId",f.revision)=
       (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."eventId",NEW."expectedRevision");
    IF NOT FOUND THEN RAISE EXCEPTION 'subsequent event revision is missing its exact retained predecessor' USING ERRCODE='23514'; END IF;
  END IF;
  IF NEW.action='PREPARE' THEN
    IF NEW."actorId"<>origin."recordedByUserId" OR fact."recordedAt"<coalesce(predecessor."reviewedAt",predecessor."recordedAt",origin."createdAt")
    THEN RAISE EXCEPTION 'subsequent event requires its original author and current chronological revision' USING ERRCODE='23514'; END IF;
  ELSE
    IF NEW."actorId"=origin."recordedByUserId" OR fact."reviewedByUserId"<>NEW."actorId" OR predecessor.action IS DISTINCT FROM 'PREPARE'
       OR ROW(fact."periodEndDate",fact.classification,fact."adjustmentRequired",fact."disclosureRequired",fact."disclosureReference",
           fact.rationale,fact.currency,fact."financialEffect",fact."evidenceReferences",fact."recordedAt") IS DISTINCT FROM
          ROW(predecessor."periodEndDate",predecessor.classification,predecessor."adjustmentRequired",predecessor."disclosureRequired",
           predecessor."disclosureReference",predecessor.rationale,predecessor.currency,predecessor."financialEffect",
           predecessor."evidenceReferences",predecessor."recordedAt")
    THEN RAISE EXCEPTION 'subsequent event review must be independent and preserve every prepared fact' USING ERRCODE='23514'; END IF;
  END IF;
  NEW."createdAt":=clock_timestamp();
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION native_subsequent_event_receipt_validate() FROM PUBLIC;
CREATE TRIGGER "NativeSubsequentEventReceipt_validate" BEFORE INSERT ON "NativeSubsequentEventReceipt"
 FOR EACH ROW EXECUTE FUNCTION native_subsequent_event_receipt_validate();

CREATE FUNCTION native_subsequent_event_origin_covered() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public."NativeSubsequentEventReceipt" r WHERE
   (r."firmId",r."clientId",r."engagementId",r."eventId",r."resultRevision",r.action)=
   (NEW."firmId",NEW."clientId",NEW."engagementId",NEW.id,1::bigint,'PREPARE'))
 THEN RAISE EXCEPTION 'subsequent event origin needs its first retained preparation receipt' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "NativeSubsequentEvent_origin_covered" AFTER INSERT ON "NativeSubsequentEvent"
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION native_subsequent_event_origin_covered();

CREATE FUNCTION native_subsequent_event_revision_covered() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public."NativeSubsequentEventReceipt" r WHERE
   (r."firmId",r."clientId",r."engagementId",r."eventId",r."resultRevision",r.action)=
   (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."eventId",NEW.revision,NEW.action))
 THEN RAISE EXCEPTION 'subsequent event revision needs its exact retained receipt' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "NativeSubsequentEventRevision_covered" AFTER INSERT ON "NativeSubsequentEventRevision"
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION native_subsequent_event_revision_covered();
REVOKE ALL ON FUNCTION native_subsequent_event_origin_covered(),native_subsequent_event_revision_covered() FROM PUBLIC;

CREATE TRIGGER "NativeSubsequentEvent_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeSubsequentEvent"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER "NativeSubsequentEventRevision_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeSubsequentEventRevision"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER "NativeSubsequentEventReceipt_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeSubsequentEventReceipt"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
REVOKE ALL ON TABLE "NativeSubsequentEvent","NativeSubsequentEventRevision","NativeSubsequentEventReceipt" FROM PUBLIC;

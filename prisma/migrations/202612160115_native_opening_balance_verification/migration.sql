-- Native manual opening-balance verification; no procedure, prior-period binding, or imported approval.
CREATE TABLE "NativeOpeningBalanceVerification" (
  "id" uuid PRIMARY KEY CHECK ("id"<>'00000000-0000-0000-0000-000000000000'),
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL,
  "asOfDate" date NOT NULL CHECK ("asOfDate" BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  "recordedByUserId" uuid NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT "NativeOpeningBalanceVerification_scope_key" UNIQUE ("firmId","clientId","engagementId","id"),
  CONSTRAINT "NativeOpeningBalanceVerification_engagement_fkey" FOREIGN KEY ("firmId","clientId","engagementId")
    REFERENCES "Engagement"("firmId","clientId","id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "NativeOpeningBalanceVerification_date_key" ON "NativeOpeningBalanceVerification"
  ("firmId","clientId","engagementId","asOfDate");

CREATE TABLE "NativeOpeningBalanceRevision" (
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL, "verificationId" uuid NOT NULL,
  "revision" bigint NOT NULL CHECK ("revision">0),
  "action" text NOT NULL CHECK ("action" IN ('PREPARE','REVIEW')),
  "priorReference" text NOT NULL CHECK (length("priorReference") BETWEEN 1 AND 200 AND btrim("priorReference")="priorReference"),
  "currency" varchar(3) NOT NULL CHECK ("currency" ~ '^[A-Z]{3}$'),
  "openingSignedTotal" numeric(19,6) NOT NULL CHECK ("openingSignedTotal"<>'NaN'::numeric),
  "agreedSignedTotal" numeric(19,6) NOT NULL CHECK ("agreedSignedTotal"<>'NaN'::numeric),
  "differenceAmount" numeric(19,6) GENERATED ALWAYS AS ("openingSignedTotal"-"agreedSignedTotal") STORED NOT NULL,
  "accountingPoliciesConsistent" boolean NOT NULL,
  "conclusion" text GENERATED ALWAYS AS (CASE
    WHEN "openingSignedTotal"<>"agreedSignedTotal" THEN 'DIFFERENCES_UNRESOLVED'
    WHEN "accountingPoliciesConsistent" THEN 'AGREED'
    ELSE 'DIFFERENCES_RESOLVED' END) STORED NOT NULL,
  "rationale" text NOT NULL CHECK (length("rationale") BETWEEN 1 AND 2000 AND btrim("rationale")="rationale"),
  "evidenceReferences" text[] NOT NULL CHECK (
    cardinality("evidenceReferences")>0 AND array_ndims("evidenceReferences")=1 AND array_lower("evidenceReferences",1)=1
    AND array_position("evidenceReferences",NULL) IS NULL AND octet_length(to_json("evidenceReferences")::text)<=20000
  ),
  "recordedAt" timestamptz(6) NOT NULL,
  "reviewedByUserId" uuid REFERENCES "User"("id") ON DELETE RESTRICT,
  "reviewedAt" timestamptz(6), "reviewedBasisRevision" bigint,
  "reviewComment" text CHECK (length("reviewComment")<=2000 AND btrim("reviewComment")="reviewComment"),
  CONSTRAINT "NativeOpeningBalanceRevision_pkey" PRIMARY KEY ("firmId","clientId","engagementId","verificationId","revision"),
  CONSTRAINT "NativeOpeningBalanceRevision_origin_fkey" FOREIGN KEY ("firmId","clientId","engagementId","verificationId")
    REFERENCES "NativeOpeningBalanceVerification"("firmId","clientId","engagementId","id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (
    ("action"='PREPARE' AND "reviewedByUserId" IS NULL AND "reviewedAt" IS NULL AND ("reviewedBasisRevision" IS NULL OR ("reviewedBasisRevision">0 AND "reviewedBasisRevision"<"revision"))
      AND ("reviewedBasisRevision" IS NOT NULL OR "reviewComment" IS NULL))
    OR ("action"='REVIEW' AND "revision">1 AND "openingSignedTotal"="agreedSignedTotal"
      AND "reviewedByUserId" IS NOT NULL AND "reviewedAt" IS NOT NULL AND "reviewedAt">="recordedAt"
      AND "reviewedBasisRevision" IS NOT NULL AND "reviewedBasisRevision"="revision"-1)
  )
);

CREATE TABLE "NativeOpeningBalanceReceipt" (
  "id" uuid PRIMARY KEY CHECK ("id"<>'00000000-0000-0000-0000-000000000000'),
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL, "verificationId" uuid NOT NULL,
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
  CONSTRAINT "NativeOpeningBalanceReceipt_actor_request_key" UNIQUE ("firmId","actorId","requestId"),
  CONSTRAINT "NativeOpeningBalanceReceipt_result_key" UNIQUE ("firmId","clientId","engagementId","verificationId","resultRevision"),
  CONSTRAINT "NativeOpeningBalanceReceipt_result_fkey" FOREIGN KEY ("firmId","clientId","engagementId","verificationId","resultRevision")
    REFERENCES "NativeOpeningBalanceRevision"("firmId","clientId","engagementId","verificationId","revision") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE FUNCTION native_opening_balance_receipt_validate() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE basis public."Engagement"%ROWTYPE; origin public."NativeOpeningBalanceVerification"%ROWTYPE;
  fact public."NativeOpeningBalanceRevision"%ROWTYPE; predecessor public."NativeOpeningBalanceRevision"%ROWTYPE;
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
  THEN RAISE EXCEPTION 'opening-balance verification needs an exact current unheld active audit' USING ERRCODE='23514'; END IF;
  SELECT u.role INTO staff_role FROM public."User" u JOIN public."Membership" m ON m."userId"=u.id
   WHERE u.id=NEW."actorId" AND u.active AND m.role=u.role
     AND (m."firmId",m."clientId",m."engagementId")=(NEW."firmId",NEW."clientId",NEW."engagementId")
   FOR SHARE OF u,m;
  IF staff_role IS NULL OR staff_role NOT IN ('PREPARER','REVIEWER','APPROVER') OR (NEW.action='REVIEW' AND staff_role='PREPARER') THEN
   RAISE EXCEPTION 'opening-balance verification needs an exact current staff seat' USING ERRCODE='23514';
  END IF;
  IF NEW."actorEpoch" IS DISTINCT FROM coalesce((SELECT floor(extract(epoch FROM (max(i."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint
     FROM public."IdentitySessionRevocation" i WHERE i."userId"=NEW."actorId"),0)
  THEN RAISE EXCEPTION 'opening-balance verification belongs to a stale staff session' USING ERRCODE='23514'; END IF;
  FOREACH permission IN ARRAY ARRAY['ENGAGEMENT_READ', CASE NEW.action WHEN 'REVIEW' THEN 'REVIEW_RESOLVE' ELSE 'FIELDWORK_WRITE' END] LOOP
    PERFORM g.id FROM public."RoleGrant" g WHERE g."userId"=NEW."actorId" AND g.capability=permission
      AND g."firmId"=NEW."firmId" AND (g."clientId"=NEW."clientId" OR (g."clientId" IS NULL AND g."engagementId" IS NULL))
      AND (g."engagementId" IS NULL OR g."engagementId"=NEW."engagementId")
      AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
     ORDER BY g.id LIMIT 1 FOR SHARE OF g;
    IF NOT FOUND THEN RAISE EXCEPTION 'opening-balance verification is missing exact current capability' USING ERRCODE='23514'; END IF;
  END LOOP;

  SELECT * INTO origin FROM public."NativeOpeningBalanceVerification" e WHERE
    (e."firmId",e."clientId",e."engagementId",e.id)=(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."verificationId")
    FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'opening-balance verification origin is outside exact scope' USING ERRCODE='23514'; END IF;
  SELECT * INTO fact FROM public."NativeOpeningBalanceRevision" f WHERE
    (f."firmId",f."clientId",f."engagementId",f."verificationId",f.revision)=
    (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."verificationId",NEW."resultRevision");
  IF NOT FOUND OR fact.action<>NEW.action OR fact.currency<>basis.currency
    OR NOT (origin."asOfDate" BETWEEN basis."periodStart" AND basis."periodEnd") OR fact."recordedAt"<origin."createdAt"
    OR EXISTS (SELECT 1 FROM unnest(fact."evidenceReferences") AS refs(r) WHERE r !~ '[^[:space:]]' OR r<>btrim(r))
  THEN RAISE EXCEPTION 'opening-balance verification facts do not match the retained active basis' USING ERRCODE='23514'; END IF;

  IF preview->>'action' IS DISTINCT FROM NEW.action OR preview->>'requestId' IS DISTINCT FROM NEW."requestId"::text
    OR preview->>'requestHash' IS DISTINCT FROM NEW."requestHash" OR preview->>'reviewBasis' IS DISTINCT FROM NEW."reviewBasis"
    OR preview->'expectedRevision' IS DISTINCT FROM to_jsonb(NEW."expectedRevision"::text)
    OR preview->'canProceed' IS DISTINCT FROM 'true'::jsonb
  THEN RAISE EXCEPTION 'opening-balance verification receipt does not match its reviewed preview' USING ERRCODE='23514'; END IF;

  IF NEW.action='PREPARE' THEN
    fields := jsonb_build_object(
      'procedureId',NULL,'priorPeriodId',NULL,'priorReference',fact."priorReference",
      'asOfDate',to_char(origin."asOfDate",'YYYY-MM-DD'),'currency',fact.currency,
      'accountingPoliciesConsistent',fact."accountingPoliciesConsistent",
      'rationale',fact.rationale,'evidenceReferences',fact."evidenceReferences"
    );
    IF jsonb_typeof(command#>'{fields,openingSignedTotal}') IS DISTINCT FROM 'string'
       OR jsonb_typeof(command#>'{fields,agreedSignedTotal}') IS DISTINCT FROM 'string'
       OR command#>>'{fields,openingSignedTotal}' !~ '^-?[0-9]{1,13}(\.[0-9]{1,6})?$'
       OR command#>>'{fields,agreedSignedTotal}' !~ '^-?[0-9]{1,13}(\.[0-9]{1,6})?$'
    THEN RAISE EXCEPTION 'opening-balance receipt needs exact six-decimal string operands' USING ERRCODE='23514'; END IF;
    IF (command#>>'{fields,openingSignedTotal}')::numeric IS DISTINCT FROM fact."openingSignedTotal"
       OR (command#>>'{fields,agreedSignedTotal}')::numeric IS DISTINCT FROM fact."agreedSignedTotal"
    THEN RAISE EXCEPTION 'opening-balance receipt does not match exact persisted operands' USING ERRCODE='23514'; END IF;
    fields := fields || jsonb_build_object('openingSignedTotal',command#>'{fields,openingSignedTotal}',
       'agreedSignedTotal',command#>'{fields,agreedSignedTotal}');
  END IF;
  IF command IS DISTINCT FROM jsonb_build_object(
     'expectedRevision',NEW."expectedRevision"::text,'reviewBasis',NEW."reviewBasis",
     'expectedVerificationId', CASE WHEN NEW."expectedRevision"=0 THEN NULL ELSE NEW."verificationId" END,
      'fields', fields,'comment', CASE WHEN NEW.action='REVIEW' THEN fact."reviewComment" ELSE NULL END)
   OR (NEW."expectedRevision"=0 AND preview->'currentRecord' IS DISTINCT FROM 'null'::jsonb)
   OR (NEW."expectedRevision">0 AND (
       preview#>>'{currentRecord,id}' IS DISTINCT FROM NEW."verificationId"::text OR
       preview#>'{currentRecord,revision}' IS DISTINCT FROM to_jsonb(NEW."expectedRevision"::text)
     ))
  THEN RAISE EXCEPTION 'opening-balance verification receipt does not match its exact retained input' USING ERRCODE='23514'; END IF;

  IF NEW."expectedRevision">0 THEN
    SELECT f.* INTO predecessor FROM public."NativeOpeningBalanceRevision" f
    JOIN public."NativeOpeningBalanceReceipt" r ON
      (r."firmId",r."clientId",r."engagementId",r."verificationId",r."resultRevision")=(f."firmId",f."clientId",f."engagementId",f."verificationId",f.revision)
     WHERE (f."firmId",f."clientId",f."engagementId",f."verificationId",f.revision)=
       (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."verificationId",NEW."expectedRevision");
    IF NOT FOUND THEN RAISE EXCEPTION 'opening-balance verification revision is missing its exact retained predecessor' USING ERRCODE='23514'; END IF;
  END IF;
  IF NEW.action='PREPARE' THEN
    IF NEW."actorId"<>origin."recordedByUserId" OR fact."recordedAt"<coalesce(predecessor."reviewedAt",predecessor."recordedAt",origin."createdAt")
    THEN RAISE EXCEPTION 'opening-balance verification requires its original author and current chronological revision' USING ERRCODE='23514'; END IF;
    -- Repreparation clears current approval but retains the previous review's historical basis/comment.
    IF fact."reviewedBasisRevision" IS DISTINCT FROM predecessor."reviewedBasisRevision"
       OR fact."reviewComment" IS DISTINCT FROM predecessor."reviewComment"
    THEN RAISE EXCEPTION 'opening-balance preparation cannot rewrite historical review basis or comment' USING ERRCODE='23514'; END IF;
  ELSE
    IF NEW."actorId"=origin."recordedByUserId" OR fact."reviewedByUserId"<>NEW."actorId" OR predecessor.action IS DISTINCT FROM 'PREPARE'
       OR ROW(fact."priorReference",fact.currency,fact."openingSignedTotal",fact."agreedSignedTotal",
           fact."accountingPoliciesConsistent",fact.rationale,fact."evidenceReferences",fact."recordedAt") IS DISTINCT FROM
          ROW(predecessor."priorReference",predecessor.currency,predecessor."openingSignedTotal",predecessor."agreedSignedTotal",
           predecessor."accountingPoliciesConsistent",predecessor.rationale,predecessor."evidenceReferences",predecessor."recordedAt")
    THEN RAISE EXCEPTION 'opening-balance verification review must be independent and preserve every prepared fact' USING ERRCODE='23514'; END IF;
  END IF;
  NEW."createdAt":=clock_timestamp();
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION native_opening_balance_receipt_validate() FROM PUBLIC;
CREATE TRIGGER "NativeOpeningBalanceReceipt_validate" BEFORE INSERT ON "NativeOpeningBalanceReceipt"
 FOR EACH ROW EXECUTE FUNCTION native_opening_balance_receipt_validate();

CREATE FUNCTION native_opening_balance_origin_covered() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public."NativeOpeningBalanceReceipt" r WHERE
   (r."firmId",r."clientId",r."engagementId",r."verificationId",r."resultRevision",r.action)=
   (NEW."firmId",NEW."clientId",NEW."engagementId",NEW.id,1::bigint,'PREPARE'))
 THEN RAISE EXCEPTION 'opening-balance verification origin needs its first retained preparation receipt' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "NativeOpeningBalanceVerification_origin_covered" AFTER INSERT ON "NativeOpeningBalanceVerification"
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION native_opening_balance_origin_covered();

CREATE FUNCTION native_opening_balance_revision_covered() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public."NativeOpeningBalanceReceipt" r WHERE
   (r."firmId",r."clientId",r."engagementId",r."verificationId",r."resultRevision",r.action)=
   (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."verificationId",NEW.revision,NEW.action))
 THEN RAISE EXCEPTION 'opening-balance verification revision needs its exact retained receipt' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "NativeOpeningBalanceRevision_covered" AFTER INSERT ON "NativeOpeningBalanceRevision"
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION native_opening_balance_revision_covered();
REVOKE ALL ON FUNCTION native_opening_balance_origin_covered(),native_opening_balance_revision_covered() FROM PUBLIC;

CREATE TRIGGER "NativeOpeningBalanceVerification_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeOpeningBalanceVerification"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER "NativeOpeningBalanceRevision_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeOpeningBalanceRevision"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER "NativeOpeningBalanceReceipt_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeOpeningBalanceReceipt"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
REVOKE ALL ON TABLE "NativeOpeningBalanceVerification","NativeOpeningBalanceRevision","NativeOpeningBalanceReceipt" FROM PUBLIC;

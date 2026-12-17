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
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT','NATIVE_LEDGER_CAPTURE','WORKPAPER_RESERVE','WORKPAPER_RESERVE_BREAK','NATIVE_PERIOD_READINESS','NATIVE_MANUAL_PROCEDURE_AUTHOR','NATIVE_MANUAL_PROCEDURE_PUBLISH','NATIVE_MANUAL_RESULT_SUBMIT','NATIVE_MANUAL_RESULT_REVIEW','NATIVE_GOING_CONCERN_PREPARE','NATIVE_GOING_CONCERN_REVIEW','NATIVE_VARIANCE_PREPARE','NATIVE_VARIANCE_REVIEW','NATIVE_MANUAL_NOTE_REVIEW','NATIVE_MANUAL_NOTE_RESPOND','NATIVE_PROCEDURE_INBOX','NATIVE_QUALITATIVE_RISK_PREPARE','NATIVE_QUALITATIVE_RISK_APPROVE','NATIVE_PORTAL_JOURNAL_PUBLISH'
));
CREATE TABLE "NativePortalJournalPublication" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "journalId" uuid NOT NULL,
  "journalRevision" integer NOT NULL CHECK ("journalRevision">0),
  "sourceDecisionId" uuid NOT NULL,
  "membershipId" uuid NOT NULL REFERENCES "PortalMembership"(id) ON DELETE RESTRICT,
  "membershipVersion" integer NOT NULL,
  "portalUserId" uuid NOT NULL REFERENCES "PortalUser"(id) ON DELETE RESTRICT,
  "termsReceiptId" uuid NOT NULL REFERENCES "NativePortalTermsConsent"("receiptId") ON DELETE RESTRICT,
  "termsDigest" char(64) NOT NULL,
  "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "actorSessionId" uuid NOT NULL,
  "actorEpoch" bigint NOT NULL,
  "requestId" uuid NOT NULL,
  rationale text NOT NULL,
  reviewed boolean NOT NULL CHECK (reviewed),
  "reviewBasis" char(64) NOT NULL,
  "requestHash" char(64) NOT NULL,
  snapshot jsonb NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE ("firmId","clientId","engagementId","journalId","journalRevision"),
  UNIQUE ("firmId","clientId","engagementId","actorUserId","requestId"),
  UNIQUE ("firmId","clientId","engagementId",id),
  CONSTRAINT "native_publication_journal_fk" FOREIGN KEY ("firmId","clientId","engagementId","journalId")
    REFERENCES "PeriodJournalCreation"("firmId","clientId","engagementId","journalId") ON DELETE RESTRICT,
  CONSTRAINT "native_publication_decision_fk" FOREIGN KEY ("firmId","clientId","engagementId","sourceDecisionId")
    REFERENCES "PeriodSourceDecision"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);

CREATE TABLE "NativePortalJournalRevocation" (
  "publicationId" uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "actorSessionId" uuid NOT NULL,
  "actorEpoch" bigint NOT NULL,
  "requestId" uuid NOT NULL,
  rationale text NOT NULL,
  reviewed boolean NOT NULL CHECK (reviewed),
  "reviewBasis" char(64) NOT NULL,
  "requestHash" char(64) NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE ("firmId","clientId","engagementId","actorUserId","requestId"),
  FOREIGN KEY ("firmId","clientId","engagementId","publicationId")
    REFERENCES "NativePortalJournalPublication"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);

CREATE TABLE "NativePortalJournalDecision" (
  id uuid PRIMARY KEY,
  "actionId" uuid NOT NULL UNIQUE,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "publicationId" uuid NOT NULL UNIQUE,
  "portalUserId" uuid NOT NULL REFERENCES "PortalUser"(id) ON DELETE RESTRICT,
  "portalSessionId" uuid NOT NULL,
  "termsReceiptId" uuid NOT NULL REFERENCES "NativePortalTermsConsent"("receiptId") ON DELETE RESTRICT,
  "termsDigest" char(64) NOT NULL,
  "requestId" uuid NOT NULL,
  "reviewBasis" char(64) NOT NULL,
  "requestHash" char(64) NOT NULL,
  decision varchar(12) NOT NULL CHECK (decision IN ('ACCEPTED','REJECTED','PARTIAL')),
  reason text NOT NULL,
  "evidenceReference" text NOT NULL,
  reviewed boolean NOT NULL CHECK (reviewed),
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE ("firmId","portalUserId","requestId"),
  FOREIGN KEY ("firmId","clientId","engagementId","publicationId")
    REFERENCES "NativePortalJournalPublication"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);

CREATE FUNCTION public.native_portal_journal_staff(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE perm text; now_at timestamptz:=clock_timestamp();
BEGIN
  PERFORM a.id FROM public."User" a JOIN public."Membership" m ON m."userId"=a.id
    JOIN public."StaffSession" ss ON ss."userId"=a.id
    WHERE a.id=u AND a.active AND a.role=m.role AND m.role IN ('REVIEWER','APPROVER')
      AND (m."firmId",m."clientId",m."engagementId")=(f,c,g)
      AND ss.id=s AND ss."revokedAt" IS NULL AND ss."expiresAt">now_at
      AND e=coalesce((SELECT floor(extract(epoch FROM (max(r."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint
        FROM public."IdentitySessionRevocation" r WHERE r."userId"=u),0)
      AND NOT EXISTS (SELECT 1 FROM public."IdentitySessionRevocation" r
        WHERE r."userId"=u AND r."revokedBefore">ss."createdAt")
    FOR SHARE OF a,m,ss;
  IF NOT FOUND THEN RAISE EXCEPTION 'Scoped journal publication staff authority is missing' USING ERRCODE='42501'; END IF;
  FOREACH perm IN ARRAY ARRAY['ENGAGEMENT_READ','ADJUSTMENT_MANAGE','ADJUSTMENT_MANAGEMENT_EVIDENCE','NATIVE_PORTAL_JOURNAL_PUBLISH'] LOOP
    PERFORM rg.id FROM public."RoleGrant" rg WHERE rg."userId"=u AND rg."firmId"=f
      AND (rg."clientId"=c OR (rg."clientId" IS NULL AND rg."engagementId" IS NULL))
      AND (rg."engagementId"=g OR rg."engagementId" IS NULL)
      AND rg.capability=perm AND rg."grantedAt"<=now_at AND rg."revokedAt" IS NULL
      AND (rg."expiresAt" IS NULL OR rg."expiresAt">now_at)
      ORDER BY rg.id LIMIT 1 FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Scoped journal publication grant is missing' USING ERRCODE='42501'; END IF;
  END LOOP;
END $$;

CREATE FUNCTION public.native_portal_journal_member(f uuid,c uuid,g uuid,membership uuid,receipt uuid,digest text,u uuid,s uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v integer;
BEGIN
  IF (u IS NULL)<>(s IS NULL) OR digest IS NULL OR digest !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Exact current portal journal consent is required' USING ERRCODE='42501';
  END IF;
  SELECT m.version INTO v FROM public."PortalMembership" m
  JOIN public."PortalUser" a ON a.id=m."portalUserId"
  JOIN public."NativePortalPasswordRotation" p ON p."portalUserId"=a.id
  JOIN public."PortalFirstSignInReceipt" r ON (r."firmId",r."clientId",r."engagementId",r."portalUserId",r."membershipId",r.id)=
    (f,c,g,a.id,m.id,receipt)
  JOIN public."NativePortalTermsConsent" tc ON (tc."receiptId",tc."portalUserId",tc."membershipVersion",tc."termsDigest")=
    (r.id,a.id,m.version,digest)
  WHERE (m."firmId",m."clientId",m."engagementId",m.id)=(f,c,g,membership)
    AND m."advanceClearedAt"<=clock_timestamp() AT TIME ZONE 'UTC'
    AND m."revokedAt" IS NULL AND m."releasedAt" IS NULL AND m."archivedAt" IS NULL
    AND a.active AND NOT a."mustChangePassword"
    AND r."identityPath"='UNOBSERVED' AND r."observedSignInAt" IS NULL
    AND (u IS NULL OR u=a.id)
  FOR SHARE OF m,a;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current selected portal membership and consent are required' USING ERRCODE='42501'; END IF;
  IF s IS NOT NULL THEN
    PERFORM ss.id FROM public."PortalSession" ss JOIN public."NativePortalPasswordRotation" p ON p."portalUserId"=ss."portalUserId"
    WHERE ss.id=s AND ss."portalUserId"=u AND ss."revokedAt" IS NULL AND NOT ss."mustChangePassword"
      AND ss."expiresAt">clock_timestamp() AT TIME ZONE 'UTC' AND (ss.id=p."newSessionId" OR ss."createdAt">=p."rotatedAt")
    FOR SHARE OF ss;
    IF NOT FOUND THEN RAISE EXCEPTION 'Current rotated portal session is required' USING ERRCODE='42501'; END IF;
  END IF;
  RETURN v;
END $$;
CREATE FUNCTION public.native_portal_journal_scope(f uuid,c uuid,g uuid,writable boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  PERFORM x.id FROM public."Firm" x WHERE x.id=f FOR SHARE;
  PERFORM x.id FROM public."Client" x WHERE (x."firmId",x.id)=(f,c) AND (NOT writable OR x.status='ACTIVE') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Scoped journal client unavailable' USING ERRCODE='42501'; END IF;
  PERFORM x.id FROM public."Engagement" x WHERE (x."firmId",x."clientId",x.id)=(f,c,g)
    AND (NOT writable OR x.state IN ('FIELDWORK_EXECUTION','MANAGERIAL_REVIEW')) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Scoped journal engagement unavailable' USING ERRCODE='42501'; END IF;
  IF writable AND EXISTS (SELECT 1 FROM public."EngagementHold" h WHERE
    (h."firmId",h."clientId",h."engagementId")=(f,c,g) AND h."releasedAt" IS NULL)
    THEN RAISE EXCEPTION 'Journal engagement is held' USING ERRCODE='23514'; END IF;
END $$;

CREATE FUNCTION public.native_portal_journal_basis(f uuid,c uuid,g uuid,jid uuid,ver integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE j public."AdjustmentJournal"%ROWTYPE; origin public."PeriodJournalCreation"%ROWTYPE;
  source public."PeriodSourceDecision"%ROWTYPE; dataset public."PeriodDataset"%ROWTYPE;
  period public."ClientReportingPeriod"%ROWTYPE; book public."ClientReportingBook"%ROWTYPE;
  head public."PeriodJournalAction"%ROWTYPE; line_count int; total_debit numeric; total_credit numeric;
BEGIN
  SELECT * INTO j FROM public."AdjustmentJournal" x
   WHERE (x."firmId",x."clientId",x."engagementId",x.id)=(f,c,g,jid)
     AND x.status='DRAFT' AND x.version=ver FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'portal journal publication requires the exact draft revision' USING ERRCODE='23514'; END IF;
  SELECT * INTO head FROM public."PeriodJournalAction" a WHERE a."journalId"=j.id ORDER BY a.sequence DESC LIMIT 1;
  IF coalesce(head."newStatus",'Draft')<>'Draft' OR coalesce(head."newRevision",1)<>j.version THEN
    RAISE EXCEPTION 'portal journal publication cannot change a submitted, returned, or posted journal' USING ERRCODE='23514';
  END IF;
  SELECT * INTO origin FROM public."PeriodJournalCreation" o WHERE
     (o."firmId",o."clientId",o."engagementId",o."journalId")=
     (f,c,g,jid) AND
     o.purpose IN ('REPORTING_ADJUSTMENT','PRESENTATION_RECLASSIFICATION','CLIENT_BOOK_CORRECTION');
  IF NOT FOUND THEN RAISE EXCEPTION 'portal journal publication requires retained native source provenance' USING ERRCODE='23514'; END IF;
  SELECT * INTO STRICT source FROM public."PeriodSourceDecision" s
    WHERE (s."firmId",s."clientId",s."engagementId",s.id)=(origin."firmId",origin."clientId",origin."engagementId",origin."decisionId");
  SELECT * INTO dataset FROM public."PeriodDataset" d WHERE
    (d."firmId",d."clientId",d."engagementId",d.id,d."periodId",d.currency,d."normalizedDatasetDigest")=
    (source."firmId",source."clientId",source."engagementId",source."datasetId",source."periodId",source.currency,source."sourceIdentityHash")
    AND d."importState"='SEALED';
  IF NOT FOUND OR dataset."importedByUserId"=source."acceptedByUserId" OR NOT EXISTS (
    SELECT 1 FROM public.background_operations o WHERE
      (o."firmId",o."clientId",o."engagementId",o.id)=(dataset."firmId",dataset."clientId",dataset."engagementId",dataset."operationId")
      AND o.type='ValidateTrialBalance.v1' AND o.state='COMPLETED'
      AND o.result=jsonb_build_object(
        'datasetId',dataset.id::text,'revision',dataset.revision::text,'controlTotal','0.000000',
        'balanced',true,'validationStatus','Accepted','issues','[]'::jsonb,
        'digest',encode(public.digest(convert_to(format(
          '{"datasetId":"%s","revision":"%s","controlTotal":"0.000000","balanced":true,"validationStatus":"Accepted","issues":[]}',
          dataset.id,dataset.revision),'UTF8'),'sha256'),'hex'))
  ) OR EXISTS (
    SELECT 1 FROM public."PeriodSourceDecision" s JOIN public."PeriodDataset" d ON d.id=s."datasetId"
    WHERE (s."firmId",s."clientId",s."engagementId",s."periodId",s.currency,s.entity)=
      (source."firmId",source."clientId",source."engagementId",source."periodId",source.currency,source.entity)
      AND d."bookId" IS NOT DISTINCT FROM dataset."bookId" AND s.generation>source.generation)
    OR NOT EXISTS (SELECT 1 FROM public."PeriodDatasetRow" r WHERE r."datasetId"=dataset.id)
    OR EXISTS (SELECT 1 FROM public."PeriodDatasetRow" r WHERE r."datasetId"=dataset.id
      AND (r.entity<>source.entity OR r.currency<>dataset.currency OR r.amount='NaN'::numeric))
    OR (SELECT sum(r.amount) FROM public."PeriodDatasetRow" r WHERE r."datasetId"=dataset.id)<>0
  THEN RAISE EXCEPTION 'portal journal publication needs the current sealed balanced accepted source' USING ERRCODE='23514'; END IF;
  SELECT * INTO period FROM public."ClientReportingPeriod" p WHERE
    (p."firmId",p."clientId",p.id,p.currency)=(source."firmId",source."clientId",source."periodId",source.currency)
    AND p.status IN ('DRAFT','ACTIVE');
  IF NOT FOUND THEN RAISE EXCEPTION 'portal journal publication needs an open exact reporting period' USING ERRCODE='23514'; END IF;
  IF dataset."bookId" IS NOT NULL THEN
    SELECT * INTO book FROM public."ClientReportingBook" b WHERE
      (b."firmId",b."clientId",b."periodId",b.id,b.currency)=(period."firmId",period."clientId",period.id,dataset."bookId",period.currency)
      AND upper(b.basis)=upper(period.basis) AND b.status IN ('DRAFT','ACTIVE');
    IF NOT FOUND THEN RAISE EXCEPTION 'portal journal publication needs an open matching book' USING ERRCODE='23514'; END IF;
  END IF;
  SELECT count(*)::int,sum(l.debit),sum(l.credit) INTO line_count,total_debit,total_credit
    FROM public."AdjustmentJournalLine" l WHERE l."journalId"=j.id AND l."draftRevision"=j.version;
  IF line_count NOT BETWEEN 2 AND 500 OR total_debit<>total_credit OR total_debit<=0 OR EXISTS (
     SELECT 1 FROM public."AdjustmentJournalLine" l WHERE l."journalId"=j.id AND l."draftRevision"=j.version
       AND (l.debit='NaN'::numeric OR l.credit='NaN'::numeric OR l.debit<0 OR l.credit<0 OR (l.debit=0)=(l.credit=0)
       OR NOT EXISTS (SELECT 1 FROM public."PeriodDatasetRow" r WHERE
         r."datasetId"=dataset.id AND r.entity=source.entity AND r."accountCode"=l."accountCode")))
  THEN RAISE EXCEPTION 'portal journal publication needs its exact balanced eligible lines' USING ERRCODE='23514'; END IF;
  RETURN jsonb_build_object('nativePublishedJournalOnly',true,'internalEvidenceAvailable',false,
    'journalId',j.id,'clientId',c,'engagementId',g,'journalNumber',j.reference,'revision',ver,'purpose',origin.purpose,
    'status','Draft','datasetId',dataset.id,'datasetRevision',dataset.revision::text,'datasetDigest',dataset."normalizedDatasetDigest",
    'periodStart',period."startDate"::text,'periodEnd',period."endDate"::text,'currency',period.currency,
    'reason',NULL,'evidenceReference',NULL,'sourceDecisionId',source.id,'evidenceMode','SIGNED_IN',
    'totalDebit',total_debit::numeric(28,6)::text,'totalCredit',total_credit::numeric(28,6)::text,
    'lines',(SELECT jsonb_agg(jsonb_build_object('accountCode',l."accountCode",'debit',l.debit::numeric(28,6)::text,
      'credit',l.credit::numeric(28,6)::text) ORDER BY l."accountCode" COLLATE "C",l.position)
      FROM public."AdjustmentJournalLine" l WHERE l."journalId"=jid AND l."draftRevision"=ver));
END $$;
CREATE FUNCTION public.native_portal_journal_hash(doc jsonb) RETURNS text LANGUAGE sql IMMUTABLE
SET search_path=pg_catalog AS $$ SELECT encode(public.digest(convert_to(doc::text,'UTF8'),'sha256'),'hex') $$;

CREATE FUNCTION public.native_portal_journal_publication_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,j uuid,v integer,
  m uuid,r uuid,d text,q uuid,a text,why text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE p public."NativePortalJournalPublication"%ROWTYPE; snap jsonb; source uuid; mv integer;
        binding text; auth jsonb;
BEGIN
  IF a IS NULL OR a NOT IN ('PUBLISH','REVOKE') OR v<1 OR q IS NULL OR q='00000000-0000-0000-0000-000000000000'
    OR why IS NULL OR why<>btrim(why) OR length(why) NOT BETWEEN 1 AND 1000
    THEN RAISE EXCEPTION 'Invalid journal publication action' USING ERRCODE='22023'; END IF;
  PERFORM public.native_portal_journal_scope(f,c,g,a='PUBLISH');
  PERFORM public.native_portal_journal_staff(f,c,g,u,s,e);
  SELECT * INTO p FROM public."NativePortalJournalPublication"
    WHERE ("firmId","clientId","engagementId","journalId","journalRevision")=(f,c,g,j,v);
  IF a='PUBLISH' THEN
    IF p.id IS NOT NULL OR EXISTS (SELECT 1 FROM public."NativeJournalManagementDecision" x
      WHERE (x."firmId",x."clientId",x."engagementId",x."journalId",x."journalRevision")=(f,c,g,j,v))
      THEN RAISE EXCEPTION 'Exact journal revision already has a publication or offline decision' USING ERRCODE='23514'; END IF;
    snap:=public.native_portal_journal_basis(f,c,g,j,v);
    source:=(snap->>'sourceDecisionId')::uuid;
    mv:=public.native_portal_journal_member(f,c,g,m,r,d,NULL,NULL);
    snap:=snap-'sourceDecisionId';
  ELSE
    IF p.id IS NULL OR (m,r,d) IS DISTINCT FROM (p."membershipId",p."termsReceiptId",p."termsDigest"::text)
      OR EXISTS (SELECT 1 FROM public."NativePortalJournalRevocation" x WHERE x."publicationId"=p.id)
      THEN RAISE EXCEPTION 'Exact current publication is required' USING ERRCODE='23514'; END IF;
    source:=p."sourceDecisionId";
    mv:=p."membershipVersion";
    snap:=p.snapshot;
  END IF;
  auth:=jsonb_build_array('portal-journal-publication-v1',f,c,g,u,s,e,j,v,m,mv,r,d,a,p.id,source,snap);
  binding:=public.native_portal_journal_hash(auth);
  RETURN jsonb_build_object('reviewBasis',binding,'requestHash',public.native_portal_journal_hash(jsonb_build_array(binding,q,why)),
    'snapshot',snap,'publicationId',p.id,'sourceDecisionId',source,'membershipVersion',mv);
END $$;

CREATE FUNCTION public.native_portal_journal_current(f uuid,c uuid,g uuid,u uuid,s uuid,pub uuid,r uuid,d text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE p public."NativePortalJournalPublication"%ROWTYPE; live jsonb;
BEGIN
  PERFORM public.native_portal_journal_scope(f,c,g,true);
  SELECT * INTO p FROM public."NativePortalJournalPublication"
    WHERE ("firmId","clientId","engagementId",id,"portalUserId","termsReceiptId","termsDigest")=(f,c,g,pub,u,r,d);
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public."NativePortalJournalRevocation" x WHERE x."publicationId"=p.id)
    THEN RAISE EXCEPTION 'Current exact published journal unavailable' USING ERRCODE='42501'; END IF;
  IF public.native_portal_journal_member(f,c,g,p."membershipId",r,d,u,s) IS DISTINCT FROM p."membershipVersion"
    THEN RAISE EXCEPTION 'Current exact published journal membership unavailable' USING ERRCODE='42501'; END IF;
  live:=public.native_portal_journal_basis(f,c,g,p."journalId",p."journalRevision");
  IF (live->>'sourceDecisionId')::uuid IS DISTINCT FROM p."sourceDecisionId" OR live-'sourceDecisionId' IS DISTINCT FROM p.snapshot
    THEN RAISE EXCEPTION 'Published journal source is no longer current' USING ERRCODE='40001'; END IF;
  RETURN p.snapshot;
END $$;

CREATE FUNCTION public.native_portal_journal_decision_preview(f uuid,c uuid,g uuid,u uuid,s uuid,pub uuid,r uuid,d text,
  q uuid,a text,why text,evidence text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE snap jsonb; binding text;
BEGIN
  IF a IS NULL OR a NOT IN ('ACCEPTED','REJECTED','PARTIAL') OR q IS NULL OR q='00000000-0000-0000-0000-000000000000'
    OR why IS NULL OR why<>btrim(why) OR length(why) NOT BETWEEN 1 AND 4000
    OR evidence IS NULL OR evidence<>btrim(evidence) OR length(evidence) NOT BETWEEN 1 AND 2000
    THEN RAISE EXCEPTION 'Invalid signed-in journal decision form' USING ERRCODE='22023'; END IF;
  snap:=public.native_portal_journal_current(f,c,g,u,s,pub,r,d);
  IF EXISTS (SELECT 1 FROM public."NativePortalJournalDecision" x WHERE x."publicationId"=pub)
    THEN RAISE EXCEPTION 'Decision already retained for this exact journal revision' USING ERRCODE='23514'; END IF;
  binding:=public.native_portal_journal_hash(jsonb_build_array('portal-journal-decision-v1',f,c,g,u,s,pub,r,d,snap));
  RETURN jsonb_build_object('reviewBasis',binding,
    'requestHash',public.native_portal_journal_hash(jsonb_build_array(binding,q,a,why,evidence)),'snapshot',snap);
END $$;

CREATE FUNCTION public.native_portal_journal_write_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog AS $$
DECLARE p public."NativePortalJournalPublication"%ROWTYPE; proof jsonb;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed'
    THEN RAISE EXCEPTION 'Journal publication commands require fresh read committed authorization' USING ERRCODE='40001'; END IF;
  IF NOT NEW.reviewed THEN RAISE EXCEPTION 'Explicitly reviewed journal command required' USING ERRCODE='22023'; END IF;
  IF TG_TABLE_NAME='NativePortalJournalPublication' THEN
    proof:=public.native_portal_journal_publication_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",
      NEW."actorSessionId",NEW."actorEpoch",NEW."journalId",NEW."journalRevision",NEW."membershipId",NEW."termsReceiptId",
      NEW."termsDigest",NEW."requestId",'PUBLISH',NEW.rationale);
    NEW.snapshot:=proof->'snapshot';
    NEW."membershipVersion":=(proof->>'membershipVersion')::int;
    NEW."sourceDecisionId":=(proof->>'sourceDecisionId')::uuid;
    SELECT "portalUserId" INTO STRICT NEW."portalUserId" FROM public."PortalMembership" WHERE id=NEW."membershipId";
    IF EXISTS (SELECT 1 FROM public."NativePortalJournalRevocation" x WHERE
      (x."firmId",x."clientId",x."engagementId",x."actorUserId",x."requestId")=
      (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",NEW."requestId"))
      THEN RAISE EXCEPTION 'Request already retained' USING ERRCODE='23505'; END IF;
  ELSIF TG_TABLE_NAME='NativePortalJournalRevocation' THEN
    SELECT * INTO p FROM public."NativePortalJournalPublication" WHERE ("firmId","clientId","engagementId",id)=
      (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."publicationId");
    IF NOT FOUND THEN RAISE EXCEPTION 'Exact publication unavailable' USING ERRCODE='42501'; END IF;
    proof:=public.native_portal_journal_publication_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",
      NEW."actorSessionId",NEW."actorEpoch",p."journalId",p."journalRevision",p."membershipId",p."termsReceiptId",
      p."termsDigest",NEW."requestId",'REVOKE',NEW.rationale);
    IF EXISTS (SELECT 1 FROM public."NativePortalJournalPublication" x WHERE
      (x."firmId",x."clientId",x."engagementId",x."actorUserId",x."requestId")=
      (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",NEW."requestId"))
      THEN RAISE EXCEPTION 'Request already retained' USING ERRCODE='23505'; END IF;
  ELSE
    proof:=public.native_portal_journal_decision_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."portalUserId",
      NEW."portalSessionId",NEW."publicationId",NEW."termsReceiptId",NEW."termsDigest",NEW."requestId",
      NEW.decision,NEW.reason,NEW."evidenceReference");
    NEW."actionId":=gen_random_uuid();
  END IF;
  IF NEW."reviewBasis" IS DISTINCT FROM proof->>'reviewBasis' OR NEW."requestHash" IS DISTINCT FROM proof->>'requestHash'
    THEN RAISE EXCEPTION 'Journal review basis is stale' USING ERRCODE='40001'; END IF;
  NEW."createdAt":=clock_timestamp();
  RETURN NEW;
END $$;

-- Runs after the unchanged 116 validation already acquired the common locks.
CREATE FUNCTION public.native_portal_journal_offline_interlock() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public."NativePortalJournalPublication" x
    WHERE (x."firmId",x."clientId",x."engagementId",x."journalId",x."journalRevision")=
    (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."journalId",NEW."journalRevision"))
    THEN RAISE EXCEPTION 'A published journal revision cannot have offline management evidence' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER zzz_native_portal_journal_offline_interlock BEFORE INSERT ON "NativeJournalManagementDecision"
FOR EACH ROW EXECUTE FUNCTION public.native_portal_journal_offline_interlock();

ALTER TABLE "AdjustmentJournal" ADD COLUMN "nativePortalPublicationId" uuid
  REFERENCES "NativePortalJournalPublication"(id) ON DELETE RESTRICT;
CREATE OR REPLACE FUNCTION public.check_journal_revision() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  -- A publication is a physical scope fence, not an accounting action.
  IF OLD."nativePortalPublicationId" IS NULL AND NEW."nativePortalPublicationId" IS NOT NULL
    AND to_jsonb(NEW)-'nativePortalPublicationId' = to_jsonb(OLD)-'nativePortalPublicationId'
    AND EXISTS (SELECT 1 FROM "NativePortalJournalPublication" p
      WHERE (p."firmId",p."clientId",p."engagementId",p."journalId",p."journalRevision",p.id)=
        (NEW."firmId",NEW."clientId",NEW."engagementId",NEW.id,NEW.version,NEW."nativePortalPublicationId"))
    THEN RETURN NEW; END IF;
  IF EXISTS (SELECT FROM "PeriodJournalCreation" WHERE "journalId" = NEW.id) AND
    (NEW."createdBy" <> OLD."createdBy" OR NEW.reference <> OLD.reference OR NOT EXISTS (
      SELECT FROM "PeriodJournalAction" a WHERE a."journalId" = NEW.id AND a."newRevision" = NEW.version
        AND ((NEW.status = 'POSTED' AND a.action = 'POST' AND NEW.version = OLD.version)
          OR (NEW.status = 'DRAFT' AND a.action = 'UPDATE' AND NEW.version = OLD.version + 1))
    )) THEN RAISE EXCEPTION 'Source-bound journal change needs a matching action'; END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION public.native_portal_journal_revision_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog AS $$
BEGIN
  IF OLD."nativePortalPublicationId" IS NOT NULL AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD)
    THEN RAISE EXCEPTION 'A published exact journal revision is immutable' USING ERRCODE='23514'; END IF;
  IF NEW."nativePortalPublicationId" IS DISTINCT FROM OLD."nativePortalPublicationId"
    AND (to_jsonb(NEW)-'nativePortalPublicationId' IS DISTINCT FROM to_jsonb(OLD)-'nativePortalPublicationId'
      OR NOT EXISTS (SELECT 1 FROM public."NativePortalJournalPublication" p WHERE
       (p."firmId",p."clientId",p."engagementId",p."journalId",p."journalRevision",p.id)=
       (OLD."firmId",OLD."clientId",OLD."engagementId",OLD.id,OLD.version,NEW."nativePortalPublicationId")))
    THEN RAISE EXCEPTION 'A journal publication fence must bind only its exact existing published draft' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER native_portal_journal_revision_guard BEFORE UPDATE ON "AdjustmentJournal"
FOR EACH ROW EXECUTE FUNCTION public.native_portal_journal_revision_guard();

CREATE FUNCTION public.native_portal_journal_lines_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog AS $$
DECLARE held uuid;
BEGIN
  SELECT "nativePortalPublicationId" INTO held FROM public."AdjustmentJournal" WHERE id=NEW."journalId" FOR SHARE;
  IF held IS NOT NULL
    THEN RAISE EXCEPTION 'The published journal line scope is immutable' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER native_portal_journal_lines_guard BEFORE INSERT ON "AdjustmentJournalLine"
FOR EACH ROW EXECUTE FUNCTION public.native_portal_journal_lines_guard();

CREATE FUNCTION public.native_portal_journal_action_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog AS $$
DECLARE held uuid;
BEGIN
  SELECT "nativePortalPublicationId" INTO held FROM public."AdjustmentJournal" WHERE id=NEW."journalId" FOR UPDATE;
  IF held IS NOT NULL THEN RAISE EXCEPTION 'A published journal cannot advance through this technical workflow' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER native_portal_journal_action_guard BEFORE INSERT ON "PeriodJournalAction"
FOR EACH ROW EXECUTE FUNCTION public.native_portal_journal_action_guard();
REVOKE ALL ON FUNCTION public.native_portal_journal_action_guard() FROM PUBLIC;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['NativePortalJournalPublication','NativePortalJournalRevocation','NativePortalJournalDecision'] LOOP
    EXECUTE format('CREATE TRIGGER native_portal_journal_insert BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION public.native_portal_journal_write_guard()',t);
    EXECUTE format('CREATE TRIGGER native_portal_journal_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_transition_mutation()',t);
  END LOOP;
END $$;
-- Private admission registry uses a physical unique key, including for MVCC snapshots
-- that cannot yet see a concurrent decision/publication committed by the other lane.
CREATE TABLE "NativePortalJournalRevisionAdmission" (
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL,
  "journalId" uuid NOT NULL, "journalRevision" integer NOT NULL,
  mode text NOT NULL CHECK (mode IN ('OFFLINE','SIGNED_IN_PUBLICATION')),
  PRIMARY KEY ("firmId","clientId","engagementId","journalId","journalRevision")
);
INSERT INTO "NativePortalJournalRevisionAdmission"
  SELECT "firmId","clientId","engagementId","journalId","journalRevision",'OFFLINE'
  FROM "NativeJournalManagementDecision";
CREATE FUNCTION public.native_portal_journal_reserve_revision() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog AS $$
BEGIN
  INSERT INTO public."NativePortalJournalRevisionAdmission" VALUES
    (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."journalId",NEW."journalRevision",
     CASE TG_TABLE_NAME WHEN 'NativePortalJournalPublication' THEN 'SIGNED_IN_PUBLICATION' ELSE 'OFFLINE' END);
  IF TG_TABLE_NAME='NativePortalJournalPublication' THEN
    UPDATE public."AdjustmentJournal" SET "nativePortalPublicationId"=NEW.id
    WHERE ("firmId","clientId","engagementId",id,version)=(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."journalId",NEW."journalRevision")
      AND "nativePortalPublicationId" IS NULL AND status='DRAFT';
    IF NOT FOUND THEN RAISE EXCEPTION 'Exact published draft revision unavailable' USING ERRCODE='40001'; END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER native_portal_journal_reserve_revision AFTER INSERT ON "NativePortalJournalPublication"
FOR EACH ROW EXECUTE FUNCTION public.native_portal_journal_reserve_revision();
CREATE TRIGGER native_portal_journal_reserve_revision AFTER INSERT ON "NativeJournalManagementDecision"
FOR EACH ROW EXECUTE FUNCTION public.native_portal_journal_reserve_revision();
CREATE TRIGGER native_portal_journal_reservation_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativePortalJournalRevisionAdmission"
FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_transition_mutation();
REVOKE ALL ON FUNCTION public.native_portal_journal_staff(uuid,uuid,uuid,uuid,uuid,bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_portal_journal_member(uuid,uuid,uuid,uuid,uuid,text,uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_portal_journal_scope(uuid,uuid,uuid,boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_portal_journal_basis(uuid,uuid,uuid,uuid,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_portal_journal_hash(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_portal_journal_publication_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,integer,uuid,uuid,text,uuid,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_portal_journal_current(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_portal_journal_decision_preview(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,uuid,text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_portal_journal_write_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_portal_journal_offline_interlock() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_portal_journal_revision_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_portal_journal_lines_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.native_portal_journal_reserve_revision() FROM PUBLIC;
COMMIT;

BEGIN;
ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
  'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE',
  'TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE','RISK_MANAGE','RISK_PARTNER_CLEAR',
  'REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND',
  'COMMERCIAL_MANAGE','PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD',
  'TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
  'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE','CONSOLIDATION_CREATE','ADJUSTMENT_MANAGEMENT_EVIDENCE','ANALYTICAL_PREPARATION'
));
-- Native preparation only: one immutable actor-owned receipt materializes one real analytical record.
ALTER TABLE "RetainedAnalyticalReview" ADD CONSTRAINT "RetainedAnalyticalReview_native_scope_key"
  UNIQUE ("firmId","clientId","engagementId",id);
CREATE TABLE "NativeAnalyticalPreparation" (
  id uuid PRIMARY KEY CHECK (id<>'00000000-0000-0000-0000-000000000000'),
  "evidenceId" uuid NOT NULL CHECK ("evidenceId"<>id AND "evidenceId"<>'00000000-0000-0000-0000-000000000000'),
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL, "periodId" uuid NOT NULL,
  "comparisonPeriodId" uuid, "periodRevision" bigint NOT NULL CHECK ("periodRevision">0),
  "comparisonPeriodRevision" bigint CHECK ("comparisonPeriodRevision">0),
  "engagementVersion" integer NOT NULL CHECK ("engagementVersion">0),
  "inputGeneration" bigint NOT NULL CHECK ("inputGeneration" BETWEEN 1 AND 9007199254740991),
  "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
  "requestId" uuid NOT NULL CHECK ("requestId"<>'00000000-0000-0000-0000-000000000000'),
  "requestHash" varchar(64) NOT NULL CHECK ("requestHash" ~ '^[0-9a-f]{64}$'),
  "reviewBasis" varchar(64) NOT NULL CHECK ("reviewBasis" ~ '^[0-9a-f]{64}$'),
  area varchar(80) NOT NULL CHECK (area ~ '[^[:space:]]' AND btrim(area)=area),
  measure varchar(100) NOT NULL CHECK (measure ~ '[^[:space:]]' AND btrim(measure)=measure),
  "currentAmount" numeric(19,6) NOT NULL CHECK ("currentAmount"<>'NaN'::numeric),
  "priorAmount" numeric(19,6) NOT NULL CHECK ("priorAmount"<>'NaN'::numeric),
  "budgetAmount" numeric(19,6) CHECK ("budgetAmount"<>'NaN'::numeric),
  "denominatorBasis" varchar(200) NOT NULL CHECK ("denominatorBasis" ~ '[^[:space:]]' AND btrim("denominatorBasis")="denominatorBasis"),
  "formulaVersion" varchar(100) NOT NULL CHECK ("formulaVersion" ~ '[^[:space:]]' AND btrim("formulaVersion")="formulaVersion"),
  explanation varchar(4000) NOT NULL CHECK (explanation ~ '[^[:space:]]' AND btrim(explanation)=explanation),
  "seasonalityExplanation" varchar(2000) NOT NULL CHECK (btrim("seasonalityExplanation")="seasonalityExplanation"),
  reason varchar(4000) NOT NULL CHECK (reason ~ '[^[:space:]]' AND btrim(reason)=reason),
  "evidenceReference" varchar(2000) NOT NULL CHECK ("evidenceReference" ~ '[^[:space:]]' AND btrim("evidenceReference")="evidenceReference"),
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  CHECK (("comparisonPeriodId" IS NULL)=("comparisonPeriodRevision" IS NULL) AND "periodId"<>"comparisonPeriodId"),
  CONSTRAINT "NativeAnalyticalPreparation_evidence_key" UNIQUE ("evidenceId"),
  CONSTRAINT "NativeAnalyticalPreparation_evidence_scope_key" UNIQUE ("firmId","clientId","engagementId","evidenceId"),
  CONSTRAINT "NativeAnalyticalPreparation_request_key" UNIQUE ("firmId","actorId","requestId"),
  CONSTRAINT "NativeAnalyticalPreparation_evidence_fkey" FOREIGN KEY ("firmId","clientId","engagementId","evidenceId")
    REFERENCES "RetainedAnalyticalReview"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT "NativeAnalyticalPreparation_period_fkey" FOREIGN KEY ("firmId","clientId","periodId")
    REFERENCES "ClientReportingPeriod"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT "NativeAnalyticalPreparation_comparison_fkey" FOREIGN KEY ("firmId","clientId","comparisonPeriodId")
    REFERENCES "ClientReportingPeriod"("firmId","clientId",id) ON DELETE RESTRICT
);

CREATE FUNCTION validate_native_analytical_preparation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE e public."Engagement"%ROWTYPE; p public."ClientReportingPeriod"%ROWTYPE;
  c public."Client"%ROWTYPE; permission text; generation bigint; at_time timestamptz;
BEGIN
  PERFORM f.id FROM public."Firm" f WHERE f.id=NEW."firmId" FOR SHARE;
  SELECT * INTO c FROM public."Client" x WHERE (x."firmId",x.id)=(NEW."firmId",NEW."clientId")
    AND x.status='ACTIVE' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'analytical preparation needs an active scoped client' USING ERRCODE='23514'; END IF;
  SELECT * INTO e FROM public."Engagement" x WHERE
    (x."firmId",x."clientId",x.id,x.version)=(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."engagementVersion")
    AND x.state IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW')
    AND x."serviceRoute"='FinancialStatementAudit'
    AND EXISTS (SELECT 1 FROM public."EngagementActivation" a
      WHERE (a."firmId",a."clientId",a."engagementId")=(x."firmId",x."clientId",x.id))
    AND EXISTS (SELECT 1 FROM public."ClientPortalIntent" i
      WHERE (i."firmId",i."clientId",i."activatedEngagementId")=(x."firmId",x."clientId",x.id) AND i.state='READY_TO_INVITE')
    FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public."EngagementHold" h WHERE
    (h."firmId",h."clientId",h."engagementId")=(NEW."firmId",NEW."clientId",NEW."engagementId") AND h."releasedAt" IS NULL)
  THEN RAISE EXCEPTION 'analytical preparation needs the exact active unheld engagement' USING ERRCODE='23514'; END IF;

  SELECT * INTO p FROM public."ClientReportingPeriod" x WHERE
    (x."firmId",x."clientId",x.id,x.revision,x."startDate",x."endDate",x.currency)=
    (NEW."firmId",NEW."clientId",NEW."periodId",NEW."periodRevision",e."periodStart",e."periodEnd",e.currency)
      AND x.status IN ('DRAFT','ACTIVE') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'analytical preparation needs the current engagement reporting period' USING ERRCODE='23514'; END IF;
  IF NEW."comparisonPeriodId" IS NOT NULL THEN
    PERFORM x.id FROM public."ClientReportingPeriod" x WHERE
      (x."firmId",x."clientId",x.id,x.revision,x.currency)=
      (NEW."firmId",NEW."clientId",NEW."comparisonPeriodId",NEW."comparisonPeriodRevision",p.currency)
      AND x."endDate"<p."startDate" FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'analytical preparation requires an exact earlier same-currency comparison' USING ERRCODE='23514'; END IF;
  END IF;

  PERFORM u.id FROM public."User" u JOIN public."Membership" m ON m."userId"=u.id
    WHERE u.id=NEW."actorId" AND u.active AND u.role IN ('PREPARER','REVIEWER','APPROVER') AND m.role=u.role
      AND (m."firmId",m."clientId",m."engagementId")=(NEW."firmId",NEW."clientId",NEW."engagementId")
    FOR SHARE OF u,m;
  IF NOT FOUND THEN RAISE EXCEPTION 'analytical preparation needs an exact staff seat' USING ERRCODE='23514'; END IF;
  IF NEW."actorEpoch" IS DISTINCT FROM coalesce((SELECT floor(extract(epoch FROM (max(i."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint
     FROM public."IdentitySessionRevocation" i WHERE i."userId"=NEW."actorId"),0)
  THEN RAISE EXCEPTION 'analytical preparation belongs to a stale session' USING ERRCODE='23514'; END IF;
  at_time:=clock_timestamp();
  FOREACH permission IN ARRAY ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','ANALYTICAL_PREPARATION'] LOOP
    PERFORM g.id FROM public."RoleGrant" g WHERE g."userId"=NEW."actorId" AND g.capability=permission
      AND g."firmId"=NEW."firmId" AND (g."clientId"=NEW."clientId" OR (g."clientId" IS NULL AND g."engagementId" IS NULL))
      AND (g."engagementId" IS NULL OR g."engagementId"=NEW."engagementId")
      AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
     ORDER BY g.id LIMIT 1 FOR SHARE OF g;
    IF NOT FOUND THEN RAISE EXCEPTION 'analytical preparation is missing exact current capability' USING ERRCODE='23514'; END IF;
  END LOOP;

  generation := c."inputGeneration"
    + coalesce((SELECT max(d.generation) FROM public."PeriodSourceDecision" d WHERE (d."firmId",d."clientId")=(c."firmId",c.id)),0)
    + coalesce((SELECT max(d.generation) FROM public."ClientLedgerDecision" d WHERE (d."firmId",d."clientId")=(c."firmId",c.id)),0)
    + (SELECT count(*) FROM public."PeriodMappingReview" r JOIN public."PeriodMapping" m ON m.id=r."mappingId"
        WHERE (m."firmId",m."clientId")=(c."firmId",c.id));
  IF generation<>NEW."inputGeneration" THEN RAISE EXCEPTION 'analytical preparation accounting generation is stale' USING ERRCODE='23514'; END IF;
  NEW.area := upper(NEW.area);
  NEW."createdAt":=clock_timestamp();
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION validate_native_analytical_preparation() FROM PUBLIC;
CREATE TRIGGER "NativeAnalyticalPreparation_validate" BEFORE INSERT ON "NativeAnalyticalPreparation"
 FOR EACH ROW EXECUTE FUNCTION validate_native_analytical_preparation();

CREATE FUNCTION materialize_native_analytical_preparation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE period_currency char(3); numerator numeric; denominator numeric; whole numeric; remainder numeric; ratio numeric(19,6);
  flags text[] := ARRAY[]::text[]; snapshot text;
BEGIN
  SELECT currency INTO STRICT period_currency FROM public."ClientReportingPeriod" p
     WHERE (p."firmId",p."clientId",p.id)=(NEW."firmId",NEW."clientId",NEW."periodId");
  IF NEW."priorAmount"<>0 THEN
    numerator := (NEW."currentAmount"-NEW."priorAmount")*1000000;
    denominator := abs(NEW."priorAmount");
    whole := div(numerator,denominator);
    remainder := abs(mod(numerator,denominator));
    IF remainder*2>denominator OR (remainder*2=denominator AND mod(abs(whole),2)=1) THEN
      whole := whole+sign(numerator);
    END IF;
    ratio := whole*0.000001;
  END IF;
  IF NEW."currentAmount"<0 OR NEW."priorAmount"<0 THEN flags:=array_append(flags,'NEGATIVE_BALANCE'); END IF;
  IF NEW."seasonalityExplanation" ~ '[^[:space:]]' THEN flags:=array_append(flags,'SEASONAL_MOVEMENT'); END IF;
  IF cardinality(flags)=0 THEN flags:=ARRAY['NONE']; END IF;

  -- Hash the exact bytes kept for replay. Decimal values are native numeric tokens, never a JS float.
  snapshot := format(
    '{"ClientId":%s,"EngagementId":%s,"PeriodId":%s,"ComparisonPeriodId":%s,"Area":%s,"Measure":%s,"CurrentAmount":%s,"PriorAmount":%s,"BudgetAmount":%s,"Currency":%s,"DenominatorBasis":%s,"FormulaVersion":%s,"MovementFlags":%s,"SeasonalityExplanation":%s,"Explanation":%s}',
    to_json(NEW."clientId")::text,to_json(NEW."engagementId")::text,to_json(NEW."periodId")::text,
    coalesce(to_json(NEW."comparisonPeriodId")::text,'null'),to_json(NEW.area)::text,to_json(NEW.measure)::text,
    NEW."currentAmount"::text,NEW."priorAmount"::text,coalesce(NEW."budgetAmount"::text,'null'),to_json(period_currency::text)::text,
    to_json(NEW."denominatorBasis")::text,to_json(NEW."formulaVersion")::text,to_json(flags)::text,
    to_json(NEW."seasonalityExplanation")::text,to_json(NEW.explanation)::text);
  INSERT INTO public."RetainedAnalyticalReview" (
    id,"firmId","clientId","engagementId","periodId","comparisonPeriodId","inputGeneration",area,measure,
    "currentAmount","priorAmount","budgetAmount",ratio,currency,"denominatorBasis","formulaVersion","movementFlags",
    "seasonalityExplanation","inputSnapshotJson","inputHash",explanation,"reviewConclusion",status,
    "createdByUserId","createdAt")
  VALUES (
    NEW."evidenceId",NEW."firmId",NEW."clientId",NEW."engagementId",NEW."periodId",NEW."comparisonPeriodId",
    NEW."inputGeneration",NEW.area,NEW.measure,NEW."currentAmount",NEW."priorAmount",NEW."budgetAmount",ratio,
    period_currency,NEW."denominatorBasis",NEW."formulaVersion",array_to_string(flags,','),NEW."seasonalityExplanation",snapshot,
    encode(public.digest(convert_to(snapshot,'UTF8'),'sha256'),'hex'),NEW.explanation,'',
    CASE WHEN ratio IS NULL THEN 'INSUFFICIENT_DATA' ELSE 'DRAFT' END,NEW."actorId",NEW."createdAt");
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION materialize_native_analytical_preparation() FROM PUBLIC;
CREATE TRIGGER "NativeAnalyticalPreparation_materialize" AFTER INSERT ON "NativeAnalyticalPreparation"
 FOR EACH ROW EXECUTE FUNCTION materialize_native_analytical_preparation();
CREATE TRIGGER "NativeAnalyticalPreparation_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeAnalyticalPreparation"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
REVOKE ALL ON TABLE "NativeAnalyticalPreparation" FROM PUBLIC;
COMMIT;

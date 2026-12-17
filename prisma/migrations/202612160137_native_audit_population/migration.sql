BEGIN;
ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
  'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE',
  'TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE','RISK_MANAGE','RISK_PARTNER_CLEAR',
  'REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND',
  'COMMERCIAL_MANAGE','PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD',
  'TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
  'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE','CONSOLIDATION_CREATE','ADJUSTMENT_MANAGEMENT_EVIDENCE','ANALYTICAL_PREPARATION','JOURNAL_RISK_ANALYZE','JOURNAL_RISK_RECORD','NATIVE_BOOKKEEPING_PROFILE','COUNTERPARTY_MANAGE','COUNTERPARTY_REVIEW','NATIVE_ACCOUNT_ROLE_MANAGE','NATIVE_ACCOUNT_ROLE_REVIEW','NATIVE_PERIOD_MANAGE','NATIVE_OPERATIONAL_JOURNAL_DRAFT','NATIVE_OPERATIONAL_JOURNAL_REVIEW','NATIVE_OPERATIONAL_JOURNAL_POST','NATIVE_OPERATIONAL_JOURNAL_REVERSE','NATIVE_OPERATIONAL_OPENING_PREPARE','NATIVE_OPERATIONAL_OPENING_APPROVE','NATIVE_INVOICE_DRAFT','NATIVE_INVOICE_SUBMIT','NATIVE_INVOICE_REVIEW','NATIVE_INVOICE_APPROVE','NATIVE_OPEN_ITEM_READ','NATIVE_FINDING_RESPOND','NATIVE_FINDING_DESIGNATE','NATIVE_POPULATION_REGISTER'
));

-- Actual submitted registration metadata, not a receipt link, source verification, sampling approval or raw dataset.
CREATE TABLE "NativeAuditPopulation" (
 id uuid PRIMARY KEY CHECK (id<>'00000000-0000-0000-0000-000000000000'),
 "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL,
 "activationId" uuid NOT NULL, "engagementVersion" integer NOT NULL CHECK ("engagementVersion">0),
 "inputGeneration" bigint NOT NULL CHECK ("inputGeneration">0),
 "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
 "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
 purpose varchar(300) NOT NULL CHECK (purpose ~ '[^[:space:]]' AND purpose !~ '^[[:space:]]|[[:space:]]$'),
 assertion varchar(100) NOT NULL CHECK (assertion ~ '[^[:space:]]' AND assertion !~ '^[[:space:]]|[[:space:]]$'),
 "sourceReceiptReference" varchar(200) NOT NULL CHECK ("sourceReceiptReference" ~ '[^[:space:]]'
  AND "sourceReceiptReference" !~ '^[[:space:]]|[[:space:]]$'),
 "extractionParameters" text NOT NULL CHECK (length("extractionParameters") BETWEEN 1 AND 20000
  AND "extractionParameters" ~ '[^[:space:]]' AND "extractionParameters" !~ '^[[:space:]]|[[:space:]]$'),
 "rowCount" integer NOT NULL CHECK ("rowCount">=0),
 "monetaryControlTotal" numeric NOT NULL CHECK ("monetaryControlTotal" BETWEEN 0 AND 9999999999999.999999 AND scale("monetaryControlTotal")<=6),
 currency varchar(3) NOT NULL CHECK (currency COLLATE "C" ~ '^[A-Z]{3}$'),
 status varchar(30) NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK (status='PENDING_APPROVAL'),
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_population_scope_key UNIQUE ("firmId","clientId","engagementId",id),
 CONSTRAINT native_population_engagement_fk FOREIGN KEY ("firmId","clientId","engagementId")
  REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT,
 CONSTRAINT native_population_activation_fk FOREIGN KEY ("firmId","clientId","engagementId","activationId")
  REFERENCES "EngagementActivation"("firmId","clientId","engagementId",id) ON DELETE RESTRICT
);
CREATE INDEX native_population_engagement_history_idx ON "NativeAuditPopulation" ("firmId","clientId","engagementId","createdAt",id);

CREATE FUNCTION validate_native_audit_population() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; permission text; at_time timestamptz;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' THEN
  RAISE EXCEPTION 'Population registration requires current locked authority' USING ERRCODE='23514'; END IF;
 -- Reuse trusted native audit context; command-specific grant is deliberately independent of Findings.
 PERFORM public.native_audit_finding_context(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorId",NEW."actorEpoch");
 PERFORM id FROM public."Firm" WHERE id=NEW."firmId" FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Population scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Client" WHERE ("firmId",id)=(NEW."firmId",NEW."clientId") FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Population scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Engagement" WHERE ("firmId","clientId",id)=(NEW."firmId",NEW."clientId",NEW."engagementId") FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Population scope denied' USING ERRCODE='42501'; END IF;

 SELECT clock_timestamp() INTO at_time;
 PERFORM u.id FROM public."User" u JOIN public."Membership" m ON m."userId"=u.id AND m.role=u.role
 WHERE u.id=NEW."actorId" AND u.active AND u.role IN ('PREPARER','REVIEWER','APPROVER')
 AND (m."firmId",m."clientId",m."engagementId")=(NEW."firmId",NEW."clientId",NEW."engagementId") FOR SHARE OF u,m;
 IF NOT FOUND THEN RAISE EXCEPTION 'Population scope denied' USING ERRCODE='42501'; END IF;
 FOREACH permission IN ARRAY ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','NATIVE_POPULATION_REGISTER'] LOOP
  PERFORM g.id FROM public."RoleGrant" g WHERE g."userId"=NEW."actorId" AND g.capability=permission AND g."firmId"=NEW."firmId"
  AND (g."clientId"=NEW."clientId" OR (g."clientId" IS NULL AND g."engagementId" IS NULL))
  AND (g."engagementId" IS NULL OR g."engagementId"=NEW."engagementId")
  AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
  ORDER BY g.id LIMIT 1 FOR SHARE OF g;
  IF NOT FOUND THEN RAISE EXCEPTION 'Population registration authority denied' USING ERRCODE='42501'; END IF;
 END LOOP;

 ctx:=public.native_audit_finding_context(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorId",NEW."actorEpoch");
 IF ctx->'professionalWorkBlocked' IS DISTINCT FROM 'false'::jsonb THEN
  RAISE EXCEPTION 'Professional work is blocked for population registration' USING ERRCODE='23514'; END IF;
 IF ctx->>'activationId' IS DISTINCT FROM NEW."activationId"::text
 OR ctx->>'engagementVersion' IS DISTINCT FROM NEW."engagementVersion"::text
 OR ctx->>'inputGeneration' IS DISTINCT FROM NEW."inputGeneration"::text
 THEN RAISE EXCEPTION 'Population registration basis is stale' USING ERRCODE='40001'; END IF;
 IF translate(NEW.purpose,chr(13)||chr(10)||chr(9),'') ~ '[[:cntrl:]]'
 OR translate(NEW.assertion,chr(13)||chr(10)||chr(9),'') ~ '[[:cntrl:]]'
 OR translate(NEW."sourceReceiptReference",chr(13)||chr(10)||chr(9),'') ~ '[[:cntrl:]]'
 OR translate(NEW."extractionParameters",chr(13)||chr(10)||chr(9),'') ~ '[[:cntrl:]]'
 THEN RAISE EXCEPTION 'Invalid population registration text' USING ERRCODE='22023'; END IF;
 NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;

CREATE TRIGGER native_audit_population_register BEFORE INSERT ON "NativeAuditPopulation"
 FOR EACH ROW EXECUTE FUNCTION validate_native_audit_population();
CREATE TRIGGER native_audit_population_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeAuditPopulation"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
REVOKE ALL ON FUNCTION validate_native_audit_population() FROM PUBLIC;
-- Provision only SELECT and INSERT for the protected staff API; a role grant is not seeded here.
COMMIT;

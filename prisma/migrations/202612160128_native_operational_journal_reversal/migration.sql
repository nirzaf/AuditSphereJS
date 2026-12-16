BEGIN;
ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
  'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE',
  'TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE','RISK_MANAGE','RISK_PARTNER_CLEAR',
  'REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND',
  'COMMERCIAL_MANAGE','PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD',
  'TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
  'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE','CONSOLIDATION_CREATE','ADJUSTMENT_MANAGEMENT_EVIDENCE','ANALYTICAL_PREPARATION','JOURNAL_RISK_ANALYZE','JOURNAL_RISK_RECORD','NATIVE_BOOKKEEPING_PROFILE','COUNTERPARTY_MANAGE','COUNTERPARTY_REVIEW','NATIVE_ACCOUNT_ROLE_MANAGE','NATIVE_ACCOUNT_ROLE_REVIEW','NATIVE_PERIOD_MANAGE','NATIVE_OPERATIONAL_JOURNAL_DRAFT','NATIVE_OPERATIONAL_JOURNAL_REVIEW','NATIVE_OPERATIONAL_JOURNAL_POST','NATIVE_OPERATIONAL_JOURNAL_REVERSE'
));

ALTER TABLE "NativeOperationalJournalDraft" ADD COLUMN "reversalOriginId" uuid;
ALTER TABLE "NativeOperationalJournalDraft" ADD CONSTRAINT native_manual_journal_reversal_scope_key
  UNIQUE ("firmId","clientId",id);
ALTER TABLE "NativeOperationalJournalTransition" ADD CONSTRAINT native_manual_journal_post_origin_scope_key
  UNIQUE ("firmId","clientId","journalId","resultRevision","commandId");

CREATE TABLE "NativeOperationalJournalReversal" (
  id uuid PRIMARY KEY CHECK (id<>'00000000-0000-0000-0000-000000000000'),
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "originalJournalId" uuid NOT NULL, "reversalJournalId" uuid NOT NULL,
  "originalPostCommandId" uuid NOT NULL, "originalPostedRevision" bigint NOT NULL CHECK ("originalPostedRevision">1),
  "authorityEngagementId" uuid NOT NULL, "actorId" uuid NOT NULL, "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
  "mandateId" uuid NOT NULL, "intentHash" char(64) NOT NULL CHECK ("intentHash" ~ '^[a-f0-9]{64}$'),
  reason varchar(2000) NOT NULL CHECK (reason ~ '[^[:space:]]' AND reason !~ '^[[:space:]]|[[:space:]]$'),
  "evidenceReference" varchar(1000) NOT NULL CHECK ("evidenceReference" ~ '[^[:space:]]' AND "evidenceReference" !~ '^[[:space:]]|[[:space:]]$'),
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ("originalJournalId"<>"reversalJournalId"),
  CONSTRAINT native_manual_reversal_one_original_key UNIQUE ("firmId","clientId","originalJournalId"),
  CONSTRAINT native_manual_reversal_one_target_key UNIQUE ("firmId","clientId","reversalJournalId"),
  CONSTRAINT native_manual_reversal_target_origin_key UNIQUE ("firmId","clientId","reversalJournalId",id),
  CONSTRAINT native_manual_reversal_post_fk FOREIGN KEY ("firmId","clientId","originalJournalId","originalPostedRevision","originalPostCommandId")
    REFERENCES "NativeOperationalJournalTransition"("firmId","clientId","journalId","resultRevision","commandId") ON DELETE RESTRICT,
  CONSTRAINT native_manual_reversal_target_fk FOREIGN KEY ("firmId","clientId","reversalJournalId")
    REFERENCES "NativeOperationalJournalDraft"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT native_manual_reversal_mandate_fk FOREIGN KEY ("firmId","clientId","mandateId")
    REFERENCES "ClientAcceptanceDecision"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT native_manual_reversal_seat_fk FOREIGN KEY ("firmId","clientId","authorityEngagementId")
    REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT native_manual_reversal_actor_fk FOREIGN KEY ("actorId") REFERENCES "User"(id) ON DELETE RESTRICT
);
ALTER TABLE "NativeOperationalJournalDraft" ADD CONSTRAINT native_manual_journal_reversal_origin_fk
  FOREIGN KEY ("firmId","clientId",id,"reversalOriginId")
  REFERENCES "NativeOperationalJournalReversal"("firmId","clientId","reversalJournalId",id)
  ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED;

-- No body-controlled amounts, account identities or ledger rows are part of the command intent.
CREATE FUNCTION native_operational_journal_reversal_intent(
  p_firm_id uuid,p_client_id uuid,p_original_id uuid,p_actor_id uuid,p_original_revision bigint,
  p_period_id uuid,p_number text,p_date date,p_reason text,p_evidence_reference text
) RETURNS text LANGUAGE sql STABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT encode(sha256(convert_to(jsonb_build_object(
    'version','auditspherejs-native-journal-reversal-v1','firmId',p_firm_id,'clientId',p_client_id,'originalJournalId',p_original_id,
    'actorId',p_actor_id,'originalRevision',p_original_revision::text,'periodId',p_period_id,'journalNumber',p_number,
    'postingDate',to_char(p_date,'YYYY-MM-DD'),'reason',p_reason,'evidenceReference',p_evidence_reference
  )::text,'UTF8')),'hex');
$$;
REVOKE ALL ON FUNCTION native_operational_journal_reversal_intent(uuid,uuid,uuid,uuid,bigint,uuid,text,date,text,text) FROM PUBLIC;

CREATE FUNCTION verify_native_operational_journal_reversal() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE draft public."NativeOperationalJournalDraft"%ROWTYPE; original public."NativeOperationalJournalDraft"%ROWTYPE;
  approved_post public."NativeOperationalJournalTransition"%ROWTYPE; active_generation bigint; at_time timestamptz;
BEGIN
  -- The existing draft trigger already validates FIELDWORK_WRITE + DRAFT, exact active seat,
  -- fresh mandate/profile/period/chart and actor epoch under the same lock on this transaction.
  -- This second guard binds those immutable facts and requires the independent reversal right.
  IF current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'Reversal must use the current native client authority' USING ERRCODE='23514';
  END IF;
  SELECT "inputGeneration" INTO active_generation FROM public."Client"
    WHERE ("firmId",id)=(NEW."firmId",NEW."clientId") AND status='ACTIVE' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active native client required' USING ERRCODE='23514'; END IF;
  SELECT * INTO draft FROM public."NativeOperationalJournalDraft"
    WHERE ("firmId","clientId",id,"reversalOriginId")=(NEW."firmId",NEW."clientId",NEW."reversalJournalId",NEW.id)
      AND "creationXid"=pg_current_xact_id() AND status='DRAFT' AND revision=1;
  IF NOT FOUND OR (draft."actorId",draft."actorEpoch",draft."authorityEngagementId",draft."mandateId") IS DISTINCT FROM
      (NEW."actorId",NEW."actorEpoch",NEW."authorityEngagementId",NEW."mandateId") THEN
    RAISE EXCEPTION 'Reversal requires the original transaction and authorized native draft actor' USING ERRCODE='23514';
  END IF;
  at_time:=clock_timestamp();
  PERFORM g.id FROM public."RoleGrant" g WHERE g."userId"=NEW."actorId" AND g."firmId"=NEW."firmId"
      AND g.capability='NATIVE_OPERATIONAL_JOURNAL_REVERSE' AND g."engagementId" IS NULL
      AND (g."clientId"=NEW."clientId" OR g."clientId" IS NULL) AND g."grantedAt"<=at_time
      AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
    ORDER BY g.id LIMIT 1 FOR SHARE OF g;
  IF NOT FOUND THEN RAISE EXCEPTION 'Independent client-wide reversal authority required' USING ERRCODE='23514'; END IF;

  SELECT * INTO original FROM public."NativeOperationalJournalDraft" WHERE ("firmId","clientId",id)=
    (NEW."firmId",NEW."clientId",NEW."originalJournalId") AND "reversalOriginId" IS NULL;
  IF NOT FOUND OR original.id=draft.id OR
    (original."periodId",original."nativeProfileId",original."profileRevision",original."chartVersionId",original."chartPublicationDigest",original.currency)
    IS DISTINCT FROM
    (draft."periodId",draft."nativeProfileId",draft."profileRevision",draft."chartVersionId",draft."chartPublicationDigest",draft.currency)
  THEN RAISE EXCEPTION 'Reversal needs the same period, profile, currency and exact original approved chart' USING ERRCODE='23514'; END IF;
  SELECT * INTO approved_post FROM public."NativeOperationalJournalTransition"
    WHERE ("firmId","clientId","journalId")=(NEW."firmId",NEW."clientId",NEW."originalJournalId")
    ORDER BY "resultRevision" DESC LIMIT 1;
  IF NOT FOUND OR approved_post.action<>'POST' OR approved_post.status<>'POSTED' OR approved_post."postingSequence" IS NULL
      OR approved_post."resultRevision"<>NEW."originalPostedRevision" OR approved_post."commandId"<>NEW."originalPostCommandId"
      OR approved_post."ledgerSnapshot"->>'source' IS DISTINCT FROM 'NATIVE_JOURNAL'
      OR approved_post."ledgerSnapshot"->>'journalId' IS DISTINCT FROM original.id::text
      OR approved_post."ledgerSnapshot"->>'postRevision' IS DISTINCT FROM NEW."originalPostedRevision"::text
      OR approved_post."ledgerSnapshot"->>'periodId' IS DISTINCT FROM draft."periodId"::text
      OR approved_post."ledgerSnapshot"->>'currency' IS DISTINCT FROM draft.currency
      OR draft.description IS DISTINCT FROM 'Reversal of ' || (approved_post."ledgerSnapshot"->>'journalNumber')
      OR draft."lineCount" IS DISTINCT FROM jsonb_array_length(approved_post."ledgerSnapshot"->'lines') THEN
    RAISE EXCEPTION 'Full reversal needs the exact immutable manual posted original and new typed draft' USING ERRCODE='23514';
  END IF;
  IF NEW."intentHash"::text IS DISTINCT FROM public.native_operational_journal_reversal_intent(
    NEW."firmId",NEW."clientId",original.id,NEW."actorId",NEW."originalPostedRevision",draft."periodId",
    draft."journalNumber",draft."postingDate",NEW.reason,NEW."evidenceReference"
  ) THEN RAISE EXCEPTION 'Reviewed reversal intent differs from the committed source link' USING ERRCODE='23514'; END IF;
  NEW."createdAt":=at_time;
  RETURN NEW;
END $$;

CREATE FUNCTION verify_native_operational_reversal_lines() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF EXISTS (
    WITH expected AS (
      SELECT (x.value->>'lineNumber')::integer AS ordinal,(x.value->>'accountId')::uuid AS account,
        x.value->>'accountCode' AS code,x.value->>'accountName' AS name,x.value->>'description' AS description,
        (x.value->>'credit')::numeric AS debit,(x.value->>'debit')::numeric AS credit
      FROM public."NativeOperationalJournalTransition" source_post
      CROSS JOIN LATERAL jsonb_array_elements(source_post."ledgerSnapshot"->'lines') x(value)
      WHERE (source_post."firmId",source_post."clientId",source_post."journalId",source_post."resultRevision",source_post."commandId")=
        (NEW."firmId",NEW."clientId",NEW."originalJournalId",NEW."originalPostedRevision",NEW."originalPostCommandId")
    ), retained AS (
      SELECT "lineNumber","accountId","accountCode","accountName",description,debit,credit
      FROM public."NativeOperationalJournalDraftLine"
      WHERE ("firmId","clientId","journalId")=(NEW."firmId",NEW."clientId",NEW."reversalJournalId")
    )
    (SELECT * FROM expected EXCEPT ALL SELECT * FROM retained)
    UNION ALL
    (SELECT * FROM retained EXCEPT ALL SELECT * FROM expected)
  ) THEN RAISE EXCEPTION 'Reversal must mirror every exact posted accounting line and swap debit and credit' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER native_manual_reversal_verify BEFORE INSERT ON "NativeOperationalJournalReversal"
  FOR EACH ROW EXECUTE FUNCTION verify_native_operational_journal_reversal();
CREATE CONSTRAINT TRIGGER native_manual_reversal_exact_lines AFTER INSERT ON "NativeOperationalJournalReversal"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION verify_native_operational_reversal_lines();
CREATE TRIGGER native_manual_reversal_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeOperationalJournalReversal"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

-- Runs after the existing 127 action validator (alphabetical BEFORE trigger order). Reversal
-- command, authority, exact mirror and source proof remain independent of posting approval.
CREATE FUNCTION protect_native_operational_reversal_transition() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE draft public."NativeOperationalJournalDraft"%ROWTYPE; link public."NativeOperationalJournalReversal"%ROWTYPE;
BEGIN
  SELECT * INTO draft FROM public."NativeOperationalJournalDraft"
    WHERE ("firmId","clientId",id,"chartVersionId")=(NEW."firmId",NEW."clientId",NEW."journalId",NEW."chartVersionId");
  IF NOT FOUND OR draft."reversalOriginId" IS NULL THEN RETURN NEW; END IF;
  IF NEW.action IN ('EDIT','REWORK') THEN
    RAISE EXCEPTION 'A full reversal retains exact original accounting sides and cannot be edited' USING ERRCODE='23514';
  END IF;
  SELECT * INTO link FROM public."NativeOperationalJournalReversal"
    WHERE ("firmId","clientId","reversalJournalId",id)=(NEW."firmId",NEW."clientId",NEW."journalId",draft."reversalOriginId");
  IF NOT FOUND OR draft."creationXid"=pg_current_xact_id() THEN
    RAISE EXCEPTION 'Reversal workflow needs previously committed exact source lineage' USING ERRCODE='23514';
  END IF;
  IF NEW.action='POST' THEN
    NEW."ledgerSnapshot":=NEW."ledgerSnapshot" || jsonb_build_object('source','REVERSAL',
      'reversalId',link.id,'reversesJournalId',link."originalJournalId",'originalPostedRevision',link."originalPostedRevision"::text,
      'originalPostCommandId',link."originalPostCommandId");
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER z_native_manual_reversal_action_verify BEFORE INSERT ON "NativeOperationalJournalTransition"
  FOR EACH ROW EXECUTE FUNCTION protect_native_operational_reversal_transition();

CREATE OR REPLACE VIEW "NativeOperationalPostedLedgerLine" WITH (security_invoker=true) AS
SELECT t."firmId",t."clientId",d."periodId",d.id AS "journalId",t."postingSequence",
  t."resultRevision" AS "postedRevision",t."createdAt" AS "postedAt",
  t."ledgerSnapshot"->>'journalNumber' AS "journalNumber",t."ledgerSnapshot"->>'journalDescription' AS "journalDescription",
  (t."ledgerSnapshot"->>'postingDate')::date AS "postingDate",t."ledgerSnapshot"->>'currency' AS currency,
  (line.value->>'lineNumber')::integer AS "lineNumber",(line.value->>'accountId')::uuid AS "accountId",
  line.value->>'accountCode' AS "accountCode",line.value->>'accountName' AS "accountName",
  line.value->>'description' AS description,(line.value->>'debit')::numeric(19,6) AS debit,
  (line.value->>'credit')::numeric(19,6) AS credit,
  ((line.value->>'debit')::numeric(19,6)-(line.value->>'credit')::numeric(19,6))::numeric(19,6) AS "signedAmount",
  t."ledgerSnapshot"->>'source' AS "sourceType",
  (t."ledgerSnapshot"->>'reversesJournalId')::uuid AS "reversesJournalId",
  reversing."reversalJournalId" AS "reversedByJournalId",
  CASE WHEN reversing.id IS NULL THEN NULL ELSE coalesce(reversal_head.status,'DRAFT') END AS "reversedByStatus",
  reversal_head."postingSequence" AS "reversedByPostingSequence"
FROM "NativeOperationalJournalTransition" t
JOIN "NativeOperationalJournalDraft" d
  ON (d."firmId",d."clientId",d.id,d."chartVersionId")=(t."firmId",t."clientId",t."journalId",t."chartVersionId")
LEFT JOIN "NativeOperationalJournalReversal" reversing
  ON (reversing."firmId",reversing."clientId",reversing."originalJournalId")=(t."firmId",t."clientId",d.id)
LEFT JOIN LATERAL (
  SELECT h.status,h."postingSequence" FROM "NativeOperationalJournalTransition" h
  WHERE (h."firmId",h."clientId",h."journalId")=(reversing."firmId",reversing."clientId",reversing."reversalJournalId")
  ORDER BY h."resultRevision" DESC LIMIT 1
) reversal_head ON true
CROSS JOIN LATERAL jsonb_array_elements(t."ledgerSnapshot"->'lines') line(value)
WHERE t.action='POST' AND t.status='POSTED';
COMMIT;

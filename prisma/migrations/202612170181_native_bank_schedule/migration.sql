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
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT','NATIVE_LEDGER_CAPTURE','WORKPAPER_RESERVE','WORKPAPER_RESERVE_BREAK','NATIVE_PERIOD_READINESS','NATIVE_MANUAL_PROCEDURE_AUTHOR','NATIVE_MANUAL_PROCEDURE_PUBLISH','NATIVE_MANUAL_RESULT_SUBMIT','NATIVE_MANUAL_RESULT_REVIEW','NATIVE_GOING_CONCERN_PREPARE','NATIVE_GOING_CONCERN_REVIEW','NATIVE_VARIANCE_PREPARE','NATIVE_VARIANCE_REVIEW','NATIVE_MANUAL_NOTE_REVIEW','NATIVE_MANUAL_NOTE_RESPOND','NATIVE_PROCEDURE_INBOX','NATIVE_QUALITATIVE_RISK_PREPARE','NATIVE_QUALITATIVE_RISK_APPROVE','NATIVE_PORTAL_JOURNAL_PUBLISH','NATIVE_SUPPLEMENTAL_REVIEW_POINT','NATIVE_PBC_PUBLISH','NATIVE_PBC_STAGE_PDF','NATIVE_PBC_DELEGATION_APPROVE','NATIVE_PBC_VERIFY_SIMULATED','NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_PLAN','NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_MANAGE','NATIVE_EXTERNAL_PERIOD_READ','NATIVE_DIFFERENCE_PREPARE','NATIVE_DIFFERENCE_REVIEW','NATIVE_DIFFERENCE_PARTNER','NATIVE_TB_SCHEDULE_PREPARE','NATIVE_TB_SCHEDULE_REVIEW','NATIVE_TB_ITEM_LIMITATION_PREPARE','NATIVE_TB_ITEM_LIMITATION_REVIEW','NATIVE_MANAGEMENT_LETTER_PREPARE','NATIVE_MANAGEMENT_LETTER_SHARE','NATIVE_REPRESENTATION_PREPARE','NATIVE_REPRESENTATION_DISCLOSE','NATIVE_REPRESENTATION_SCAN_VERIFY','NATIVE_BANK_SCHEDULE_PREPARE','NATIVE_BANK_SCHEDULE_REVIEW'
));
CREATE FUNCTION native_bank_schedule_authority(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,a text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE role_name text; t timestamp; created timestamp; required text[]; perm text; ctx jsonb; actor_grade jsonb;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' OR a IS NULL OR a NOT IN ('PREPARE_LEDGER','PREPARE_STATEMENT','APPROVE','RECONCILE','REVIEW')
 THEN RAISE EXCEPTION 'A locked bank control schedule command is required' USING ERRCODE='23514'; END IF;
 PERFORM id FROM public."Firm" WHERE id=f FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Schedule scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Client" WHERE ("firmId",id)=(f,c) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Schedule scope denied' USING ERRCODE='42501'; END IF;
 PERFORM id FROM public."Engagement" WHERE ("firmId","clientId",id)=(f,c,g) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Schedule scope denied' USING ERRCODE='42501'; END IF;
 SELECT usr.role INTO role_name FROM public."User" usr WHERE usr.id=u AND usr.active
   AND usr.role=CASE WHEN a IN ('PREPARE_LEDGER','PREPARE_STATEMENT','RECONCILE') THEN 'PREPARER' ELSE 'APPROVER' END FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Schedule actor denied' USING ERRCODE='42501'; END IF;
 SELECT ss."createdAt" INTO created FROM public."StaffSession" ss WHERE (ss.id,ss."userId")=(s,u)
    AND ss."revokedAt" IS NULL AND ss."expiresAt">clock_timestamp() AT TIME ZONE 'UTC' FOR SHARE;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM public."IdentitySessionRevocation" x WHERE x."userId"=u AND created<x."revokedBefore")
 THEN RAISE EXCEPTION 'Schedule session unavailable' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public."Membership" m WHERE (m."firmId",m."clientId",m."engagementId",m."userId",m.role)=(f,c,g,u,role_name) FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Schedule seat denied' USING ERRCODE='42501'; END IF;
 IF e IS DISTINCT FROM (SELECT coalesce(floor(extract(epoch FROM (max(x."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint,0)
 FROM public."IdentitySessionRevocation" x WHERE x."userId"=u) THEN RAISE EXCEPTION 'Schedule epoch changed' USING ERRCODE='42501'; END IF;
 IF role_name='APPROVER' THEN
  actor_grade:=public.native_difference_grade_locked(f,c,g,u);
  IF actor_grade IS NULL OR (actor_grade->>'rank')::int<3 THEN RAISE EXCEPTION 'Current independent Manager grade required' USING ERRCODE='42501'; END IF;
 END IF;
 required:=CASE WHEN a IN ('PREPARE_LEDGER','PREPARE_STATEMENT','RECONCILE') THEN ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','NATIVE_BANK_SCHEDULE_PREPARE']
 ELSE ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','NATIVE_BANK_SCHEDULE_REVIEW'] END;
 t:=clock_timestamp() AT TIME ZONE 'UTC';
 FOREACH perm IN ARRAY required LOOP
  PERFORM id FROM public."RoleGrant" x WHERE (x."firmId",x."userId",x.capability)=(f,u,perm)
    AND (x."clientId"=c OR (x."clientId" IS NULL AND x."engagementId" IS NULL))
    AND (x."engagementId" IS NULL OR x."engagementId"=g)
    AND x."grantedAt"<=t AND x."revokedAt" IS NULL AND (x."expiresAt" IS NULL OR x."expiresAt">t)
    ORDER BY x.id LIMIT 1 FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Schedule action denied' USING ERRCODE='42501'; END IF;
 END LOOP;
 ctx:=public.native_audit_finding_context(f,c,g,u,e);
 IF ctx->'professionalWorkBlocked' IS DISTINCT FROM 'false'::jsonb
   OR ctx->>'state' NOT IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW')
   OR (ctx->>'inputGeneration')::bigint<=0
 THEN RAISE EXCEPTION 'Professional work is blocked on this native audit' USING ERRCODE='23514'; END IF;
 RETURN (ctx-'responseBlockers'-'designationBlockers')||jsonb_build_object('actorGrade',actor_grade);
END $$;


CREATE TABLE "NativeBankScheduleEvent" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"activationId" uuid NOT NULL,
 "scheduleId" uuid NOT NULL,"actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL,"requestId" uuid NOT NULL,
 action varchar(20) NOT NULL CHECK(action IN ('PREPARE_LEDGER','PREPARE_STATEMENT','APPROVE')),fields jsonb NOT NULL,"statementBytes" bytea,
 reviewed boolean NOT NULL CHECK(reviewed),"reviewBasis" char(64) NOT NULL,"requestHash" char(64) NOT NULL,
 "sourceDigest" char(64) NOT NULL,"sourceSnapshot" jsonb NOT NULL,"receiptJson" jsonb NOT NULL,
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT native_bank_schedule_scope UNIQUE("firmId","clientId","engagementId",id),
 CONSTRAINT native_bank_schedule_request UNIQUE("firmId","clientId","engagementId","actorUserId","requestId"),
 CONSTRAINT native_bank_schedule_origin FOREIGN KEY("firmId","clientId","engagementId","scheduleId")
  REFERENCES "NativeBankScheduleEvent"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CONSTRAINT native_bank_schedule_activation FOREIGN KEY("firmId","clientId","engagementId","activationId")
  REFERENCES "EngagementActivation"("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 CHECK(("statementBytes" IS NOT NULL)=(action='PREPARE_STATEMENT') AND (("scheduleId"<>id)=(action='APPROVE'))),
 CHECK(octet_length("statementBytes") BETWEEN 90 AND 262144), CHECK("actorEpoch">=0),
 CHECK("sourceDigest"~'^[a-f0-9]{64}$' AND "reviewBasis"~'^[a-f0-9]{64}$' AND "requestHash"~'^[a-f0-9]{64}$')
);
CREATE UNIQUE INDEX native_bank_schedule_once ON "NativeBankScheduleEvent"("firmId","clientId","engagementId","sourceDigest") WHERE action<>'APPROVE';
CREATE UNIQUE INDEX native_bank_schedule_approve_once ON "NativeBankScheduleEvent"("scheduleId") WHERE action='APPROVE';
CREATE INDEX native_bank_schedule_scope_read ON "NativeBankScheduleEvent"("firmId","clientId","engagementId",action,"createdAt",id);

-- The statement has no provider identity: raw bytes, explicit declared reference and a separate reviewer.
CREATE FUNCTION native_bank_statement_rows(p uuid,account text,d date,ref text,file bytea,h text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE decoded text; ls text[]; cols text[]; seen text[]:='{}'; list jsonb:='[]'; i int; value numeric(19,6);
 opening numeric(19,6); ending numeric(19,6); movement numeric:=0; days date;
BEGIN
 IF file IS NULL OR octet_length(file) NOT BETWEEN 90 AND 262144 OR h IS NULL OR encode(sha256(file),'hex')<>h
  OR ref IS NULL OR ref!~'^[A-Za-z0-9_.-]{3,80}$' THEN RETURN NULL; END IF;
 decoded:=convert_from(file,'UTF8');
 IF strpos(decoded,E'\r')>0 AND strpos(replace(decoded,E'\r\n',''),E'\n')>0 THEN RETURN NULL; END IF;
 decoded:=replace(decoded,E'\r\n',E'\n');
 IF decoded~'[^ -~\n]' THEN RETURN NULL; END IF;
 IF right(decoded,1)=E'\n' THEN decoded:=left(decoded,-1); END IF;
 ls:=string_to_array(decoded,E'\n');
 IF cardinality(ls) NOT BETWEEN 5 AND 504 OR ls[1] IS DISTINCT FROM 'AS-BANK-STATEMENT-1,'||p::text||','||account||','||ref||','||d::text||',QAR'
 OR ls[2] IS DISTINCT FROM 'valueDate,sourceReference,description,signedAmount' THEN RETURN NULL; END IF;
 FOR i IN 3..cardinality(ls) LOOP
  cols:=string_to_array(ls[i],',');
  IF cardinality(cols)<>4 OR cols[1]!~'^\d{4}-\d{2}-\d{2}$' OR cols[2]!~'^[A-Za-z0-9_.-]{1,80}$'
   OR length(cols[3]) NOT BETWEEN 1 AND 200 OR btrim(cols[3])<>cols[3] OR strpos(cols[3],'"')>0
   OR cols[4]!~'^-?(0|[1-9][0-9]{0,12})\.[0-9]{6}$' OR cols[4]='-0.000000' THEN RETURN NULL; END IF;
  days:=cols[1]::date; value:=cols[4]::numeric(19,6);
  IF days::text<>cols[1] OR days>d OR cols[2]=ANY(seen) THEN RETURN NULL; END IF;
  seen:=array_append(seen,cols[2]);
  IF i=3 THEN
   IF cols[2]<>'OPENING' OR days<>d THEN RETURN NULL; END IF;
   opening:=value;
  ELSIF i=cardinality(ls) THEN
   IF cols[2]<>'CLOSING' OR days<>d THEN RETURN NULL; END IF;
   ending:=value;
  ELSE
   IF cols[2] IN ('OPENING','CLOSING') OR value=0 THEN RETURN NULL; END IF;
   movement:=movement+value;
   list:=list||jsonb_build_array(jsonb_build_object('sourceRowId',i::text,'stableItemId',cols[2],
      'documentDate',cols[1],'sourceDate',cols[1],'sourceDateKind','STATEMENT_VALUE_DATE','sourceReference',cols[2],'description',cols[3],'signedAmount',value::text));
  END IF;
 END LOOP;
 IF opening+movement<>ending THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('statementDigest',h,'statementAccountReference',ref,'declaredOpening',opening::text,
  'declaredClosing',ending::text,'signedControlTotal',ending::text,'movementTotal',movement::numeric(28,6)::text,'rows',list);
EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow OR character_not_in_repertoire OR invalid_text_representation THEN RETURN NULL;
END $$;

CREATE FUNCTION native_bank_gl_control(f uuid,c uuid,g uuid,p uuid,a text,d date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE gl record; tb record; acc record; pr record; cash record; lines jsonb; n int; bad int; total numeric; all_bad int; result jsonb;
BEGIN
 IF a IS NULL OR a!~'^[A-Za-z0-9_.-]{1,32}$' OR d IS NULL THEN RETURN NULL; END IF;
 SELECT q."startDate",q."endDate",q.revision,
 (x."inputGeneration"+coalesce((SELECT max(t.generation) FROM public."PeriodSourceDecision" t WHERE (t."firmId",t."clientId")=(f,c)),0)
  +coalesce((SELECT max(t.generation) FROM public."ClientLedgerDecision" t WHERE (t."firmId",t."clientId")=(f,c)),0)
  +(SELECT count(*) FROM public."PeriodMappingReview" r JOIN public."PeriodMapping" m ON m.id=r."mappingId" WHERE (m."firmId",m."clientId")=(f,c))) AS "inputGeneration",
 e.version AS "engagementVersion",ap."profileId" AS "accountingProfileId",ap.revision AS "accountingProfileRevision",
 ap."sourceMode" AS "accountingProfileSourceMode"
 INTO pr FROM public."ClientReportingPeriod" q JOIN public."Client" x ON (x."firmId",x.id)=(f,c)
 JOIN public."Engagement" e ON (e."firmId",e."clientId",e.id)=(f,c,g)
 JOIN LATERAL (
  SELECT z."profileId",z.revision,z."sourceMode",z.currency FROM public."AccountingProfileRevision" z
  WHERE (z."firmId",z."clientId")=(f,c) ORDER BY z.revision DESC LIMIT 1
 ) ap ON true
 WHERE (q."firmId",q."clientId",q.id,q."endDate")=(f,c,p,d)
  AND ap."sourceMode"='EXTERNAL_SOURCE' AND ap.currency='QAR'
  AND e."periodEnd"=d AND e."periodStart"=q."startDate" AND q.currency='QAR' AND q.status IN ('DRAFT','ACTIVE')
  AND NOT EXISTS(SELECT FROM public."ClientReportingBook" b WHERE (b."firmId",b."clientId",b."periodId")=(f,c,p));
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT b.id,b."chartId",b."rawFileSha256",b."normalizedDatasetDigest",b."reviewRevision",b."rowCount",b."importedByUserId",
  t.id AS "decisionId",t.generation,t."acceptedByUserId",t."sourceIdentityHash"
 INTO gl FROM (SELECT * FROM public."ClientLedgerDecision" t WHERE (t."firmId",t."clientId",t."engagementId",t."periodId")=(f,c,g,p)
   ORDER BY t.generation DESC LIMIT 1)t
 JOIN public."ClientLedgerBatch" b ON (b."firmId",b."clientId",b."engagementId",b."periodId",b.id)=(f,c,g,p,t."batchId")
 WHERE b."bookId" IS NULL AND b."importState"='SEALED' AND (b.currency,b.entity)=('QAR','HQ')
  AND b."importedByUserId"<>t."acceptedByUserId" AND b."normalizedDatasetDigest"=t."sourceIdentityHash"
  AND t."reviewRevision"~'^[0-9a-f]{64}$' AND b."rawFileSha256"~'^[0-9a-f]{64}$'
  AND b."rowCount" BETWEEN 1 AND 10000;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT x.id,x."accountName",x."stableIdentity",ch.version INTO acc
 FROM public."ClientLedgerAccount" x JOIN public."ClientLedgerChart" ch ON (ch."firmId",ch."clientId",ch.id)=(f,c,x."chartId")
 WHERE (x."firmId",x."clientId",x."chartId",x."accountCode")=(f,c,gl."chartId",a) AND x.status='ACTIVE' AND x."isPosting" AND x."accountType"='ASSET' AND x."normalBalance"='DEBIT'
  AND ch.status='APPROVED' AND ch."effectiveFrom"<=pr."startDate" AND (ch."effectiveTo" IS NULL OR ch."effectiveTo">=d)
  AND ch."publishedByUserId"<>ch."createdByUserId" AND ch."publicationDigest"~'^[0-9a-f]{64}$'
  AND (SELECT count(*) FROM public."ClientLedgerAccount" u WHERE (u."firmId",u."clientId",u."chartId",u."accountCode")=(f,c,gl."chartId",a))=1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT b.id,b."normalizedDatasetDigest",b."rawFileSha256Hex",b.revision,b."importedByUserId",t.id AS "decisionId",
   t.generation,t."acceptedByUserId",t."sourceIdentityHash",x.id AS "rowId",x.amount INTO tb
 FROM (SELECT * FROM public."PeriodSourceDecision" t WHERE (t."firmId",t."clientId",t."engagementId",t."periodId",t.currency,t.entity)=(f,c,g,p,'QAR','HQ')
   ORDER BY t.generation DESC LIMIT 1)t
 JOIN public."PeriodDataset" b ON (b."firmId",b."clientId",b."engagementId",b."periodId",b.id)=(f,c,g,p,t."datasetId")
 JOIN public."PeriodDatasetRow" x ON (x."datasetId",x."accountCode",x.currency,x.entity)=(b.id,a,'QAR','HQ')
 WHERE b."bookId" IS NULL AND b."importState"='SEALED' AND b.currency='QAR' AND b."importedByUserId"<>t."acceptedByUserId"
  AND b."normalizedDatasetDigest"=t."sourceIdentityHash" AND b."rawFileSha256Hex"~'^[0-9a-f]{64}$';
 IF NOT FOUND THEN RETURN NULL; END IF;
 -- Classification is the latest independently approved mapping for this exact period lane,
 -- not a label, code convention, or a fallback to an older CASH assignment.
 SELECT m.id,m.version,m."reviewRevision" AS "mappingRevision",r."reviewRevision" AS "approvalRevision",
        r."reviewedByUserId",t.id AS "taxonomyId",t.version AS "taxonomyVersion",tax.id AS "cashTaxonomyLineId"
 INTO cash
 FROM (
   SELECT z.id FROM public."PeriodMapping" z
   JOIN public."PeriodMappingReview" zr ON zr."mappingId"=z.id
   JOIN public."PeriodSourceDecision" zs ON (zs."firmId",zs."clientId",zs."engagementId",zs.id)=(f,c,g,z."decisionId")
   JOIN public."PeriodDataset" zd ON (zd."firmId",zd."clientId",zd."engagementId",zd.id)=(f,c,g,zs."datasetId")
   WHERE (z."firmId",z."clientId",z."engagementId")=(f,c,g) AND zs."periodId"=p AND zd."periodId"=p
     AND (zs.currency,zs.entity)=('QAR','HQ') AND zd."bookId" IS NULL
   ORDER BY z.version DESC,z.id LIMIT 1
 ) elected
 JOIN public."PeriodMapping" m ON m.id=elected.id
 JOIN public."PeriodMappingReview" r ON r."mappingId"=m.id
 JOIN public."TaxonomyVersion" t ON (t."firmId",t.id)=(f,m."taxonomyId")
 JOIN public."TaxonomyLine" tax ON (tax."taxonomyVersionId",tax.code,tax."statementSection")=(t.id,'CASH','ASSETS')
 JOIN public."PeriodMappingAllocation" al ON (al."mappingId",al."sourceAccountCode",al."destinationCode",al."statementSection")=
   (m.id,a,tax.code,tax."statementSection")
 WHERE (m."decisionId",m."chartId")=(tb."decisionId",gl."chartId")
   AND r."reviewedByUserId"<>m."createdByUserId" AND r."reviewedAt">=m."createdAt"
   AND m."reviewRevision"~'^[0-9a-f]{64}$' AND r."reviewRevision"~'^[0-9a-f]{64}$'
   AND t.status='APPROVED' AND t."approvedBy"<>t."createdBy" AND t."approvedAt" IS NOT NULL
   AND al.fraction=1.000000
   AND (SELECT count(*) FROM public."PeriodMappingAllocation" ax WHERE (ax."mappingId",ax."sourceAccountCode")=(m.id,a))=1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT count(*)::int,count(*) FILTER(WHERE j."postingDate"<pr."startDate" OR j."postingDate">d
     OR l."originalCurrency"<>'QAR' OR l.debit<0 OR l.credit<0 OR ((l.debit=0)=(l.credit=0))
     OR l."functionalAmount"<>l.debit-l.credit OR length(l."stableLineId") NOT BETWEEN 1 AND 200
     OR length(j."documentNumber") NOT BETWEEN 1 AND 200),sum(l.debit-l.credit),
   jsonb_agg(jsonb_build_object('sourceRowId',l.id,'stableItemId',l."stableLineId",'sourceReference',j."documentNumber",
      'documentDate',j."postingDate"::text,'sourceDate',j."postingDate"::text,'sourceDateKind','LEDGER_POSTING_DATE',
      'description','Ledger line '||l."stableLineId",
      'signedAmount',(l.debit-l.credit)::numeric(28,6)::text) ORDER BY j."postingDate",l.id)
 INTO n,bad,total,lines FROM public."ClientLedgerLine" l JOIN public."ClientLedgerJournal" j ON (j."batchId",j.id)=(l."batchId",l."journalId")
 WHERE (l."batchId",l."accountCode")=(gl.id,a);
 SELECT CASE WHEN count(*)=gl."rowCount" THEN 0 ELSE 1 END INTO all_bad FROM public."ClientLedgerLine" l WHERE l."batchId"=gl.id;
 IF n NOT BETWEEN 1 AND 500 OR bad<>0 OR all_bad<>0 OR abs(total)>9999999999999.999999 OR total IS DISTINCT FROM tb.amount THEN RETURN NULL; END IF;
 result:=jsonb_build_object('ledgerBatchId',gl.id,'ledgerDecisionId',gl."decisionId",'ledgerGeneration',gl.generation::text,
  'ledgerNormalizedDigest',gl."normalizedDatasetDigest",'ledgerRawSha256',gl."rawFileSha256",'ledgerReviewer',gl."acceptedByUserId",
  'trialBalanceId',tb.id,'trialBalanceDecisionId',tb."decisionId",'trialBalanceGeneration',tb.generation::text,
  'trialBalanceNormalizedDigest',tb."normalizedDatasetDigest",'trialBalanceRawSha256',tb."rawFileSha256Hex",'trialBalanceRowId',tb."rowId",
  'trialBalanceReviewer',tb."acceptedByUserId",'trialBalanceRevision',tb.revision::text,'chartId',gl."chartId",
  'chartVersion',acc.version,'accountId',acc.id,'accountCode',a,'accountName',acc."accountName",'accountIdentity',acc."stableIdentity",
  'cashClassification',jsonb_build_object('version','NATIVE_APPROVED_CASH_MAPPING_V1','mappingId',cash.id,
   'mappingVersion',cash.version,'mappingRevision',cash."mappingRevision",'approvalRevision',cash."approvalRevision",
   'reviewerId',cash."reviewedByUserId",'taxonomyId',cash."taxonomyId",'taxonomyVersion',cash."taxonomyVersion",
   'taxonomyLineId',cash."cashTaxonomyLineId",'destinationCode','CASH','statementSection','ASSETS','fraction','1.000000'),
  'periodId',p,'periodStart',pr."startDate"::text,'asOfDate',d::text,'periodRevision',pr.revision::text,
  'engagementVersion',pr."engagementVersion",'inputGeneration',pr."inputGeneration"::text,'entity','HQ','currency','QAR',
  'accountingProfileId',pr."accountingProfileId",'accountingProfileRevision',pr."accountingProfileRevision"::text,
  'accountingProfileSourceMode',pr."accountingProfileSourceMode",
  'signedControlTotal',total::numeric(28,6)::text,'retainedLineCount',n,'rows',lines);
 RETURN result||jsonb_build_object('sourceDigest',public.native_manual_procedure_hash(result));
END $$;


CREATE FUNCTION native_bank_schedule_public(event_id uuid,kind text,snap jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('nativeBankReconciliationOnly',true,'openingVerified',false,'statementExternallyVerified',false,
  'bankConfirmationEligible',false,'currency','QAR','scheduleId',event_id,'kind',kind,'periodId',snap->'periodId','asOfDate',snap->'asOfDate',
  'accountCode',snap->'accountCode','accountName',snap->'accountName','statementAccountReference',snap->'statementAccountReference',
  'declaredOpening',snap->'declaredOpening','declaredClosing',snap->'declaredClosing','statementDigest',snap->'statementDigest',
  'sourceDigest',snap->'sourceDigest','signedControlTotal',snap->'signedControlTotal','rows',snap->'rows',
  'reconciliationItems',coalesce((
   SELECT jsonb_agg(jsonb_build_object('stableItemId',CASE kind WHEN 'BANK_LEDGER' THEN 'L:' ELSE 'S:' END||(v->>'sourceRowId'),
    'itemType',CASE kind WHEN 'BANK_LEDGER' THEN 'LEDGER' ELSE 'STATEMENT' END,'signedAmount',v->'signedAmount','description',v->'description',
    'sourceReference',v->'sourceReference','evidenceReference','local-source:'||(snap->>'sourceDigest')||':'||(v->>'sourceRowId'),
    'sourceScheduleId',event_id,'proposedJournalId',NULL) ORDER BY i)
   FROM jsonb_array_elements(snap->'rows') WITH ORDINALITY j(v,i)
  ),'[]'::jsonb))
$$;

CREATE FUNCTION native_bank_schedule_snapshot(f uuid,c uuid,g uuid,a text,v jsonb,file bytea) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE p uuid; dt date; account text; base jsonb; statement jsonb; control numeric;
BEGIN
 IF jsonb_typeof(v) IS DISTINCT FROM 'object' OR octet_length(v::text)>12000
 OR EXISTS(SELECT FROM jsonb_each(v) x WHERE jsonb_typeof(x.value) IS DISTINCT FROM 'string')
 OR NOT v?&ARRAY['periodId','accountCode','asOfDate'] OR v->>'periodId'!~'^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
 OR v->>'asOfDate'!~'^\d{4}-\d{2}-\d{2}$' THEN RETURN NULL; END IF;
 p:=(v->>'periodId')::uuid; dt:=(v->>'asOfDate')::date; account:=v->>'accountCode';
 IF dt::text<>v->>'asOfDate' THEN RETURN NULL; END IF;
 base:=public.native_bank_gl_control(f,c,g,p,account,dt);
 IF base IS NULL THEN RETURN NULL; END IF;
 IF a='PREPARE_LEDGER' AND file IS NULL AND (SELECT count(*) FROM jsonb_object_keys(v))=3 THEN RETURN base; END IF;
 IF a<>'PREPARE_STATEMENT' OR NOT v?&ARRAY['statementDigest','statementAccountReference'] OR (SELECT count(*) FROM jsonb_object_keys(v))<>5
 THEN RETURN NULL; END IF;
 statement:=public.native_bank_statement_rows(p,account,dt,v->>'statementAccountReference',file,v->>'statementDigest');
 IF statement IS NULL OR EXISTS (SELECT FROM jsonb_array_elements(statement->'rows') x WHERE x->>'sourceDate'<base->>'periodStart')
 THEN RETURN NULL; END IF;
 -- The independent reviewer matches the declared statement reference to this exact control account, not to an inferred bank identity.
 statement:=(base-'rows'-'sourceDigest'-'signedControlTotal')||statement||jsonb_build_object('ledgerSourceDigest',base->>'sourceDigest','origin','DECLARED_LOCAL');
 RETURN statement||jsonb_build_object('sourceDigest',public.native_manual_procedure_hash(statement));
EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow OR invalid_text_representation THEN RETURN NULL;
END $$;

CREATE FUNCTION native_bank_schedule_current(f uuid,c uuid,g uuid,k uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE origin public."NativeBankScheduleEvent"%ROWTYPE; snap jsonb; app record;
BEGIN
 SELECT * INTO origin FROM public."NativeBankScheduleEvent" e WHERE (e."firmId",e."clientId",e."engagementId",e.id)=(f,c,g,k)
   AND e.action IN ('PREPARE_LEDGER','PREPARE_STATEMENT');
 IF NOT FOUND THEN RETURN NULL; END IF;
 snap:=public.native_bank_schedule_snapshot(f,c,g,origin.action,origin.fields,origin."statementBytes");
 IF snap IS NULL OR origin."sourceSnapshot" IS DISTINCT FROM snap THEN RETURN NULL; END IF;
 SELECT id,"actorUserId","requestHash" INTO app FROM public."NativeBankScheduleEvent" e WHERE
  (e."firmId",e."clientId",e."engagementId",e."scheduleId",e.action)=(f,c,g,k,'APPROVE') AND
  e."sourceDigest"=origin."sourceDigest" AND e."sourceSnapshot"=snap AND e."actorUserId"<>origin."actorUserId";
 RETURN (public.native_bank_schedule_public(k,CASE origin.action WHEN 'PREPARE_LEDGER' THEN 'BANK_LEDGER' ELSE 'BANK_STATEMENT' END,snap)||
  jsonb_build_object('status',CASE WHEN app.id IS NULL THEN 'DRAFT' ELSE 'APPROVED' END,'__source',snap,
   '__approvalId',app.id,'__approvalHash',app."requestHash",'__makerId',origin."actorUserId",'__approverId',app."actorUserId",
   '__activationId',origin."activationId"));
END $$;

CREATE FUNCTION native_bank_schedule_preview(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,r uuid,a text,v jsonb,file bytea)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ctx jsonb; src jsonb; snap jsonb; aid uuid; basis text; req text; public_schedule jsonb;
BEGIN
 IF a IS NULL OR a NOT IN ('PREPARE_LEDGER','PREPARE_STATEMENT','APPROVE') OR r IS NULL
  OR r='00000000-0000-0000-0000-000000000000' OR jsonb_typeof(v) IS DISTINCT FROM 'object' THEN
  RAISE EXCEPTION 'Invalid command' USING ERRCODE='22023'; END IF;
 ctx:=public.native_bank_schedule_authority(f,c,g,u,s,e,a);
 IF a='APPROVE' THEN
  IF file IS NOT NULL OR NOT v?&ARRAY['scheduleId','conclusion'] OR (SELECT count(*) FROM jsonb_object_keys(v))<>2
   OR v->>'scheduleId'!~'^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
   OR public.native_manual_procedure_text(v->>'conclusion',4000,false) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Invalid review command' USING ERRCODE='22023'; END IF;
  aid:=(v->>'scheduleId')::uuid;
  src:=public.native_bank_schedule_current(f,c,g,aid);
  IF src IS NULL OR src->>'__activationId' IS DISTINCT FROM ctx->>'activationId' THEN RAISE EXCEPTION 'Schedule source is no longer current' USING ERRCODE='40001'; END IF;
  IF src->>'__makerId'=u::text THEN RAISE EXCEPTION 'Independent reviewer required' USING ERRCODE='42501'; END IF;
  IF src->>'status'<>'DRAFT' THEN RAISE EXCEPTION 'This schedule is already approved' USING ERRCODE='40001'; END IF;
  IF src->>'kind'='BANK_STATEMENT' AND (src->>'signedControlTotal')::numeric NOT BETWEEN -9999999999999.999999 AND 9999999999999.999999
   THEN RAISE EXCEPTION 'Statement control exceeds supported limit' USING ERRCODE='23514'; END IF;
  snap:=src->'__source';
  public_schedule:=src-ARRAY['__source','__approvalId','__approvalHash','__makerId','__approverId','__activationId'];
 ELSE
  snap:=public.native_bank_schedule_snapshot(f,c,g,a,v,file);
  IF snap IS NULL THEN RAISE EXCEPTION 'Exact accepted current source and valid local statement bytes are required' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT FROM public."NativeBankScheduleEvent" z WHERE (z."firmId",z."clientId",z."engagementId",z."sourceDigest")=(f,c,g,snap->>'sourceDigest') AND z.action<>'APPROVE')
  THEN RAISE EXCEPTION 'Exact source already has an immutable schedule' USING ERRCODE='40001'; END IF;
  IF (SELECT count(*) FROM (SELECT 1 FROM public."NativeBankScheduleEvent" z WHERE (z."firmId",z."clientId",z."engagementId")=(f,c,g) LIMIT 100) q)>=100
  THEN RAISE EXCEPTION 'Schedule cap reached' USING ERRCODE='23514'; END IF;
  public_schedule:=public.native_bank_schedule_public(NULL,CASE a WHEN 'PREPARE_LEDGER' THEN 'BANK_LEDGER' ELSE 'BANK_STATEMENT' END,snap)||
    jsonb_build_object('status','DRAFT');
 END IF;
 basis:=public.native_manual_procedure_hash(jsonb_build_array('native-bank-schedule-basis-v1',f,c,g,u,s,e,ctx,a,aid,snap->>'sourceDigest'));
 req:=public.native_manual_procedure_hash(jsonb_build_array('native-bank-schedule-request-v1',basis,r,v));
 RETURN jsonb_build_object('nativeBankReconciliationOnly',true,'openingVerified',false,'statementExternallyVerified',false,
  'bankConfirmationEligible',false,'currency','QAR','action',a,'requestId',r,'engagementId',g,'fields',v,
  'schedule',public_schedule,'sourceDigest',snap->>'sourceDigest','canProceed',true,'reviewBasis',basis,'requestHash',req,
  '__source',snap,'__activationId',ctx->>'activationId');
END $$;

CREATE FUNCTION native_bank_schedule_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE p jsonb;
BEGIN
 p:=public.native_bank_schedule_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorUserId",NEW."actorSessionId",
   NEW."actorEpoch",NEW."requestId",NEW.action,NEW.fields,NEW."statementBytes");
 IF NEW.reviewed IS DISTINCT FROM true OR NEW."reviewBasis" IS DISTINCT FROM p->>'reviewBasis'
  OR NEW."requestHash" IS DISTINCT FROM p->>'requestHash' THEN RAISE EXCEPTION 'Reviewed schedule proof is stale' USING ERRCODE='40001'; END IF;
 NEW."activationId":=(p->>'__activationId')::uuid;
 NEW."scheduleId":=CASE NEW.action WHEN 'APPROVE' THEN (NEW.fields->>'scheduleId')::uuid ELSE NEW.id END;
 NEW."sourceDigest":=p->>'sourceDigest'; NEW."sourceSnapshot":=p->'__source'; NEW."createdAt":=clock_timestamp();
 NEW."receiptJson":=(p-ARRAY['__source','__activationId','schedule','canProceed'])||jsonb_build_object('id',NEW.id,'scheduleId',NEW."scheduleId",
  'actorUserId',NEW."actorUserId",'actorEpoch',NEW."actorEpoch"::text,'status',CASE NEW.action WHEN 'APPROVE' THEN 'APPROVED' ELSE 'DRAFT' END,'createdAt',NEW."createdAt");
 RETURN NEW;
END $$;
CREATE TRIGGER native_bank_schedule_guard BEFORE INSERT ON "NativeBankScheduleEvent" FOR EACH ROW EXECUTE FUNCTION native_bank_schedule_insert();
CREATE TRIGGER native_bank_schedule_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeBankScheduleEvent" FOR EACH STATEMENT EXECUTE FUNCTION native_difference_immutable();
REVOKE ALL ON FUNCTION native_bank_schedule_authority(uuid,uuid,uuid,uuid,uuid,bigint,text),native_bank_statement_rows(uuid,text,date,text,bytea,text),
 native_bank_gl_control(uuid,uuid,uuid,uuid,text,date),native_bank_schedule_public(uuid,text,jsonb),
 native_bank_schedule_snapshot(uuid,uuid,uuid,text,jsonb,bytea),native_bank_schedule_current(uuid,uuid,uuid,uuid),
 native_bank_schedule_preview(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,jsonb,bytea),native_bank_schedule_insert() FROM PUBLIC;
COMMIT;

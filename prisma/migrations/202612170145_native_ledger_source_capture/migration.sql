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
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT','NATIVE_LEDGER_CAPTURE'
));
CREATE FUNCTION native_ledger_capture_authority(f uuid,c uuid,g uuid,u uuid,e bigint) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
SELECT e=coalesce((SELECT floor(extract(epoch FROM(max(r."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint
 FROM public."IdentitySessionRevocation" r WHERE r."userId"=u),0)
 AND EXISTS (SELECT FROM public."Engagement" x JOIN public."Membership" m ON (m."firmId",m."clientId",m."engagementId",m."userId")=(f,c,g,u)
 JOIN public."User" y ON y.id=u AND y.active AND y.role=m.role JOIN public."Client" z ON (z."firmId",z.id)=(f,c) AND z.status='ACTIVE'
 WHERE (x."firmId",x."clientId",x.id)=(f,c,g) AND x.state IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW')
 AND y.role IN ('PREPARER','REVIEWER','APPROVER'))
 AND NOT EXISTS(SELECT FROM public."EngagementHold" h WHERE (h."firmId",h."clientId",h."engagementId")=(f,c,g) AND h."releasedAt" IS NULL)
 AND NOT EXISTS(SELECT FROM unnest(ARRAY['NATIVE_LEDGER_CAPTURE','FIELDWORK_WRITE','ENGAGEMENT_READ']) p(cap)
 WHERE NOT EXISTS(SELECT FROM public."RoleGrant" r WHERE (r."firmId",r."userId",r.capability)=(f,u,p.cap)
 AND (r."clientId"=c OR r."clientId" IS NULL) AND r."engagementId" IS NULL AND r."grantedAt"<=statement_timestamp()
 AND r."revokedAt" IS NULL AND (r."expiresAt" IS NULL OR r."expiresAt">statement_timestamp())))
$$;
CREATE TABLE "NativeLedgerSourceCapture" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "actorId" uuid NOT NULL,"actorEpoch" bigint NOT NULL,"requestId" uuid NOT NULL,
 kind varchar(2) NOT NULL CHECK(kind IN ('TB','GL')),"periodId" uuid NOT NULL,"periodRevision" bigint NOT NULL,
 "asOfDate" date NOT NULL,"legalEntityKey" text NOT NULL,"evidenceReference" text NOT NULL,reviewed boolean NOT NULL CHECK(reviewed),
 "reviewBasis" char(64) NOT NULL,"allowActivityOnly" boolean NOT NULL DEFAULT false,
 "trialBalanceCaptureId" uuid REFERENCES "NativeLedgerSourceCapture"(id),"expectedTbSourceHash" char(64),
 "profileId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',"profileRevision" bigint NOT NULL DEFAULT 0,
 "mandateId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 currency varchar(3) NOT NULL DEFAULT '',"activityOnly" boolean NOT NULL DEFAULT false,
 "rawPostingSequence" bigint NOT NULL DEFAULT 0,"postingSequence" bigint NOT NULL DEFAULT 0,
 "openingId" uuid,"openingApprovalId" uuid,"openingManifestHash" char(64),
 "sourceIdentityHash" char(64) NOT NULL DEFAULT '',"generatedRowsJson" text NOT NULL DEFAULT '',"generatedRowsHash" char(64) NOT NULL DEFAULT '',
 "manifestJson" text NOT NULL DEFAULT '',"manifestHash" char(64) NOT NULL DEFAULT '',"previewJson" jsonb NOT NULL DEFAULT '{}',
 "rowCount" int NOT NULL DEFAULT 0,"transactionCount" int NOT NULL DEFAULT 0,"intentHash" char(64) NOT NULL DEFAULT '',
 "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE("firmId","actorId","requestId"),
 FOREIGN KEY ("firmId","clientId","engagementId") REFERENCES "Engagement"("firmId","clientId",id),
 FOREIGN KEY ("firmId","clientId","periodId") REFERENCES "NativeBookkeepingPeriod"("firmId","clientId",id),
 CHECK ((kind='TB' AND "trialBalanceCaptureId" IS NULL AND "expectedTbSourceHash" IS NULL)
 OR (kind='GL' AND NOT "activityOnly" AND "trialBalanceCaptureId" IS NOT NULL AND "expectedTbSourceHash" IS NOT NULL))
);
CREATE TRIGGER native_ledger_capture_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeLedgerSourceCapture"
FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();


CREATE FUNCTION native_ledger_capture_basis(f uuid,c uuid,g uuid,u uuid,e bigint,r uuid,p uuid,v bigint,dt date,entity text,ev text,allow_only boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE per public."NativeBookkeepingPeriod"%ROWTYPE; o public."NativeOperationalOpeningBalance"%ROWTYPE; a uuid;
 raw_seq bigint; seq bigint; n integer; j integer; tb jsonb; gl jsonb; facts jsonb; man text; tr text; src text; identity text;
BEGIN
 IF public.native_ledger_capture_authority(f,c,g,u,e) IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'Capture scope denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO per FROM public."NativeBookkeepingPeriod" x WHERE (x."firmId",x."clientId",x.id)=(f,c,p) AND x.status='DRAFT'
 AND x.revision=v AND dt BETWEEN x."startDate" AND x."endDate";
 IF per.id IS NULL OR public.native_invoice_current_mandate(f,c,per."mandateId") IS NULL OR NOT EXISTS(
 SELECT FROM public."AccountingProfileRevision" x WHERE (x."firmId",x."clientId",x."profileId",x.revision,x.currency)=
 (f,c,per."nativeProfileId",per."profileRevision",per.currency) AND x."sourceMode"='NATIVE_BOOKKEEPING'
 AND x."nativeAcceptanceDecisionId" IS NOT NULL AND NOT EXISTS(SELECT FROM public."AccountingProfileRevision" y WHERE (y."firmId",y."clientId")=(f,c) AND y.revision>x.revision))
 THEN RAISE EXCEPTION 'Current native period and mandate required' USING ERRCODE='23514'; END IF;
 IF entity IS NULL OR entity !~ '[^[:space:]]' OR length(entity)>200 OR ev IS NULL OR ev !~ '[^[:space:]]' OR length(ev)>2000 THEN
 RAISE EXCEPTION 'Exact entity and reviewed evidence reference required' USING ERRCODE='22023'; END IF;
 SELECT * INTO o FROM public."NativeOperationalOpeningBalance" x WHERE (x."firmId",x."clientId",x."periodId")=(f,c,p);
 IF o.id IS NOT NULL THEN
 SELECT q.id INTO a FROM public."NativeOperationalOpeningApproval" q WHERE
 (q."firmId",q."clientId",q."periodId",q."openingId",q."manifestSha256",q."periodRevision",q."nativeProfileId",q."profileRevision",q."mandateId")=
 (f,c,p,o.id,o."manifestSha256",per.revision,per."nativeProfileId",per."profileRevision",per."mandateId")
 AND q."actorId"<>o."actorId" AND o."asOfDate"=per."startDate" AND o.currency=per.currency;
 IF a IS NULL THEN RAISE EXCEPTION 'Exact independently approved opening required' USING ERRCODE='23514'; END IF;
 ELSIF allow_only IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'Opening unavailable; only explicitly activity-only capture is allowed' USING ERRCODE='23514'; END IF;

 SELECT coalesce(max(x."postingSequence"),0),count(*) INTO raw_seq,n FROM public."NativeOperationalPostedLedgerLine" x
 WHERE (x."firmId",x."clientId",x."periodId")=(f,c,p);
 IF n>250000 OR EXISTS(SELECT FROM public."NativeOperationalPostedLedgerLine" x WHERE (x."firmId",x."clientId",x."periodId")=(f,c,p)
 AND (x."postingSequence"<1 OR x.currency<>per.currency OR x."postingDate" NOT BETWEEN per."startDate" AND per."endDate"))
 THEN RAISE EXCEPTION 'Native posted line cohort unavailable' USING ERRCODE='23514'; END IF;
 seq:=raw_seq+CASE WHEN a IS NULL THEN 0 ELSE 1 END;
 WITH facts AS (
 SELECT z."accountId",z."accountCode",z."accountName",z.debit od,z.credit oc,0::numeric pd,0::numeric pc
 FROM jsonb_to_recordset(coalesce(o.lines,'[]'::jsonb)) z("accountId" uuid,"accountCode" text,"accountName" text,debit numeric,credit numeric)
 UNION ALL
 SELECT x."accountId",x."accountCode",x."accountName",0,0,x.debit,x.credit
 FROM public."NativeOperationalPostedLedgerLine" x WHERE (x."firmId",x."clientId",x."periodId")=(f,c,p) AND x."postingDate"<=dt
 ), grouped AS (
 SELECT "accountId","accountCode","accountName",sum(od) od,sum(oc) oc,sum(pd) pd,sum(pc) pc
 FROM facts GROUP BY 1,2,3
 ), signed AS (
 SELECT *,greatest((od-oc)+(pd-pc),0) cd,greatest((oc-od)+(pc-pd),0) cc FROM grouped
 )
 SELECT jsonb_build_object('fromDate',per."startDate",'toDate',dt,'source','Native period ledger',
 'openingDebit',trunc(coalesce(sum(od),0),6)::text,'openingCredit',trunc(coalesce(sum(oc),0),6)::text,
 'periodDebit',trunc(coalesce(sum(pd),0),6)::text,'periodCredit',trunc(coalesce(sum(pc),0),6)::text,
 'closingDebit',trunc(coalesce(sum(cd),0),6)::text,'closingCredit',trunc(coalesce(sum(cc),0),6)::text,
 'rows',coalesce(jsonb_agg(jsonb_build_object('accountId',"accountId",'accountCode',"accountCode",'accountName',"accountName",
 'openingDebit',trunc(od,6)::text,'openingCredit',trunc(oc,6)::text,'periodDebit',trunc(pd,6)::text,'periodCredit',trunc(pc,6)::text,
 'closingDebit',trunc(cd,6)::text,'closingCredit',trunc(cc,6)::text) ORDER BY "accountCode" COLLATE "C","accountId"),'[]'::jsonb))
 INTO tb FROM signed;
 IF jsonb_array_length(tb->'rows') NOT BETWEEN 1 AND 250000 OR
 (SELECT count(DISTINCT entry->>'accountCode') FROM jsonb_array_elements(tb->'rows') AS t(entry))<>jsonb_array_length(tb->'rows')
 THEN RAISE EXCEPTION 'Unambiguous bounded native account population required' USING ERRCODE='23514'; END IF;
 IF tb->>'openingDebit'<>tb->>'openingCredit' OR tb->>'periodDebit'<>tb->>'periodCredit' OR tb->>'closingDebit'<>tb->>'closingCredit'
 THEN RAISE EXCEPTION 'Exact opening, movement and close must balance' USING ERRCODE='23514'; END IF;
 SELECT count(DISTINCT x."journalId"),coalesce(jsonb_agg(jsonb_build_object('journalId',x."journalId",
 'lineId',left(encode(sha256(convert_to('native-gl-line-v1:'||x."journalId"::text||':'||
 x."postingSequence"::text||':'||x."lineNumber"::text,'UTF8')),'hex'),32)::uuid,
 'clientAccountId',x."accountId",'journalNumber',x."journalNumber",'postingDate',x."postingDate",'accountCode',x."accountCode",
 'debit',trunc(x.debit,6)::text,'credit',trunc(x.credit,6)::text,'originalCurrency',x.currency,
 'originalAmount',trunc(x."signedAmount",6)::text,'functionalAmount',trunc(x."signedAmount",6)::text,'currency',x.currency,
 'sourceUser','Not retained','sourceSystem',x."sourceType",'isManual',null,'isYearEnd',null)
 ORDER BY x."postingSequence",x."journalId",x."lineNumber"),'[]'::jsonb)
 INTO j,gl FROM public."NativeOperationalPostedLedgerLine" x WHERE (x."firmId",x."clientId",x."periodId")=(f,c,p) AND x."postingDate"<=dt;
 facts:=jsonb_build_object('version','native-ledger-proof-v1','firmId',f,'clientId',c,'engagementId',g,'periodId',p,
 'profileId',per."nativeProfileId",'profileRevision',per."profileRevision"::text,'mandateId',per."mandateId",'periodRevision',v::text,
 'asOfDate',dt,'legalEntityKey',entity,'currency',per.currency,'rawPostingSequence',raw_seq::text,'postingSequence',seq::text,
 'activityOnly',a IS NULL,'nativeOpening',CASE WHEN a IS NULL THEN NULL ELSE jsonb_build_object('openingId',o.id,'manifestHash',o."manifestSha256") END,
 'openingApprovalId',a,'bookScope','PERIOD_LEDGER_NO_BOOK','ledgerRowsHash',encode(sha256(convert_to(gl::text,'UTF8')),'hex'));
 tr:=(tb->'rows')::text; man:=(facts||jsonb_build_object('generatedRowsHash',encode(sha256(convert_to(tr,'UTF8')),'hex')))::text;
 IF octet_length(tr)>33554432 OR octet_length(man)>16777216 OR octet_length(gl::text)>33554432
 THEN RAISE EXCEPTION 'Native snapshot exceeds retained bounds' USING ERRCODE='23514'; END IF;
 identity:=encode(sha256(convert_to(man,'UTF8')),'hex');
 RETURN facts||jsonb_build_object('trialBalance',tb,'glRows',gl,'transactionCount',j,'rowCount',jsonb_array_length(tb->'rows'),
 'manifestJson',man,'manifestHash',identity,'sourceIdentityHash',identity,'generatedRowsJson',tr,
 'generatedRowsHash',encode(sha256(convert_to(tr,'UTF8')),'hex'),
 'reviewBasis',encode(sha256(convert_to(jsonb_build_array('native-tb-review-v1',u,e::text,r,ev,allow_only,identity)::text,'UTF8')),'hex'));
END $$;

CREATE FUNCTION native_tb_capture_preview(f uuid,c uuid,g uuid,u uuid,e bigint,r uuid,p uuid,v bigint,dt date,entity text,ev text,act boolean)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT public.native_ledger_capture_basis(f,c,g,u,e,r,p,v,dt,entity,ev,act)-'glRows'
$$;
CREATE FUNCTION native_gl_capture_preview(f uuid,c uuid,g uuid,u uuid,e bigint,r uuid,t uuid,h text,ev text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE tb public."NativeLedgerSourceCapture"%ROWTYPE; x jsonb; j text; m text; gh text; mh text; ident text;
BEGIN
 SELECT * INTO tb FROM public."NativeLedgerSourceCapture" q WHERE
 (q."firmId",q."clientId",q."engagementId",q.id,q.kind,q."sourceIdentityHash"::text)=(f,c,g,t,'TB',h) AND NOT q."activityOnly";
 IF tb.id IS NULL THEN RAISE EXCEPTION 'Exact full native TB and opening required' USING ERRCODE='23514'; END IF;
 x:=public.native_ledger_capture_basis(f,c,g,u,e,r,tb."periodId",tb."periodRevision",tb."asOfDate",tb."legalEntityKey",ev,false);
 IF x->>'sourceIdentityHash' IS DISTINCT FROM h OR x->'nativeOpening'='null'::jsonb OR (x->>'transactionCount')::int<1 THEN
 RAISE EXCEPTION 'Full native TB is stale or lacks posted journals' USING ERRCODE='23514'; END IF;
 j:=(x->'glRows')::text; gh:=encode(sha256(convert_to(j,'UTF8')),'hex');
 m:=jsonb_build_object('version','native-gl-proof-v1','tbSourceIdentityHash',h,'trialBalanceDatasetId',t,'generatedRowsHash',gh)::text;
 mh:=encode(sha256(convert_to(m,'UTF8')),'hex'); ident:=mh;
 RETURN x-'glRows'-'trialBalance'||jsonb_build_object('trialBalanceDatasetId',t,'rows',j::jsonb,'generatedRowsJson',j,
 'generatedRowsHash',gh,'manifestJson',m,'manifestHash',mh,'sourceIdentityHash',ident,'lineCount',jsonb_array_length(j::jsonb),
 'totalDebit',x->'trialBalance'->>'periodDebit','totalCredit',x->'trialBalance'->>'periodCredit','originKind','NATIVE_LEDGER',
 'unavailableMetadata',jsonb_build_array('SOURCE_USER','IS_MANUAL','IS_YEAR_END','NATIVE_LINE_ID_DERIVED'),
 'reviewBasis',encode(sha256(convert_to(jsonb_build_array('native-gl-review-v1',u,e::text,r,ev,ident)::text,'UTF8')),'hex'));
END $$;
CREATE FUNCTION native_ledger_capture_current(f uuid,c uuid,g uuid,u uuid,e bigint,i uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE s public."NativeLedgerSourceCapture"%ROWTYPE; v jsonb;
BEGIN
 IF public.native_ledger_capture_authority(f,c,g,u,e) IS DISTINCT FROM TRUE THEN RETURN false; END IF;
 SELECT * INTO s FROM public."NativeLedgerSourceCapture" q WHERE (q."firmId",q."clientId",q."engagementId",q.id)=(f,c,g,i);
 IF NOT FOUND THEN RETURN false; END IF;
 IF s.kind='TB' THEN v:=public.native_tb_capture_preview(f,c,g,u,e,NULL,s."periodId",s."periodRevision",s."asOfDate",s."legalEntityKey",s."evidenceReference",s."allowActivityOnly");
 ELSE v:=public.native_gl_capture_preview(f,c,g,u,e,NULL,s."trialBalanceCaptureId",s."expectedTbSourceHash",s."evidenceReference"); END IF;
 RETURN (v->>'sourceIdentityHash')=s."sourceIdentityHash"::text AND (v->>'manifestHash')=s."manifestHash"::text
 AND (v->>'generatedRowsHash')=s."generatedRowsHash"::text;
 EXCEPTION WHEN check_violation OR invalid_parameter_value THEN RETURN false;
END $$;
CREATE FUNCTION verify_native_ledger_capture() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE v jsonb;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'Fresh capture transaction required' USING ERRCODE='23514'; END IF;
 PERFORM x.id FROM public."Client" x WHERE (x."firmId",x.id)=(NEW."firmId",NEW."clientId") FOR UPDATE;
 PERFORM x.id FROM public."Engagement" x WHERE (x."firmId",x."clientId",x.id)=(NEW."firmId",NEW."clientId",NEW."engagementId") FOR UPDATE;
 IF NEW.kind='GL' AND NEW."allowActivityOnly" THEN RAISE EXCEPTION 'Full paired TB required' USING ERRCODE='23514'; END IF;
 IF NEW."requestId"='00000000-0000-0000-0000-000000000000' OR NEW.reviewed IS DISTINCT FROM TRUE THEN
 RAISE EXCEPTION 'Exact reviewed native capture required' USING ERRCODE='22023'; END IF;
 IF NEW.kind='TB' THEN v:=public.native_tb_capture_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorId",NEW."actorEpoch",
 NEW."requestId",NEW."periodId",NEW."periodRevision",NEW."asOfDate",NEW."legalEntityKey",NEW."evidenceReference",NEW."allowActivityOnly");
 ELSE v:=public.native_gl_capture_preview(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."actorId",NEW."actorEpoch",
 NEW."requestId",NEW."trialBalanceCaptureId",NEW."expectedTbSourceHash",NEW."evidenceReference"); END IF;
 IF NEW."reviewBasis"::text IS DISTINCT FROM v->>'reviewBasis' OR (NEW."periodId",NEW."periodRevision",NEW."asOfDate",NEW."legalEntityKey")
 IS DISTINCT FROM ((v->>'periodId')::uuid,(v->>'periodRevision')::bigint,(v->>'asOfDate')::date,v->>'legalEntityKey') THEN
 RAISE EXCEPTION 'Native capture review basis stale' USING ERRCODE='40001'; END IF;
 NEW."profileId":=(v->>'profileId')::uuid; NEW."profileRevision":=(v->>'profileRevision')::bigint;
 NEW."mandateId":=(v->>'mandateId')::uuid; NEW.currency:=v->>'currency'; NEW."activityOnly":=(v->>'activityOnly')::boolean;
 NEW."rawPostingSequence":=(v->>'rawPostingSequence')::bigint; NEW."postingSequence":=(v->>'postingSequence')::bigint;
 NEW."openingId":=(v->'nativeOpening'->>'openingId')::uuid; NEW."openingApprovalId":=(v->>'openingApprovalId')::uuid;
 NEW."openingManifestHash":=v->'nativeOpening'->>'manifestHash';
 NEW."sourceIdentityHash":=v->>'sourceIdentityHash'; NEW."manifestJson":=v->>'manifestJson'; NEW."manifestHash":=v->>'manifestHash';
 NEW."generatedRowsJson":=v->>'generatedRowsJson'; NEW."generatedRowsHash":=v->>'generatedRowsHash';
 NEW."rowCount":=coalesce((v->>'lineCount')::int,(v->>'rowCount')::int); NEW."transactionCount":=(v->>'transactionCount')::int;
 NEW."previewJson":=v-'manifestJson'-'generatedRowsJson'; NEW."intentHash":=NEW."reviewBasis";
 NEW."createdAt":=clock_timestamp(); RETURN NEW;
END $$;
CREATE TRIGGER native_ledger_capture_verify BEFORE INSERT ON "NativeLedgerSourceCapture"
FOR EACH ROW EXECUTE FUNCTION verify_native_ledger_capture();

REVOKE ALL ON FUNCTION native_ledger_capture_authority(uuid,uuid,uuid,uuid,bigint),native_ledger_capture_basis(uuid,uuid,uuid,uuid,bigint,uuid,uuid,bigint,date,text,text,boolean),
native_tb_capture_preview(uuid,uuid,uuid,uuid,bigint,uuid,uuid,bigint,date,text,text,boolean),native_gl_capture_preview(uuid,uuid,uuid,uuid,bigint,uuid,uuid,text,text),
native_ledger_capture_current(uuid,uuid,uuid,uuid,bigint,uuid),verify_native_ledger_capture() FROM PUBLIC;
COMMIT;

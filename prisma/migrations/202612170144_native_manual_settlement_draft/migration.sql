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
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT'
));

CREATE TABLE "NativeManualSettlementDraft" (
 id uuid PRIMARY KEY CHECK(id<>'00000000-0000-0000-0000-000000000000'),"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,
 "journalId" uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),"periodId" uuid NOT NULL,
 "profileId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',"profileRevision" bigint NOT NULL DEFAULT 0 CHECK("profileRevision">0),
 "mandateId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 "chartVersionId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 "chartPublicationDigest" char(64) NOT NULL DEFAULT repeat('0',64) CHECK("chartPublicationDigest" ~ '^[a-f0-9]{64}$'),
 "controlRoleId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 "controlRoleDecisionId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 "controlAccountId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 "cashAccountId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',"counterpartyId" uuid NOT NULL,
 "actorId" uuid NOT NULL CONSTRAINT "native_settlement_draft_actorId_fkey" REFERENCES "User"(id) ON DELETE RESTRICT,
 "actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),"authorityEngagementId" uuid NOT NULL,
 "commandId" uuid NOT NULL CHECK("commandId"<>'00000000-0000-0000-0000-000000000000'),
 "sourceKind" varchar(16) NOT NULL CHECK("sourceKind" IN ('SALES_RECEIPT','SUPPLIER_PAYMENT')),
 "journalNumber" varchar(100) NOT NULL, description varchar(1000) NOT NULL,
 "postingDate" date NOT NULL CHECK(isfinite("postingDate")),"cashAccountCode" varchar(100) NOT NULL,
 currency varchar(3) NOT NULL DEFAULT 'ZZZ' CHECK(currency COLLATE "C" ~ '^[A-Z]{3}$'),
 amount numeric NOT NULL CHECK(amount>0 AND amount<=9999999999999.999999 AND scale(amount)<=6),
 reference varchar(200) NOT NULL,"normalizedReference" text NOT NULL DEFAULT '',
 "evidenceReference" varchar(1000) NOT NULL, reviewed boolean NOT NULL CHECK(reviewed),
 status varchar(8) NOT NULL DEFAULT 'DRAFT' CHECK(status='DRAFT'),revision bigint NOT NULL DEFAULT 1 CHECK(revision=1),
 "previewDigest" char(64) NOT NULL CHECK("previewDigest" ~ '^[a-f0-9]{64}$'),
 "intentHash" char(64) NOT NULL DEFAULT repeat('0',64) CHECK("intentHash" ~ '^[a-f0-9]{64}$'),
 manifest jsonb NOT NULL DEFAULT '{}',"manifestHash" char(64) NOT NULL DEFAULT repeat('0',64) CHECK("manifestHash" ~ '^[a-f0-9]{64}$'),
 "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK (id<>"journalId"),
 CONSTRAINT native_settlement_draft_chart_scope UNIQUE("firmId","clientId",id,"chartVersionId"),
 CONSTRAINT native_settlement_command UNIQUE("firmId","clientId","actorId","commandId"),
 CONSTRAINT native_settlement_reference UNIQUE("firmId","clientId","sourceKind","normalizedReference"),
 CONSTRAINT native_settlement_journal_number UNIQUE("firmId","clientId","periodId","journalNumber"),
 CONSTRAINT native_settlement_period_fk FOREIGN KEY("firmId","clientId","periodId")
 REFERENCES "NativeBookkeepingPeriod"("firmId","clientId",id) ON DELETE RESTRICT,
 CONSTRAINT native_settlement_party_fk FOREIGN KEY("firmId","clientId","counterpartyId")
 REFERENCES "NativeBookkeepingCounterparty"("firmId","clientId",id) ON DELETE RESTRICT,
 CONSTRAINT native_settlement_profile_fk FOREIGN KEY("firmId","clientId","profileId","profileRevision")
 REFERENCES "AccountingProfileRevision"("firmId","clientId","profileId",revision) ON DELETE RESTRICT,
 CONSTRAINT native_settlement_mandate_fk FOREIGN KEY("firmId","clientId","mandateId")
 REFERENCES "ClientAcceptanceDecision"("firmId","clientId",id) ON DELETE RESTRICT,
 CONSTRAINT native_settlement_chart_fk FOREIGN KEY("firmId","clientId","chartVersionId")
 REFERENCES "ClientLedgerChart"("firmId","clientId",id) ON DELETE RESTRICT,
 CONSTRAINT native_settlement_role_fk FOREIGN KEY("firmId","clientId","controlRoleId")
 REFERENCES "NativeClientAccountRoleConfiguration"("firmId","clientId",id) ON DELETE RESTRICT,
 CONSTRAINT native_settlement_role_decision_fk FOREIGN KEY("controlRoleDecisionId")
 REFERENCES "NativeClientAccountRoleDecision"(id) ON DELETE RESTRICT,
 CONSTRAINT native_settlement_control_fk FOREIGN KEY("firmId","clientId","chartVersionId","controlAccountId")
 REFERENCES "ClientLedgerAccount"("firmId","clientId","chartId",id) ON DELETE RESTRICT,
 CONSTRAINT native_settlement_cash_fk FOREIGN KEY("firmId","clientId","chartVersionId","cashAccountId")
 REFERENCES "ClientLedgerAccount"("firmId","clientId","chartId",id) ON DELETE RESTRICT,
 CONSTRAINT native_settlement_seat_fk FOREIGN KEY("firmId","clientId","authorityEngagementId")
 REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT
);

CREATE TABLE "NativeManualSettlementJournalLine" (
 "firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"draftId" uuid NOT NULL,"chartVersionId" uuid NOT NULL,
 "lineNumber" int NOT NULL CHECK("lineNumber" IN (1,2)),"accountId" uuid NOT NULL,
 "accountCode" text NOT NULL,"accountName" text NOT NULL,description text NOT NULL,
 debit numeric(19,6) NOT NULL,credit numeric(19,6) NOT NULL,
 PRIMARY KEY("draftId","lineNumber"),
 CHECK((debit>0 AND credit=0) OR (credit>0 AND debit=0)),
 CONSTRAINT native_settlement_line_draft_fk FOREIGN KEY("firmId","clientId","draftId","chartVersionId")
 REFERENCES "NativeManualSettlementDraft"("firmId","clientId",id,"chartVersionId") ON DELETE RESTRICT,
 CONSTRAINT native_settlement_line_account_fk FOREIGN KEY("firmId","clientId","chartVersionId","accountId")
 REFERENCES "ClientLedgerAccount"("firmId","clientId","chartId",id) ON DELETE RESTRICT
);
CREATE TRIGGER native_settlement_draft_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeManualSettlementDraft"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER native_settlement_journal_line_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativeManualSettlementJournalLine"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

CREATE FUNCTION native_manual_settlement_authority(p_firm uuid,p_client uuid,p_actor uuid,p_epoch bigint,p_seat uuid DEFAULT NULL)
 RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT p_epoch=coalesce((SELECT floor(extract(epoch FROM (max(i."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint
 FROM public."IdentitySessionRevocation" i WHERE i."userId"=p_actor),0)
 AND EXISTS(SELECT FROM public."User" u JOIN public."Membership" m ON m."userId"=u.id AND m.role=u.role
 JOIN public."Engagement" e ON (e."firmId",e."clientId",e.id)=(m."firmId",m."clientId",m."engagementId")
 JOIN public."Client" c ON (c."firmId",c.id)=(e."firmId",e."clientId") AND c.status='ACTIVE'
 WHERE u.id=p_actor AND u.active AND (m."firmId",m."clientId")=(p_firm,p_client)
 AND (p_seat IS NULL OR m."engagementId"=p_seat) AND (u.role IN ('REVIEWER','APPROVER') OR u.role='PREPARER'))
 AND NOT EXISTS (SELECT FROM unnest(ARRAY['FIELDWORK_WRITE',
  'NATIVE_MANUAL_SETTLEMENT_DRAFT']) cap(permission)
 WHERE NOT EXISTS (SELECT FROM public."RoleGrant" g WHERE (g."firmId",g."userId",g.capability)=(p_firm,p_actor,cap.permission)
 AND g."engagementId" IS NULL AND (g."clientId"=p_client OR g."clientId" IS NULL)
 AND g."grantedAt"<=statement_timestamp() AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">statement_timestamp())))
$$;
CREATE FUNCTION lock_native_manual_settlement_authority(p_firm uuid,p_client uuid,p_actor uuid,p_epoch bigint,p_seat uuid)
 RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE permission text; at_time timestamptz:=clock_timestamp();
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' THEN
 RAISE EXCEPTION 'Allocation commands require a fresh exact client basis' USING ERRCODE='23514'; END IF;
 PERFORM id FROM public."Client" WHERE ("firmId",id)=(p_firm,p_client) AND status='ACTIVE' FOR UPDATE;
 IF NOT FOUND OR public.native_manual_settlement_authority(p_firm,p_client,p_actor,p_epoch,p_seat) IS DISTINCT FROM TRUE THEN
 RAISE EXCEPTION 'Allocation scope denied' USING ERRCODE='42501'; END IF;
 PERFORM u.id FROM public."User" u JOIN public."Membership" m ON m."userId"=u.id AND m.role=u.role
 WHERE u.id=p_actor AND u.active AND (m."firmId",m."clientId",m."engagementId")=(p_firm,p_client,p_seat)
 AND (u.role IN ('REVIEWER','APPROVER') OR u.role='PREPARER') FOR SHARE OF u,m;
 IF NOT FOUND THEN RAISE EXCEPTION 'Allocation scope denied' USING ERRCODE='42501'; END IF;
 FOREACH permission IN ARRAY ARRAY['FIELDWORK_WRITE',
    'NATIVE_MANUAL_SETTLEMENT_DRAFT'] LOOP
  PERFORM g.id FROM public."RoleGrant" g WHERE (g."firmId",g."userId",g.capability)=(p_firm,p_actor,permission)
  AND g."engagementId" IS NULL AND (g."clientId"=p_client OR g."clientId" IS NULL)
  AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
  ORDER BY g.id LIMIT 1 FOR SHARE OF g;
  IF NOT FOUND THEN RAISE EXCEPTION 'Allocation scope denied' USING ERRCODE='42501'; END IF;
 END LOOP;
END $$;
CREATE FUNCTION native_manual_settlement_preview(f uuid,c uuid,u uuid,e bigint,k uuid,p uuid,t uuid,s text,n text,d text,dt date,cc text,amt numeric,rf text,ev text)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE per public."NativeBookkeepingPeriod"%ROWTYPE; ch public."ClientLedgerChart"%ROWTYPE; ca public."ClientLedgerAccount"%ROWTYPE;
 co public."ClientLedgerAccount"%ROWTYPE; rl public."NativeClientAccountRoleConfiguration"%ROWTYPE; did uuid; other boolean; a text; j jsonb; m jsonb; h text;
BEGIN
 IF public.native_manual_settlement_authority(f,c,u,e,NULL) IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'Settlement scope denied' USING ERRCODE='42501'; END IF;
 IF s IS NULL OR s NOT IN ('SALES_RECEIPT','SUPPLIER_PAYMENT') OR k IS NULL OR k='00000000-0000-0000-0000-000000000000'
 OR dt IS NULL OR NOT isfinite(dt) OR amt IS NULL OR amt<=0 OR amt>9999999999999.999999 OR scale(amt)>6
 OR EXISTS(SELECT FROM (VALUES(n,100),(d,1000),(cc,100),(rf,200),(ev,1000)) x(v,lim)
   WHERE x.v IS NULL OR x.v !~ '[^[:space:]]' OR x.v ~ '^[[:space:]]|[[:space:]]$' OR length(x.v)>x.lim)
 THEN RAISE EXCEPTION 'Exact manual settlement draft intent required' USING ERRCODE='22023'; END IF;
 SELECT * INTO per FROM public."NativeBookkeepingPeriod" x WHERE (x."firmId",x."clientId",x.id)=(f,c,p)
 AND x.status='DRAFT' AND x.revision=1 AND dt BETWEEN x."startDate" AND x."endDate";
 IF per.id IS NULL OR public.native_invoice_current_mandate(f,c,per."mandateId") IS NULL
 OR NOT EXISTS(SELECT FROM public."AccountingProfileRevision" a WHERE (a."firmId",a."clientId",a."profileId",a.revision,a.currency)=
 (f,c,per."nativeProfileId",per."profileRevision",per.currency) AND a."sourceMode"='NATIVE_BOOKKEEPING' AND a."nativeAcceptanceDecisionId" IS NOT NULL
 AND NOT EXISTS(SELECT FROM public."AccountingProfileRevision" q WHERE (q."firmId",q."clientId")=(f,c) AND q.revision>a.revision))
 THEN RAISE EXCEPTION 'Current native period and mandate required' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT FROM public."NativeBookkeepingCounterparty" x WHERE (x."firmId",x."clientId",x.id)=(f,c,t)
 AND x.role IN ('BOTH',CASE WHEN s='SALES_RECEIPT' THEN 'CUSTOMER' ELSE 'SUPPLIER' END)) THEN
 RAISE EXCEPTION 'Choose a same-client counterparty with the required role' USING ERRCODE='22023'; END IF;
 SELECT * INTO ch FROM public."ClientLedgerChart" x WHERE (x."firmId",x."clientId")=(f,c) AND x.status='APPROVED'
 AND x."publishedAt"<=statement_timestamp() AND x."effectiveFrom"<=dt AND (x."effectiveTo" IS NULL OR dt<=x."effectiveTo") ORDER BY x.id LIMIT 1;
 IF ch.id IS NULL OR EXISTS(SELECT FROM public."ClientLedgerChart" x WHERE (x."firmId",x."clientId")=(f,c) AND x.status='APPROVED'
 AND x.id<>ch.id AND x."effectiveFrom"<=dt AND (x."effectiveTo" IS NULL OR dt<=x."effectiveTo")) THEN
 RAISE EXCEPTION 'Exactly one effective approved chart is required' USING ERRCODE='23514'; END IF;
 SELECT r.* INTO rl FROM public."NativeClientAccountRoleConfiguration" r JOIN public."NativeClientAccountRoleDecision" b
 ON (b."firmId",b."clientId",b."configurationId",b."profileRevision",b."mandateId")=(r."firmId",r."clientId",r.id,r."profileRevision",r."mandateId")
 WHERE (r."firmId",r."clientId",r."chartVersionId",r."chartPublicationDigest",r."profileRevision",r."mandateId")=
 (f,c,ch.id,ch."publicationDigest",per."profileRevision",per."mandateId") AND b.decision='APPROVE' AND b."actorId"<>r."actorId"
 AND r.role=CASE WHEN s='SALES_RECEIPT' THEN 'AR' ELSE 'AP' END AND dt>=r."effectiveFrom" AND (r."effectiveTo" IS NULL OR dt<=r."effectiveTo")
 ORDER BY r.id LIMIT 1;
 SELECT b.id INTO did FROM public."NativeClientAccountRoleDecision" b WHERE (b."firmId",b."clientId",b."configurationId")=(f,c,rl.id)
 AND b.decision='APPROVE' AND b."actorId"<>rl."actorId";
 SELECT * INTO co FROM public."ClientLedgerAccount" x WHERE (x."firmId",x."clientId",x."chartId",x.id)=(f,c,ch.id,rl."accountId")
 AND x.status='ACTIVE' AND x."isPosting" AND x."accountType"=CASE WHEN s='SALES_RECEIPT' THEN 'ASSET' ELSE 'LIABILITY' END;
 SELECT * INTO ca FROM public."ClientLedgerAccount" x WHERE (x."firmId",x."clientId",x."chartId",x."accountCode")=(f,c,ch.id,cc)
 AND x.id<>co.id AND x.status='ACTIVE' AND x."isPosting" AND x."accountType"='ASSET';
 IF ca.id IS NULL OR co.id IS NULL OR did IS NULL OR public.native_operational_control_account(f,c,ch.id,ca.id,dt) THEN
 RAISE EXCEPTION 'Exact authorized control and non-control cash asset required' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT FROM public."NativeManualSettlementDraft" x WHERE (x."firmId",x."clientId")=(f,c) AND
 ((x."periodId",x."journalNumber")=(p,n) OR (x."sourceKind",x."normalizedReference")=(s,lower(rf COLLATE pg_catalog."pg_unicode_fast"))))
 OR EXISTS(SELECT FROM public."NativeOperationalJournalDraft" x WHERE (x."firmId",x."clientId",x."periodId",x."journalNumber")=(f,c,p,n))
 OR EXISTS(SELECT FROM public."NativeOperationalCreditSubmission" x WHERE (x."firmId",x."clientId",x."periodId",x."journalNumber")=(f,c,p,n))
 OR EXISTS(SELECT FROM public."NativeOperationalInvoiceSubmission" x JOIN public."NativeOperationalInvoiceDraft" y ON y.id=x."draftId"
 WHERE (x."firmId",x."clientId",y."periodId",x."journalNumber")=(f,c,p,n)) THEN
 RAISE EXCEPTION 'Settlement number or external reference is already retained' USING ERRCODE='23505'; END IF;
 a:=trunc(amt,6)::text;
 SELECT jsonb_agg(jsonb_build_object('lineNumber',x.i,'accountId',x.id,'accountCode',x.code,'accountName',x.name,
 'description',x.label,'debit',x.db,'credit',x.cr) ORDER BY x.i) INTO j FROM (VALUES
 (1,CASE WHEN s='SALES_RECEIPT' THEN ca.id ELSE co.id END,CASE WHEN s='SALES_RECEIPT' THEN ca."accountCode" ELSE co."accountCode" END,
 CASE WHEN s='SALES_RECEIPT' THEN ca."accountName" ELSE co."accountName" END,CASE WHEN s='SALES_RECEIPT' THEN 'Already received client funds' ELSE 'Settle supplier payable' END,a,'0.000000'),
 (2,CASE WHEN s='SALES_RECEIPT' THEN co.id ELSE ca.id END,CASE WHEN s='SALES_RECEIPT' THEN co."accountCode" ELSE ca."accountCode" END,
 CASE WHEN s='SALES_RECEIPT' THEN co."accountName" ELSE ca."accountName" END,CASE WHEN s='SALES_RECEIPT' THEN 'Settle customer receivable' ELSE 'Already paid client funds' END,'0.000000',a))
 x(i,id,code,name,label,db,cr);
 m:=jsonb_build_object('clientId',c,'periodId',p,'counterpartyId',t,'sourceKind',s,'currency',per.currency,'amount',a,'controlAccountCode',co."accountCode",
 'cashAccountCode',cc,'reference',rf,'evidenceReference',ev,'journalNumber',n,'description',d,'postingDate',to_char(dt,'YYYY-MM-DD'),
 'profileId',per."nativeProfileId",'profileRevision',per."profileRevision"::text,'mandateId',per."mandateId",'chartVersionId',ch.id,
 'chartPublicationDigest',ch."publicationDigest",'controlRoleId',rl.id,'controlRoleDecisionId',did,'controlAccountId',co.id,'cashAccountId',ca.id,'lines',j);
 h:=encode(sha256(convert_to(jsonb_build_array('native-manual-settlement-preview-v1',f,c,u,e::text,k,m)::text,'UTF8')),'hex');
 RETURN m||jsonb_build_object('digest',h);
END $$;

CREATE FUNCTION native_manual_settlement_intent(f uuid,c uuid,u uuid,e bigint,k uuid,h text,payload jsonb)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array('native-manual-settlement-intent-v1',f,c,u,e::text,k,h,payload)::text,'UTF8')),'hex')
$$;
CREATE FUNCTION verify_native_manual_settlement() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE v jsonb;
BEGIN
 PERFORM public.lock_native_manual_settlement_authority(NEW."firmId",NEW."clientId",NEW."actorId",NEW."actorEpoch",NEW."authorityEngagementId");
 v:=public.native_manual_settlement_preview(NEW."firmId",NEW."clientId",NEW."actorId",NEW."actorEpoch",NEW."commandId",NEW."periodId",
 NEW."counterpartyId",NEW."sourceKind",NEW."journalNumber",NEW.description,NEW."postingDate",NEW."cashAccountCode",NEW.amount,NEW.reference,NEW."evidenceReference");
 IF NEW.reviewed IS DISTINCT FROM TRUE OR NEW."previewDigest"::text IS DISTINCT FROM v->>'digest' THEN
 RAISE EXCEPTION 'Reviewed settlement draft preview is stale' USING ERRCODE='40001'; END IF;
 NEW."profileId":=(v->>'profileId')::uuid; NEW."profileRevision":=(v->>'profileRevision')::bigint;
 NEW."mandateId":=(v->>'mandateId')::uuid; NEW."chartVersionId":=(v->>'chartVersionId')::uuid; NEW."chartPublicationDigest":=v->>'chartPublicationDigest';
 NEW."controlRoleId":=(v->>'controlRoleId')::uuid; NEW."controlRoleDecisionId":=(v->>'controlRoleDecisionId')::uuid;
 NEW."controlAccountId":=(v->>'controlAccountId')::uuid; NEW."cashAccountId":=(v->>'cashAccountId')::uuid;
 NEW.currency:=v->>'currency'; NEW."normalizedReference":=lower(NEW.reference COLLATE pg_catalog."pg_unicode_fast");
 NEW."journalId":=gen_random_uuid(); NEW.status:='DRAFT'; NEW.revision:=1; NEW."createdAt":=clock_timestamp();
 NEW.manifest:=v; NEW."manifestHash":=encode(sha256(convert_to(v::text,'UTF8')),'hex');
 NEW."intentHash":=public.native_manual_settlement_intent(NEW."firmId",NEW."clientId",NEW."actorId",NEW."actorEpoch",NEW."commandId",
 NEW."previewDigest"::text, jsonb_build_object('periodId',NEW."periodId",'counterpartyId',NEW."counterpartyId",'sourceKind',NEW."sourceKind",
 'journalNumber',NEW."journalNumber",'description',NEW.description,'postingDate',to_char(NEW."postingDate",'YYYY-MM-DD'),
 'cashAccountCode',NEW."cashAccountCode",'amount',trunc(NEW.amount,6)::text,'reference',NEW.reference,'evidenceReference',NEW."evidenceReference"));
 RETURN NEW;
END $$;
CREATE TRIGGER native_settlement_before_insert BEFORE INSERT ON "NativeManualSettlementDraft"
FOR EACH ROW EXECUTE FUNCTION verify_native_manual_settlement();

CREATE FUNCTION retain_native_manual_settlement_lines() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_RELID<>'public."NativeManualSettlementDraft"'::regclass OR TG_OP<>'INSERT' OR TG_WHEN<>'AFTER' OR TG_LEVEL<>'ROW' THEN
 RAISE EXCEPTION 'Invalid settlement trigger source' USING ERRCODE='42501'; END IF;
 INSERT INTO public."NativeManualSettlementJournalLine" ("firmId","clientId","draftId","chartVersionId","lineNumber","accountId","accountCode","accountName",description,debit,credit)
 SELECT NEW."firmId",NEW."clientId",NEW.id,NEW."chartVersionId",l."lineNumber",l."accountId",l."accountCode",l."accountName",l.description,l.debit,l.credit
 FROM jsonb_to_recordset(NEW.manifest->'lines') l("lineNumber" int,"accountId" uuid,"accountCode" text,"accountName" text,description text,debit numeric,credit numeric);
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION retain_native_manual_settlement_lines() FROM PUBLIC;
CREATE TRIGGER native_settlement_after_insert AFTER INSERT ON "NativeManualSettlementDraft"
FOR EACH ROW EXECUTE FUNCTION retain_native_manual_settlement_lines();
CREATE FUNCTION verify_native_manual_settlement_line() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM public."NativeManualSettlementDraft" x
 CROSS JOIN LATERAL jsonb_to_recordset(x.manifest->'lines') l("lineNumber" int,"accountId" uuid,"accountCode" text,"accountName" text,description text,debit numeric,credit numeric)
 WHERE (x."firmId",x."clientId",x.id,x."chartVersionId",l."lineNumber",l."accountId",l."accountCode",l."accountName",l.description,l.debit,l.credit)=
 (NEW."firmId",NEW."clientId",NEW."draftId",NEW."chartVersionId",NEW."lineNumber",NEW."accountId",NEW."accountCode",NEW."accountName",NEW.description,NEW.debit,NEW.credit))
 THEN RAISE EXCEPTION 'Exact retained settlement draft line required' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER native_settlement_line_insert BEFORE INSERT ON "NativeManualSettlementJournalLine"
FOR EACH ROW EXECUTE FUNCTION verify_native_manual_settlement_line();

CREATE FUNCTION verify_native_manual_settlement_number() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE p uuid;
BEGIN
 IF TG_RELID='public."NativeOperationalInvoiceSubmission"'::regclass THEN
  SELECT x."periodId" INTO p FROM public."NativeOperationalInvoiceDraft" x WHERE (x."firmId",x."clientId",x.id)=(NEW."firmId",NEW."clientId",NEW."draftId");
 ELSE p:=NEW."periodId"; END IF;
 PERFORM id FROM public."Client" WHERE ("firmId",id)=(NEW."firmId",NEW."clientId") FOR UPDATE;
 IF EXISTS(SELECT FROM public."NativeManualSettlementDraft" x WHERE (x."firmId",x."clientId",x."periodId",x."journalNumber")=
 (NEW."firmId",NEW."clientId",p,NEW."journalNumber")) THEN RAISE EXCEPTION 'Journal number already held by a settlement draft' USING ERRCODE='23505'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER zzz_settlement_number_reservation BEFORE INSERT ON "NativeOperationalJournalDraft"
FOR EACH ROW EXECUTE FUNCTION verify_native_manual_settlement_number();
CREATE TRIGGER zzz_settlement_number_reservation BEFORE INSERT ON "NativeOperationalInvoiceSubmission"
FOR EACH ROW EXECUTE FUNCTION verify_native_manual_settlement_number();
CREATE TRIGGER zzz_settlement_number_reservation BEFORE INSERT ON "NativeOperationalCreditSubmission"
FOR EACH ROW EXECUTE FUNCTION verify_native_manual_settlement_number();
REVOKE ALL ON FUNCTION native_manual_settlement_preview(uuid,uuid,uuid,bigint,uuid,uuid,uuid,text,text,text,date,text,numeric,text,text),
 native_manual_settlement_intent(uuid,uuid,uuid,bigint,uuid,text,jsonb),native_manual_settlement_authority(uuid,uuid,uuid,bigint,uuid),
 lock_native_manual_settlement_authority(uuid,uuid,uuid,bigint,uuid),
 verify_native_manual_settlement(),verify_native_manual_settlement_line(),verify_native_manual_settlement_number() FROM PUBLIC;
COMMIT;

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
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT','NATIVE_LEDGER_CAPTURE','WORKPAPER_RESERVE','WORKPAPER_RESERVE_BREAK','NATIVE_PERIOD_READINESS','NATIVE_MANUAL_PROCEDURE_AUTHOR','NATIVE_MANUAL_PROCEDURE_PUBLISH','NATIVE_MANUAL_RESULT_SUBMIT','NATIVE_MANUAL_RESULT_REVIEW','NATIVE_GOING_CONCERN_PREPARE','NATIVE_GOING_CONCERN_REVIEW','NATIVE_VARIANCE_PREPARE','NATIVE_VARIANCE_REVIEW','NATIVE_MANUAL_NOTE_REVIEW','NATIVE_MANUAL_NOTE_RESPOND','NATIVE_PROCEDURE_INBOX','NATIVE_QUALITATIVE_RISK_PREPARE','NATIVE_QUALITATIVE_RISK_APPROVE','NATIVE_PORTAL_JOURNAL_PUBLISH','NATIVE_SUPPLEMENTAL_REVIEW_POINT','NATIVE_PBC_PUBLISH','NATIVE_PBC_STAGE_PDF','NATIVE_PBC_DELEGATION_APPROVE','NATIVE_PBC_VERIFY_SIMULATED','NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_PLAN','NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_MANAGE'
));
CREATE TABLE public."NativeSimulatedConditionalTemplatePolicy" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "transferPolicyId" uuid NOT NULL,"pbcRequestId" uuid NOT NULL,"templateRevisionId" uuid NOT NULL,"templateStepId" uuid NOT NULL,
 "templateContentDigest" char(64) NOT NULL CHECK("templateContentDigest"~'^[a-f0-9]{64}$'),
 "conditionDigest" char(64) NOT NULL CHECK("conditionDigest"~'^[a-f0-9]{64}$'),
 "proposerUserId" uuid NOT NULL REFERENCES public."User"(id),"reviewerUserId" uuid NOT NULL REFERENCES public."User"(id),
 "approvedByUserId" uuid NOT NULL REFERENCES public."User"(id),"approvedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 "validUntil" timestamptz(6) NOT NULL,
 CHECK("proposerUserId"<>"reviewerUserId" AND "approvedByUserId" NOT IN ("proposerUserId","reviewerUserId")),
 CHECK("validUntil">"approvedAt" AND "validUntil"<="approvedAt"+interval '24 hours'),
 CONSTRAINT sim_cond_policy_template_key UNIQUE("firmId","clientId","engagementId","transferPolicyId","templateRevisionId"),
 CONSTRAINT sim_cond_policy_step_key UNIQUE("firmId","clientId","engagementId","transferPolicyId","templateRevisionId","templateStepId",id),
 FOREIGN KEY("firmId","clientId","engagementId","transferPolicyId") REFERENCES public."NativePbcSimulationPolicy"("firmId","clientId","engagementId",id),
 FOREIGN KEY("firmId","clientId","engagementId","pbcRequestId") REFERENCES public."NativeSharedPbcEvent"("firmId","clientId","engagementId",id),
 FOREIGN KEY("firmId","templateRevisionId","templateStepId") REFERENCES public."WorkflowTemplateStep"("firmId","templateRevisionId",id)
);
CREATE TABLE public."NativeSimulatedConditionalTemplateRevocation" (
 "policyId" uuid PRIMARY KEY REFERENCES public."NativeSimulatedConditionalTemplatePolicy"(id),
 "revokedByUserId" uuid NOT NULL REFERENCES public."User"(id),
 "revokedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE public."NativeSimulatedConditionalTaskPlan" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,
 "policyId" uuid NOT NULL,"transferPolicyId" uuid NOT NULL,"receiptId" uuid NOT NULL UNIQUE,
 "templateRevisionId" uuid NOT NULL,"templateStepId" uuid NOT NULL,"bindingId" uuid NOT NULL UNIQUE,"workTaskId" uuid NOT NULL UNIQUE,
 "itemOrdinal" integer NOT NULL,"executionInputDigest" char(64) NOT NULL CHECK("executionInputDigest"~'^[a-f0-9]{64}$'),
 "actorUserId" uuid NOT NULL REFERENCES public."User"(id),"actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),
 "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 UNIQUE("firmId","clientId","engagementId","workTaskId",id),
 FOREIGN KEY("firmId","clientId","engagementId","transferPolicyId","templateRevisionId","templateStepId","policyId")
  REFERENCES public."NativeSimulatedConditionalTemplatePolicy"("firmId","clientId","engagementId","transferPolicyId","templateRevisionId","templateStepId",id),
 FOREIGN KEY("receiptId","itemOrdinal","firmId","clientId","engagementId","templateRevisionId","templateStepId","bindingId","workTaskId")
  REFERENCES public."WorkflowTaskPlanReceiptItem"("receiptId",ordinal,"firmId","clientId","engagementId","templateRevisionId","templateStepId","workflowTaskBindingId","workTaskId")
);
CREATE TABLE public."NativeSimulatedTaskApplicabilityEvent" (
 id uuid PRIMARY KEY,"firmId" uuid NOT NULL,"clientId" uuid NOT NULL,"engagementId" uuid NOT NULL,"workTaskId" uuid NOT NULL,
 "conditionalPlanId" uuid NOT NULL,"proposalId" uuid NOT NULL,"previousDecisionId" uuid REFERENCES public."NativeSimulatedTaskApplicabilityEvent"(id),
 "sourceReceiptId" uuid NOT NULL REFERENCES public."NativePbcVerifiedTransferEvent"(id),
 kind varchar(10) NOT NULL CHECK(kind IN ('PROPOSE','APPROVE','RETURN','REVOKE')), version bigint NOT NULL CHECK(version BETWEEN 1 AND 1000),
 "taskRevision" bigint NOT NULL CHECK("taskRevision">0),"basisHash" char(64) NOT NULL CHECK("basisHash"~'^[a-f0-9]{64}$'),
 "basisJson" text NOT NULL CHECK(octet_length("basisJson") BETWEEN 2 AND 32768),
 reason varchar(1000) NOT NULL CHECK(length(btrim(reason))>0),"idempotencyKey" uuid NOT NULL,
 "requestDigest" char(64) NOT NULL CHECK("requestDigest"~'^[a-f0-9]{64}$'),
 "actorUserId" uuid NOT NULL REFERENCES public."User"(id),"actorName" varchar(300) NOT NULL,
 "actorSessionId" uuid NOT NULL,"actorEpoch" bigint NOT NULL CHECK("actorEpoch">=0),
 "occurredAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 CHECK((kind='PROPOSE' AND "proposalId"=id AND "previousDecisionId" IS NULL) OR
       (kind IN ('APPROVE','RETURN') AND "proposalId"<>id AND "previousDecisionId" IS NULL AND version=1) OR
       (kind='REVOKE' AND "proposalId"<>id AND "previousDecisionId" IS NOT NULL AND version=2)),
 UNIQUE("firmId","actorUserId","idempotencyKey"),
 FOREIGN KEY("firmId","clientId","engagementId","workTaskId","conditionalPlanId")
  REFERENCES public."NativeSimulatedConditionalTaskPlan"("firmId","clientId","engagementId","workTaskId",id)
);
CREATE UNIQUE INDEX native_task_sim_proposal_version ON public."NativeSimulatedTaskApplicabilityEvent"("conditionalPlanId",version) WHERE kind='PROPOSE';
CREATE UNIQUE INDEX native_task_sim_decision_version ON public."NativeSimulatedTaskApplicabilityEvent"("proposalId",version) WHERE kind<>'PROPOSE';
CREATE INDEX native_task_sim_history ON public."NativeSimulatedTaskApplicabilityEvent"("conditionalPlanId","occurredAt" DESC,id DESC);

DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['NativeSimulatedConditionalTemplatePolicy','NativeSimulatedConditionalTemplateRevocation',
 'NativeSimulatedConditionalTaskPlan','NativeSimulatedTaskApplicabilityEvent'] LOOP
  EXECUTE format('CREATE TRIGGER native_sim_task_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_transition_mutation()',t);
 END LOOP;
END $$;
CREATE FUNCTION public.native_workflow_sim_revoke_lock() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 PERFORM 1 FROM public."NativeSimulatedConditionalTemplatePolicy" WHERE id=NEW."policyId" FOR UPDATE;
 RETURN NEW;
END $$;
CREATE TRIGGER native_workflow_sim_revoke BEFORE INSERT ON public."NativeSimulatedConditionalTemplateRevocation"
 FOR EACH ROW EXECUTE FUNCTION public.native_workflow_sim_revoke_lock();

CREATE FUNCTION public.native_workflow_sim_admin(f uuid,u uuid,t timestamptz) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM public."User" x JOIN public."RoleGrant" g ON g."userId"=x.id
  WHERE x.id=u AND x.active AND x.role='ADMIN' AND g."firmId"=f AND g.capability='ENGAGEMENT_READ'
   AND g."clientId" IS NULL AND g."engagementId" IS NULL AND g."revokedAt" IS NULL AND g."grantedAt"<=t
   AND (g."expiresAt" IS NULL OR g."expiresAt">t))
$$;
CREATE FUNCTION public.native_workflow_sim_manager(f uuid,c uuid,g uuid,u uuid,t timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN count(*)=1 THEN (jsonb_agg(jsonb_build_object('gradeAssignmentId',a.id,'grade',a.grade,'gradeVersion',a.version,
  'actorUserId',x.id,'actorName',left(coalesce(nullif(btrim(x."displayName"),''),'Staff member'),300))))->0 END
 FROM public."PracticeStaffGradeAssignment" a JOIN public."User" x ON x.id=a."userId"
 WHERE (a."firmId",a."userId")=(f,u) AND x.active AND x.role='APPROVER' AND a.grade IN ('AUDIT_MANAGER','ENGAGEMENT_PARTNER')
  AND a."effectiveFrom"<=(t AT TIME ZONE 'UTC')::date AND (a."effectiveTo" IS NULL OR a."effectiveTo">=(t AT TIME ZONE 'UTC')::date)
  AND EXISTS (SELECT 1 FROM public."Membership" m WHERE (m."firmId",m."clientId",m."engagementId",m."userId",m.role)=(f,c,g,u,'APPROVER'))
  AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_MANAGE']) AS required_grant(cap)
    WHERE NOT EXISTS(SELECT 1 FROM public."RoleGrant" r WHERE r."firmId"=f AND r."userId"=u AND r.capability=cap
     AND (r."clientId"=c OR (r."clientId" IS NULL AND r."engagementId" IS NULL)) AND (r."engagementId"=g OR r."engagementId" IS NULL)
     AND r."revokedAt" IS NULL AND r."grantedAt"<=t AND (r."expiresAt" IS NULL OR r."expiresAt">t)
     AND (cap<>'NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_MANAGE' OR (r."clientId",r."engagementId")=(c,g))))
$$;
CREATE FUNCTION public.native_workflow_sim_session(u uuid,s uuid,e bigint,t timestamptz) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 PERFORM ss.id FROM public."StaffSession" ss WHERE ss.id=s AND ss."userId"=u AND ss."revokedAt" IS NULL AND ss."expiresAt">t
 AND e=(SELECT coalesce(floor(extract(epoch FROM (max(r."revokedBefore") AT TIME ZONE 'UTC'))*1000)::bigint,0)
       FROM public."IdentitySessionRevocation" r WHERE r."userId"=u)
 AND NOT EXISTS(SELECT 1 FROM public."IdentitySessionRevocation" r WHERE r."userId"=u AND r."revokedBefore">ss."createdAt") FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Exact current staff session required' USING ERRCODE='42501'; END IF;
END $$;

CREATE FUNCTION public.native_workflow_sim_compile_gate(f uuid,c uuid,g uuid,u uuid,rev uuid,p uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('policyId',q.id,'templateRevisionId',tr.id,'templateStepId',v.id,
  'templateContentDigest',tr."contentDigest",'conditionDigest',q."conditionDigest"::text)
 FROM public."NativeSimulatedConditionalTemplatePolicy" q
 JOIN public."NativePbcSimulationPolicy" z ON (z."firmId",z."clientId",z."engagementId",z.id)=(f,c,g,p)
 JOIN public."WorkflowTemplateRevision" tr ON (tr."firmId",tr.id)=(f,rev)
 JOIN public."WorkflowTemplate" tt ON (tt."firmId",tt.id)=(f,tr."templateId")
 JOIN public."WorkflowTemplateStep" v ON (v."firmId",v."templateRevisionId",v.id)=(f,rev,q."templateStepId")
 JOIN public."Engagement" en ON (en."firmId",en."clientId",en.id)=(f,c,g)
 JOIN public."Client" cl ON (cl."firmId",cl.id)=(f,c)
 JOIN public."EngagementActivation" ac ON (ac."firmId",ac."clientId",ac."engagementId")=(f,c,g)
 JOIN public."ClientPortalIntent" pi ON (pi."firmId",pi."clientId",pi."activatedEngagementId")=(f,c,g)
 JOIN public."NativeSharedPbcEvent" req ON (req."firmId",req."clientId",req."engagementId",req.id)=(f,c,g,q."pbcRequestId")
 WHERE (q."firmId",q."clientId",q."engagementId",q."proposerUserId",q."templateRevisionId",q."transferPolicyId")=(f,c,g,u,rev,p)
  AND z.mode='SIMULATED' AND z."approvedAt"<=statement_timestamp() AND z."validUntil">statement_timestamp()
  AND q."approvedAt"<=statement_timestamp() AND q."validUntil">statement_timestamp()
  AND public.native_workflow_sim_admin(f,z."approvedByUserId",statement_timestamp())
  AND public.native_workflow_sim_admin(f,q."approvedByUserId",statement_timestamp())
  AND NOT EXISTS (SELECT 1 FROM public."NativePbcSimulationPolicyRevocation" r WHERE r."policyId"=p)
  AND NOT EXISTS (SELECT 1 FROM public."NativeSimulatedConditionalTemplateRevocation" r WHERE r."policyId"=q.id)
  AND tr."serviceRoute"='FinancialStatementAudit' AND tr.status='PUBLISHED' AND tt."archivedAt" IS NULL
  AND tr."reviewedByUserId" IS NOT NULL AND tr."publishedByUserId" IS NOT NULL
  AND tr."createdByUserId"<>tr."reviewedByUserId" AND tr."lastEditedByUserId"<>tr."reviewedByUserId"
  AND EXISTS (SELECT 1 FROM public."WorkflowTemplateDecision" j
    WHERE (j."firmId",j."templateId",j."templateRevisionId",j.kind,j."actorUserId",j."contentDigest")
       =(f,tr."templateId",rev,'REVIEWED',tr."reviewedByUserId",tr."contentDigest"))
  AND EXISTS (SELECT 1 FROM public."WorkflowTemplateDecision" j
    WHERE (j."firmId",j."templateId",j."templateRevisionId",j.kind,j."actorUserId",j."contentDigest")
       =(f,tr."templateId",rev,'PUBLISHED',tr."publishedByUserId",tr."contentDigest"))
  AND tr."contentDigest"=q."templateContentDigest"::text
  AND v."requiredTask" AND nullif(btrim(v."applicabilityCondition"),'') IS NOT NULL
  AND encode(public.digest(convert_to(v."applicabilityCondition",'UTF8'),'sha256'),'hex')=q."conditionDigest"::text
  AND num_nonnulls(v."pbcRequestReference",v."pbcObjective",v."pbcEntityScope",v."pbcArea",v."pbcRequestedFormat",
    v."pbcControlTotals",v."pbcConfidentiality",v."pbcAcceptanceCriteria")=0
  AND NOT EXISTS (SELECT 1 FROM public."WorkflowTemplateStep" w WHERE (w."firmId",w."templateRevisionId")=(f,rev) AND w.id<>v.id)
  AND NOT EXISTS (SELECT 1 FROM public."WorkflowTemplateDependency" w WHERE (w."firmId",w."templateRevisionId")=(f,rev))
  AND NOT EXISTS (SELECT 1 FROM public."WorkflowTemplateEvidenceRequirement" w WHERE (w."firmId",w."templateRevisionId")=(f,rev))
  AND NOT EXISTS (SELECT 1 FROM public."WorkflowTemplateRevision" w WHERE (w."firmId",w."templateId")=(f,tr."templateId")
    AND w.status='PUBLISHED' AND w.version>tr.version)
  AND cl.status='ACTIVE' AND en."serviceRoute"='FinancialStatementAudit'
  AND en.state IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW') AND ac."resultGeneration"<=en.version
  AND pi.state='READY_TO_INVITE' AND req.action='PUBLISH' AND req."activationId"=ac.id
  AND NOT EXISTS(SELECT 1 FROM public."EngagementHold" h WHERE (h."firmId",h."clientId",h."engagementId")=(f,c,g) AND h."releasedAt" IS NULL)
  AND public.native_workflow_sim_manager(f,c,g,u,statement_timestamp()) IS NOT NULL
  AND public.native_workflow_sim_manager(f,c,g,q."reviewerUserId",statement_timestamp()) IS NOT NULL
  AND EXISTS(SELECT 1 FROM public."RoleGrant" x WHERE
   (x."firmId",x."clientId",x."engagementId",x."userId",x.capability)=(f,c,g,u,'NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_PLAN')
    AND x."revokedAt" IS NULL AND x."grantedAt"<=statement_timestamp() AND (x."expiresAt" IS NULL OR x."expiresAt">statement_timestamp()))
$$;
-- Both compilation and task review pin the exact named managers and the two
-- independent policy approvals. Keep the lock set stable through the final
-- gate instead of relying on earlier preview permissions.
CREATE FUNCTION public.native_workflow_sim_lock_people(f uuid,c uuid,g uuid,qid uuid,p uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE members uuid[]; actors uuid[];
BEGIN
 SELECT ARRAY[q."proposerUserId",q."reviewerUserId"],
        ARRAY[q."proposerUserId",q."reviewerUserId",q."approvedByUserId",z."approvedByUserId"]
 INTO members,actors
 FROM public."NativeSimulatedConditionalTemplatePolicy" q
 JOIN public."NativePbcSimulationPolicy" z
   ON (z."firmId",z."clientId",z."engagementId",z.id)=(q."firmId",q."clientId",q."engagementId",q."transferPolicyId")
 WHERE (q."firmId",q."clientId",q."engagementId",q.id,q."transferPolicyId")=(f,c,g,qid,p);
 IF NOT FOUND THEN RAISE EXCEPTION 'Exact simulation authority required' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public."User" x WHERE x.id=ANY(actors) ORDER BY x.id FOR SHARE;
 PERFORM 1 FROM public."RoleGrant" x WHERE x."firmId"=f AND x."userId"=ANY(actors)
   AND x.capability IN ('ENGAGEMENT_READ','REVIEW_RESOLVE','FIELDWORK_WRITE',
     'NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_PLAN','NATIVE_WORKFLOW_SIMULATED_APPLICABILITY_MANAGE')
   AND (x."clientId"=c OR x."clientId" IS NULL) AND (x."engagementId"=g OR x."engagementId" IS NULL)
   ORDER BY x.id FOR SHARE;
 PERFORM 1 FROM public."Membership" x WHERE (x."firmId",x."clientId",x."engagementId")=(f,c,g)
   AND x."userId"=ANY(members) ORDER BY x."userId" FOR SHARE;
 PERFORM 1 FROM public."PracticeStaffGradeAssignment" x WHERE x."firmId"=f AND x."userId"=ANY(members) ORDER BY x.id FOR SHARE;
END $$;
REVOKE ALL ON FUNCTION public.native_workflow_sim_lock_people(uuid,uuid,uuid,uuid,uuid) FROM PUBLIC;
CREATE FUNCTION public.native_workflow_sim_link(f uuid,c uuid,g uuid,u uuid,s uuid,e bigint,rev uuid,p uuid,r uuid,d text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v jsonb; h public."WorkflowTaskPlanReceipt"%ROWTYPE; i public."WorkflowTaskPlanReceiptItem"%ROWTYPE; id_out uuid:=gen_random_uuid();
 txid text:=(pg_current_xact_id()::text::numeric % 4294967296)::text;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' THEN
  RAISE EXCEPTION 'Current ordinary plan transaction required' USING ERRCODE='40001'; END IF;
 PERFORM public.native_shared_pbc_context(f,c,g);
 PERFORM public.native_workflow_sim_session(u,s,e,clock_timestamp());
 v:=public.native_workflow_sim_compile_gate(f,c,g,u,rev,p);
 IF v IS NULL THEN RAISE EXCEPTION 'Current exact conditional compile policy required' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public."NativeSimulatedConditionalTemplatePolicy" x WHERE x.id=(v->>'policyId')::uuid FOR SHARE;
 PERFORM 1 FROM public."NativePbcSimulationPolicy" x WHERE x.id=p FOR SHARE;
 PERFORM public.native_workflow_sim_lock_people(f,c,g,(v->>'policyId')::uuid,p);
 IF v IS DISTINCT FROM public.native_workflow_sim_compile_gate(f,c,g,u,rev,p) THEN
  RAISE EXCEPTION 'Conditional compiler policy changed' USING ERRCODE='40001'; END IF;
 SELECT * INTO h FROM public."WorkflowTaskPlanReceipt" x WHERE (x."firmId",x."clientId",x."engagementId",x.id,x."templateRevisionId",x."createdByUserId")
  =(f,c,g,r,rev,u) AND x."taskCount"=1 AND NOT x."pbcDraftsDeferred" AND x."executionInputDigest"=d AND x.xmin::text=txid;
 IF h.id IS NULL THEN RAISE EXCEPTION 'Exact same-transaction ordinary plan receipt required' USING ERRCODE='23514'; END IF;
 SELECT * INTO i FROM public."WorkflowTaskPlanReceiptItem" x WHERE (x."firmId",x."clientId",x."engagementId",x."receiptId",
  x."templateRevisionId",x."templateStepId")=(f,c,g,r,rev,(v->>'templateStepId')::uuid) AND x.xmin::text=txid;
 IF i."receiptId" IS NULL OR (SELECT count(*) FROM public."WorkflowTaskPlanReceiptItem" x WHERE x."receiptId"=r)<>1
  OR NOT EXISTS(SELECT 1 FROM public."WorkflowTaskBinding" b JOIN public."WorkTask" k
   ON (k."firmId",k."clientId",k."engagementId",k.id)=(f,c,g,b."workTaskId")
   WHERE (b."firmId",b."clientId",b."engagementId",b.id,b."workTaskId")=(f,c,g,i."workflowTaskBindingId",i."workTaskId")
    AND b.xmin::text=txid AND k.xmin::text=txid AND b."requiredTask" AND b.revision=1 AND b.generation=1 AND k.status='IN_PROGRESS')
 THEN RAISE EXCEPTION 'Exact same-transaction real conditional task required' USING ERRCODE='23514'; END IF;
 INSERT INTO public."NativeSimulatedConditionalTaskPlan" (id,"firmId","clientId","engagementId","policyId","transferPolicyId","receiptId",
  "templateRevisionId","templateStepId","bindingId","workTaskId","itemOrdinal","executionInputDigest","actorUserId","actorSessionId","actorEpoch")
 VALUES(id_out,f,c,g,(v->>'policyId')::uuid,p,r,rev,i."templateStepId",i."workflowTaskBindingId",i."workTaskId",i.ordinal,d,u,s,e) RETURNING id INTO id_out;
 IF id_out IS NULL THEN RAISE EXCEPTION 'Exact conditional task link was not retained' USING ERRCODE='23514'; END IF;
 RETURN id_out;
END $$;

CREATE FUNCTION public.native_workflow_sim_scope(f uuid,g uuid,k uuid,u uuid,s uuid,e bigint,p uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE l public."NativeSimulatedConditionalTaskPlan"%ROWTYPE; q public."NativeSimulatedConditionalTemplatePolicy"%ROWTYPE;
 w public."WorkTask"%ROWTYPE; b public."WorkflowTaskBinding"%ROWTYPE; plan public."WorkflowTaskPlanReceipt"%ROWTYPE;
 step public."WorkflowTemplateStep"%ROWTYPE; mgr jsonb; stamp timestamptz;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed'
  THEN RAISE EXCEPTION 'Fresh scoped applicability read required' USING ERRCODE='40001'; END IF;
 SELECT x.* INTO l FROM public."NativeSimulatedConditionalTaskPlan" x JOIN public."NativeSimulatedConditionalTemplatePolicy" v
  ON v.id=x."policyId" WHERE (x."firmId",x."engagementId",x."workTaskId",x."transferPolicyId")=(f,g,k,p)
   AND u IN (v."proposerUserId",v."reviewerUserId");
 IF l.id IS NULL THEN RAISE EXCEPTION 'Exact conditional task is unavailable' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public."Firm" x WHERE x.id=f FOR SHARE;
 PERFORM 1 FROM public."Client" x WHERE (x."firmId",x.id)=(f,l."clientId") FOR UPDATE;
 PERFORM 1 FROM public."Engagement" x WHERE (x."firmId",x."clientId",x.id)=(f,l."clientId",g) FOR UPDATE;
 SELECT * INTO q FROM public."NativeSimulatedConditionalTemplatePolicy" x WHERE x.id=l."policyId" FOR SHARE;
 PERFORM 1 FROM public."NativePbcSimulationPolicy" x WHERE x.id=p FOR SHARE;
 PERFORM public.native_workflow_sim_lock_people(f,l."clientId",g,q.id,p);
 stamp:=clock_timestamp();
 PERFORM public.native_workflow_sim_session(u,s,e,stamp);
 mgr:=public.native_workflow_sim_manager(f,l."clientId",g,u,stamp);
 IF mgr IS NULL THEN RAISE EXCEPTION 'Exact currently scoped manager required' USING ERRCODE='42501'; END IF;
 SELECT * INTO w FROM public."WorkTask" x WHERE (x."firmId",x."clientId",x."engagementId",x.id)=(f,l."clientId",g,k) FOR UPDATE;
 SELECT * INTO b FROM public."WorkflowTaskBinding" x WHERE (x."firmId",x."clientId",x."engagementId",x.id,x."workTaskId")=
  (f,l."clientId",g,l."bindingId",k) FOR UPDATE;
 SELECT * INTO plan FROM public."WorkflowTaskPlanReceipt" x WHERE (x."firmId",x."clientId",x."engagementId",x.id,x."templateRevisionId")=
  (f,l."clientId",g,l."receiptId",l."templateRevisionId");
 SELECT * INTO step FROM public."WorkflowTemplateStep" x WHERE (x."firmId",x."templateRevisionId",x.id)=(f,l."templateRevisionId",l."templateStepId");
 IF w.id IS NULL OR b.id IS NULL OR plan.id IS NULL OR step.id IS NULL OR plan."executionInputDigest"<>l."executionInputDigest"::text
 THEN RAISE EXCEPTION 'Exact retained ordinary task origin changed' USING ERRCODE='23514'; END IF;
 RETURN jsonb_build_object('firmId',f,'clientId',l."clientId",'engagementId',g,'taskId',k,'taskTitle',w.title,
 'taskRevision',b.revision::text,'condition',step."applicabilityCondition",'templateRevisionId',step."templateRevisionId",'templateStepId',step.id,
 'bindingId',b.id,'bindingGeneration',b.generation,'bindingHeld',b."heldAt" IS NOT NULL,'bindingRequired',b."requiredTask",
 'taskStatus',w.status,'assigneeUserId',w."assigneeUserId",'taskDueDate',w."dueDate"::text,
 'planId',l.id,'planReceiptId',plan.id,'planGeneration',plan."engagementGeneration",
 'planInputDigest',plan."executionInputDigest",'policyId',q.id,'transferPolicyId',p,
 'sourceRequestId',q."pbcRequestId",'actorMode',CASE WHEN u=q."proposerUserId" THEN 'PROPOSER' ELSE 'REVIEWER' END,
 'proposerUserId',q."proposerUserId",'reviewerUserId',q."reviewerUserId",'manager',mgr);
END $$;

-- Reproduce independently from the append-only simulated transfer source. A different
-- currently authorized task reviewer is not impersonating its PBC reviewer.
CREATE FUNCTION public.native_workflow_sim_source(y jsonb,d text,tv text) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE f uuid:=(y->>'firmId')::uuid;c uuid:=(y->>'clientId')::uuid;g uuid:=(y->>'engagementId')::uuid;
 ps uuid:=(y->>'sourceRequestId')::uuid; polid uuid:=(y->>'transferPolicyId')::uuid;
 a public."NativePbcPdfUpload"%ROWTYPE; j public."NativeSharedPbcEvent"%ROWTYPE; h public."NativePbcVerifiedTransferEvent"%ROWTYPE;
 v public."NativePbcVerifiedTransferEvent"%ROWTYPE; stage public."NativePbcPdfStage"%ROWTYPE; z public."NativeSimulatedPbcObject"%ROWTYPE;
 transfer public."NativePbcSimulationPolicy"%ROWTYPE; op public.background_operations%ROWTYPE;
 ctx jsonb; current_bound jsonb; src record; xmore uuid; stamp timestamptz; manager_a jsonb; manager_b jsonb; template_pin jsonb;
BEGIN
 IF d IS NULL OR d!~'^[a-f0-9]{64}$' OR tv IS NULL OR length(tv) NOT BETWEEN 1 AND 80 OR
   y->>'bindingHeld'<>'false' OR y->>'bindingRequired' IS DISTINCT FROM 'true' OR y->>'taskStatus' NOT IN ('OPEN','IN_PROGRESS') THEN RETURN NULL; END IF;
 IF EXISTS(SELECT 1 FROM public."WorkflowTaskPlanEvidenceRule" w WHERE w."workflowTaskBindingId"=(y->>'bindingId')::uuid)
 OR EXISTS(SELECT 1 FROM public."WorkflowTaskPlanDependencyPin" w WHERE w."receiptId"=(y->>'planReceiptId')::uuid)
 OR EXISTS(SELECT 1 FROM public."WorkflowTaskEvidenceAmendment" w WHERE w."workflowTaskBindingId"=(y->>'bindingId')::uuid)
 OR EXISTS(SELECT 1 FROM public."WorkflowTaskDependencyRevision" w WHERE (y->>'bindingId')::uuid IN (w."predecessorBindingId",w."successorBindingId"))
 OR EXISTS(SELECT 1 FROM public."WorkflowTaskPlanPbcDraftLink" w WHERE w."receiptId"=(y->>'planReceiptId')::uuid) THEN RETURN NULL; END IF;
 template_pin:=public.native_workflow_sim_compile_gate(f,c,g,(y->>'proposerUserId')::uuid,(y->>'templateRevisionId')::uuid,polid);
 IF template_pin IS NULL OR template_pin->>'policyId' IS DISTINCT FROM y->>'policyId' THEN RETURN NULL; END IF;
 BEGIN
  ctx:=public.native_shared_pbc_context(f,c,g);
 EXCEPTION WHEN check_violation OR insufficient_privilege THEN RETURN NULL; END;
 IF ctx->>'engagementVersion' IS DISTINCT FROM y->>'planGeneration' THEN RETURN NULL; END IF;
 SELECT * INTO transfer FROM public."NativePbcSimulationPolicy" WHERE id=polid;
 SELECT * INTO j FROM public."NativeSharedPbcEvent" x WHERE (x."firmId",x."clientId",x."engagementId",x.id)=(f,c,g,ps) AND x.action='PUBLISH';
 SELECT * INTO a FROM public."NativePbcPdfUpload" x WHERE (x."firmId",x."clientId",x."engagementId",x."pbcRequestId")=(f,c,g,ps) FOR UPDATE;
 SELECT * INTO stage FROM public."NativePbcPdfStage" WHERE "uploadId"=a.id;
 SELECT * INTO h FROM public."NativePbcVerifiedTransferEvent" x WHERE (x."firmId",x."clientId",x."engagementId",x."pbcRequestId")=(f,c,g,ps)
  ORDER BY x.revision DESC LIMIT 1;
 IF j.id IS NULL OR a.id IS NULL OR stage."stageId" IS NULL OR h.id IS NULL OR h.action IS DISTINCT FROM 'ACCEPTED' OR h.revision<>5
  OR (h."policyId",h."uploadId",h."stageId",h."actorUserId",h."contentSha256",h."uploadRevision")
     IS DISTINCT FROM (polid,a.id,stage."stageId",j."reviewerUserId",a."declaredSha256",stage."finalRevision"+1)
  OR a."portalUserId"=j."reviewerUserId" OR a."portalUserId" IS DISTINCT FROM j."recipientUserId"
  OR (transfer."termsDigest"::text,j."termsReceiptId",j."termsDigest"::text,a."termsReceiptId",a."termsDigest"::text)
     IS DISTINCT FROM (d,a."termsReceiptId",d,j."termsReceiptId",d)
  OR NOT EXISTS(SELECT 1 FROM public."PortalFirstSignInReceipt" rr WHERE rr.id=a."termsReceiptId" AND rr."termsVersion"=tv)
 THEN RETURN NULL; END IF;
 BEGIN
  -- NULL author/session is defined by the existing guard as historical
  -- membership validation, not sign-in or impersonation.
  IF public.native_portal_journal_member(f,c,g,j."recipientMembershipId",a."termsReceiptId",d,NULL,NULL)
    IS DISTINCT FROM j."recipientMembershipVersion" THEN RETURN NULL; END IF;
  PERFORM public.native_pbc_pdf_reviewer(f,c,g,j."reviewerUserId",NULL,NULL,ps);
 EXCEPTION WHEN check_violation OR insufficient_privilege THEN RETURN NULL; END;
 stamp:=clock_timestamp();
 PERFORM 1 FROM public."RoleGrant" x WHERE (x."firmId",x."clientId",x."engagementId",x."userId",x.capability)=
  (f,c,g,j."reviewerUserId",'NATIVE_PBC_VERIFY_SIMULATED') AND x."revokedAt" IS NULL AND x."grantedAt"<=stamp
  AND (x."expiresAt" IS NULL OR x."expiresAt">stamp) ORDER BY x.id LIMIT 1 FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT x.id INTO xmore FROM public."NativeSharedPbcEvent" x WHERE x."firmId"=f AND x."pbcRequestId"=ps AND x.action='MORE_FILES'
 ORDER BY x."conversationRevision" DESC LIMIT 1;
 current_bound:=jsonb_build_object('firmId',f,'clientId',c,'engagementId',g,'pbcRequestId',ps,'policyId',polid,'context',ctx,
  'uploadId',a.id,'stageId',stage."stageId",'stageRevision',stage."finalRevision",'uploadFingerprint',stage."bytesFingerprint"::text,
  'termsReceiptId',a."termsReceiptId",'termsDigest',d,'termsVersion',tv,'membershipId',j."recipientMembershipId",
  'membershipVersion',j."recipientMembershipVersion",'uploaderId',a."portalUserId",'assignedReviewerId',j."reviewerUserId",'lastMoreFilesId',xmore);
 IF h.binding IS DISTINCT FROM current_bound THEN RETURN NULL; END IF;
 SELECT * INTO v FROM public."NativePbcVerifiedTransferEvent" x WHERE x.id=h."verificationId";
 SELECT * INTO z FROM public."NativeSimulatedPbcObject" x WHERE x.id=h."objectId";
 SELECT * INTO op FROM public.background_operations x WHERE x.id=h."operationId";
 SELECT * INTO src FROM public.native_pbc_pdf_bytes(a.id);
 IF v.id IS NULL OR v.action<>'VERIFY' OR v.binding IS DISTINCT FROM current_bound OR v."operationId" IS DISTINCT FROM h."operationId"
   OR v."objectId" IS DISTINCT FROM h."objectId" OR z.id IS NULL OR op.id IS NULL
   OR op.type<>'VerifySimulatedPbcTransfer.v1' OR op.state<>'COMPLETED' OR op."attemptCount"<>1 OR op."completedAt" IS NULL
   OR op.result IS DISTINCT FROM jsonb_build_object('mode','SIMULATED','objectId',z.id,'verificationId',v.id,'contentSha256',h."contentSha256"::text)
   OR (src.amount,src.sha,src.fingerprint,src.revision+1,octet_length(z.bytes),encode(public.digest(z.bytes,'sha256'),'hex'))
   IS DISTINCT FROM (a."declaredByteCount",h."contentSha256"::text,stage."bytesFingerprint"::text,stage."finalRevision",a."declaredByteCount",h."contentSha256"::text)
 THEN RETURN NULL; END IF;
 manager_a:=public.native_workflow_sim_manager(f,c,g,(y->>'proposerUserId')::uuid,clock_timestamp())-'actorName';
 manager_b:=public.native_workflow_sim_manager(f,c,g,(y->>'reviewerUserId')::uuid,clock_timestamp())-'actorName';
 IF manager_a IS NULL OR manager_b IS NULL THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('basisVersion','native-simulated-task-applicability-v1','nativeSimulatedTaskApplicabilityOnly',true,
 'affectsTaskProgress',false,'scope',ctx,'engagementId',g,'taskId',y->>'taskId','taskRevision',y->>'taskRevision',
 'taskStatus',y->>'taskStatus','taskTitle',y->>'taskTitle','taskDueDate',y->>'taskDueDate','taskAssigneeId',y->>'assigneeUserId',
 'bindingId',y->>'bindingId','bindingGeneration',y->>'bindingGeneration','condition',y->>'condition',
 'planReceiptId',y->>'planReceiptId','planInputDigest',y->>'planInputDigest','templatePin',template_pin,
 'sourceReceiptId',h.id,'sourceRequestId',ps,'sourceRequestRevision',h.revision::text,'uploadId',a.id,
 'uploadRevision',h."uploadRevision"::text,'verificationId',v.id,'operationId',op.id,'contentSha256',h."contentSha256"::text,
 'verifiedByteCount',src.amount,'proposer',manager_a,'reviewer',manager_b);
END $$;

CREATE FUNCTION public.native_workflow_sim_time(t timestamptz) RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT to_char(t AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
$$;
CREATE FUNCTION public.native_workflow_sim_projection(t public."NativeSimulatedTaskApplicabilityEvent") RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('id',t.id,'version',t.version::text,'kind',t.kind,'actorUserId',t."actorUserId",'actorName',t."actorName",
 'reason',t.reason,'occurredAt',public.native_workflow_sim_time(t."occurredAt"))
$$;
CREATE FUNCTION public.native_workflow_sim_result(r public."NativeSimulatedTaskApplicabilityEvent") RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('engagementId',r."engagementId",'taskId',r."workTaskId",'idempotencyKey',r."idempotencyKey",
 'proposalId',r."proposalId",'decisionId',CASE WHEN r.kind<>'PROPOSE' THEN r.id END,'version',r.version::text,
 'nativeSimulatedTaskApplicabilityOnly',true,'affectsTaskProgress',false,'actorUserId',r."actorUserId",'actorEpoch',r."actorEpoch"::text,
 'action',r.kind,'basisHash',r."basisHash"::text)
$$;
CREATE FUNCTION public.native_workflow_sim_workspace(f uuid,g uuid,k uuid,u uuid,s uuid,e bigint,p uuid,d text,tv text,req uuid,proposal uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE y jsonb; x jsonb; source_id uuid; btext text; bhash text; v jsonb; pp jsonb; basis_current boolean:=false;
 hd public."NativeSimulatedTaskApplicabilityEvent"%ROWTYPE; prop public."NativeSimulatedTaskApplicabilityEvent"%ROWTYPE;
 dec public."NativeSimulatedTaskApplicabilityEvent"%ROWTYPE;
BEGIN
 y:=public.native_workflow_sim_scope(f,g,k,u,s,e,p);
 IF req IS NOT NULL AND req::text IS DISTINCT FROM y->>'sourceRequestId'
 THEN RAISE EXCEPTION 'Only the exact scoped simulated source may be inspected' USING ERRCODE='42501'; END IF;
 SELECT * INTO hd FROM public."NativeSimulatedTaskApplicabilityEvent" q WHERE q."conditionalPlanId"=(y->>'planId')::uuid AND q.kind='PROPOSE'
 ORDER BY version DESC LIMIT 1;
 SELECT * INTO prop FROM public."NativeSimulatedTaskApplicabilityEvent" q WHERE q."conditionalPlanId"=(y->>'planId')::uuid AND q.kind='PROPOSE'
  AND q.id=coalesce(proposal,hd.id);
 IF proposal IS NOT NULL AND prop.id IS NULL THEN RAISE EXCEPTION 'Unavailable scoped proposal' USING ERRCODE='42501'; END IF;
 IF req IS NOT NULL OR prop.id IS NOT NULL THEN
  x:=public.native_workflow_sim_source(y,d,tv);
  IF x IS NOT NULL THEN
   source_id:=(x->>'sourceReceiptId')::uuid;btext:=x::text;bhash:=encode(public.digest(convert_to(btext,'UTF8'),'sha256'),'hex');
  END IF;
 END IF;
 IF req IS NOT NULL THEN
  v:=jsonb_build_object('sourceRequestId',req,'sourceReceiptId',source_id,'basisHash',bhash,'basisJson',btext,
    'blocker',CASE WHEN source_id IS NULL THEN 'Current independently accepted simulated evidence is unavailable.' END);
 END IF;
 IF prop.id IS NOT NULL THEN
  SELECT * INTO dec FROM public."NativeSimulatedTaskApplicabilityEvent" q WHERE q."proposalId"=prop.id AND q.kind<>'PROPOSE' ORDER BY version DESC LIMIT 1;
  basis_current:=source_id IS NOT DISTINCT FROM prop."sourceReceiptId" AND bhash IS NOT DISTINCT FROM prop."basisHash"::text;
  pp:=(public.native_workflow_sim_projection(prop)-'kind')||jsonb_build_object('sourceReceiptId',prop."sourceReceiptId",
    'basisHash',prop."basisHash"::text,'basisJson',prop."basisJson",'isLatest',prop.id=hd.id,'basisCurrent',basis_current,'currentBasisJson',btext,
    'blocker',CASE WHEN NOT basis_current THEN 'The retained proposal no longer matches the current task or accepted simulated evidence.' END,
    'decision',CASE WHEN dec.id IS NOT NULL THEN public.native_workflow_sim_projection(dec) END);
 END IF;
 RETURN jsonb_build_object('nativeSimulatedTaskApplicabilityOnly',true,'affectsTaskProgress',false,'engagementId',g,'taskId',k,
  'taskRevision',y->>'taskRevision','taskTitle',y->>'taskTitle','condition',y->>'condition',
  'templateRevisionId',y->>'templateRevisionId','templateStepId',y->>'templateStepId','sourceRequestId',y->>'sourceRequestId',
  'latestProposalId',hd.id,'proposal',pp,'preview',v,
  'canPropose',y->>'actorMode'='PROPOSER' AND req IS NOT NULL AND source_id IS NOT NULL AND coalesce(hd.version,0)<1000,
  'canApprove',y->>'actorMode'='REVIEWER' AND prop.id IS NOT NULL AND prop.id=hd.id AND basis_current AND dec.id IS NULL,
  'canReturn',y->>'actorMode'='REVIEWER' AND prop.id IS NOT NULL AND dec.id IS NULL,
  'canRevoke',y->>'actorMode'='REVIEWER' AND prop.id IS NOT NULL AND dec.kind IS NOT DISTINCT FROM 'APPROVE');
END $$;

CREATE FUNCTION public.native_workflow_sim_history(f uuid,g uuid,k uuid,u uuid,s uuid,e bigint,p uuid,at_ timestamptz,ty text,point uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE y jsonb; response jsonb;
BEGIN
 IF num_nonnulls(at_,ty,point) NOT IN (0,3) OR (ty IS NOT NULL AND ty NOT IN ('PROPOSAL','DECISION'))
 THEN RAISE EXCEPTION 'Complete retained history cursor required' USING ERRCODE='22023'; END IF;
 y:=public.native_workflow_sim_scope(f,g,k,u,s,e,p);
 IF at_ IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public."NativeSimulatedTaskApplicabilityEvent" x
   WHERE x."conditionalPlanId"=(y->>'planId')::uuid AND x.id=point AND x."occurredAt"=at_
   AND ty=CASE WHEN x.kind='PROPOSE' THEN 'PROPOSAL' ELSE 'DECISION' END)
 THEN RAISE EXCEPTION 'Exact scoped history cursor is stale' USING ERRCODE='40001'; END IF;
 WITH data AS (
 SELECT x.*,n.records, CASE WHEN x.kind='PROPOSE' THEN 'PROPOSAL' ELSE 'DECISION' END record_type
 FROM public."NativeSimulatedTaskApplicabilityEvent" x CROSS JOIN LATERAL(SELECT CASE WHEN x.kind='PROPOSE' THEN 1 ELSE 0 END records)n
 WHERE x."conditionalPlanId"=(y->>'planId')::uuid AND (at_ IS NULL OR
  (x."occurredAt",n.records,x.id)<(at_,CASE WHEN ty='PROPOSAL' THEN 1 ELSE 0 END,point))
 ORDER BY x."occurredAt" DESC,n.records DESC,x.id DESC LIMIT 26
 ), numbered AS (SELECT data.*, row_number() OVER(ORDER BY "occurredAt" DESC,records DESC,id DESC) rn FROM data)
 SELECT jsonb_build_object('nativeSimulatedTaskApplicabilityOnly',true,'affectsTaskProgress',false,'engagementId',g,'taskId',k,
  'items',coalesce(jsonb_agg(jsonb_build_object('id',id,'recordType',record_type,'kind',kind,'proposalId',"proposalId",
   'version',version::text,'actorUserId',"actorUserId",'actorName',"actorName",'reason',reason,'basisHash',"basisHash"::text,
   'occurredAt',public.native_workflow_sim_time("occurredAt")) ORDER BY rn) FILTER(WHERE rn<=25),'[]'::jsonb),
  'hasMore',count(*)=26,'nextCursor',CASE WHEN count(*)=26 THEN
   (jsonb_agg(jsonb_build_object('occurredAt',public.native_workflow_sim_time("occurredAt"),'recordType',record_type,'id',id)) FILTER(WHERE rn=25))->0 END)
 INTO response FROM numbered;
 RETURN response;
END $$;
CREATE FUNCTION public.native_workflow_sim_receipt(f uuid,g uuid,k uuid,u uuid,s uuid,e bigint,p uuid,key uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE y jsonb; r public."NativeSimulatedTaskApplicabilityEvent"%ROWTYPE;
BEGIN
 y:=public.native_workflow_sim_scope(f,g,k,u,s,e,p);
 SELECT * INTO r FROM public."NativeSimulatedTaskApplicabilityEvent" x WHERE
  (x."conditionalPlanId",x."actorUserId",x."actorSessionId",x."actorEpoch",x."idempotencyKey")=((y->>'planId')::uuid,u,s,e,key);
 IF NOT FOUND THEN RAISE EXCEPTION 'Scoped actor receipt not found' USING ERRCODE='P0002'; END IF;
 RETURN public.native_workflow_sim_result(r);
END $$;
CREATE FUNCTION public.native_workflow_sim_command(f uuid,g uuid,k uuid,u uuid,s uuid,e bigint,p uuid,d text,tv text,a text,
 key uuid, source_id uuid, proposal uuid, expected uuid, expected_task bigint, submitted_hash text, why text, reviewed boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE y jsonb; proof jsonb; txt text; h text; fingerprint text;n bigint; id_out uuid:=gen_random_uuid();
 hd public."NativeSimulatedTaskApplicabilityEvent"%ROWTYPE; prop public."NativeSimulatedTaskApplicabilityEvent"%ROWTYPE;
 dec public."NativeSimulatedTaskApplicabilityEvent"%ROWTYPE; r public."NativeSimulatedTaskApplicabilityEvent"%ROWTYPE;
BEGIN
 IF reviewed IS DISTINCT FROM true OR key IS NULL OR a IS NULL OR a NOT IN ('PROPOSE','APPROVE','RETURN','REVOKE')
  OR expected_task IS NULL OR expected_task<1 OR submitted_hash IS NULL OR submitted_hash!~'^[a-f0-9]{64}$'
  OR why IS NULL OR length(why) NOT BETWEEN 1 AND 1000 OR why<>btrim(why)
  OR (a='PROPOSE' AND (source_id IS NULL OR proposal IS NOT NULL)) OR (a<>'PROPOSE' AND (source_id IS NOT NULL OR proposal IS NULL))
 THEN RAISE EXCEPTION 'Exact reviewed simulated applicability command required' USING ERRCODE='22023'; END IF;
 y:=public.native_workflow_sim_scope(f,g,k,u,s,e,p);
 IF (a='PROPOSE' AND y->>'actorMode'<>'PROPOSER') OR (a<>'PROPOSE' AND y->>'actorMode'<>'REVIEWER')
 THEN RAISE EXCEPTION 'Named independent authority required' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('task-sim-req:'||f::text||':'||u::text||':'||key::text,0));
 fingerprint:=public.native_manual_procedure_hash(jsonb_build_array('native-task-sim-command-v1',f,g,k,p,u,s,e,a,key,source_id,
  proposal,expected,expected_task,submitted_hash,why));
 SELECT * INTO r FROM public."NativeSimulatedTaskApplicabilityEvent" x WHERE (x."firmId",x."actorUserId",x."idempotencyKey")=(f,u,key);
 IF FOUND THEN
  IF r."requestDigest"::text IS DISTINCT FROM fingerprint OR r."conditionalPlanId"::text IS DISTINCT FROM y->>'planId'
   THEN RAISE EXCEPTION 'Different retained reviewed payload' USING ERRCODE='23505'; END IF;
  RETURN public.native_workflow_sim_result(r);
 END IF;
 IF expected_task::text IS DISTINCT FROM y->>'taskRevision' THEN RAISE EXCEPTION 'Task revision changed' USING ERRCODE='40001'; END IF;
 SELECT * INTO hd FROM public."NativeSimulatedTaskApplicabilityEvent" x WHERE x."conditionalPlanId"=(y->>'planId')::uuid AND x.kind='PROPOSE'
 ORDER BY x.version DESC LIMIT 1;
 IF a IN ('PROPOSE','APPROVE') THEN
  proof:=public.native_workflow_sim_source(y,d,tv);
  IF proof IS NULL THEN RAISE EXCEPTION 'Current independently accepted simulated evidence is required' USING ERRCODE='23514'; END IF;
  txt:=proof::text;h:=encode(public.digest(convert_to(txt,'UTF8'),'sha256'),'hex');
  IF h IS DISTINCT FROM submitted_hash THEN RAISE EXCEPTION 'The exact reviewed source changed' USING ERRCODE='40001'; END IF;
 END IF;
 IF a='PROPOSE' THEN
  IF expected IS DISTINCT FROM hd.id OR source_id::text IS DISTINCT FROM proof->>'sourceReceiptId'
   THEN RAISE EXCEPTION 'Current proposal or accepted receipt changed' USING ERRCODE='40001'; END IF;
  proposal:=id_out;n:=coalesce(hd.version,0)+1;
  IF n>1000 THEN RAISE EXCEPTION 'Bounded simulated applicability history reached' USING ERRCODE='23514'; END IF;
 ELSE
  SELECT * INTO prop FROM public."NativeSimulatedTaskApplicabilityEvent" x WHERE x."conditionalPlanId"=(y->>'planId')::uuid
   AND x.id=proposal AND x.kind='PROPOSE' AND x."actorUserId"<>u;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unavailable independent proposal' USING ERRCODE='42501'; END IF;
  SELECT * INTO dec FROM public."NativeSimulatedTaskApplicabilityEvent" x WHERE x."proposalId"=prop.id AND kind<>'PROPOSE'
   ORDER BY x.version DESC LIMIT 1;
  IF expected IS DISTINCT FROM dec.id OR prop."basisHash"::text IS DISTINCT FROM submitted_hash
   THEN RAISE EXCEPTION 'Reviewed proposal or decision changed' USING ERRCODE='40001'; END IF;
  IF (a='REVOKE' AND dec.kind IS DISTINCT FROM 'APPROVE') OR (a<>'REVOKE' AND dec.id IS NOT NULL)
   THEN RAISE EXCEPTION 'Only a retained approval can be revoked, or an undecided proposal returned or approved' USING ERRCODE='23514'; END IF;
  IF a='APPROVE' AND (prop.id IS DISTINCT FROM hd.id OR prop."sourceReceiptId"::text IS DISTINCT FROM proof->>'sourceReceiptId')
   THEN RAISE EXCEPTION 'Only the latest proposal with current accepted source may be approved' USING ERRCODE='40001'; END IF;
  source_id:=prop."sourceReceiptId";txt:=prop."basisJson";n:=coalesce(dec.version,0)+1;
 END IF;
 PERFORM public.native_workflow_sim_session(u,s,e,clock_timestamp());
 IF (public.native_workflow_sim_manager(f,(y->>'clientId')::uuid,g,u,clock_timestamp())-'actorName') IS DISTINCT FROM ((y->'manager')-'actorName'::text) THEN
  RAISE EXCEPTION 'Current manager authority changed' USING ERRCODE='42501'; END IF;
 IF a IN ('PROPOSE','APPROVE') AND proof IS DISTINCT FROM public.native_workflow_sim_source(y,d,tv)
 THEN RAISE EXCEPTION 'Reviewed applicability basis changed' USING ERRCODE='40001'; END IF;
 INSERT INTO public."NativeSimulatedTaskApplicabilityEvent"(id,"firmId","clientId","engagementId","workTaskId","conditionalPlanId",
  "proposalId","previousDecisionId","sourceReceiptId",kind,version,"taskRevision","basisHash","basisJson",reason,"idempotencyKey","requestDigest",
  "actorUserId","actorName","actorSessionId","actorEpoch")
 VALUES (id_out,f,(y->>'clientId')::uuid,g,k,(y->>'planId')::uuid,proposal,dec.id,source_id,a,n,expected_task,
 submitted_hash,txt,why,key,fingerprint,u,y->'manager'->>'actorName',s,e) RETURNING * INTO r;
 RETURN public.native_workflow_sim_result(r);
END $$;

REVOKE ALL ON FUNCTION public.native_workflow_sim_revoke_lock(),public.native_workflow_sim_admin(uuid,uuid,timestamptz),
 public.native_workflow_sim_manager(uuid,uuid,uuid,uuid,timestamptz),public.native_workflow_sim_session(uuid,uuid,bigint,timestamptz),
 public.native_workflow_sim_compile_gate(uuid,uuid,uuid,uuid,uuid,uuid),public.native_workflow_sim_link(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid,uuid,text),
 public.native_workflow_sim_scope(uuid,uuid,uuid,uuid,uuid,bigint,uuid),public.native_workflow_sim_source(jsonb,text,text),public.native_workflow_sim_time(timestamptz),
 public.native_workflow_sim_projection(public."NativeSimulatedTaskApplicabilityEvent"),public.native_workflow_sim_result(public."NativeSimulatedTaskApplicabilityEvent"),
 public.native_workflow_sim_workspace(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,text,uuid,uuid),
 public.native_workflow_sim_history(uuid,uuid,uuid,uuid,uuid,bigint,uuid,timestamptz,text,uuid),
 public.native_workflow_sim_receipt(uuid,uuid,uuid,uuid,uuid,bigint,uuid,uuid),
 public.native_workflow_sim_command(uuid,uuid,uuid,uuid,uuid,bigint,uuid,text,text,text,uuid,uuid,uuid,uuid,bigint,text,text,boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION validate_task_plan_item() RETURNS trigger LANGUAGE plpgsql AS $guard$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "WorkflowTaskPlanReceipt" h
    JOIN "WorkflowTemplateStep" s ON (s."firmId", s."templateRevisionId", s.id) = (h."firmId", h."templateRevisionId", NEW."templateStepId")
    JOIN "WorkflowTaskBinding" b ON (b."firmId", b."clientId", b."engagementId", b.id, b."workTaskId") =
      (h."firmId", h."clientId", h."engagementId", NEW."workflowTaskBindingId", NEW."workTaskId")
    JOIN "WorkTask" w ON (w."firmId", w."clientId", w."engagementId", w.id) =
      (h."firmId", h."clientId", h."engagementId", NEW."workTaskId")
    WHERE h.id = NEW."receiptId" AND NEW.ordinal <= h."taskCount"
      AND NEW.ordinal = 1 + (SELECT count(*) FROM "WorkflowTemplateStep" earlier
        WHERE (earlier."firmId", earlier."templateRevisionId") = (s."firmId", s."templateRevisionId")
        AND (earlier."sortOrder", earlier."stableKey") < (s."sortOrder", s."stableKey"))
      AND (s."applicabilityCondition" IS NULL OR (NOT h."pbcDraftsDeferred" AND h."taskCount"=1
        AND NEW.ordinal=1 AND s."requiredTask" AND nullif(btrim(s."applicabilityCondition"),'') IS NOT NULL))
      AND s."pbcRequestReference" IS NULL
      AND (
        (NOT h."pbcDraftsDeferred" AND s."pbcObjective" IS NULL AND s."pbcEntityScope" IS NULL
          AND s."pbcArea" IS NULL AND s."pbcControlTotals" IS NULL AND s."pbcRequestedFormat" IS NULL
          AND s."pbcAcceptanceCriteria" IS NULL AND s."pbcConfidentiality" IS NULL)
        OR (h."pbcDraftsDeferred" AND h."taskCount"=1 AND NEW.ordinal=1 AND s."requiredTask"
          AND h."milestonePlanId" IS NOT NULL AND s."dueDateOffsetDays" IS NOT NULL
          AND w."dueDate" BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'
          AND s."pbcObjective" IS NOT NULL AND s."pbcEntityScope" IS NOT NULL AND s."pbcArea" IS NOT NULL
          AND s."pbcRequestedFormat" IS NOT NULL AND s."pbcAcceptanceCriteria" IS NOT NULL AND s."pbcConfidentiality" IS NOT NULL)
      )
      AND b.revision = 1 AND b.generation = 1 AND b."assignmentSource" = 'TEMPLATE'
      AND b."sourceKey" = 'TEMPLATE:' || replace(s."templateRevisionId"::text, '-', '') || ':' || s."stableKey"
      AND b."createdByUserId" = h."createdByUserId" AND b."createdAt" = w."createdAt" AND w.title = s.title
      AND w.status = 'IN_PROGRESS' AND w."assigneeUserId" = b."assigneeUserIdSnapshot"
      AND b.ordinal = s."sortOrder" AND b.phase = s.phase AND b."requiredTask" = s."requiredTask"
      AND b."assignedRole" IS NOT DISTINCT FROM s."suggestedStaffingLevel"
      AND b."plannedEffortMinutes" IS NOT DISTINCT FROM s."estimatedEffortMinutes"
      AND b."dueDatePolicy" = CASE WHEN s."dueDateOffsetDays" IS NULL THEN 'MANUAL' ELSE 'TEMPLATE_OFFSET' END
      AND w."dueDate" IS NOT DISTINCT FROM (h."scheduleBasisDate" + s."dueDateOffsetDays")
      AND w."mappingVersionId" IS NULL AND w."fsliCode" IS NULL
      AND EXISTS (SELECT 1 FROM "WorkflowTaskActivity" a WHERE a."workflowTaskBindingId" = b.id
        AND a."workTaskId" = w.id AND a."actorUserId" = h."createdByUserId" AND a.kind = 'TASK_CREATED'
        AND a."taskRevision" = 1 AND a."occurredAt" = b."createdAt")
  ) THEN RAISE EXCEPTION 'A task plan item needs its exact published step, task, binding and creation' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
$guard$;

-- The plan item precedes its protected conditional link. Validate the link at
-- commit so neither a missing link nor an earlier receipt can authorize creation.
CREATE FUNCTION public.require_simulated_conditional_plan_item() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  l public."NativeSimulatedConditionalTaskPlan"%ROWTYPE;
  pin jsonb;
  txid text := (pg_current_xact_id()::text::numeric % 4294967296)::text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public."WorkflowTemplateStep" s
    WHERE (s."firmId",s."templateRevisionId",s.id)=(NEW."firmId",NEW."templateRevisionId",NEW."templateStepId")
      AND s."applicabilityCondition" IS NOT NULL) THEN RETURN NULL; END IF;
  SELECT p.* INTO l
  FROM public."NativeSimulatedConditionalTaskPlan" p
  JOIN public."WorkflowTaskPlanReceipt" h
    ON (h."firmId",h."clientId",h."engagementId",h.id,h."templateRevisionId",h."executionInputDigest",h."createdByUserId")
       = (p."firmId",p."clientId",p."engagementId",p."receiptId",p."templateRevisionId",p."executionInputDigest",p."actorUserId")
  WHERE (p."firmId",p."clientId",p."engagementId",p."receiptId",p."templateRevisionId",p."templateStepId",p."bindingId",p."workTaskId",p."itemOrdinal")
      = (NEW."firmId",NEW."clientId",NEW."engagementId",NEW."receiptId",NEW."templateRevisionId",NEW."templateStepId",
         NEW."workflowTaskBindingId",NEW."workTaskId",NEW.ordinal)
    AND h."taskCount"=1 AND NOT h."pbcDraftsDeferred" AND h.xmin::text=txid AND p.xmin::text=txid;
  IF l.id IS NULL THEN
    RAISE EXCEPTION 'Conditional item needs its exact same-transaction simulation pin' USING ERRCODE='23514';
  END IF;
  PERFORM public.native_workflow_sim_session(l."actorUserId",l."actorSessionId",l."actorEpoch",clock_timestamp());
  pin := public.native_workflow_sim_compile_gate(l."firmId",l."clientId",l."engagementId",l."actorUserId",l."templateRevisionId",l."transferPolicyId");
  IF pin IS NULL OR pin->>'policyId' IS DISTINCT FROM l."policyId"::text
    OR pin->>'templateStepId' IS DISTINCT FROM l."templateStepId"::text THEN
    RAISE EXCEPTION 'Current exact conditional compile authority required' USING ERRCODE='40001';
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.require_simulated_conditional_plan_item() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER task_plan_require_conditional_simulation
AFTER INSERT ON public."WorkflowTaskPlanReceiptItem"
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.require_simulated_conditional_plan_item();
COMMIT;

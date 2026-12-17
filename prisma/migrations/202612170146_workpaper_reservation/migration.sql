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
 'NATIVE_CREDIT_APPROVE','NATIVE_OPEN_ITEM_ALLOCATE_PREPARE','NATIVE_OPEN_ITEM_ALLOCATE_REVIEW','NATIVE_MANUAL_SETTLEMENT_DRAFT','NATIVE_LEDGER_CAPTURE','WORKPAPER_RESERVE','WORKPAPER_RESERVE_BREAK'
));
ALTER TABLE "WorkpaperCommand" ADD COLUMN "actorSessionId" uuid;

CREATE TABLE "WorkpaperReservation" (
 id uuid PRIMARY KEY,
 "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL,
 "workpaperId" uuid NOT NULL REFERENCES "RetainedWorkpaperContent"("workpaperId") ON DELETE RESTRICT ON UPDATE NO ACTION,
 "holderUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "holderSessionId" uuid NOT NULL, "holderEpoch" bigint NOT NULL CHECK ("holderEpoch">=0),
 "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT workpaper_reservation_exact_scope_key UNIQUE(id,"firmId","clientId","engagementId","workpaperId"),
 FOREIGN KEY ("firmId","clientId","engagementId") REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT ON UPDATE NO ACTION
);
CREATE INDEX workpaper_reservation_scope_history_idx ON "WorkpaperReservation"("firmId","clientId","engagementId","workpaperId","createdAt");

CREATE TABLE "WorkpaperReservationRelease" (
 "reservationId" uuid PRIMARY KEY,
 "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL,
 "workpaperId" uuid NOT NULL,
 "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 "actorSessionId" uuid NOT NULL, "actorEpoch" bigint NOT NULL CHECK ("actorEpoch">=0),
 "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT workpaper_reservation_release_scope_key UNIQUE("reservationId","firmId","clientId","engagementId","workpaperId"),
 CONSTRAINT workpaper_reservation_release_scope_fkey
  FOREIGN KEY ("reservationId","firmId","clientId","engagementId","workpaperId")
  REFERENCES "WorkpaperReservation"(id,"firmId","clientId","engagementId","workpaperId") ON DELETE RESTRICT ON UPDATE NO ACTION
);

-- All entry points acquire the existing period-work locks in the same order.
-- Volatile read-committed checks after the locks see a concurrently committed reservation or write.
CREATE FUNCTION lock_workpaper_reservation_context(f uuid,c uuid,g uuid,w uuid,u uuid,s uuid,epoch_text text,op text)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE actor_role text; seat text; active_state text; client_state text; revoked timestamp; session_created timestamp;
        required text[]; perm text; t timestamptz; active_res uuid; active_holder uuid; active_epoch bigint;
BEGIN
 IF current_setting('transaction_isolation') <> 'read committed' OR
    op IS NULL OR op NOT IN ('RESERVE','RELEASE','WRITE') OR
    epoch_text IS NULL OR epoch_text !~ '^(0|[1-9][0-9]{0,18})$'
 THEN RAISE EXCEPTION 'A current locked workpaper context is required' USING ERRCODE='23514'; END IF;
 PERFORM id FROM public."Firm" WHERE id=f FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Workpaper scope denied' USING ERRCODE='42501'; END IF;
 SELECT x.status INTO client_state FROM public."Client" x WHERE x.id=c AND x."firmId"=f FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Workpaper scope denied' USING ERRCODE='42501'; END IF;
 SELECT x.state INTO active_state FROM public."Engagement" x WHERE (x."firmId",x."clientId",x.id)=(f,c,g) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Workpaper scope denied' USING ERRCODE='42501'; END IF;
 SELECT x.role INTO actor_role FROM public."User" x WHERE x.id=u AND x.active FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Workpaper scope denied' USING ERRCODE='42501'; END IF;
 SELECT q."createdAt" INTO session_created FROM public."StaffSession" q
 WHERE (q.id,q."userId")=(s,u) AND q."revokedAt" IS NULL AND q."expiresAt">clock_timestamp() AT TIME ZONE 'UTC' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Workpaper session unavailable' USING ERRCODE='42501'; END IF;
 SELECT max("revokedBefore") INTO revoked FROM public."IdentitySessionRevocation" WHERE "userId"=u;
 IF (revoked IS NOT NULL AND session_created<revoked)
 OR coalesce(floor(extract(epoch FROM revoked)*1000)::bigint,0)::text IS DISTINCT FROM epoch_text
 THEN RAISE EXCEPTION 'Workpaper session unavailable' USING ERRCODE='42501'; END IF;
 SELECT m.role INTO seat FROM public."Membership" m WHERE (m."firmId",m."clientId",m."engagementId",m."userId")=(f,c,g,u) FOR SHARE;
 IF actor_role NOT IN ('PREPARER','REVIEWER','APPROVER','BILLING') OR seat IS NULL OR seat NOT IN ('PREPARER','REVIEWER','APPROVER')
 THEN RAISE EXCEPTION 'Workpaper seat denied' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS (SELECT FROM public."RetainedWorkpaperContent" d
 JOIN public."RetainedWorkpaper" p ON p.id=d."workpaperId"
 JOIN public."RetainedAuditProcedure" q ON q.id=p."procedureId"
 WHERE p.id=w AND (q."firmId",q."clientId",q."engagementId")=(f,c,g))
 THEN RAISE EXCEPTION 'Workpaper scope denied' USING ERRCODE='42501'; END IF;

 SELECT a.id,a."holderUserId",a."holderEpoch" INTO active_res,active_holder,active_epoch
 FROM public."WorkpaperReservation" a
 WHERE (a."firmId",a."clientId",a."engagementId",a."workpaperId")=(f,c,g,w)
 AND NOT EXISTS (SELECT FROM public."WorkpaperReservationRelease" r WHERE r."reservationId"=a.id);
 required:=ARRAY['ENGAGEMENT_READ']::text[];
 IF op IN ('RESERVE','WRITE') THEN required:=array_append(required,'FIELDWORK_WRITE'); END IF;
 IF op='RESERVE' THEN required:=array_append(required,'WORKPAPER_RESERVE'); END IF;
 IF op='RELEASE' AND active_holder IS DISTINCT FROM u THEN
  IF actor_role<>'APPROVER' OR seat<>'APPROVER' THEN
   RAISE EXCEPTION 'Workpaper break denied' USING ERRCODE='42501'; END IF;
  required:=required||ARRAY['WORKPAPER_RESERVE_BREAK','REVIEW_RESOLVE']::text[];
 END IF;
 t:=clock_timestamp();
 FOREACH perm IN ARRAY required LOOP
  PERFORM a.id FROM public."RoleGrant" a WHERE (a."firmId",a."userId",a.capability)=(f,u,perm)
   AND (a."clientId" IS NULL OR a."clientId"=c) AND (a."engagementId" IS NULL OR a."engagementId"=g)
   AND a."grantedAt"<=t AT TIME ZONE 'UTC' AND a."revokedAt" IS NULL
   AND (a."expiresAt" IS NULL OR a."expiresAt">t AT TIME ZONE 'UTC') ORDER BY a.id LIMIT 1 FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Workpaper action denied' USING ERRCODE='42501'; END IF;
 END LOOP;
 IF op='RELEASE' THEN RETURN; END IF;
 IF active_state NOT IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION') OR client_state='ARCHIVED'
 OR EXISTS (SELECT FROM public."EngagementHold" h WHERE (h."firmId",h."clientId",h."engagementId")=(f,c,g) AND h."releasedAt" IS NULL)
 OR EXISTS (SELECT FROM public."WorkpaperCommand" z WHERE z."workpaperId"=w AND z.action='SUBMIT')
 OR NOT EXISTS (SELECT FROM public."RetainedWorkpaperContent" d JOIN public."RetainedWorkpaper" p ON p.id=d."workpaperId"
 JOIN public."CurrentAuditProcedure" q ON q.id=p."procedureId" AND (q."firmId",q."clientId",q."engagementId")=(f,c,g)
 WHERE p.id=w AND d.record->>'status'='WORKING' AND q.status IN ('PLANNED','IN_PROGRESS','CHANGES_REQUIRED'))
 THEN RAISE EXCEPTION 'Workpaper is not open for editing' USING ERRCODE='23514'; END IF;

 IF active_res IS NOT NULL AND (op='RESERVE' OR active_holder IS DISTINCT FROM u OR active_epoch::text IS DISTINCT FROM epoch_text)
 THEN RAISE EXCEPTION 'Workpaper is already reserved' USING ERRCODE='55P03'; END IF;
END $$;

CREATE FUNCTION validate_workpaper_reservation_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM public.lock_workpaper_reservation_context(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."workpaperId",
  NEW."holderUserId",NEW."holderSessionId",NEW."holderEpoch"::text,'RESERVE');
 NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;

CREATE FUNCTION validate_workpaper_reservation_release() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM public.lock_workpaper_reservation_context(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."workpaperId",
  NEW."actorUserId",NEW."actorSessionId",NEW."actorEpoch"::text,'RELEASE');
 IF NOT EXISTS(SELECT FROM public."WorkpaperReservation" a WHERE
  (a.id,a."firmId",a."clientId",a."engagementId",a."workpaperId")=
  (NEW."reservationId",NEW."firmId",NEW."clientId",NEW."engagementId",NEW."workpaperId")
  AND NOT EXISTS(SELECT FROM public."WorkpaperReservationRelease" r WHERE r."reservationId"=a.id))
 THEN RAISE EXCEPTION 'Workpaper reservation is no longer active' USING ERRCODE='55P03'; END IF;
 NEW."createdAt":=clock_timestamp();
 RETURN NEW;
END $$;

CREATE FUNCTION guard_reserved_workpaper_command() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE c uuid; g uuid;
BEGIN
 SELECT q."clientId",q."engagementId" INTO c,g
 FROM public."RetainedWorkpaper" p JOIN public."RetainedAuditProcedure" q ON q.id=p."procedureId"
 WHERE p.id=NEW."workpaperId" AND q."firmId"=NEW."firmId";
 IF NOT FOUND THEN RAISE EXCEPTION 'Workpaper scope denied' USING ERRCODE='42501'; END IF;
 PERFORM public.lock_workpaper_reservation_context(NEW."firmId",c,g,NEW."workpaperId",
  NEW."actorId",NEW."actorSessionId",NEW."actorEpoch",'WRITE');
 RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.lock_workpaper_reservation_context(uuid,uuid,uuid,uuid,uuid,uuid,text,text),
 public.validate_workpaper_reservation_insert(),public.validate_workpaper_reservation_release(),public.guard_reserved_workpaper_command() FROM PUBLIC;
CREATE TRIGGER validate_workpaper_reservation BEFORE INSERT ON "WorkpaperReservation"
 FOR EACH ROW EXECUTE FUNCTION public.validate_workpaper_reservation_insert();
CREATE TRIGGER validate_workpaper_reservation_release BEFORE INSERT ON "WorkpaperReservationRelease"
 FOR EACH ROW EXECUTE FUNCTION public.validate_workpaper_reservation_release();
CREATE TRIGGER guard_reserved_workpaper_command BEFORE INSERT ON "WorkpaperCommand"
 FOR EACH ROW EXECUTE FUNCTION public.guard_reserved_workpaper_command();
CREATE TRIGGER retain_workpaper_reservation BEFORE UPDATE OR DELETE OR TRUNCATE ON "WorkpaperReservation"
 FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_transition_mutation();
CREATE TRIGGER retain_workpaper_reservation_release BEFORE UPDATE OR DELETE OR TRUNCATE ON "WorkpaperReservationRelease"
 FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_transition_mutation();
COMMIT;

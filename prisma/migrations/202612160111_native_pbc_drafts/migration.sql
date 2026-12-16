-- Native staff-only unsent PBC origin. Not a client request, delivery, or acceptance.
CREATE TABLE "NativePbcDraft" (
  "id" uuid PRIMARY KEY CHECK ("id" <> '00000000-0000-0000-0000-000000000000'),
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL,
  "clientMembershipId" uuid NOT NULL, "clientOwnerUserId" uuid NOT NULL,
  "createdByUserId" uuid NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "firmOwnerUserId" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000'
    REFERENCES "User"("id") ON DELETE RESTRICT,
  "reviewerUserId" uuid NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "requestId" uuid NOT NULL CHECK ("requestId" <> '00000000-0000-0000-0000-000000000000'),
  "actorEpoch" bigint NOT NULL CHECK ("actorEpoch" >= 0),
  "reviewBasis" varchar(64) NOT NULL CHECK ("reviewBasis" ~ '^[0-9a-f]{64}$'),
  "periodStart" date NOT NULL DEFAULT DATE '0001-01-01',
  "periodEnd" date NOT NULL DEFAULT DATE '0001-01-01',
  "dueDate" date NOT NULL CHECK ("dueDate" BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  "objective" text NOT NULL CHECK (length("objective") BETWEEN 1 AND 2000),
  "entityScope" text NOT NULL CHECK (length("entityScope") BETWEEN 1 AND 500),
  "area" text NOT NULL CHECK (length("area") BETWEEN 1 AND 200),
  "requestedFormat" text NOT NULL CHECK (length("requestedFormat") BETWEEN 1 AND 200),
  "controlTotals" text NOT NULL DEFAULT '' CHECK (length("controlTotals") <= 2000),
  "confidentiality" text NOT NULL CHECK (length("confidentiality") BETWEEN 1 AND 100),
  "acceptanceCriteria" text NOT NULL CHECK (length("acceptanceCriteria") BETWEEN 1 AND 4000),
  "state" text NOT NULL DEFAULT 'DRAFT' CHECK ("state" = 'DRAFT'),
  "revision" bigint NOT NULL DEFAULT 1 CHECK ("revision" = 1),
  "contentHash" varchar(64) NOT NULL DEFAULT '' CHECK ("contentHash" ~ '^[0-9a-f]{64}$'),
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT "NativePbcDraft_exact_scope_key" UNIQUE ("firmId","clientId","engagementId","id"),
  CONSTRAINT "NativePbcDraft_actor_request_key" UNIQUE ("firmId","createdByUserId","requestId"),
  CONSTRAINT "NativePbcDraft_engagement_fkey" FOREIGN KEY ("firmId","clientId","engagementId") REFERENCES "Engagement"("firmId","clientId","id") ON DELETE RESTRICT,
  CONSTRAINT "NativePbcDraft_portal_scope_fkey" FOREIGN KEY ("firmId","clientId","engagementId","clientMembershipId")
    REFERENCES "PortalMembership"("firmId","clientId","engagementId","id") ON DELETE RESTRICT,
  CONSTRAINT "NativePbcDraft_portal_owner_fkey" FOREIGN KEY ("clientOwnerUserId","clientMembershipId")
    REFERENCES "PortalMembership"("portalUserId","id") ON DELETE RESTRICT,
  CHECK ("createdByUserId"="firmOwnerUserId" AND "reviewerUserId"<>"createdByUserId"
    AND "clientOwnerUserId"<>"createdByUserId" AND "clientOwnerUserId"<>"reviewerUserId"),
  CHECK ("periodStart" BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'
    AND "periodEnd" BETWEEN "periodStart" AND DATE '9999-12-31')
);
CREATE INDEX "NativePbcDraft_scope_history_idx" ON "NativePbcDraft" ("firmId","clientId","engagementId","createdAt" DESC,"id" DESC);
CREATE TABLE "NativePbcDraftCommunication" (
  "draftId" uuid PRIMARY KEY, "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL,
  "authorUserId" uuid NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "kind" text NOT NULL CHECK ("kind" = 'REQUEST'),
  "revision" bigint NOT NULL CHECK ("revision" = 1),
  "body" text NOT NULL CHECK (length("body") BETWEEN 1 AND 2000),
  "createdAt" timestamptz(6) NOT NULL,
  CONSTRAINT "NativePbcDraftCommunication_exact_draft_fkey" FOREIGN KEY ("firmId","clientId","engagementId","draftId")
    REFERENCES "NativePbcDraft"("firmId","clientId","engagementId","id") ON DELETE RESTRICT
);

CREATE FUNCTION native_pbc_draft_prepare() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE active_engagement public."Engagement"%ROWTYPE;
        at_time timestamptz := clock_timestamp();
BEGIN
 -- Only current nonclosed callers can retain a draft; locks are validation-only.
 SELECT e.* INTO active_engagement
 FROM public."Engagement" e JOIN public."Client" c ON (c."firmId",c.id)=(e."firmId",e."clientId")
 WHERE (e."firmId",e."clientId",e.id)=(NEW."firmId",NEW."clientId",NEW."engagementId")
   AND e.state IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW','PARTNER_APPROVAL')
   AND c.status='ACTIVE' AND e."periodStart" IS NOT NULL AND e."periodEnd" IS NOT NULL
   AND e."serviceRoute"=NEW."entityScope"
   AND EXISTS (SELECT 1 FROM public."ClientPortalIntent" i
     WHERE (i."firmId",i."clientId",i."activatedEngagementId")=(e."firmId",e."clientId",e.id))
   AND EXISTS (SELECT 1 FROM public."EngagementActivation" a
     WHERE (a."firmId",a."clientId",a."engagementId")=(e."firmId",e."clientId",e.id))
   AND NOT EXISTS (SELECT 1 FROM public."EngagementHold" h WHERE h."firmId"=e."firmId" AND h."clientId"=e."clientId"
     AND h."engagementId"=e.id AND h."releasedAt" IS NULL)
 FOR SHARE OF e,c;
 IF NOT FOUND THEN RAISE EXCEPTION 'native PBC draft needs an exact active engagement and period' USING ERRCODE='23514'; END IF;
 -- Draft and retained evidence identities remain separate. Never resolve one as the other.
 IF EXISTS (SELECT 1 FROM public."RetainedPbcRequest" r WHERE r.id=NEW.id) THEN
   RAISE EXCEPTION 'native PBC draft identity is already retained' USING ERRCODE='23514';
 END IF;
 PERFORM m.id FROM public."PortalMembership" m JOIN public."PortalUser" u ON u.id=m."portalUserId"
 WHERE (m."firmId",m."clientId",m."engagementId",m.id,m."portalUserId")
   =(NEW."firmId",NEW."clientId",NEW."engagementId",NEW."clientMembershipId",NEW."clientOwnerUserId")
   AND m."revokedAt" IS NULL AND m."releasedAt" IS NULL AND m."archivedAt" IS NULL AND m."advanceClearedAt"<=at_time
   AND u.active AND NOT u."mustChangePassword" FOR SHARE OF m,u;
 IF NOT FOUND THEN RAISE EXCEPTION 'native PBC draft needs an exact active portal owner' USING ERRCODE='23514'; END IF;
 PERFORM u.id FROM public."User" u
 JOIN public."Membership" m ON m."userId"=u.id
 JOIN public."RoleGrant" g ON g."userId"=u.id
 WHERE u.id=NEW."createdByUserId" AND u.active AND u.role IN ('PREPARER','REVIEWER','APPROVER')
   AND (m."firmId",m."clientId",m."engagementId")=(NEW."firmId",NEW."clientId",NEW."engagementId")
   AND m.role=u.role
   AND g.capability='FIELDWORK_WRITE' AND g."firmId"=NEW."firmId"
   AND (g."clientId"=NEW."clientId" OR (g."clientId" IS NULL AND g."engagementId" IS NULL))
   AND (g."engagementId" IS NULL OR g."engagementId"=NEW."engagementId")
   AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
 ORDER BY g.id LIMIT 1 FOR SHARE OF u,m,g;
 IF NOT FOUND THEN RAISE EXCEPTION 'native PBC draft needs a current scoped work creator' USING ERRCODE='23514'; END IF;
 PERFORM u.id FROM public."User" u
 JOIN public."Membership" m ON m."userId"=u.id
 JOIN public."RoleGrant" g ON g."userId"=u.id
 WHERE u.id=NEW."reviewerUserId" AND u.active AND u.id<>NEW."createdByUserId" AND u.role IN ('REVIEWER','APPROVER')
   AND (m."firmId",m."clientId",m."engagementId")=(NEW."firmId",NEW."clientId",NEW."engagementId")
   AND m.role=u.role
   AND g.capability='REVIEW_RESOLVE' AND g."firmId"=NEW."firmId"
   AND (g."clientId"=NEW."clientId" OR (g."clientId" IS NULL AND g."engagementId" IS NULL))
   AND (g."engagementId" IS NULL OR g."engagementId"=NEW."engagementId")
   AND g."grantedAt"<=at_time AND g."revokedAt" IS NULL AND (g."expiresAt" IS NULL OR g."expiresAt">at_time)
 ORDER BY g.id LIMIT 1 FOR SHARE OF u,m,g;
 IF NOT FOUND THEN RAISE EXCEPTION 'native PBC draft needs a current independent scoped reviewer' USING ERRCODE='23514'; END IF;
 NEW."periodStart" := active_engagement."periodStart";
 NEW."periodEnd" := active_engagement."periodEnd";
 NEW."firmOwnerUserId" := NEW."createdByUserId";
 NEW."createdAt" := at_time;
 NEW."objective" := btrim(NEW."objective"); NEW."entityScope" := btrim(NEW."entityScope");
 NEW."area" := btrim(NEW."area"); NEW."requestedFormat" := btrim(NEW."requestedFormat");
 NEW."controlTotals" := btrim(NEW."controlTotals"); NEW."confidentiality" := btrim(NEW."confidentiality");
 NEW."acceptanceCriteria" := btrim(NEW."acceptanceCriteria");
 NEW."contentHash" := encode(public.digest(convert_to(jsonb_build_array(
   'native-pbc-draft.v1',NEW."firmId",NEW."clientId",NEW."engagementId",NEW."clientMembershipId",NEW."clientOwnerUserId",
   NEW."createdByUserId",NEW."reviewerUserId",NEW."requestId",NEW."actorEpoch"::text,NEW."reviewBasis",
   to_char(NEW."periodStart",'YYYY-MM-DD'),to_char(NEW."periodEnd",'YYYY-MM-DD'),to_char(NEW."dueDate",'YYYY-MM-DD'),
   NEW."objective",NEW."entityScope",NEW."area",NEW."requestedFormat",NEW."controlTotals",NEW."confidentiality",NEW."acceptanceCriteria"
 )::text,'UTF8'),'sha256'),'hex');
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION native_pbc_draft_prepare() FROM PUBLIC;
CREATE TRIGGER "NativePbcDraft_prepare" BEFORE INSERT ON "NativePbcDraft"
 FOR EACH ROW EXECUTE FUNCTION native_pbc_draft_prepare();

CREATE FUNCTION native_pbc_draft_write_origin() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  -- No side effects in BEFORE INSERT: a skipped receipt must not create an origin.
  INSERT INTO public."NativePbcDraftCommunication"
    ("draftId","firmId","clientId","engagementId","authorUserId","kind","revision","body","createdAt")
  VALUES (NEW.id,NEW."firmId",NEW."clientId",NEW."engagementId",NEW."createdByUserId",'REQUEST',1,NEW."objective",NEW."createdAt");
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION native_pbc_draft_write_origin() FROM PUBLIC;
CREATE TRIGGER "NativePbcDraft_write_origin" AFTER INSERT ON "NativePbcDraft"
 FOR EACH ROW EXECUTE FUNCTION native_pbc_draft_write_origin();

CREATE TRIGGER "NativePbcDraft_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativePbcDraft"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER "NativePbcDraftCommunication_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativePbcDraftCommunication"
 FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
REVOKE ALL ON TABLE "NativePbcDraft","NativePbcDraftCommunication" FROM PUBLIC;

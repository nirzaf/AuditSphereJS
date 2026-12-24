-- A client who comes back for another year or another service accepts a new proposal, pays a new advance and gets
-- a new engagement. The portal record was unique per client and bound to the first engagement for good, so the
-- second engagement never had one: its work and the client's portal stayed blocked. Each accepted proposal now has
-- its own record. The database functions that read it already ask for the record of the exact engagement.
DROP INDEX "ClientPortalIntent_client_key";
CREATE UNIQUE INDEX "ClientPortalIntent_proposal_key" ON "ClientPortalIntent"("sourceProposalId");
CREATE UNIQUE INDEX "ClientPortalIntent_engagement_key" ON "ClientPortalIntent"("activatedEngagementId");
CREATE INDEX "ClientPortalIntent_client_idx" ON "ClientPortalIntent"("firmId", "clientId");

-- 1. A record that stayed behind because its contact had changed before the engagement was activated. The retained
--    activation evidence names the proposal.
UPDATE "ClientPortalIntent" i
SET state = 'READY_TO_INVITE', "activatedEngagementId" = a."engagementId", "updatedAt" = a."activatedAt"
FROM "EngagementActivation" a
WHERE (a."firmId", a."clientId") = (i."firmId", i."clientId")
  AND a.evidence #>> '{state,commercial,proposalId}' = i."sourceProposalId"::text
  AND i.state = 'AWAITING_ACCEPTANCE' AND i."activatedEngagementId" IS NULL;

-- 2. A record for every conversion that found one of an earlier proposal in its place. The recipient is the client's
--    current primary contact, or the contact of the earlier record when there is none. Nobody is invited by this.
INSERT INTO "ClientPortalIntent" (id, "firmId", "clientId", "clientContactId", "recipientEmail", "sourceProposalId",
  state, "activatedEngagementId", "createdAt", "updatedAt")
SELECT gen_random_uuid(), c."firmId", c."clientId", person.id, person.email, c."proposalId",
  CASE WHEN a."engagementId" IS NULL THEN 'AWAITING_ACCEPTANCE' ELSE 'READY_TO_INVITE' END, a."engagementId",
  c."createdAt", COALESCE(a."activatedAt", c."createdAt")
FROM "ClientConversion" c
CROSS JOIN LATERAL (
  (SELECT k.id, k.email, 1 AS rank FROM "ClientContact" k
   WHERE k."firmId" = c."firmId" AND k."clientId" = c."clientId" AND k."clientPrimary" AND k."isActive"
     AND length(k.email) BETWEEN 4 AND 320 ORDER BY k.id LIMIT 1)
  UNION ALL
  (SELECT e."clientContactId", e."recipientEmail", 2 FROM "ClientPortalIntent" e
   WHERE e."firmId" = c."firmId" AND e."clientId" = c."clientId" ORDER BY e."createdAt", e.id LIMIT 1)
  ORDER BY rank LIMIT 1
) person
LEFT JOIN LATERAL (
  SELECT x."engagementId", x."activatedAt" FROM "EngagementActivation" x
  WHERE (x."firmId", x."clientId") = (c."firmId", c."clientId")
    AND x.evidence #>> '{state,commercial,proposalId}' = c."proposalId"::text
  ORDER BY x."activatedAt", x.id LIMIT 1
) a ON true
WHERE NOT EXISTS (SELECT 1 FROM "ClientPortalIntent" i WHERE i."sourceProposalId" = c."proposalId");

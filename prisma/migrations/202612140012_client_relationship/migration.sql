-- Client organization relationships for the ported AuditSphere UI (source client_relationships).
-- A relationship links two clients of one firm as PARENT, SUBSIDIARY or AFFILIATE, with an optional
-- ownership percentage and effective dates. It is retained history: never deleted, never edited,
-- only revoked once with who revoked it, when and why. Client.parentClientId remains the existing
-- consolidation parent used by the directory API; these rows are the source's organization hierarchy.
CREATE TABLE "ClientRelationship" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "primaryClientId" UUID NOT NULL,
    "relatedClientId" UUID NOT NULL,
    "relationshipKind" VARCHAR(16) NOT NULL,
    "ownershipPercentage" NUMERIC(19,6),
    "effectiveFrom" DATE,
    "effectiveTo" DATE,
    "notes" TEXT,
    "createdBy" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedBy" UUID,
    "revokedAt" TIMESTAMPTZ(6),
    "revocationReason" TEXT,
    CONSTRAINT "ClientRelationship_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ClientRelationship_parties_check" CHECK ("primaryClientId" <> "relatedClientId"),
    CONSTRAINT "ClientRelationship_kind_check" CHECK ("relationshipKind" IN ('PARENT', 'SUBSIDIARY', 'AFFILIATE')),
    CONSTRAINT "ClientRelationship_ownership_check" CHECK ("ownershipPercentage" IS NULL OR ("ownershipPercentage" >= 0 AND "ownershipPercentage" <= 100)),
    CONSTRAINT "ClientRelationship_effective_check" CHECK ("effectiveTo" IS NULL OR "effectiveFrom" IS NULL OR "effectiveTo" >= "effectiveFrom"),
    CONSTRAINT "ClientRelationship_notes_check" CHECK ("notes" IS NULL OR length("notes") BETWEEN 1 AND 2000),
    CONSTRAINT "ClientRelationship_revocation_check" CHECK (
      ("revokedAt" IS NULL AND "revokedBy" IS NULL AND "revocationReason" IS NULL) OR
      ("revokedAt" IS NOT NULL AND "revokedBy" IS NOT NULL AND length("revocationReason") BETWEEN 1 AND 2000))
);

-- One current relationship of a kind between the same two clients in the same direction.
CREATE UNIQUE INDEX "ClientRelationship_current_key" ON "ClientRelationship"("firmId", "primaryClientId", "relatedClientId", "relationshipKind") WHERE "revokedAt" IS NULL;
CREATE INDEX "ClientRelationship_firmId_relatedClientId_idx" ON "ClientRelationship"("firmId", "relatedClientId");

ALTER TABLE "ClientRelationship" ADD CONSTRAINT "ClientRelationship_primary_fkey" FOREIGN KEY ("firmId", "primaryClientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClientRelationship" ADD CONSTRAINT "ClientRelationship_related_fkey" FOREIGN KEY ("firmId", "relatedClientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClientRelationship" ADD CONSTRAINT "ClientRelationship_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClientRelationship" ADD CONSTRAINT "ClientRelationship_revokedBy_fkey" FOREIGN KEY ("revokedBy") REFERENCES "User"("id") ON DELETE RESTRICT;

CREATE FUNCTION guard_client_relationship_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Client relationships are retained history'; END IF;
  IF OLD."revokedAt" IS NOT NULL THEN RAISE EXCEPTION 'A revoked client relationship is immutable'; END IF;
  IF (NEW."id", NEW."firmId", NEW."primaryClientId", NEW."relatedClientId", NEW."relationshipKind", NEW."ownershipPercentage",
      NEW."effectiveFrom", NEW."effectiveTo", NEW."notes", NEW."createdBy", NEW."createdAt")
     IS DISTINCT FROM (OLD."id", OLD."firmId", OLD."primaryClientId", OLD."relatedClientId", OLD."relationshipKind", OLD."ownershipPercentage",
      OLD."effectiveFrom", OLD."effectiveTo", OLD."notes", OLD."createdBy", OLD."createdAt") THEN
    RAISE EXCEPTION 'A client relationship can only be revoked';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER client_relationship_history BEFORE UPDATE OR DELETE ON "ClientRelationship"
FOR EACH ROW EXECUTE FUNCTION guard_client_relationship_change();

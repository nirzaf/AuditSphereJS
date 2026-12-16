-- CreateTable
CREATE TABLE "ClientDimensionRevision" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "schemaId" UUID NOT NULL,
    "revision" BIGINT NOT NULL,
    "baseRevisionId" UUID,
    "status" VARCHAR(30) NOT NULL DEFAULT 'DRAFT',
    "canonicalDigestVersion" INTEGER NOT NULL DEFAULT 1,
    "canonicalDigest" CHAR(64) NOT NULL,
    "editVersion" INTEGER NOT NULL DEFAULT 1,
    "impactAcknowledged" BOOLEAN NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    "validatedAt" TIMESTAMPTZ(6),
    "publishedByUserId" UUID,
    "publishedAt" TIMESTAMPTZ(6),

    CONSTRAINT "ClientDimensionRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientDimensionEdit" (
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "schemaRevisionId" UUID NOT NULL,
    "editVersion" INTEGER NOT NULL,
    "editorId" UUID NOT NULL,
    "canonicalDigest" CHAR(64) NOT NULL,
    "recordedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "ClientDimensionEdit_pkey" PRIMARY KEY ("schemaRevisionId","editVersion")
);

-- CreateTable
CREATE TABLE "ClientDimensionDefinition" (
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "schemaRevisionId" UUID NOT NULL,
    "id" UUID NOT NULL,
    "dimensionType" VARCHAR(40) NOT NULL,
    "code" VARCHAR(100) NOT NULL,
    "codeKey" VARCHAR(100) NOT NULL,
    "name" VARCHAR(300) NOT NULL,
    "isRequired" BOOLEAN NOT NULL,

    CONSTRAINT "ClientDimensionDefinition_pkey" PRIMARY KEY ("schemaRevisionId","id")
);

-- CreateTable
CREATE TABLE "ClientDimensionValue" (
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "schemaRevisionId" UUID NOT NULL,
    "definitionId" UUID NOT NULL,
    "id" UUID NOT NULL,
    "code" VARCHAR(100) NOT NULL,
    "codeKey" VARCHAR(100) NOT NULL,
    "name" VARCHAR(300) NOT NULL,
    "isActive" BOOLEAN NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,

    CONSTRAINT "ClientDimensionValue_pkey" PRIMARY KEY ("schemaRevisionId","id")
);

-- CreateIndex
CREATE UNIQUE INDEX "dimension_scoped_revision" ON "ClientDimensionRevision"("firmId", "clientId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "dimension_scoped_lineage" ON "ClientDimensionRevision"("firmId", "clientId", "schemaId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "dimension_revision_sequence" ON "ClientDimensionRevision"("firmId", "clientId", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "dimension_scoped_definition" ON "ClientDimensionDefinition"("firmId", "clientId", "schemaRevisionId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "dimension_type_per_revision" ON "ClientDimensionDefinition"("schemaRevisionId", "dimensionType");

-- CreateIndex
CREATE UNIQUE INDEX "dimension_unique_value_code" ON "ClientDimensionValue"("schemaRevisionId", "definitionId", "codeKey");

-- AddForeignKey
ALTER TABLE "ClientDimensionRevision" ADD CONSTRAINT "ClientDimensionRevision_firmId_clientId_fkey" FOREIGN KEY ("firmId", "clientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ClientDimensionRevision" ADD CONSTRAINT "ClientDimensionRevision_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ClientDimensionRevision" ADD CONSTRAINT "ClientDimensionRevision_publishedByUserId_fkey" FOREIGN KEY ("publishedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ClientDimensionRevision" ADD CONSTRAINT "dimension_exact_base" FOREIGN KEY ("firmId", "clientId", "schemaId", "baseRevisionId") REFERENCES "ClientDimensionRevision"("firmId", "clientId", "schemaId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ClientDimensionEdit" ADD CONSTRAINT "dimension_edit_scope" FOREIGN KEY ("firmId", "clientId", "schemaRevisionId") REFERENCES "ClientDimensionRevision"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ClientDimensionEdit" ADD CONSTRAINT "ClientDimensionEdit_editorId_fkey" FOREIGN KEY ("editorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ClientDimensionDefinition" ADD CONSTRAINT "dimension_definition_scope" FOREIGN KEY ("firmId", "clientId", "schemaRevisionId") REFERENCES "ClientDimensionRevision"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ClientDimensionValue" ADD CONSTRAINT "dimension_value_definition" FOREIGN KEY ("firmId", "clientId", "schemaRevisionId", "definitionId") REFERENCES "ClientDimensionDefinition"("firmId", "clientId", "schemaRevisionId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;


-- Keep the technical maker/checker boundary in the database as well as in the command.
ALTER TABLE "ClientDimensionRevision" ADD CONSTRAINT dimension_workflow CHECK (
  revision BETWEEN 1 AND 2147483647 AND "editVersion" >= 1
  AND ((revision = 1) = ("baseRevisionId" IS NULL))
  AND "canonicalDigestVersion" = 1 AND "canonicalDigest" ~ '^[0-9a-f]{64}$'
  AND ("validatedAt" IS NULL OR "validatedAt" >= "createdAt")
  AND (
    (status = 'DRAFT' AND "validatedAt" IS NULL AND "publishedByUserId" IS NULL AND "publishedAt" IS NULL)
    OR (status = 'SUBMITTED' AND "validatedAt" IS NOT NULL AND "publishedByUserId" IS NULL AND "publishedAt" IS NULL)
    OR (status = 'APPROVED' AND "validatedAt" IS NOT NULL AND "publishedByUserId" IS NOT NULL
        AND "publishedByUserId" <> "createdByUserId" AND "publishedAt" IS NOT NULL
        AND "publishedAt" >= "validatedAt" AND "impactAcknowledged"))
);
ALTER TABLE "ClientDimensionDefinition" ADD CONSTRAINT dimension_definition_shape CHECK (
  "dimensionType" IN ('BRANCH','COST_CENTRE','DEPARTMENT','PROJECT','INTERCOMPANY_COUNTERPARTY')
  AND btrim(code) <> '' AND btrim("codeKey") <> '' AND btrim(name) <> ''
);
ALTER TABLE "ClientDimensionValue" ADD CONSTRAINT dimension_value_shape CHECK (
  btrim(code) <> '' AND btrim("codeKey") <> '' AND btrim(name) <> ''
  AND "effectiveFrom" BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'
  AND ("effectiveTo" IS NULL OR "effectiveTo" BETWEEN "effectiveFrom" AND DATE '9999-12-31')
);
ALTER TABLE "ClientDimensionEdit" ADD CONSTRAINT dimension_edit_shape CHECK (
  "editVersion" >= 1 AND "canonicalDigest" ~ '^[0-9a-f]{64}$'
);

CREATE FUNCTION protect_client_dimension_revision() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' OR NEW."editVersion" <> 1 THEN
      RAISE EXCEPTION 'New dimension schemas must start as drafts';
    END IF;
    IF NEW."baseRevisionId" IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM "ClientDimensionRevision" base WHERE base.id = NEW."baseRevisionId"
        AND base."firmId" = NEW."firmId" AND base."clientId" = NEW."clientId" AND base."schemaId" = NEW."schemaId"
        AND base.status = 'APPROVED' AND base.revision + 1 = NEW.revision
    ) THEN RAISE EXCEPTION 'A dimension successor requires its exact published base'; END IF;
    RETURN NEW;
  END IF;

  IF (NEW.id, NEW."firmId", NEW."clientId", NEW."schemaId", NEW.revision, NEW."baseRevisionId",
      NEW."canonicalDigestVersion", NEW."createdAt", NEW."createdByUserId") IS DISTINCT FROM
     (OLD.id, OLD."firmId", OLD."clientId", OLD."schemaId", OLD.revision, OLD."baseRevisionId",
      OLD."canonicalDigestVersion", OLD."createdAt", OLD."createdByUserId")
  THEN RAISE EXCEPTION 'The dimension revision identity and author are fixed'; END IF;

  IF NOT EXISTS (SELECT 1 FROM "ClientDimensionEdit" e
      WHERE e."schemaRevisionId" = OLD.id AND e."editVersion" = OLD."editVersion" AND e."canonicalDigest" = OLD."canonicalDigest")
  THEN RAISE EXCEPTION 'The dimension edit history is incomplete'; END IF;

  IF OLD.status = 'DRAFT' AND NEW.status = 'DRAFT' AND NEW."editVersion" = OLD."editVersion" + 1 THEN
    RETURN NEW;
  END IF;
  IF (NEW."canonicalDigest", NEW."editVersion") IS DISTINCT FROM (OLD."canonicalDigest", OLD."editVersion")
  THEN RAISE EXCEPTION 'A changed dimension draft needs separate review'; END IF;
  IF OLD.status = 'DRAFT' AND NEW.status = 'SUBMITTED'
    AND NEW."impactAcknowledged" = OLD."impactAcknowledged"
    AND EXISTS (SELECT 1 FROM "ClientDimensionDefinition" d WHERE d."schemaRevisionId" = NEW.id)
  THEN RETURN NEW; END IF;
  IF OLD.status = 'SUBMITTED' AND NEW.status = 'APPROVED'
    AND NEW."validatedAt" = OLD."validatedAt"
    AND NOT EXISTS (SELECT 1 FROM "ClientDimensionEdit" e
      WHERE e."schemaRevisionId" = NEW.id AND e."editorId" = NEW."publishedByUserId")
  THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'An independent reviewer must publish a validated dimension revision exactly once';
END;
$$;
CREATE TRIGGER dimension_transition BEFORE INSERT OR UPDATE ON "ClientDimensionRevision"
  FOR EACH ROW EXECUTE FUNCTION protect_client_dimension_revision();
CREATE TRIGGER dimension_revision_retained BEFORE DELETE OR TRUNCATE ON "ClientDimensionRevision"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

-- Lock the same root for all member writes, so inserts cannot race past validation.
CREATE FUNCTION require_client_dimension_draft() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE target "ClientDimensionRevision"%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT * INTO target FROM "ClientDimensionRevision" WHERE id = OLD."schemaRevisionId"
      AND "firmId" = OLD."firmId" AND "clientId" = OLD."clientId" FOR UPDATE;
  ELSE
    SELECT * INTO target FROM "ClientDimensionRevision" WHERE id = NEW."schemaRevisionId"
      AND "firmId" = NEW."firmId" AND "clientId" = NEW."clientId" FOR UPDATE;
  END IF;
  IF target.status IS DISTINCT FROM 'DRAFT' THEN RAISE EXCEPTION 'Dimension revision is not editable'; END IF;
  IF TG_TABLE_NAME = 'ClientDimensionEdit' THEN
    IF NEW."editVersion" <> target."editVersion" OR NEW."canonicalDigest" <> target."canonicalDigest"
      OR (NEW."editVersion" = 1 AND NEW."editorId" <> target."createdByUserId")
    THEN RAISE EXCEPTION 'The edit must record the exact draft'; END IF;
  ELSIF EXISTS (SELECT 1 FROM "ClientDimensionEdit" e WHERE e."schemaRevisionId" = target.id AND e."editVersion" = target."editVersion") THEN
    RAISE EXCEPTION 'A dimension edit must start a new version before replacing any members';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER dimension_definition_draft BEFORE INSERT OR DELETE ON "ClientDimensionDefinition"
  FOR EACH ROW EXECUTE FUNCTION require_client_dimension_draft();
CREATE TRIGGER dimension_value_draft BEFORE INSERT OR DELETE ON "ClientDimensionValue"
  FOR EACH ROW EXECUTE FUNCTION require_client_dimension_draft();
CREATE TRIGGER dimension_edit_draft BEFORE INSERT ON "ClientDimensionEdit"
  FOR EACH ROW EXECUTE FUNCTION require_client_dimension_draft();
CREATE TRIGGER dimension_definition_retained BEFORE UPDATE OR TRUNCATE ON "ClientDimensionDefinition"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER dimension_value_retained BEFORE UPDATE OR TRUNCATE ON "ClientDimensionValue"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER dimension_edit_retained BEFORE UPDATE OR DELETE OR TRUNCATE ON "ClientDimensionEdit"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

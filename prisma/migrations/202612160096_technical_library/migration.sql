-- Technical library (source TechnicalLibraryDocument and TechnicalLibraryVersion, docs/parity D-P52).
-- An entry is a firm code, title, category and audience. Its content is a numbered series of versions: one draft
-- awaiting publication and one published version at a time. Publishing supersedes the previous version, which stays
-- readable in history. Entries and versions are retained: nothing is deleted, an entry never changes, and a version
-- only moves DRAFT -> PUBLISHED (by someone other than its preparer) and PUBLISHED -> SUPERSEDED.
CREATE TABLE "TechnicalLibraryDocument" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "code" VARCHAR(40) NOT NULL,
  "title" TEXT NOT NULL,
  "category" VARCHAR(16) NOT NULL,
  "audience" VARCHAR(24) NOT NULL,
  "createdByUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "TechnicalLibraryDocument_firmId_id_key" UNIQUE ("firmId", "id"),
  CONSTRAINT "TechnicalLibraryDocument_code_key" UNIQUE ("firmId", "code"),
  CONSTRAINT "TechnicalLibraryDocument_values_check" CHECK (
    "category" IN ('IFRS', 'ISA', 'FIRM_GUIDANCE') AND "audience" IN ('ALL_STAFF', 'PARTNERS_MANAGERS') AND
    length("code") BETWEEN 1 AND 40 AND length("title") > 0)
);

CREATE TABLE "TechnicalLibraryVersion" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL,
  "documentId" UUID NOT NULL,
  "version" INTEGER NOT NULL,
  "body" TEXT NOT NULL,
  "sourceReference" TEXT NOT NULL,
  "effectiveFrom" DATE NOT NULL,
  "status" VARCHAR(16) NOT NULL,
  "contentSha256" CHAR(64) NOT NULL,
  "preparedByUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "preparedAt" TIMESTAMPTZ(6) NOT NULL,
  "approvedByUserId" UUID REFERENCES "User"("id") ON DELETE RESTRICT,
  "publishedAt" TIMESTAMPTZ(6),
  CONSTRAINT "TechnicalLibraryVersion_document_fkey" FOREIGN KEY ("firmId", "documentId")
    REFERENCES "TechnicalLibraryDocument"("firmId", "id") ON DELETE RESTRICT,
  CONSTRAINT "TechnicalLibraryVersion_version_key" UNIQUE ("firmId", "documentId", "version"),
  CONSTRAINT "TechnicalLibraryVersion_values_check" CHECK (
    "version" >= 1 AND "status" IN ('DRAFT', 'PUBLISHED', 'SUPERSEDED') AND "contentSha256" ~ '^[0-9a-f]{64}$' AND
    length("body") BETWEEN 1 AND 200000 AND length("sourceReference") > 0 AND
    (("status" = 'DRAFT') = ("approvedByUserId" IS NULL)) AND (("approvedByUserId" IS NULL) = ("publishedAt" IS NULL)) AND
    ("approvedByUserId" IS NULL OR "approvedByUserId" <> "preparedByUserId"))
);
CREATE UNIQUE INDEX "TechnicalLibraryVersion_single_published_idx" ON "TechnicalLibraryVersion"("firmId", "documentId") WHERE "status" = 'PUBLISHED';
CREATE UNIQUE INDEX "TechnicalLibraryVersion_single_draft_idx" ON "TechnicalLibraryVersion"("firmId", "documentId") WHERE "status" = 'DRAFT';

CREATE FUNCTION technical_library_document_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'technical library entries are retained unchanged' USING ERRCODE = 'check_violation';
END;
$$;
CREATE TRIGGER technical_library_document_guard BEFORE UPDATE OR DELETE ON "TechnicalLibraryDocument"
  FOR EACH ROW EXECUTE FUNCTION technical_library_document_guard();

-- Source DraftVersionAsync and PublishAsync: a version is inserted as the document's next draft with the hash of its
-- content; publication only sets the status, approver and time of a draft; a published version may only be superseded.
CREATE FUNCTION technical_library_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE latest INTEGER;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'technical library versions are retained' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT max("version") INTO latest FROM "TechnicalLibraryVersion"
      WHERE "firmId" = NEW."firmId" AND "documentId" = NEW."documentId";
    IF NEW."status" <> 'DRAFT' OR NEW."version" <> coalesce(latest, 0) + 1 OR
       NEW."contentSha256" <> encode(sha256(convert_to(NEW."body", 'UTF8')), 'hex') THEN
      RAISE EXCEPTION 'a technical library version starts as the next draft of its exact content' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'approvedByUserId' - 'publishedAt') IS DISTINCT FROM
     (to_jsonb(OLD) - 'status' - 'approvedByUserId' - 'publishedAt') OR NOT (
       (OLD."status" = 'DRAFT' AND NEW."status" = 'PUBLISHED') OR
       (OLD."status" = 'PUBLISHED' AND NEW."status" = 'SUPERSEDED' AND
        NEW."approvedByUserId" IS NOT DISTINCT FROM OLD."approvedByUserId" AND NEW."publishedAt" IS NOT DISTINCT FROM OLD."publishedAt")) THEN
    RAISE EXCEPTION 'a technical library version is only published once and then superseded' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER technical_library_version_guard BEFORE INSERT OR UPDATE OR DELETE ON "TechnicalLibraryVersion"
  FOR EACH ROW EXECUTE FUNCTION technical_library_version_guard();

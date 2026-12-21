-- Keep the version and row together. Reading the wording still requires library authorization.
CREATE UNIQUE INDEX native_ctl_catalogue_exact_template_key
  ON "NativeControlledCatalogueProcedure" ("firmId", "versionId", id);

ALTER TABLE "AuditWorkprogramProcedure"
  ADD COLUMN "libraryVersionId" uuid,
  ADD COLUMN "libraryRowId" uuid,
  ADD COLUMN "librarySection" integer,
  ADD COLUMN "libraryPage" integer,
  ADD COLUMN "libraryDigest" char(64),
  ADD CONSTRAINT workprogram_library_row_fk FOREIGN KEY ("firmId", "libraryVersionId", "libraryRowId")
    REFERENCES "NativeControlledCatalogueProcedure" ("firmId", "versionId", id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT workprogram_library_pin CHECK (
    num_nonnulls("libraryVersionId", "libraryRowId", "librarySection", "libraryPage", "libraryDigest") = 0 OR
    (num_nonnulls("libraryVersionId", "libraryRowId", "librarySection", "libraryPage", "libraryDigest") = 5
      AND "isAdHoc" AND assertion IS NOT NULL AND "librarySection" BETWEEN 1 AND 20
      AND "libraryPage" BETWEEN 1 AND 5 AND "libraryDigest" ~ '^[0-9a-f]{64}$')
  );

-- Protect direct inserts as well as the application command, without granting catalogue table reads.
CREATE FUNCTION public.native_ctl_catalogue_validate_workprogram_pin() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE p public."NativeControlledCataloguePolicy"%ROWTYPE;
BEGIN
  PERFORM 1 FROM public."Firm" WHERE id = NEW."firmId" FOR SHARE;
  PERFORM 1 FROM public."RoleGrant" WHERE "firmId" = NEW."firmId" AND "userId" = NEW."createdByUserId"
    AND capability = 'NATIVE_CONTROLLED_LIBRARY_READ' ORDER BY id FOR SHARE;
  p := public.native_ctl_catalogue_policy(NEW."firmId");
  IF p."contentDigest" <> NEW."libraryDigest"
    OR NOT public.native_ctl_catalogue_grant(NEW."firmId", NEW."createdByUserId", 'NATIVE_CONTROLLED_LIBRARY_READ', clock_timestamp())
    OR NOT EXISTS (
      SELECT 1 FROM public."NativeControlledCatalogueVersion" v
      JOIN public."NativeControlledCatalogueCommand" c ON c."firmId" = v."firmId" AND c."policyId" = v."policyId"
        AND c."versionId" = v.id AND c.action = 'PUBLISH'
      WHERE v.id = NEW."libraryVersionId" AND v."firmId" = NEW."firmId" AND v."policyId" = p.id
        AND c."actorUserId" <> v."createdByUserId" AND c.fields->>'expectedContentDigest' = p."contentDigest"
    ) OR NOT EXISTS (
      SELECT 1 FROM (
        SELECT id FROM public."NativeControlledCatalogueProcedure"
        WHERE "firmId" = NEW."firmId" AND "versionId" = NEW."libraryVersionId" AND "sectionNumber" = NEW."librarySection"
        ORDER BY ordinal, "sourceProcedureId" LIMIT 100 OFFSET ((NEW."libraryPage" - 1) * 100)
      ) page WHERE page.id = NEW."libraryRowId"
    )
  THEN RAISE EXCEPTION 'Current published template required' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.native_ctl_catalogue_validate_workprogram_pin() FROM PUBLIC;
CREATE TRIGGER workprogram_library_pin_before_insert BEFORE INSERT ON public."AuditWorkprogramProcedure"
  FOR EACH ROW WHEN (NEW."libraryRowId" IS NOT NULL) EXECUTE FUNCTION public.native_ctl_catalogue_validate_workprogram_pin();

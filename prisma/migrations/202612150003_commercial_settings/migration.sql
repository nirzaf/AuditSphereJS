-- Commercial settings (source FirmCommercialProfile and CommercialApprovalRule; docs/parity C05, D-P10).
-- The firm profile is versioned: each save appends a version and the latest one brands new documents, so
-- earlier documents keep the profile they were made from. Approval rules form the firm's quotation approval
-- matrix; a rule is only ever switched off, never rewritten or deleted.
CREATE TABLE "FirmCommercialProfile" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "version" BIGINT NOT NULL,
    "legalName" VARCHAR(200) NOT NULL,
    "address" VARCHAR(500) NOT NULL,
    "contactEmail" VARCHAR(200) NOT NULL,
    "contactPhone" VARCHAR(60) NOT NULL,
    "accentColorHex" CHAR(7) NOT NULL,
    "closingText" VARCHAR(4000) NOT NULL,
    "firmHistoryAndRegistrations" VARCHAR(16000) NOT NULL,
    "industryCredentials" VARCHAR(16000) NOT NULL,
    "auditMethodology" VARCHAR(16000) NOT NULL,
    "logoPngBytes" BYTEA,
    "logoSha256Hex" CHAR(64),
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "FirmCommercialProfile_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FirmCommercialProfile_values_check" CHECK (
      "version" >= 1 AND length("legalName") BETWEEN 2 AND 200 AND "accentColorHex" ~ '^#[0-9A-F]{6}$'
    ),
    CONSTRAINT "FirmCommercialProfile_logo_check" CHECK (
      ("logoPngBytes" IS NULL AND "logoSha256Hex" IS NULL) OR
      ("logoPngBytes" IS NOT NULL AND "logoSha256Hex" IS NOT NULL AND octet_length("logoPngBytes") BETWEEN 1 AND 131072
        AND "logoSha256Hex" ~ '^[0-9a-f]{64}$')
    )
);
CREATE UNIQUE INDEX "FirmCommercialProfile_firmId_id_key" ON "FirmCommercialProfile"("firmId", "id");
CREATE UNIQUE INDEX "FirmCommercialProfile_version_key" ON "FirmCommercialProfile"("firmId", "version");
ALTER TABLE "FirmCommercialProfile" ADD CONSTRAINT "FirmCommercialProfile_firm_fkey" FOREIGN KEY ("firmId") REFERENCES "Firm"("id") ON DELETE RESTRICT;
ALTER TABLE "FirmCommercialProfile" ADD CONSTRAINT "FirmCommercialProfile_createdBy_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;
CREATE FUNCTION guard_firm_commercial_profile() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Commercial profile versions are immutable';
END;
$$;
CREATE TRIGGER firm_commercial_profile_guard BEFORE UPDATE OR DELETE ON "FirmCommercialProfile" FOR EACH ROW EXECUTE FUNCTION guard_firm_commercial_profile();

CREATE TABLE "CommercialApprovalRule" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "kind" VARCHAR(30) NOT NULL,
    "version" BIGINT NOT NULL,
    "thresholdPercent" NUMERIC(9, 4),
    "requiredRole" VARCHAR(30) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "CommercialApprovalRule_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CommercialApprovalRule_values_check" CHECK (
      "kind" IN ('DISCOUNT_OVER_PERCENT', 'NON_STANDARD_TERMS') AND "version" >= 1
      AND "requiredRole" IN ('Partner', 'Manager', 'Administrator')
      AND (("kind" = 'DISCOUNT_OVER_PERCENT' AND "thresholdPercent" >= 0 AND "thresholdPercent" < 100)
        OR ("kind" = 'NON_STANDARD_TERMS' AND "thresholdPercent" IS NULL))
    )
);
CREATE UNIQUE INDEX "CommercialApprovalRule_firmId_id_key" ON "CommercialApprovalRule"("firmId", "id");
CREATE UNIQUE INDEX "CommercialApprovalRule_version_key" ON "CommercialApprovalRule"("firmId", "kind", "thresholdPercent", "version");
CREATE INDEX "CommercialApprovalRule_active_idx" ON "CommercialApprovalRule"("firmId", "active");
ALTER TABLE "CommercialApprovalRule" ADD CONSTRAINT "CommercialApprovalRule_firm_fkey" FOREIGN KEY ("firmId") REFERENCES "Firm"("id") ON DELETE RESTRICT;
ALTER TABLE "CommercialApprovalRule" ADD CONSTRAINT "CommercialApprovalRule_createdBy_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;
CREATE FUNCTION guard_commercial_approval_rule() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Approval rules are retained';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."kind" <> OLD."kind" OR NEW."version" <> OLD."version"
     OR NEW."thresholdPercent" IS DISTINCT FROM OLD."thresholdPercent" OR NEW."requiredRole" <> OLD."requiredRole"
     OR NEW."createdByUserId" <> OLD."createdByUserId" OR NEW."createdAt" <> OLD."createdAt"
     OR (NEW."active" AND NOT OLD."active") THEN
    RAISE EXCEPTION 'An approval rule can only be switched off';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER commercial_approval_rule_guard BEFORE UPDATE OR DELETE ON "CommercialApprovalRule" FOR EACH ROW EXECUTE FUNCTION guard_commercial_approval_rule();

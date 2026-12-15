-- Partner signature specimens and the official firm seal (source SignatureSpecimen, FirmSealSpecimen and
-- AuditDeliverableService.RegisterSignatureAsync and RegisterFirmSealAsync): validated PNG images placed into
-- generated documents as the visible signature and seal. A new specimen retires the Partner's current one;
-- each seal is a new firm version. Neither image is ever changed or removed.

CREATE TABLE "SignatureSpecimen" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "pngContent" BYTEA NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "widthPixels" INTEGER NOT NULL,
    "heightPixels" INTEGER NOT NULL,
    "registeredAt" TIMESTAMPTZ(6) NOT NULL,
    "revokedAt" TIMESTAMPTZ(6),
    CONSTRAINT "SignatureSpecimen_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SignatureSpecimen_values_check" CHECK (
      octet_length("pngContent") BETWEEN 1 AND 524288 AND "sha256" ~ '^[0-9a-f]{64}$'
      AND "widthPixels" BETWEEN 50 AND 2000 AND "heightPixels" BETWEEN 20 AND 1000
      AND ("revokedAt" IS NULL OR "revokedAt" >= "registeredAt")
    )
);
CREATE UNIQUE INDEX "SignatureSpecimen_firmId_id_key" ON "SignatureSpecimen"("firmId", "id");
CREATE UNIQUE INDEX "SignatureSpecimen_current_key" ON "SignatureSpecimen"("firmId", "userId") WHERE "revokedAt" IS NULL;
ALTER TABLE "SignatureSpecimen" ADD CONSTRAINT "SignatureSpecimen_firm_fkey" FOREIGN KEY ("firmId") REFERENCES "Firm"("id") ON DELETE RESTRICT;
ALTER TABLE "SignatureSpecimen" ADD CONSTRAINT "SignatureSpecimen_user_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT;

CREATE FUNCTION guard_signature_specimen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Signature specimens are retained';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."userId" <> OLD."userId" OR NEW."pngContent" <> OLD."pngContent"
     OR NEW."sha256" <> OLD."sha256" OR NEW."widthPixels" <> OLD."widthPixels" OR NEW."heightPixels" <> OLD."heightPixels"
     OR NEW."registeredAt" <> OLD."registeredAt" OR (OLD."revokedAt" IS NOT NULL AND NEW."revokedAt" IS DISTINCT FROM OLD."revokedAt") THEN
    RAISE EXCEPTION 'A signature specimen is immutable; it can only be retired once';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER signature_specimen_guard BEFORE UPDATE OR DELETE ON "SignatureSpecimen"
FOR EACH ROW EXECUTE FUNCTION guard_signature_specimen();

CREATE TABLE "FirmSealSpecimen" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "version" BIGINT NOT NULL,
    "pngContent" BYTEA NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "registeredByUserId" UUID NOT NULL,
    "registeredAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "FirmSealSpecimen_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FirmSealSpecimen_values_check" CHECK (
      "version" >= 1 AND octet_length("pngContent") BETWEEN 1 AND 524288 AND "sha256" ~ '^[0-9a-f]{64}$'
    )
);
CREATE UNIQUE INDEX "FirmSealSpecimen_firmId_id_key" ON "FirmSealSpecimen"("firmId", "id");
CREATE UNIQUE INDEX "FirmSealSpecimen_version_key" ON "FirmSealSpecimen"("firmId", "version");
ALTER TABLE "FirmSealSpecimen" ADD CONSTRAINT "FirmSealSpecimen_firm_fkey" FOREIGN KEY ("firmId") REFERENCES "Firm"("id") ON DELETE RESTRICT;
ALTER TABLE "FirmSealSpecimen" ADD CONSTRAINT "FirmSealSpecimen_registeredBy_fkey" FOREIGN KEY ("registeredByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

CREATE FUNCTION guard_firm_seal_specimen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Firm seal versions are append-only';
END;
$$;
CREATE TRIGGER firm_seal_specimen_guard BEFORE UPDATE OR DELETE ON "FirmSealSpecimen"
FOR EACH ROW EXECUTE FUNCTION guard_firm_seal_specimen();

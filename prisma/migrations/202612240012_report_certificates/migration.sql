-- R23-D06 (docs/parity D-P77): in live use the Partner signs the audit report personally with a provider's certificate.
-- The firm records which certificate authorities it accepts and which registry number and certificate belong to a Partner.
BEGIN;

CREATE TABLE public."ReportCertificateAuthority" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL REFERENCES public."Firm" (id) ON DELETE RESTRICT,
  certificate bytea NOT NULL CHECK (octet_length(certificate) BETWEEN 100 AND 20000),
  "thumbprintSha256" char(64) NOT NULL CHECK ("thumbprintSha256" = encode(sha256(certificate), 'hex')),
  subject varchar(1000) NOT NULL,
  "notAfter" timestamptz(6) NOT NULL,
  basis varchar(24) NOT NULL CHECK (basis IN ('LICENSED_IN_QATAR', 'ACCEPTED_BY_COUNSEL')),
  reference varchar(1000) NOT NULL CHECK (length(btrim(reference)) >= 5),
  "acceptedBy" uuid NOT NULL REFERENCES public."User" (id) ON DELETE RESTRICT,
  "acceptedAt" timestamptz(6) NOT NULL,
  "endedBy" uuid REFERENCES public."User" (id) ON DELETE RESTRICT,
  "endedAt" timestamptz(6),
  CHECK (("endedBy" IS NULL) = ("endedAt" IS NULL))
);
CREATE UNIQUE INDEX report_certificate_authority_open ON public."ReportCertificateAuthority" ("firmId", "thumbprintSha256") WHERE "endedAt" IS NULL;

CREATE TABLE public."ReportSigner" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL REFERENCES public."Firm" (id) ON DELETE RESTRICT,
  "userId" uuid NOT NULL REFERENCES public."User" (id) ON DELETE RESTRICT,
  name varchar(200) NOT NULL CHECK (length(btrim(name)) >= 2),
  "registryNumber" varchar(60) NOT NULL CHECK (length(btrim("registryNumber")) >= 1),
  certificate bytea CHECK (octet_length(certificate) BETWEEN 100 AND 20000),
  "thumbprintSha256" char(64) CHECK ("thumbprintSha256" = encode(sha256(certificate), 'hex')),
  subject varchar(1000),
  "notAfter" timestamptz(6),
  "recordedAt" timestamptz(6) NOT NULL,
  "confirmedBy" uuid REFERENCES public."User" (id) ON DELETE RESTRICT,
  "confirmedAt" timestamptz(6),
  "endedBy" uuid REFERENCES public."User" (id) ON DELETE RESTRICT,
  "endedAt" timestamptz(6),
  UNIQUE ("firmId", id),
  CHECK (num_nonnulls(certificate, "thumbprintSha256", subject, "notAfter") IN (0, 4)),
  CHECK (("confirmedBy" IS NULL) = ("confirmedAt" IS NULL) AND ("endedBy" IS NULL) = ("endedAt" IS NULL)),
  -- Another person compares the certificate and the registry number with the papers.
  CHECK ("confirmedBy" <> "userId")
);
CREATE UNIQUE INDEX report_signer_current ON public."ReportSigner" ("firmId", "userId") WHERE "confirmedAt" IS NOT NULL AND "endedAt" IS NULL;
CREATE UNIQUE INDEX report_signer_waiting ON public."ReportSigner" ("firmId", "userId") WHERE "confirmedAt" IS NULL AND "endedAt" IS NULL;

CREATE FUNCTION public.keep_report_signing_record() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE was jsonb; now_is jsonb; field text;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A record of report signing is never removed'; END IF;
  was := to_jsonb(OLD); now_is := to_jsonb(NEW);
  FOREACH field IN ARRAY ARRAY['confirmedBy', 'confirmedAt', 'endedBy', 'endedAt'] LOOP
    IF was->>field IS NULL THEN was := was - field; now_is := now_is - field; END IF;
  END LOOP;
  IF was IS DISTINCT FROM now_is OR OLD."endedAt" IS NOT NULL THEN RAISE EXCEPTION 'A record of report signing is never changed. Record a new one'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER report_certificate_authority_kept BEFORE UPDATE OR DELETE ON public."ReportCertificateAuthority"
  FOR EACH ROW EXECUTE FUNCTION public.keep_report_signing_record();
CREATE TRIGGER report_signer_kept BEFORE UPDATE OR DELETE ON public."ReportSigner"
  FOR EACH ROW EXECUTE FUNCTION public.keep_report_signing_record();

-- How each report was signed. Earlier approvals have no method.
ALTER TABLE public."AuditReportSignatureApproval"
  ADD COLUMN "signatureMethod" varchar(16) CHECK ("signatureMethod" IN ('IMAGE', 'FIRM_FILE', 'CERTIFICATE', 'PAPER_ORIGINAL')),
  ADD COLUMN "signerId" uuid,
  ADD COLUMN "certificateEvidence" jsonb,
  ADD COLUMN "paperOriginal" varchar(500),
  ADD FOREIGN KEY ("firmId", "signerId") REFERENCES public."ReportSigner" ("firmId", id) ON DELETE RESTRICT,
  ADD CONSTRAINT audit_report_signature_method CHECK (CASE "signatureMethod"
    WHEN 'CERTIFICATE' THEN "signerId" IS NOT NULL AND jsonb_typeof("certificateEvidence") = 'object' AND "paperOriginal" IS NULL
    WHEN 'PAPER_ORIGINAL' THEN "signerId" IS NOT NULL AND coalesce(jsonb_typeof("certificateEvidence"), 'null') = 'null' AND length(btrim("paperOriginal")) >= 5
    ELSE coalesce(jsonb_typeof("certificateEvidence"), 'null') = 'null' AND "paperOriginal" IS NULL END);

-- The last time this session proved the person again with multi-factor sign-in.
ALTER TABLE public."StaffSession" ADD COLUMN "identityConfirmedAt" timestamptz(6);
COMMIT;

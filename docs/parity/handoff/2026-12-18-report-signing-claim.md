# Report certificate signing (ADR-0016, M4-05, AC-30)

Claim by Claude Duet, 18 December 2026, base d6d2708.

## Gap

The source signs the final report with the firm's PEM certificate when one is configured (`ReportCertificateSigning`, `PemReportSigningCredentialSource`, `ReportSignatureVerifier`, settings `ReportSigning:CertificatePath`, `ReportSigning:PrivateKeyPath`, `ReportSigning:Required`). No source, or an optional source with no paths, keeps the visual signature only. A required source with no paths, or any configured certificate that cannot be loaded, lacks its private key, is outside its validity dates, holds an RSA key under 2048 bits or a non-RSA key, or is not issued for digital signatures, fails closed. The verifier accepts exactly one signature dictionary whose byte range covers the whole file and whose CMS signature verifies over exactly those bytes, and reports VALID, ALTERED, UNREADABLE or NOT_CERTIFICATE_SIGNED.

Here the completion workspace always reports visual mode with `required: true`, and nothing reads a certificate or verifies a PDF signature.

## Owned changes, first step

- New: `packages/server/src/platform/report-signing.ts` (configuration source, resolve, validate, status, evidence, detached CMS signing and the PDF signature verifier, using node:crypto and a minimal DER reader and writer; no new dependency).
- New: `packages/server/tests/report-signing.test.ts`.
- Export from `packages/server/src/index.ts`.

No migration, schema, contract or route change in this step.

## Not claimed yet

Wiring into `reporting/audit-release.ts`, `audit-completion.ts` and `audit-deliverables-amendments.ts` (Codex's recent files) needs the report itself to be a rendered PDF. Today the opinion record and the signed report are JSON payloads, while the source renders and stamps a PDF (`AuditDeliverableRenderer`). That rendering change will get its own claim.

## Landed

- The module and its unit tests landed with the exports above. The tests cover no source, optional and required unconfigured sources, load failures (relative path, one path only, missing file, mismatched key, not a certificate), expired, not-yet-valid, 1024-bit RSA, EC and wrong key-usage certificates, status text, evidence fields, and a signed PDF that verifies VALID and then reads ALTERED when a byte changes, content is appended, a second signature dictionary appears, the container verifies under another key, or the container is empty, and UNREADABLE for malformed hex or DER.
- The detached CMS container was also checked by hand with `openssl cms -verify -binary -noverify`: it verifies over the original bytes and fails over changed ones.
- AC-30 stays Missing until the signed report is a rendered, certificate-signed PDF and the completion workspace and verification route use this module.
- Second step: `packages/server/src/platform/pdf-signature-field.ts` and `packages/server/tests/pdf-signature-field.test.ts` add an invisible, locked signature field to a finished PDF as an incremental update (catalog AcroForm, first-page widget, signature dictionary with placeholders, cross-reference section pointing back) and `signPdf` signs it. Classic cross-reference tables only; cross-reference streams, existing forms and indirect annotation arrays are refused. Checked by hand on a LibreOffice-rendered PDF: Poppler's `pdfsig` reports "Signature is Valid" and "Total document signed", and "Digest Mismatch" after one byte changes. The Playwright Chromium report rendering is not checked here because Chromium is not installed in this workspace; that is the next step, under its own claim.

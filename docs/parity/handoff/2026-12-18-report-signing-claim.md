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

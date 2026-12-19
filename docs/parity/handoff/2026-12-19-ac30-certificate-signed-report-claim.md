# AC-30 certificate-signed report PDF — implementation claim

Date: 2026-12-19. Writer: gap-reporting (task-15). Base: `acbc866b`.

## Files changed

- `packages/server/src/modules/reporting/audit-report-pdf.ts` (new) — deterministic classic-xref one-page PDF renderer for `audit-report.v1`.
- `packages/server/src/modules/reporting/audit-release.ts` — PDF report bytes, certificate resolution/signing, fail-closed errors and signing evidence.
- `packages/server/src/modules/reporting/audit-deliverables-amendments.ts` — signature verification uses `verifyReportSignature`.
- `packages/server/src/modules/reporting/audit-completion.ts` — reportSigning from the configured source, certificate-aware deliverable signature fields.
- `packages/server/src/modules/reporting/audit-bundle-archive.ts`, `packages/server/src/modules/reporting/records-archive.ts` — report entry extensions now `.pdf`.
- `apps/api/tests/audit-deliverables-early-lock-amendments-ui.integration.ts` — AC-30 coverage inside the existing AC-35 suite.

No schema, migration, contract, package manifest, CI or shared traceability register was changed.

## Behaviour

- `recordAuditOpinion` now stores a rendered PDF (`%PDF-1.7`, one page, classic xref) rather than JSON; `reportDigest` is the SHA-256 of those bytes. The bundle/archive report entries keep the same bytes and now have a `.pdf` name.
- `approveReportSignature` reads the existing `REPORT_SIGNING_CERTIFICATE_PATH`, `REPORT_SIGNING_PRIVATE_KEY_PATH`, `REPORT_SIGNING_REQUIRED` source through `reportSigningSourceFromEnv` / `resolveReportSigning`:
  - optional and no source → visual: `signedReportBytes` is the unchanged report PDF, approval records remain the image/seal approval;
  - required with no source, or any configured unusable certificate → `409 REPORT_SIGNING_CERTIFICATE_INVALID: …`, no approval row;
  - usable certificate → `signPdf` adds the invisible signature field and CMS signature to the report PDF, then `verifyReportSignature` must read VALID before the approval is committed.
- `AUDIT_REPORT_SIGNATURE_APPROVED` event payload records signing kind, required flag, certificate subject/issuer/serial/thumbprint/notAfter and post-sign validation state. No new column or migration was added.
- `verifyAuditDeliverableSignature` now runs `verifyReportSignature`: certificate-signed valid PDF → `signatureKind: CERTIFICATE`, `state: VALID`, certificate subject; altered signed bytes → `CERTIFICATE`, `ALTERED`; visual-only PDFs → `VISUAL`, `NOT_CERTIFICATE_SIGNED`. Existing report/specimen hash checks remain.
- `getAuditCompletionWorkspace` uses `reportSigningStatus(reportSigningSourceFromEnv(), now)` (ready additionally needs the signature and seal specimens) and derives audit-report deliverable `signatureKind`/`certificateSubject` from the stored signed PDF.

## Targeted checks

- `bun scripts/run-bun-tests.ts packages/server/tests/report-signing.test.ts packages/server/tests/pdf-signature-field.test.ts` — 5 pass, 0 fail.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-deliverables-early-lock-amendments-ui.integration.ts` — 1 pass, 0 fail (includes the new AC-30 slice: PDF report, visual path, required missing, unusable key, valid certificate signing, completion certificate identity, altered signed PDF → ALTERED, restore → VALID).
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-completion-releases-bundles-ui.integration.ts apps/api/tests/acceptance-unsupported-route-ui.integration.ts` — 2 pass, 0 fail.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-completion-gates-ui.integration.ts` — 1 pass, 0 fail.
- `bun --bun run build:server` — pass after wrapping the PDF `Buffer`s as `Uint8Array` for Prisma `Bytes` fields.
- `bunx tsc -p tsconfig.tests.json --noEmit` — pass; `bunx eslint` on the changed reporting files and suite — pass.

## Limits

- Visual-only mode does not draw the PNG signature or firm seal onto the PDF; it keeps the report PDF and the existing D08 image/seal approval record. This is an honest limitation, not a new decision.
- The certificate path signs with the existing detached-CMS helper and verifies byte integrity/signer identity only. It does not decide D06, evaluate a trust chain, revocation or make a PAdES/LTV/legal-signature claim.
- Signing configuration is read from environment at approval time; certificate evidence is recorded in the audit event payload and through the signed PDF, not in new typed columns.
- The renderer uses Helvetica/WinAnsi printable ASCII text and simple line wrapping; non-ASCII characters are shown as `?`. The report is a compact one-page rendering, not the full financial-statement presentation.
- No live provider or professional sign-off is claimed. Other suites and the full affected matrix were not run.
- Shared traceability registers were not edited; the lead should regenerate the AC-30 note/evidence after integration, and should review the `reportSigning.required` change from hard-coded true to environment-derived.

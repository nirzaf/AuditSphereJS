# R23-D06: audit reports signed with the Partner's own certificate

Rule: "In live use every issued audit report needs a certificate signature: PAdES, trusted
timestamp, expiry and revocation checks, and personal partner signing with multi-factor
authentication." Until the certificate is live, a signed and stamped paper original is the
legal copy. The project owner adopted it on 2026-12-23.

## What was missing

- Certificate signing was optional. The server itself held the key in a file, so nobody signed
  personally and nothing was timestamped or checked with the provider.
- The audit report held only record numbers: no client, no period, no opinion wording and no
  name of a Partner. Text beyond the first page was lost. The registered signature image and
  firm seal were recorded but never placed in the report, although the screen said so.

## What is there now

- **The report.** It names the client, the firm and the period and holds the opinion wording of
  the source application, the basis, the responsibilities, and a block with the date, the
  Partner's name and registry number, the signature image and the seal. Characters that the
  report font cannot show are refused, not replaced.
- **Who signs.** A firm-wide Partner accepts a certificate authority with the reason (licensed in
  Qatar, or accepted by counsel). A Partner records their name, registry number and certificate.
  Another Partner or an administrator confirms them.
- **Signing.** The Partner proves their identity with multi-factor sign-in, which lasts 15 minutes
  for that session. They download the dated report, sign it in the provider's tool and upload it.
- **What the server checks.** Nothing but the signature was added to the downloaded file. The
  signature is PAdES, made with the recorded certificate, and has a trusted timestamp of the last
  24 hours, after the opinion and not before the report date. Both certificates come from an
  accepted authority, are valid and are not cancelled; the provider is asked at that moment
  (OCSP, then the revocation list). No clear answer means no signature. All other conditions of
  the report are checked again when it is recorded.
- **Before the certificate is live.** In production the Partner records that the paper original
  is signed and stamped, and where it is kept. From the first confirmed certificate on, only the
  certificate counts, on every system.
- **Test systems** keep the signature image, or a certificate file. Production ignores the file.

## Files

- Migration `202612240012_report_certificates`: `ReportCertificateAuthority`, `ReportSigner`, four
  columns on `AuditReportSignatureApproval`, `StaffSession.identityConfirmedAt`.
- `modules/reporting/audit-report-pdf.ts`, `audit-release.ts`, `report-signers.ts` and its
  controller, `audit-deliverables-amendments.ts`, `audit-completion.ts`.
- `platform/report-signature-check.ts`, `signed-pdf-changes.ts`, `identity-confirmation.ts`,
  `staff-oidc.ts`, `report-signing.ts`, `png.ts`.
- `features/audit/report-signing.ts`, `features/commercial/report-signers.ts`.

## Verification

Run on 2026-12-24. The provider in these tests is made with OpenSSL: its certificates, signatures,
timestamps and status answers come from another implementation than ours.

| Check | Result |
| --- | --- |
| `report-signature-check.test`: RSA, RSA-PSS and elliptic-curve signatures; OCSP and revocation list | accepted |
| The same: no timestamp, wrong person, unknown provider, expired or cancelled certificate, no answer, changed text, a second addition to the file | refused |
| `report-certificate-signing-ui.integration`, complete application on PostgreSQL and in Chromium: paper original, provider, Partner, confirmation, download, signing, upload | pass |
| The same: no multi-factor confirmation or an old one, another Partner, a stranger's certificate, a changed report, a cancelled certificate, a withdrawn provider or Partner | refused |
| `staff-oidc-sign-in.integration`: confirmation without the second factor, of another person or for another session | refused |

## Limits

- No file signed by a real provider was tested. Files with validation data added after the
  signature (PAdES levels LT and LTA) are refused.
- External: the choice of provider and its acceptance by counsel, the hardware key, the Conditional
  Access policy, and access from the server to the provider's status addresses.
- The report wording needs a professional read.
- An opinion recorded before this update and not yet signed must be recorded again.
- Rollback: the new columns stay readable without the new code. Reports signed with a personal
  certificate still verify, because the earlier code checks the same signature container, except
  RSA-PSS and elliptic-curve signatures.

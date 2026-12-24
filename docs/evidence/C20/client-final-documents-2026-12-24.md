# Final documents in the client portal (2026-12-24)

Requirement: decision D08, "Uploads close when the final bundle is released. Downloads stay
open until the file is closed." Scenario AC-32, control M4-07. Register: D-P72 in
[the parity record](../../parity/README.md).

## The gap

The release notice told the client to open the portal, and the download itself worked for
whoever knew its address. The portal never listed it. Worse, after the release of their
only engagement the portal turned the client away, because no engagement was open to them.

## What changed

- **Final documents.** The start page of the portal lists the released bundle of every
  engagement of the client whose file is still open, the latest first, with a download and
  the fingerprint of the ZIP file. The client can confirm the receipt.
- **After the last release** the portal still opens and shows the final documents only.
  Requests, packages, terms and uploads stay closed.
- **When the file closes** the documents disappear and the portal refuses the client.
- **A new sign-in link** works in that time as well. A contact who forgot the password or
  lost the phone after the release could not get back in before. New contacts still get no
  place on a released engagement. The page Users & Access shows such a place as "Only the
  final documents, until the engagement file closes".

## Files

- `reporting/portal-client-workspace.ts` (`portalFinalDocuments`, `portalClientSession`),
  `platform/portal-auth.ts` (`portalPlaceOpens`), `commercial/client-logins.ts`.
- Migration `202612240007_released_documents_link`: the function that starts an e-mailed
  link accepts a released engagement until its file closes. No table changes, no new rights.
- New: `GET /api/ui/portal/bundles`. Changed: `GET /api/ui/portal/session` answers with no
  engagement when only released documents are left.
- `features/portal/final-documents.ts`, `native-portal-workspace.ts`, `core/session.ts`,
  `features/admin/client-logins.ts`.

## Verification

Run on 2026-12-24.

| Check | Result |
| --- | --- |
| `audit-completion-releases-bundles-ui.integration`, after a release through the application: the list with the exact fingerprint, nothing for a contact of another engagement, the portal without an open engagement, a new link by e-mail and one to hand over, a first sign-in after the release, everything refused once the file is closed | pass |
| The client's page in Chromium at 1440 and 390 px: the downloaded ZIP has the listed fingerprint, the receipt is recorded | pass, no failed request |
| `portal-auth.integration`: no link for an engagement in its countdown without a release, or closed | pass |

## Limits

- The release notice still goes to the contacts of the firm's release routing, by e-mail
  from the application. Live delivery needs the mail approval of the Microsoft 365 tenant.
- The confirmation of receipt is a statement of the client, not proof of a download.
- The bundle keeps its five parts: the signed report with the statements as a PDF, and four
  data files.
- Rollback: the previous release works with this database. It only hides the documents.

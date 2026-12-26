# A second SharePoint archive beside the daily library

Date: 2026-12-26. Decision: D-P119 in [docs/parity/README.md](../../parity/README.md). Base commit: `4ccca96f`.

## Why

One setup record served the installation. When the library for the daily work was active, no other library could be checked. So no
client could get a destination for archive copies, and no list of files could be prepared. The product owner approved an own setup for the archive.

## What changed

- Tables `M365ArchiveLibrary` and `M365ArchiveLibraryCheck` (migration `202612260001_archive_library`). Rows are only added.
- `GET`, `POST save` and `POST check` below `/api/ui/administration/microsoft365/archive-library`. Administrators only.
- The page **Second SharePoint archive** enters and checks the library. The panel for this on the page of the daily library is gone.
- `verifiedArchiveResource` accepts a library from this record when its newest check passed in the last 24 hours.

## What the tests show

| Suite | Shows |
| :--- | :--- |
| `apps/api/tests/m365-selected-resources.integration.ts` | With an active daily library: enter, refuse, check, choose. The setup of the daily library is the same before and after, row by row. Refusals of Microsoft (403, 429), an application that can open the unrelated site, a daily library, an old revision and two checks at the same time are refused with their reason. The everyday login cannot write the location but can run the check. |
| `apps/api/tests/admin-m365-pbc-records-copies-ui.integration.ts` | A reviewed archive gets its list of files for the own library while the daily one is active. A check from yesterday, from the future, unfinished or refused stops it. A new pass is enough to go on. |
| `packages/server/tests/login-table-rights.integration.ts` | The database rights of the logins fit the code. |
| `apps/ui/src/app/features/admin/archive-library.spec.ts`, `second-archive.spec.ts`, `sharepoint.spec.ts` | The page sends only reviewed values, keeps a refused entry, and shows the stored result. |
| `apps/api/tests/screen-render-ui.integration.ts` | The page opens in Chromium on a desktop and a phone. |

## Limits

Microsoft was simulated. No live tenant, site permission, group membership, upload or retention was checked. AuditSphere does not upload the
copy: the status of a request stays `BLOCKED_EXTERNAL`, and somebody copies the files and compares them with the list.

Going back: an earlier release ignores the two tables. Destinations chosen from the own record cannot be used there.

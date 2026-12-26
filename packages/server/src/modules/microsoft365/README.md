# Microsoft 365

Purpose: tenant setup and consent, administrator bootstrap, directory identities and access, and the SharePoint workspaces and selected resources the other domains store into.

Owned tables: the `M365*` models in `prisma/schema.prisma`.

Public services: `public.ts` exports `verifiedArchiveResource` and `currentArchiveLibrary`, used by Reporting's archive copies. Add an export there before another module needs one.

Nest composition: `microsoft365.module.ts` registers this module's controllers. Providers belong there too.

Allowed dependencies: platform services, Prisma and shared contracts. This module imports no other domain.

Quarterly access review: `access-review.ts` lists everybody's rights and records who confirmed them (D-P73). A confirmation counts only for the exact rights that were shown. Any new way of giving somebody a right must appear in its list.

Archive library: `archive-library.ts` keeps the location of the second SharePoint archive and its checks (D-P119). It reads the consented connection of the daily library and never writes it. Only the newest check counts, for 24 hours.

Critical rules: tenant, Graph, permission, credential or acceptance changes update `docs/microsoft365/` in the same change; secret values are never documented or returned. Live tenant acceptance is an external gate and is not part of CI.

Relevant tests: `apps/api/tests/m365-*.integration.ts`, `access-invitations-ui.integration.ts`, `tests/live/m365-storage.acceptance.ts` (real tenant).

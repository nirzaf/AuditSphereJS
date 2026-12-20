# C17 — Slice 9 Evidence: Administration Directory, Managed Groups, M365 Operations, PBC Storage & Records Archive Copies

Date: 2026-12-18  
Baseline SHA: `046b396b` (`main`)

## Scope Implemented (27 HTTP Routes -> 862/862 Mapped)

1. **Migration & Roles (`202612180199_admin_directory_groups_m365_pbc_storage_archive_copies`)**
   - Added 8 append-only immutable PostgreSQL tables with `prevent_transition_mutation()` triggers and guarded `auditsphere_api`/`auditsphere_report` grants:
     - `M365ManagedGroup`, `M365ManagedGroupRetirement`, `M365ExternalOperation`, `M365MailAuthorizationEvidence`, `M365SecondaryArchiveResource`, `PbcStorageCommandReceipt`, `RecordsArchiveCopyTarget`, `RecordsArchiveCopyOperation`.
   - Updated `prisma/schema.prisma` and `packages/server/scripts/provision-local-roles.ts`.

2. **Administration Directory & Managed Groups (`packages/server/src/modules/microsoft365/directory-groups-admin.ts`)**
   - `GET /api/ui/administration/directory/binding`
   - `POST /api/ui/administration/directory/search`
   - `POST /api/ui/administration/directory/bind`
   - `POST /api/ui/administration/directory/create` (idempotent, fails closed with `BLOCKED_EXTERNAL` when live Graph `User.Create` credentials are absent; `temporaryPassword` is always `null`)
   - `POST /api/ui/administration/directory/invite` (idempotent, fails closed with `BLOCKED_EXTERNAL` when live Graph `User.Invite.All` credentials are absent)
   - `POST /api/ui/administration/groups/approve`
   - `POST /api/ui/administration/groups/:id/members`
   - `POST /api/ui/administration/groups/:id/preview`
   - `POST /api/ui/administration/groups/change` (idempotent, fails closed with `BLOCKED_EXTERNAL` when live Graph `GroupMember.ReadWrite.All` credentials are absent)
   - `POST /api/ui/administration/groups/:id/retire` (append-only allowlist retirement preserving Microsoft memberships)

3. **Microsoft 365 Client Sites, Operations Recovery, Mail Evidence & Secondary Archive Resource (`packages/server/src/modules/microsoft365/m365-operations-admin.ts`)**
   - `GET /api/ui/administration/microsoft365/client-sites/:id/review`
   - `GET /api/ui/administration/microsoft365/client-sites/:id/staff-review`
   - `POST /api/ui/administration/microsoft365/client-sites/:id/request` (reviewToken-fenced)
   - `GET /api/ui/administration/microsoft365/operations/:id`
   - `POST /api/ui/administration/microsoft365/operations/:id/resume` (reconciliation review without blind repeat dispatch or password return)
   - `POST /api/ui/administration/microsoft365/mail-authorization-evidence/enroll` (strict base64 + size bounds + big-endian Int32-framed attestation SHA-256 matching `tenant.ts`)
   - `POST /api/ui/administration/microsoft365/resources/activate-archive` (draft revision + verified `M365TenantCapabilityVerification` fenced)

4. **PBC Storage Administration (`packages/server/src/modules/microsoft365/pbc-storage-admin.ts`)**
   - `GET /api/ui/administration/pbc-storage/backfill/plan`
   - `GET /api/ui/administration/pbc-storage/cleanup/plan`
   - `GET /api/ui/administration/pbc-storage/commands/state`
   - `POST /api/ui/administration/pbc-storage/commands/preview`
   - `POST /api/ui/administration/pbc-storage/commands/actions` (reviewBasis/requestHash fenced, idempotent receipts, real expiration transition for stale `DocumentUploadSession` rows, honest `BLOCKED_EXTERNAL` for unconfigured SharePoint backfill)
   - `GET /api/ui/administration/pbc-storage/commands/receipts/:requestId`

5. **Records Secondary SharePoint Archive Copies (`packages/server/src/modules/reporting/records-archive-copies.ts`, `records-archive-copies-ui-controller.ts`, `records-archive.ts`)**
   - `POST /api/ui/records/archive-copy-targets` (firm-admin versioned target revisions)
   - `POST /api/ui/records/archive-copies` (requires reviewed `COMPLETE` manifest; computes deterministic verification plan over every manifest entry; records `BLOCKED_EXTERNAL` honestly without live SharePoint upload)
   - `GET /api/ui/records/archive-copies/:operationId/evidence`
   - `GET /api/ui/records/archive-copies/:operationId/verification-plan`
   - Updated `GET /api/ui/records/archives/:id` to project `secondarySharePointCopy` when a copy operation exists.

## Verification Executed

- `bun --bun run build:server` -> Prisma generate + `tsc -b` passed cleanly.
- `bun scripts/parity/matrix.ts` -> **862 HTTP candidates, 970 total rows** (zero `No literal handler found` HTTP routes remaining).
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/admin-m365-pbc-records-copies-ui.integration.ts` -> **1 pass, 0 fail** (15.58s / 18.04s against Testcontainers `postgres:18.6`).
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/client-archive-ui.integration.ts` -> **1 pass, 0 fail** (7.08s / 7.29s).
- `bun scripts/verify-ci-workflow.ts` -> Passed (new suite wired into `package.json` `test:integration` and `.github/workflows/ci.yml` shard 7).

## Honest Boundaries & External Limitations

- Live Microsoft Entra ID / Microsoft Graph (`User.Read.All`, `User.Create`, `User.Invite.All`, `GroupMember.ReadWrite.All`, `Sites.Selected`, `Mail.Send`, dedicated client-site worker certificate, and live SharePoint secondary archive read-back) remain externally gated (`BLOCKED_EXTERNAL`) until real tenant credentials and admin consent are provisioned outside this local environment.

## 2026-12-20 — AC-34 secondary copy plan integrity

Baseline on main at c92389f6 passed the existing copy suite under Bun 1.5.0.
The reporting service now shares the offboarding review check and reads ordered
entry metadata without loading archive payloads. The verification endpoint checks
the original reviewed manifest and every stored file even after a later rebuild.
No migration, provider call, permission change or browser change was required.

Local checks on disposable PostgreSQL 18.6 and Fastify passed.

- `bun scripts/run-bun-tests.ts --integration apps/api/tests/admin-m365-pbc-records-copies-ui.integration.ts apps/api/tests/audit-release-archive-ui.integration.ts tests/compliance-archive-deadline.integration.ts` passed all three suites.
- Repeated the first suite with the exact limit case. All 1,000 files round-tripped. A 1,001-file request, an unreviewed archive, self-review, wrong review digest, invalid manifest digest and count mismatch returned 409 without creating operations. A truncated historical plan returned 409.
- `bun --bun run verify:affected` passed boundaries, compilation, both Angular builds and 571 unit tests. `bun --bun run lint`, `bun --bun tsc -p tsconfig.tests.json --noEmit`, `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.

AC-34 remains partial. Local metadata verification cannot establish SharePoint
delivery, independent byte read-back, permissions or provider retention.

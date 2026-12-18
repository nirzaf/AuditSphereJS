# C20 · Audit opinion, D08 signature approval, release and Records archive (18 December 2026)

This is a bounded synthetic verification of **J → K** in the [practice-management lifecycle](../../../PRACTICE_MANAGEMENT_LIFECYCLE.md), extending the [release-to-archive differential witness](../../parity/handoff/2026-12-17-release-archive-differential.md) with real PostgreSQL 18.6 persistence, lifecycle transitions and the Records archive UI HTTP endpoints.

## What is verified

- **Schema & role privileges:** Migration [`202612180190_audit_release_records_archive`](../../../prisma/migrations/202612180190_audit_release_records_archive/migration.sql) adds append-only `AuditOpinionRecord`, `AuditReportSignatureApproval`, `AuditDeliverableRelease`, `RecordsArchiveManifest`, `RecordsArchiveManifestEntry`, and `RecordsArchiveManifestReview`, plus monotonic-status `RecordsArchive` (`OPEN` → `BUILT` → `REVIEWED` → `FROZEN`). Database triggers enforce SHA-256 byte integrity on opinion/signed-report/manifest entries and reject updates/deletes on append-only records and backward status transitions on `RecordsArchive`.
- **Opinion, D08 image-signature/seal approval & `AUTHORIZE_FINAL_REPORT`:** [`audit-release.ts`](../../../packages/server/src/modules/reporting/audit-release.ts) binds an `AuditOpinionRecord` to the current approved materiality assessment and canonical report bytes, then binds `AuditReportSignatureApproval` to that exact `reportDigest`, an active unrevoked Partner `SignatureSpecimen`, and the latest `FirmSealSpecimen` (D08 image-signature assurance; never claims cryptographic PDF signing). [`lifecycle.ts`](../../../packages/server/src/modules/governance/lifecycle.ts) transitions `PARTNER_APPROVAL` → `DELIVERABLE_RELEASE` only when opinion, D08 approval, current materiality, risk clearance, and zero unresolved review notes hold.
- **Deliverable release & `RELEASE_FINAL_PACKAGE`:** `issueAuditRelease` requires the current signed report approval, an engagement-matched `NativeRepresentationScanVerification`, and an issued `FINAL_50` invoice (`finalInvoiceEvidence`), writing `bundleManifestSha256` and `portalUploadsFrozenAt`. `RELEASE_FINAL_PACKAGE` transitions `DELIVERABLE_RELEASE` → `COMPLIANCE_COUNTDOWN` only when all four prerequisites hold.
- **Records archive handoff, build, independent review, export & isolated restore:** [`records-archive.ts`](../../../packages/server/src/modules/reporting/records-archive.ts) and [`records-archive-ui-controller.ts`](../../../packages/server/src/modules/reporting/records-archive-ui-controller.ts) serve the 7 `/api/ui` endpoints consumed by the ported Angular `EngagementArchiveHandoff` and `ArchiveRecord` screens. Self-review is blocked (`409`), cross-firm access is denied (`403`), `verifyAndRestoreArchiveExport` verifies firm/archive identity, entry SHA-256 digests, and manifest digest before writing files to an isolated temporary directory (and refuses tampered bytes or wrong-firm exports with zero files written), and `LOCK_ARCHIVE` advances `COMPLIANCE_COUNTDOWN` → `ARCHIVED_READ_ONLY`.

## Commands and observed results

- `bun --bun run boundaries && bun --bun run build:server` — passed (exit 0).
- `bun scripts/run-bun-tests.ts --integration tests/lifecycle.integration.ts` — passed **1/1** in **16.49 s** (17.86 s wall) on Testcontainers PostgreSQL 18.6.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-release-archive-ui.integration.ts` — passed **1/1** in **6.66 s** (6.86 s wall) on Testcontainers PostgreSQL 18.6 + live NestJS/Fastify HTTP.

## Explicit boundaries and non-claims

- Uses synthetic actors, PNG specimens, PDF bytes, and disposable Testcontainers PostgreSQL 18.6 only.
- Does **not** verify live Microsoft Purview sensitivity/retention labels, SharePoint secondary access-copy execution, external storage custody, automated 60-day compliance countdown scheduling, or full upstream `I` programme/workpaper completion (`WORKPROGRAM_SUBMISSIONS_MISSING`, `SRM_NOT_COMPILED`, `CRITICAL_CONFIRMATIONS_PENDING` remain fail-closed at `APPROVE_MANAGER_REVIEW`).
- No production deployment, live tenant sign-in, or professional sign-off is established.

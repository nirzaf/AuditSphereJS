# AC-34 · Secondary archive target and staff revalidation

Base cc6c8a91. The [reference service](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Records/ArchiveCopyService.cs#L794-L864) compares the latest target, staff and permission evidence. Its [staff projection](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Documents/ClientSharePointSites.cs#L57-L87) checks effective assignment dates and the directory tenant.

The local target revision sequence belongs to the firm. The operation and staff digest belong to the archived engagement. This differs from the reference's client-specific target configuration. The local check uses explicit current engagement read grants for active audit staff, excluding unassigned, expired, scheduled and revoked access. It preserves the existing digest encoding. Missing or mismatched directory identities on otherwise eligible assignments stop planning. Target registration requires current firm-wide administration.

A reviewer can still read a blocked operation's history after a target or roster change. Historical plans with local user IDs, obsolete destinations or a different eligible staff set may need a new request. No existing rows are rewritten. If rollback is necessary, suspend new plans and retain the evidence while restoring the prior application build.

## Local checks

Bun 1.5.0, disposable PostgreSQL 18.6, synthetic identities and Chromium. No live Graph calls.

- Baseline `RUN_ARCHIVE_COPY_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/admin-m365-pbc-records-copies-ui.integration.ts` passed. The first expanded fixture violated the database rule requiring both identity fields together and the test copy needed an array check for Prisma JSON. Both were corrected without changing the schema.
- `RUN_ARCHIVE_COPY_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/admin-m365-pbc-records-copies-ui.integration.ts apps/api/tests/audit-release-archive-ui.integration.ts` passed in 32.06s and 33.85s. The API refused mismatched drive, group, revision and digest fields, superseded targets and a future administrator grant. A new current staff grant invalidated the old plan. Revocation invalidated the changed plan. Wrong-tenant and missing identities prevented new requests. Exactly 200 eligible staff passed and 201 were refused without truncation. The signed-in browser checked the blocked copy and earlier reviewed manifest. The separate release and isolated restore journey passed.
- `bun --bun run test:ui --include=apps/ui/src/app/features/audit/records.spec.ts --include=apps/ui/src/app/features/audit/archive-record.spec.ts` passed 69 tests. `bun --bun run lint`, `bun --bun run verify:affected` (609 tests, type checks and both production builds), `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.

This verifies a local plan only. Target registration does not establish external ownership, observed group membership, client namespace isolation, independent permissions, upload, read-back or retention. AC-34 remains partial.

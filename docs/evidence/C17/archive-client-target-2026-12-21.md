# AC-34 · Client-specific secondary archive target revisions

Base a694cdd3. The [reference service](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Records/ArchiveCopyService.cs#L60-L74) locks the named client and [allocates revisions per client](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Records/ArchiveCopyService.cs#L178-L187). Previously a new target for another client could supersede a firm's only current revision.

The internal registration route now requires and returns clientId. Its configuration digest includes that client. The request and verification-plan routes derive the client from the authorized archive. The client row lock orders target registration against those reads. The migration retains all previous target and operation records. It adds a composite client foreign key, client revision uniqueness and an insert guard against mismatched or unbound targets. No external calls or customer data were used.

## Local verification

- Bun 1.5.0, PostgreSQL 18.6 and automated Chromium. With the pinned Node 26.15.0 fallback configured, `RUN_ARCHIVE_COPY_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/admin-m365-pbc-records-copies-ui.integration.ts` passed before (25.44s) and after (34.79s). The existing browser review checked blocked status and historical manifest read-back. The HTTP assertions covered missing client, foreign firm, independent revision 1 with distinct digests, concurrent revisions 2 and 3, explicit wrong-client refusal, implicit selection and retained plan access. Direct database inserts rejected a foreign client, a different client's target and an unbound target. The legacy-shaped target was seeded after migration.
- `bun --bun run migration:rehearse` passed the isolated two-firm upgrade from 108 to 323 migrations, replay and role provisioning. Pre-upgrade dump and restore took 94 and 846 ms, forward dump and restore 222 and 5321 ms. The generic rehearsal does not seed a historic archive copy.
- `bun --bun run build:server`, `bun --bun run verify:affected` (609 tests, type checks and both Angular production builds), `bun --bun run lint`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.

## Rollout and limits

Apply the migration before activating the updated API. Retire old writers before accepting client-specific targets. If rollback is needed, suspend target registration and copy requests and keep the migration and evidence. Earlier software selects firm-wide revisions and cannot safely choose among overlapping revision numbers.

Local client binding cannot prove that a SharePoint library is approved for shared use. Selected-resource verification, namespace isolation, provider permission and file read-back, and retention remain open. The copy stays blocked externally.

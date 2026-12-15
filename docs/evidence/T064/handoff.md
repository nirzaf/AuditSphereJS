# T064 · Five private engagement categories

## 2026-12-15 · R031 and D04 · main · In review

The existing application now creates the [five required categories](../../requirements/CURRENT.md#L454) when risk clearance and an engagement first coexist. The Partner command handles existing drafts, draft creation handles earlier decisions and activation fills missing receipts on older eligible drafts. The separate acceptance-case flow uses its independent clearance. Internal setup issues no portal credentials.

### Files and decisions

- `prisma/schema.prisma` and `prisma/migrations/202612150020_engagement_directory/migration.sql` create scoped, immutable receipts and categories. A deferred constraint verifies completeness and clearance. `packages/server/scripts/provision-local-roles.ts` grants read and insert only. Prisma client generated locally. No transport or dependency changes.
- Under `packages/server/src/modules` the governance facade in `governance/public.ts` exposes `governance/engagement-directory.ts`. `governance/engagement-activation.ts` calls it during activation. See `governance/README.md`. The commercial callers are `commercial/acceptance.ts`, `commercial/client-acceptance-ui.ts` and `commercial/engagement-creation-ui.ts` with `commercial/accepted-directory.ts` checking current risk and period.
- `packages/server/src/platform/document-uploads.ts` selects a matching local prefix when one exists. Existing session keys remain unchanged. Graph uses the existing folder binding. See [configuration](../../microsoft365/application-configuration.md).
- D04 determines timing. The .NET `Documents/EngagementWorkspaceProvisioning.cs` provider operation and the internal taxonomy have distinct responsibilities. The initial Graph state records pending work only. No Graph call, notification, access grant, production migration or deployment occurred.

### Verification

`scripts/verify-task.mjs` registers both PostgreSQL suites. Both were already in the CI shards. The local Windows helper connects Testcontainers to WSL Docker. The fixtures use PostgreSQL 18.6, Bun 1.4.5 and Prisma 7.10.0.

The first T064 invocation passed `tests/acceptance-cases.integration.ts` (211.63 seconds). The fee test then returned HTTP 500 where the overpayment refusal expected HTTP 400 at line 378. Two preceding requests took over 13 seconds during overlapping local builds. The serial rerun retained the original refusal and all other assertions.

The first affected run also exposed an import-order failure in `tests/m365-policy.test.ts`. Importing `packages/server/src/platform/storage.ts` through governance initialized S3 before the test configured its loopback port. The adapter now reads the bucket and constructs the client together on first local use. The regression imports before configuration and checks both the HEAD and PUT paths. `bun scripts/run-bun-tests.mjs tests/m365-policy.test.ts` passed 3 of 3 with 11 assertions against the loopback HTTP fixture.

The serial `bun --bun run verify:task -- T064` exited 0 with 2 of 2 integration files. The acceptance-case scenario passed in 215.69 seconds, including the injected category failure, rollback, immutable five-row retry, audit count, unchanged permission counts, unbound Graph selection and the local category prefix. `apps/api/tests/fee-payments-ui.integration.ts` passed in 360.90 seconds. The current Partner decision owned the draft's five categories before payment. Concurrent confirmation left one directory audit event and five categories. The nested Chromium scenario passed in 38.8 seconds with `RUN_ACTIVATION_BROWSER=1` and the same reference build as C07. Both UI builds use the same Nest backend. `bun scripts/verify-ci-workflow.mjs` passed the security, sharding and clean-install checks.

### Recovery and limitations

The database constraint and command transaction roll back a failed insert. Retrying an accepted command cannot rewrite the receipt. The additive migration has no destructive down script. Keep the tables on code rollback and rerun the role provisioning script on upgrade. No downgrade or production restore was tested. Legacy drafts can be reconciled on successful activation. Bulk historical backfill, remote Graph operations and template provisioning are outside this evidence.

After the storage fix, an overlapping contact signature edit required a fresh server declaration build. The fresh working-tree `bun --bun run verify:affected` passed server and test compilation, both Angular production builds and 212 tests in 41 files with 81,506 assertions. `bun --bun run lint` and `bun --bun run contracts:check` exited 0. This working-tree check included the separate portal and directory scope follow-ups. The task test used the pre-follow-up payment scenario. Hosted checks on the individual commits are tracked in the parity progress log.

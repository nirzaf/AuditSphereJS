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

## Workspace provider retry

2026-12-21 · ARCH-06 and M1-06 · Bun 1.5.0, disposable PostgreSQL 18.6 and local HTTP fixture.

The original provisioning test passed on `39e69580`. A new 900-second
Retry-After case reproduced early completion one millisecond before the
deadline. After syncing to `5693e5e6`, workspace claims, status queries,
administrator checks and reviewed operator commands share a persisted
deadline. The claim checks both the attempt and operator revision when
recording a deferred response. The request and actor are unchanged.

- `bun --bun run build:server`, then `bun test packages/server/tests/operation-commands.test.ts packages/server/tests/administration.test.ts` passed 11 tests.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/m365-workspace-provisioning.integration.ts` passed. The fixture verified no early provider request, an HTTP date at token acquisition, a short delay at upload, folder reuse, a single binding, ten-attempt exhaustion and a refused administrator action.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/operator-commands-ui.integration.ts apps/api/tests/m365-selected-resources.integration.ts apps/api/tests/m365-tenant-connection.integration.ts` passed all three files. Rearming preserved the deadline without reporting a lease. Cancellation stopped scheduling and preserved the restriction.
- `bun --bun run test:ui '--include=apps/ui/src/app/features/admin/operations*.spec.ts'` passed 46 tests in five files. This was component verification. No interactive browser or live tenant was used.
- `bun --bun run lint`, `bun --bun run verify:affected` (619 tests, both production Angular builds), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed. Lint and `bun --bun run typecheck:built` passed again with the operator regression.
- `bun scripts/parity/rehearse-upgrade.ts` verified 108 to 326 migrations, replay and both isolated restores for two synthetic firms. See [upgrade and rollback cautions](../../microsoft365/verification-and-troubleshooting.md#workspace-retry-deadlines). No transport contract changed.
- `bun --bun run verify:task -- T064` passed the acceptance questionnaire, fee payments and workspace provisioning. The task recipe now includes the provisioning suite.

## Administrator workspace retry

2026-12-21 · ARCH-06 and M1-06 · baseline `91588513` · Bun 1.5.0, PostgreSQL 18.6 Testcontainers and a loopback HTTP provider.

A new test first failed because a freshly reviewed workspace was eligible immediately after a manual 429. Automatic operations alone could not cover a client without a queued operation. Manual throttling now records a workspace deadline and an administrator event under the existing review and publication locks. It increments the workspace revision and leaves previous binding evidence unchanged. New claims and reviews honor the wait. This does not recall in-flight requests or prove remote recovery.

- `bun --bun run build:server` and `bun scripts/run-bun-tests.ts --integration apps/api/tests/m365-workspace-provisioning.integration.ts` passed. The authenticated HTTP fixture received a blocked command, read the wait and verified zero additional provider requests on retry. The service fixture verified stale review rejection, another client's eligibility, a worker blocked one millisecond before expiry, exact-boundary recovery, retained binding identity, the five-minute floor and two administrator audit events. An ordinary 500 and a denied site retain their failure checks.
- `bun --bun run test:ui --include=apps/ui/src/app/features/admin/workspaces.spec.ts` passed seven component tests. No interactive browser session or live tenant was used.
- `bun --bun run lint`, `bun --bun run verify:affected` (619 tests, server and both Angular production builds), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed. No request or response fields changed.
- `bun scripts/parity/rehearse-upgrade.ts` passed migrations 108 to 327, replay and both isolated restore checks. [Deployment and rollback](../../microsoft365/verification-and-troubleshooting.md#administrator-requests) require the nullable column to remain available.
- `bun --bun run verify:task -- T064` passed the acceptance questionnaire, fee payments and workspace integration suites.

## Operator workspace deadlines

2026-12-21 · ARCH-06 and M1-06 · Bun 1.5.0 and synthetic PostgreSQL 18.6.

Starting at `65b5a78a`, the new operator API case returned PENDING and no next attempt during a manual workspace wait. Synced the unrelated firm expense work through `598510a0`. Overview, exact lookup and operator review now use the later applicable deadline. A single firm-scoped query reads active primary workspace waits for the queued provisioning clients on the page. No workspace details are added to the overview. No migration or transport change is required. Reverting the read change would restore the display discrepancy while leaving worker enforcement intact.

- `bun --bun run build:server` and `bun test packages/server/tests/administration.test.ts packages/server/tests/operation-commands.test.ts` passed 12 tests. Covered the lease floor, unrelated clients, other operation kinds and terminal states.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/operator-commands-ui.integration.ts` passed. A new wait applied to a never-started operation and a rearmed one. All three authenticated reads agreed. A stale cancellation preview was rejected, the original receipt stayed unchanged, the later provider deadline won and the expired manual wait disappeared.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/m365-tenant-connection.integration.ts` passed including scoped discovery.
- `bun --bun run test:ui '--include=apps/ui/src/app/features/admin/operations*.spec.ts'` passed 46 tests in five files. No interactive session or external Microsoft tenant was used.
- `bun --bun run lint`, `bun --bun run verify:affected` (620 tests and both Angular production builds), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.
- `bun --bun run verify:task -- T064` passed the questionnaire, fee payments and workspace provisioning integration suites.

## Restricted workspace logins

2026-12-21 · M1-06 / ARCH-06 · started at `5be05dae`, synced the unrelated receivables change at `3831a83d`. Bun 1.5.0, disposable PostgreSQL 18.6 and loopback selected-site responses.

The new non-owner API scenario failed with PostgreSQL 42501 reading M365ConnectionRevision. Worker discovery then exposed a missing read of the activation ID used to order the queue. The local role provisioner now permits the required input reads, workspace publication, binding verification, append-only events and retry fields. The service requests only the fields used for site configuration and workspace publication and only the new event ID after insertion. No transport, Graph permission, business approval or schema change.

- `bun --bun run build:server` and `bun scripts/run-bun-tests.ts --integration apps/api/tests/m365-workspace-provisioning.integration.ts` passed. The existing fixture retains its owner-driven cases. New child processes authenticate as auditsphere_api or auditsphere_worker, verify their identity and non-superuser status and use the compiled services. Manual throttling blocked worker calls until expiry. A worker throttle deferred publication until the next deadline. Manual provisioning, automatic publication and repeat verification retained exactly two verified bindings across two engagements. Replaying the reviewed recovery command returned its retained receipt and incremented the revision once.
- Privilege checks excluded event modification, reading reasons, writing setup request IDs, editing templates, activating connections, changing the acceptance decision reference and retargeting binding roots. Only the API could update the manual deadline.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/m365-tenant-connection.integration.ts apps/api/tests/m365-selected-resources.integration.ts apps/api/tests/operator-commands-ui.integration.ts` passed all three files.
- `bun scripts/parity/rehearse-upgrade.ts` passed migrations 108 to 327, replay, local role provisioning and both isolated restores.
- `bun --bun run lint`, `bun --bun run verify:affected` (622 tests, 127 files, both Angular builds), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.

No interactive UI change. Existing development databases need the updated local role provisioner. A source revert does not revoke previously applied grants. Review any privilege rollback separately. No deployed account was changed. Live provider authorization, recovery and mail acceptance remain open.

`bun --bun run verify:task -- T064` passed the acceptance questionnaire, fee payments and provisioning including the restricted service logins.

## 2026-12-22 — Retain the tested SharePoint connection

Base `9615f031`, Bun 1.5.0, disposable PostgreSQL 18.6 and a loopback Graph
fixture. Before the fix, the new regression in
`apps/api/tests/m365-workspace-provisioning.integration.ts` failed because
the administrator review was eligible after replacing the connection and
reprovisioning the client against the same library.

`workspace-administration.ts` and `workspace-provisioning.ts` now reject a
different connection revision, tenant, site, drive or client workspace before
an engagement probe. Publication also compares the engagement and PBC folder
IDs. The replacement case sent zero Graph calls during both rejected checks.
Seven conflicting publication inputs left the binding and administration
event count unchanged. The same suite retained successful original-scope
rechecks and exercised restricted worker and API database logins.

- `bun --bun run verify:task -- T064` passed acceptance cases, fee payments and workspace provisioning (19.64 seconds for the final provisioning suite).
- `bun --bun run lint`, `bun --bun run verify:affected` (637 tests and both Angular builds), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.

No migration, grant or contract change. No tenant was contacted. See
[recheck guidance](../../microsoft365/verification-and-troubleshooting.md#2026-12-22--rechecking-an-engagement-after-a-connection-change).
Live tenant evidence and D08 remain pending. This does not authorize moving a binding.

## 2026-12-22 — Current workspace and repository status

Base `232f90bc`, Bun 1.5.0, PostgreSQL 18.6 Testcontainers and simulated
Graph. Before the fix the list returned READY after a replacement connection
became active without a site configuration. The workspace administration
service now compares stored targets with the active configuration for both
list and review. The review token includes the saved location. Administrators
must refresh any open reviews on upgrade.

The provisioning integration test checked both reads before rotation, with
a changed root, after restoring the root, with the replacement connection
alone, with its matching site configuration and after client reprovisioning.
The final result was READY for the client and STALE for the old engagement.
The original test date remained available. A root change without a revision
increment blocked engagement provisioning and rejected the old client review
with `revision.stale`. No Graph calls occurred during these reads or refusal.

- `bun --bun run verify:task -- T064` passed acceptance cases, fee payments and workspace provisioning (23.10 s for provisioning).
- `bun --bun run test:ui --include=apps/ui/src/app/features/admin/workspaces.spec.ts` passed seven existing component tests. No interactive browser verification of the new values.
- `bun --bun run lint`, `bun --bun run verify:affected` (637 tests, type checks and both Angular builds), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.

No schema, grant or response shape changes. The status is derived at read
time. See [stale status guidance](../../microsoft365/verification-and-troubleshooting.md#2026-12-22--stale-workspace-and-repository-status).
Live grant verification and D08 remain open.

## 2026-12-22 — Engagement repository pagination

Base `fea92dd5`, Bun 1.5.0, PostgreSQL 18.6 Testcontainers, simulated Graph.
The Microsoft 365 workspace controller and service now support an optional
`clientId` for bounded engagement pages. Per-client lookahead replaces a
shared 2,500-row scan. The Angular workspace component and decoder support
the additive `hasMoreEngagements` field, preserve the client page and clear
the selected review when changing pages. No migration or permission changes.

- `RUN_WORKSPACE_PAGES_BROWSER=1 bun --bun run verify:task -- T064` after the UI build with the pinned Node fallback passed acceptance, payments and provisioning. The API exercised 2,501 equal-timestamp engagements, checked IDs on pages 0, 1, 100 and 101, retained another client's visibility and refused malformed, signed-out, unknown-client and non-administrator requests.
- The existing Playwright harness ran two authenticated Chromium tests at 1440 and 390 pixels. Each opened engagement 26 by its exact ID, checked the disabled provisioning action, moved forward and back, confirmed the review closed and returned to the overview without horizontal document overflow. No page errors or failed UI API responses were observed. No provider calls were made by the paging scenarios.
- `bun --bun run test:ui --include=apps/ui/src/app/features/admin/workspaces.spec.ts` passed nine tests including mismatched response rejection and return to a later client page.
- `bun --bun run lint`, `bun --bun run verify:affected` (637 tests, type checking and both Angular builds), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.

See [workspace navigation](../../microsoft365/verification-and-troubleshooting.md#2026-12-22--finding-later-engagement-repositories).
The disposable session does not establish live Microsoft access or D08 acceptance.

## 2026-12-22 — Administration workspace totals

On base `1077b770`, changing one root folder left the overview at eight
ready workspaces when the detailed review showed seven. The administration
service now counts primary workspaces in one repeatable-read snapshot using
the review's active location. The Angular overview displays both totals and
links to the review. No migration, contract or grant changed.

- `RUN_WORKSPACE_PAGES_BROWSER=1 bun --bun run verify:task -- T064` passed with Bun 1.5.0, pinned Node 26.15.0 for Playwright, disposable PostgreSQL and simulated Graph. The workspace test compared the overview and list through root drift, replacement with and without configuration, and reprovisioning. No provider requests came from these reads.
- Both Chromium cases at 1440 and 390 pixels checked the displayed totals against the seeded list, opened review through the new link and paged through engagement history without horizontal overflow, page errors or failed UI API responses.
- `bun --bun run test:ui --include=apps/ui/src/app/features/admin/access-contracts.spec.ts` passed six tests. `bun --bun run lint`, `bun --bun run verify:affected` (637 tests, type checks and both Angular builds), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.

[Operator guidance](../../microsoft365/verification-and-troubleshooting.md#client-workspace-readiness-totals).
Live tenant verification and D08 remain pending.

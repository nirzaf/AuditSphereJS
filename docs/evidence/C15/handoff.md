# C15 · Group creation and membership · 2026-12-16

Target main 180ef1361962f313b6ac7785cc8eecd8bf483367. Source master a4bbafa0c5ab2568253fb2d74de1727f8c56166a, read-only. Compared ConsolidationService.Groups, ConsolidationOverviewQuery, ConsolidationGroupWorkspaceQuery and UiEndpoints.Consolidation. The two Angular feature files match the source snapshot.

Four operations in PeriodIntakeController call consolidation-groups.ts. Group creation and its MANAGE grant commit together. All writes record security events. Exact grant checks, firm and session locks, composite foreign keys, date exclusions and immutable history protect the membership workspace. Exact receipt lookup preserves group revision across filters and pages. Percentages use decimal strings with up to six fractional digits. JSON numbers pass through the HTTP parser before decimal conversion, so canonical strings are preferable. D-P34 describes role limits.

## Evidence

- Reference SDK 11.0.101 dotnet vstest on AuditSphereOps.Api.Tests.dll filtered to ConsolidationWorkspaceApiTests.GroupCreation and GroupMembership passed both cases in 93 seconds. The default loopback port was unavailable and the reference refused PostgreSQL 18. The successful run used isolated PostgreSQL 19.

- On macOS arm64 with Bun 1.4.5, bun scripts/parity/rehearse-upgrade.ts verified 108 to 158 migrations, replay, role provisioning, 30 table checks and isolated two-firm restore. Migration 202612160067 requires PostgreSQL btree_gist. Reapply role provisioning. Issue no implicit grants. For rollback withdraw the routes and retain the new history, or restore a verified pre-upgrade backup in isolation and reconcile intervening writes before cutover.
- bun --bun run build:server, contracts:generate and openapi:generate succeeded. The generated capability enum includes CONSOLIDATION_CREATE. The staged checkout passed verify:affected (320 Bun tests and both Angular builds), lint, contracts:check, bun scripts/verify-ci-workflow.ts and bun audit (992 packages).
- bun --bun run test:ui with --include='**/consolidation/group-membership.spec.ts' and --include='**/consolidation/overview.spec.ts' passed 17 tests. After bun --bun run ng build ui, RUN_GROUP_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-ui.integration.ts passed with disposable PostgreSQL 18.6. The first fixture omitted the revoking actor. The test now supplies it. Covered XSRF refusal, firm and client restrictions, competing inserts, shared interval endpoints, adjacent dates, exact percentages and lookup, read-only grants, revocation, expiry, audit counts and database enforcement.
- Chromium created a synthetic group, submitted a member, reloaded and compared the populated legal-entity perimeter in the reference and target builds against the same NestJS fixture. PNG bytes matched at 390 and 1440 pixels. No production data or deployment.

## Open

The overview has no persisted scopes yet. Next implement scope-options against overlapping approved members, reporting periods and approved FX inputs, then revision-pinned scope creation. Remaining scope lifecycle, component, ownership, advanced, journal, run, legacy data migration, audited oversight, external sign-off and full visual coverage remain open.

## 2026-12-16 · Initial scope versions

Baseline main 32d94fdb038763fabe018fc084ed8bb91ee348ef and source master a4bbafa0c5ab2568253fb2d74de1727f8c56166a. Compared ConsolidationScopeCreationQuery, ConsolidationService.Scopes, ConsolidationOverviewQuery, UiEndpoints.Consolidation and the Angular overview. Reference SDK 11.0.101 dotnet vstest with the ConsolidationWorkspaceApiTests.ScopeCreationOptions filter passed one case on disposable PostgreSQL 19 in 81 seconds. That reference case also tests workspace paging, which remains open on the target.

GET group scope-options selects up to 500 periods intersecting any approved membership, including historical dates, and 200 approved configurations per kind. POST scopes pins the reviewed revision, eligible client period and any approved FX inputs. Concurrent creates allocate distinct versions. Group overview and exact receipt recovery read the retained drafts. PREPARE is independent from membership changes. READ does not expose the picker. No existing grants changed.

Migration 202612160068 adds the PREPARE grant option, scoped period keys, currency approval references, perimeter and input validation, per-period version uniqueness and immutable history. Reapply role provisioning. Roll back application routes while retaining data and withholding new grants. Before returning to the previous application, revoke PREPARE grants through the append-only revocation table. Test a pre-change restore separately and reconcile any later activity before cutover.

Limits include initial draft versions only. Same-currency inputs with FX pins are refused even though the source service can retain them. No external data or provider action. The overview counters represent empty downstream collections. Scope detail and deliverables after successful navigation, approvals, corrections, approved-run roll-forward and advanced methods require further work. Keep D-P35 provisional.

Verification on macOS arm64 with Bun 1.4.5 and PostgreSQL 18.6

- bun scripts/parity/rehearse-upgrade.ts passed 108 to 159 migrations, replay, role provisioning, 30 table checks and isolated restore of two synthetic firms.
- bun --bun run build:server and RUN_GROUP_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-ui.integration.ts passed. Cases include cross-firm and expired access, missing pins, interval boundaries, distinct concurrent versions, stale revisions, FX approvals, direct database rejection, audit counts and immutable drafts. Chromium selected the period, method and currency, compared both populated forms at 390 and 1440 pixels against the reference build on the same Nest fixture, changed membership in a second tab and verified HTTP 409 plus the visible revision reload. Successful creation was tested via HTTP. The browser did not exercise successful detail navigation.
- bun --bun run test:ui with the same two include filters passed 17 tests. After correcting an inferred UUID type in the test helper, the staged checkout passed verify:affected, lint, contracts:check, bun scripts/verify-ci-workflow.ts and bun audit (992 packages).

## 2026-12-16 · Draft workspace and ownership

Main 63f7cb6f34e5631cd4db6e1bd35b2ba9c5a630dc, read-only master a4bbafa0c5ab2568253fb2d74de1727f8c56166a. Compared ConsolidationScopeWorkspaceQuery, ConsolidationQuery, ConsolidationOwnershipWorkspaceQuery, ConsolidationService.Ownership and approval readiness in ConsolidationService.Scopes. SDK 11.0.101 dotnet vstest on AuditSphereOps.Api.Tests.dll filtered to ConsolidationWorkspaceApiTests.Ownership and ScopeWorkspace_AccessDenied passed three cases in 97 seconds against disposable PostgreSQL 19.

The fieldwork workspace reads the retained scope and current distinct period members. Each readiness row explains the missing component. The picker supports literal case-insensitive search, independent selected member resolution and separate paging. Ownership records exact decimal strings, evidence, effective dates and the actor. The group overview counts retained edges. D-P36 records the membership restriction. Migration 202612160069 adds scoped keys, cycle and eligibility guards and append-only storage. Reapply database grants. Roll back by withdrawing these routes and preserving history. Reconcile retained relationships before using an earlier application that cannot display them.

- Bun 1.4.5, macOS arm64, disposable PostgreSQL 18.6. bun scripts/parity/rehearse-upgrade.ts verified 108 to 160 migrations, replay, role provisioning, 30 table checks and isolated two-firm restore.
- bun --bun run build:server and RUN_GROUP_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-ui.integration.ts passed. Checked stale pins, revoked and foreign access, page bounds, literal wildcard searches, expired windows, incomplete review, duplicate pairs, opposing concurrent writes, indirect cycles, direct database rejection, exact receipts and audit counts.
- bun --bun run test:ui --include='**/consolidation/*.spec.ts' passed 83 tests across eight files. Chromium retried after the visible stale revision warning, opened the saved draft, verified disabled self-approval, added 82.123456% ownership and reloaded. Readiness and ownership PNGs matched at 390 and 1440 pixels against the reference Angular build using the same NestJS data. The isolated fixture initially omitted PortfolioUiController and returned 404 for workspace availability. The corrected fixture checked all UI responses and saw only the expected 409 failure.

Scope detail, deliverables and intercompany reads are partial. Only empty downstream histories, unpinned components and NO_RUN are represented. No operational validation of financial packages, external packs, taxonomy selection, positive approval paths, archived outputs, populated histories, legacy migration or production readiness. Next implement scoped external pack intake and its retained lines, then independent reconciliation, review and pinning.

## 2026-12-16 · C15 external component packs

Target e4558857c877824131b5af21615828d30e8a38cb on main, reference a4bbafa0c5ab2568253fb2d74de1727f8c56166a on master. Six more partial operations cover history, detail, submission, reconciliation, return and approval. The matrix now records 18/42 consolidation candidates and 353 HTTP candidates across 970 rows. Pinning, component lifecycle, legacy imports and full parity remain open.

The .NET 11 ExternalComponentPacks test passed in 89 s on isolated PostgreSQL. A separate ComputeExternalPackDigest probe held the normalized hash fixed while changing taxonomy and observed identical digests because string.Join included the iterator type name. D-P37 preserves the normalized SHA-256 and binds context and actual sorted values separately. Do not replace legacy hashes without migration evidence. The raw file stays in the browser. The server receives a hash claim and typed lines. Group grant mapping remains provisional.

On Bun 1.4.5, bun scripts/parity/rehearse-upgrade.ts passed migration 108 through 161, replay, role provisioning, 30 table checks and isolated two-firm restore. The compiled API integration exercised independent actors, scope and firm denial, invalid hashes, precision, totals, XSRF, stale revisions, 205 lines on three pages, competing submissions and terminal decisions, linked returns and bridge review. The Angular consolidation selection passed 83 tests. Roll back the application as a unit while retaining immutable records and the additive tables. Rehearse a coordinated restore before any database reversal.

RUN_GROUP_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-ui.integration.ts passed in 73.74 s including Playwright (6.6 s). Initial combined traffic hit 429. Only the opt-in browser fixture waits for a fresh rate window. The strict test project rejected the Bun global so the wait uses node:timers/promises. Both Angular builds used the same Nest fixture. Upload, reload and retained line inspection passed with byte-identical selected detail PNGs at 390 and 1440 px. This does not compare backend responses against a running .NET instance. Tracked snapshot verify:affected passed with both Angular builds and 320 Bun tests. Lint, contracts:check, verify-ci-workflow and bun audit passed (992 packages). Local duplicate skill directory excluded and untouched.

## 2026-12-16 · C15 external component pin and approval

Baseline 6cacdb61e99c057d5e7119f3f1025ddac1d587e2 on main passed [all 15 hosted jobs](https://github.com/nirzaf/AuditSphereJS/actions/runs/49685483198), including 109 integration files and 14 browser journeys. Reference master remains a4bbafa0c5ab2568253fb2d74de1727f8c56166a. Its previously executed ExternalComponentPacks test explicitly pins, checks reviewer eligibility, approves and reads the component. Compared SubmitExternalComponentAsync, GetComponentApprovalReadinessAsync, GetComponentCurrentnessAsync and ReadinessRow to the new handlers. Corrected pending readiness to report incompatible until approval.

Migration 162 adds ComponentPin and PinApproval with unique scope/entity and approval keys, retained history triggers and restricted application privileges. Only the exact controlled profile is represented. Metadata comes from the immutable pack. Both commands check currency, membership and digest within the authorized transaction. Separate append-only security events record accepted commands. No change to ledger postings. Preserve the tables on application rollback and coordinate restoration before reversing the schema.

On macOS arm64 with Bun 1.4.5, bun scripts/parity/rehearse-upgrade.ts passed 108 through 162, forward replay, role checks and isolated restore for two firms. After bun --bun run build:server, bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-ui.integration.ts passed in 6.11 s. Covered firm and XSRF denial, invalid percentage and method, returned source, stale group revision, concurrent duplicate pins and reviews, database self-approval rejection, immutability, audit counts, independent selected resolution, readiness and staleness after membership changes.

RUN_GROUP_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-ui.integration.ts passed in 74.64 s including Playwright in 7.9 s. A previous repeat timed out with the review box checked and submit disabled after a rapid change. Now the journey observes review clearing after changing 99.999999 to 100 before reconfirming. It verifies persisted submission and byte-identical Components & Intake panels at 390 and 1440 px against the reference Angular build using the same synthetic Nest API. No independent live .NET browser comparison. Angular consolidation tests passed 83/83. Tracked snapshot verify:affected passed 320 Bun tests and both production Angular builds. Lint, contract schemas, OpenAPI, workflow checks and audit passed (992 packages). Existing untracked skill directory untouched. D-P38 records the profile constraint. Internal packages, translated reporting, perimeter approval, full differential and migration of historical records remain open.

## 2026-12-16 · C15 intercompany matching and independent review

Baseline 3900741969bd7a57b5e37d73f5397cca3ec5908b on main passed [15 hosted jobs](https://github.com/nirzaf/AuditSphereJS/actions/runs/49687536105) in 221 s with 109 integration files, 14 Playwright journeys and two published asset receipts. Read-only .NET master a4bbafa0c5ab2568253fb2d74de1727f8c56166a passed the ConsolidationWorkspaceApiTests.IntercompanyMatches filter on isolated PostgreSQL 19 in 87 s. Reviewed ConsolidationService.Intercompany, ConsolidationQuery, ConsolidationOverviewQuery and UI contracts.

Migration 163 introduces retained intercompany evidence and independent approvals. Exact six-place inputs are bounded by both absolute balances. PostgreSQL checks each row, so summing the bounds guarantees grouped amounts cannot exceed the smaller aggregate absolute balance. Approval checks for a second row matching all five group dimensions. Current perimeter, effective membership, scoped grants, same-firm foreign keys, immutable receipts and security events protect the commands. Only approved external pins supply code suggestions. Internal package validation and automatic elimination remain open. Roll back application and workflow changes together, preserving the additive tables and evidence for coordinated recovery.

On macOS arm64 with Bun 1.4.5, bun scripts/parity/rehearse-upgrade.ts passed forward migration 108 through 163, replay, role provisioning and two-firm restore. The compiled server and bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-ui.integration.ts apps/api/tests/intercompany-ui.integration.ts exercised separate PostgreSQL 18.6 fixtures. Covered tenant and grant denial, XSRF, stale membership, invalid precision and balance limits, outside review, self-review rejection, competing approvals, group completeness, retained audit and paging. Opposing differences yielded zero net and 0.246912 gross across two rows with page size one. Added the new suite to shard 4, the lightest summed file duration on the baseline (78.79 s).

RUN_MATCH_BROWSER=1 with the intercompany integration passed in 9.12 s including Playwright in 2.9 s. The target reviewed IC-3, filtered unresolved exceptions, submitted IC-4 with a partial settlement, reloaded and showed gross residual 0.000002 with self-approval blocked. Both Angular builds rendered byte-identical intercompany panels at 390 and 1440 px against the same Nest API. This does not demonstrate full live backend equivalence. Angular consolidation tests passed 83/83. The tracked snapshot passed verify:affected with 320 Bun tests and both Angular builds, lint, contracts:check, verify-ci-workflow and bun audit (992 packages). The untracked skill directory remained untouched.

## 2026-12-16 · C15 perimeter approval and group journals

Target 62939113e55873beac02eeb025079bef9d63f0b4 on main passed [15 hosted jobs](https://github.com/nirzaf/AuditSphereJS/actions/runs/49689246903) in 215 s with 110 distinct integration files, 14 Playwright journeys and both asset receipts. Read-only reference master a4bbafa0c5ab2568253fb2d74de1727f8c56166a passed the .NET 11 ConsolidationWorkspaceApiTests filters ScopeWorkspace_EliminationJournals and ConsolidationJournalApproval on isolated PostgreSQL 19 (2 tests, 94 s). Compared the capability, perimeter and journal services, routes, workspace queries and Angular decoders.

Migration 164 retains group profiles, evidence, independent approvals, journal lines, review history and exclusive match reservations. Only the restricted fully owned same-currency profile can progress. The internal capability service uses existing group MANAGE grants and records evidence without exposing a new HTTP administration route. Synthetic acceptance in the fixture confers no business acceptance. D-P40 records stricter currency, precision and independent resubmission checks. Fractional JSON numbers are unsupported. Use decimal strings. Translated scopes, historical imports, profile retirement, internal financial packages, runs and operational acceptance remain open. Roll back the application and role changes together, preserve accounting records and verify coordinated recovery before any schema reversal.

Bun 1.4.5 on macOS arm64 ran bun scripts/parity/rehearse-upgrade.ts through 108 to 164, replay, role checks and isolated two-firm restore. After bun --bun run build:server, bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-ui.integration.ts apps/api/tests/intercompany-ui.integration.ts exercised PostgreSQL 18.6. Covered self and foreign denial, missing method approval, stale revision, two competing perimeter approvals, invalid currency and precision, XSRF, duplicate journal numbers, return with required reason, resubmit, approval, immutable lines, outside match rejection and concurrent reservation conflicts. A conflicting two-match approval failed through the service and the database, preserving the second match for another approval. Direct unlinked reservation failed.

RUN_MATCH_BROWSER=1 with the intercompany test passed in 13.59 s including Playwright in 4 s. The target approved EJ-006, blocked unbalanced submission and saved EJ-007 with exact 1200.123456 on both sides. Both Angular builds showed retained descriptions after reload and produced byte-identical journal panels at 390 and 1440 px against the same synthetic Nest API. This comparison excludes independent .NET browser execution.

The tracked snapshot passed verify:affected with 320 Bun tests and both Angular production builds, lint, contracts:check, verify-ci-workflow and bun audit (992 packages). Angular consolidation selection passed 83/83. The pre-existing untracked skill directory remained untouched.

## 2026-12-16 · Restricted consolidation runs

Target e8f173858c350c0cbb05234515fb899185dbafd3 on main passed [15 hosted jobs](https://github.com/nirzaf/AuditSphereJS/actions/runs/49690942533) in 214 s including 110 integration files, 14 browser journeys and both asset receipts. Read-only reference master a4bbafa0c5ab2568253fb2d74de1727f8c56166a passed 3 .NET 11 domain tests on isolated PostgreSQL 19 in 83 s. VSTest filters included RestrictedConsolidation_IsDeterministic, ConsolidationEliminationKinds_Require and GroupWorkflow_UsesApprovedComponentPackages. The first test build stopped without diagnostics after Domain. Retrying the test assembly serially without rebuilding dependencies, shared compilation or analyzers succeeded.

The compiled reference ConsolidationCalculator.Compute produced 136139f9733a2721919113338db773a8a568fe11327f3cb1f5e28bdfcf5e6156 and zero AP and AR for the two balances, match and journal reproduced in packages/server/tests/consolidation-calculation.test.ts. Bun matched the hash and amounts. D-P41 records deterministic tie handling. D-P37 still applies to package identity. The fixture cannot establish historical migration equivalence.

Bun 1.4.5 on macOS arm64 ran bun scripts/parity/rehearse-upgrade.ts through 108 to 165, replay, role provisioning, 30 table checks and a two-firm restore. Migration 165 appends balanced immutable runs and independent reviews. Roll back application and role changes together and retain financial history pending coordinated restore verification. Only approved restricted same-currency external components are supported. Internal packages, translation, deliverables, high-volume measurements and business acceptance remain open.

After bun --bun run build:server, bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-ui.integration.ts apps/api/tests/intercompany-ui.integration.ts passed against PostgreSQL in separate processes. Covered draft and incomplete group rejection, concurrent idempotence, exclusion of reserved and outside matches, six-place amounts, XSRF, foreign and self denial, database review and retention, stale approval rejection and suppression of stale financial lines after journal and membership changes. Angular consolidation selection passed 83/83.

RUN_MATCH_BROWSER=1 with the intercompany integration passed in 74.99 s. The first comparison hit HTTP 429 on the second browser session. Separate browser sessions now wait out the 60-second window without changing policy. The first delay used unavailable global Bun types, corrected to a typed timer before rerunning. Playwright approved an independent submission, recalculated, verified one retained run and four report rows after navigation and compared byte-identical 390 and 1440 px panels. Both Angular builds used the same synthetic Nest API. Independent .NET browser equivalence remains unverified.

The tracked snapshot passed verify:affected with 322 Bun tests and both production Angular builds, lint, contracts:check, verify-ci-workflow and bun audit (992 packages). The pre-existing untracked skills directory and project skill lock were unchanged.

## 2026-12-16 · Retained group deliverables

Target main 1ea6339752e6d68c982c5718b2f2881d6bed16fc passed [15 hosted jobs](https://github.com/nirzaf/AuditSphereJS/actions/runs/49693227928) in 218 s including 110 distinct integration files, 14 browser journeys and both asset receipts. On the isolated read-only reference master a4bbafa0c5ab2568253fb2d74de1727f8c56166a build, .NET 11 VSTest filter GroupDeliverable_BuildsImmutable passed on PostgreSQL 19 in 83 s. Reviewed the source endpoints, payload, workflow, access rules, read projections and Angular recovery receipts.

Migration 166 adds immutable JSON text and append-only issue and archive records. PostgreSQL checks payload and manifest digests, run approval, scope, issuer independence and transition order. The service checks currentness on new builds and issues. Historical archive and exact retries remain available under active authorization. Downloads use stored UTF-8 bytes, SHA-256 ETag, no-store and the expensive-read budget. The V1 payload uses exact six-place decimal tokens. Differences in JSON escaping, date formatting, package identity and historical byte migration remain open. D-P42 records narrower role coverage. No external release or customer data was used. Roll back application and role grants together, retain the records and verify coordinated recovery before schema reversal.

Bun 1.4.5 on macOS arm64 ran bun scripts/parity/rehearse-upgrade.ts through 108 to 166, replay, role provisioning, 30 table checks and isolated two-firm restore. After bun --bun run build:server, bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-ui.integration.ts apps/api/tests/intercompany-ui.integration.ts passed in separate processes. Verified concurrent build replay, actor and input conflicts, XSRF, cross-firm denial, paging, run-preparer exclusion through API and database, stale issue rejection, modified-byte refusal, archive after membership change, original receipts and byte-identical by-ID and latest-issued downloads. Angular consolidation selection passed 83/83.

RUN_MATCH_BROWSER=1 with the intercompany test passed in 75.88 s after targeting the archive textbox separately from its similarly labelled review checkbox. Playwright built, issued and archived a synthetic artifact, checked disabled actions before confirmation and observed ARCHIVED after navigation. Both Angular builds produced byte-identical 390 and 1440 px report panels against the same Nest API. This leaves independent .NET browser and imported artifact compatibility open. The tracked snapshot passed verify:affected (322 Bun tests and both production Angular builds), lint, contracts:check, verify-ci-workflow and bun audit (992 packages).

## 2026-12-16 · Advanced IFRS schedules and executions

Target main b5c0d96878227dbc8cef63034baa668e2342fc92 passed [15 hosted jobs](https://github.com/nirzaf/AuditSphereJS/actions/runs/49695007860) in 239 s with 110 distinct integration files, 14 browser journeys and both asset receipts. Reference master a4bbafa0c5ab2568253fb2d74de1727f8c56166a remained read-only. Isolated .NET 11 VSTest filters ClientAccountingTests.Advanced and NestedAdvancedSchedule passed 11 tests on PostgreSQL 19 in 80 s. A separate probe called the compiled AdvancedConsolidationExecutionCalculator.TryCalculate on all five source golden fixtures. The full SHA-256 expectations and inputs are retained in packages/server/tests/advanced-calculation.test.ts. Bun reproduced all five output hashes. Additional checks cover half-even rounding, split statements, duplicates, mismatched codes, invalid rollforwards and unbalanced statements.

Bun 1.4.5 on macOS arm64 ran bun scripts/parity/rehearse-upgrade.ts through 108 to 167, replay, role provisioning, 30 table checks and isolated two-firm restore. Migration 167 keeps immutable schedules, executions and separate reviews. Roll back application and grants together, preserve retained statements and verify coordinated recovery before any schema reversal. Shard 7 had the lowest summed integration test time in the preceding run (84.21 s) and now includes the new suite.

After bun --bun run build:server, bun scripts/run-bun-tests.ts --integration apps/api/tests/advanced-consolidation-ui.integration.ts passed on disposable PostgreSQL. Verified asset transfer, bargain purchase, loss of control and a nested source with an approved restricted run. Covered incomplete authority, foreign access, XSRF, canonical replay, mismatched package and journal references, wrong journal amounts, stale memberships, self-review, conflicting reviews, unbalanced execution and immutable retention. The consolidation and intercompany suites also passed. RUN_ADVANCED_BROWSER=1 passed in 10.59 s including Playwright in 2.8 s. Target reviewed the submitted asset transfer schedule and executed it. Both Angular builds displayed persisted counts and byte-identical schedule and execution panels at 390 and 1440 px using the same synthetic Nest API. Angular consolidation selection passed 83/83.

The picker follows the two bounded source choices. Advanced scenarios used the scope API. Current approval supports same-currency external packs with complete 100% controlled membership and no ownership hierarchy. Foreign reserve calculation matched its fixture but approval still needs translated source evidence. The numeric parser accepts plain JSON decimal tokens up to 16 integral and 12 fractional places. Exponential notation, non-ISO dates, broader precision, legacy manifest encoding, oversight, migration, independent .NET browser and professional acceptance remain open. D-P43 records stricter source checks. Synthetic method approvals do not confer production acceptance.

The tracked snapshot passed verify:affected with 329 Bun tests and both production Angular builds, lint, contracts:check, verify-ci-workflow and bun audit (992 packages).

## 2026-12-16 · Internal component submission

Target base 6118ed8e6e2196641afa7886a288d721cc6d0c4b, reference master a4bbafa0c5ab2568253fb2d74de1727f8c56166a. The isolated .NET 11 test ScopeWorkspace_CanQueryDetail_AndBlocksComponentApprovalWithoutSelectedComposition passed. D-P44 covers the submission and denial paths. Migration 202612160077 preserves existing external pins and adds exclusive internal sources, exact metadata, validated headers and a database veto on internal approval. Roll back only to a compatible reader or restore the pre-upgrade backup in isolation. An old reader assumes every component has an external pack.

On macOS arm64 with Bun 1.4.5, bun scripts/parity/rehearse-upgrade.ts passed 108 to 168 migrations, replay, role checks and synthetic restore. The tracked snapshot passed bun --bun run verify:affected (329 Bun tests and both Angular builds), lint, contracts:check, bun scripts/verify-ci-workflow.ts and bun audit (992 packages, zero findings). The untracked duplicate skills tree remains outside this snapshot. bun --bun run test:ui --include='**/consolidation/*.spec.ts' passed 83 tests in eight files.

bun scripts/run-bun-tests.ts --integration apps/api/tests/{period-intake,consolidation,advanced-consolidation,intercompany}-ui.integration.ts passed all four. Synthetic 2025 QAR worker package, exact balance 9999999999999.999999. Checked group access, XSRF, validation eligibility, wrong engagement and metadata, ownership, concurrent 200/409, selected digest and independent approval denial via HTTP and SQL. A shared test server hit 429, so the component fixture uses its own application with normal throttling. Restored the external self-review error after a regression test caught an overbroad composition diagnostic.

RUN_INTERNAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts passed after adding the missing portfolio controller to the fixture. Chromium selected and submitted a package and reloaded the persisted row. Components & Intake PNGs matched byte for byte at 390 and 1440 pixels against the reference Angular build on the same synthetic target API. No full-page or cross-backend equivalence claim. Pending work includes current composition and artifact identity, independent management, accounting and partner decisions, foreign translation scenarios and approved internal calculation, release and archival.

## 2026-12-20 · AC-36 / M3-08 · Direct rate evidence

On a7d9567c the existing scope suite passed, but a new HTTP assertion reproduced
a 200 response for an AVERAGE request against a set containing only CLOSING.
Approved sets are immutable. The pending scope could never acquire that rate.

The scope service now checks approval in the actor's firm and resolves the exact
direct observation from the policy's functional currency to the reporting currency,
with the selected date and rate type. The scope creation event records its ID.
Migration 202612200003_consolidation_translation_observation guards new inserts.
Existing scopes are unchanged. The run screen and command report the missing
observation or outstanding component translation review. The reference QAR
reporting currency default is retained. No rates are inferred or inverted.

Local verification on Bun 1.5.0 and disposable PostgreSQL 18.6:

- `bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-period-alignment-ui.integration.ts apps/api/tests/consolidation-ui.integration.ts tests/compliance-archive-deadline.integration.ts` passed. Inverse-only rates, absent dates, missing average and historical observations and a mismatched reserve purpose were rejected. The trigger rejected a direct insert for the wrong purpose. A valid scope retained the exact observation ID in its event. No unreviewed run was created.
- The first expanded fixture hit HTTP 429. Moving the new rate scenarios into the independent alignment fixture kept both suites within the unchanged limit. The advanced consolidation and intercompany suites passed separately.
- With RUN_GROUP_BROWSER=1, the retained reference UI build and Node 26.15.0 for Playwright, the consolidation-ui suite passed in 91.97 seconds. Chromium submitted an invalid average request, displayed the pair, date and purpose, corrected it to closing, opened the saved scope and confirmed that calculation remained unavailable.
- `bun scripts/parity/rehearse-upgrade.ts` passed 108 to 302 migrations, replay, permissions and isolated restore after the worker assertion correction in 5d32a6c9. TypedSQL, contracts, lint, workflow checks, both Angular builds and 572 Bun unit tests passed. Test and tool TypeScript projects were checked again after the fixture split.

M3-08 and step T stay partial. A pinned observation does not establish approved
component translations or CTA reconciliation. A rollback should retain historical
events and the insert guard. No production migration was executed.

## 2026-12-20 · AC-38 · Component books and retained statements

Base fe9f0c4f. The earlier advanced schedule fixture compared one zero pack
and counts. It did not demonstrate an approved translated run. AC-38 is
partial until CTA reconciles to independently reviewed translation inputs.

The Fastify intercompany suite now seeds two separate clients before group
creation. Each has a balanced QAR trial balance (AR +1200 or AP -1200 and
an offset), two version-1 rows in one version-1 import, and a version-1 local
draft with a balanced 0.000001 adjustment. Each repeatable-read snapshot
hashes full ordered imports, adjustments and ledger batches with their
children for the firm and client. There were no GL batches in this fixture.
The consolidation inputs are independently approved external packs. The
local books serve as mutation checks, not as internal package inputs.

On Bun 1.5.0 and disposable PostgreSQL 18.6 the baseline intercompany suite
passed. During fixture setup a misplaced group declaration failed before
the checks ran. After correction, the API run had identical versions and
hashes after pinning, journal review, run approval and the final rerun,
issue, archive, restore and stale-command checks. IDs and timestamps vary
between fixtures. Compare within a run only.

| Client | SHA-256 before | SHA-256 after |
|---|---|---|
| AR | 4f24b177f9547b4e0a4f69d4d162855a4e4d88202ccba6138fdf524ad20e3b89 | 4f24b177f9547b4e0a4f69d4d162855a4e4d88202ccba6138fdf524ad20e3b89 |
| AP | 84129d497cde839a1260eb0c608acde342ee9dc91b7d38bd8a42e3d7fc87d602 | 84129d497cde839a1260eb0c608acde342ee9dc91b7d38bd8a42e3d7fc87d602 |

The advanced suite now compares the stored current and comparative JSON
to the reviewed acquisition and ownership schedules, including the signed
NCI and equity amounts. No application, migration or contract changes.

- `bun scripts/run-bun-tests.ts --integration apps/api/tests/advanced-consolidation-ui.integration.ts apps/api/tests/intercompany-ui.integration.ts` with RUN_ADVANCED_BROWSER=1 and RUN_MATCH_BROWSER=1 passed both suites and three automated Chromium comparisons on pinned Node 26.15.0 against the local reference build. No manual browser check.
- `bun --bun run verify:affected` passed server and both Angular builds and 572 unit tests. After adding retained statement assertions, `bun --bun tsc -p tsconfig.tests.json --noEmit` and the browser-backed integration run passed.
- `bun --bun run lint`, `bun --bun run contracts:check`, `bun scripts/verify-ci-workflow.ts`, `bun scripts/parity/traceability.ts --check` and `git diff --check` passed.

## 2026-12-20 · M3-08 / AC-38 · Initial component translation preview

Baseline 5f5819cd passed the original period alignment test. Synced d440de7f
before final verification. Compared with LineTranslationCalculator in
Accounting/CurrencyOperationCalculators.cs at the AC-37 reference revision.
The new staff POST at
`/api/ui/consolidation/scopes/:scopeId/components/:id/translation/preview`
requires current group prepare access, matching revision and pack digest,
an approved external pin, and an approved firm taxonomy identified by UUID.
The caller supplies dated evidence for non-closing lines. The server derives
the purposes, reads exact direct observations from the pinned set and returns
a digest over the source identities, rates, line results and reserve bridge.
The response is read-only. There is no migration or public v1 contract change.

The QAR fixture uses 10 cash at 0.274725, -6 capital at 0.250000 and -4 sales
at 0.260000. Differences against closing are USD -0.148350 on capital and
-0.058900 on income. The signed movement of -0.207250 reconciles to a zero
total. The first fixture omitted effective dates and PostgreSQL rejected
the earlier observation. Giving the draft set the actual historical-to-close
window fixed the fixture without changing the database rules.

The API test rejects cross-firm, unassigned, wrong-scope, missing CSRF,
unapproved, stale, duplicate, missing and user-priced inputs. A reordered
request by another authorized actor reproduced the digest. No perimeter
approval or consolidation run resulted. Three unit cases exercise per-line
half-even arithmetic, OCI, invalid dates, missing sections, duplicate IDs,
nonpositive rates, unbalanced sources and closing rounding residuals.

Remaining work includes transaction observations, retained review of policy
justification, carry-forward, internal packages, a staff UI and approved run
integration. No translated execution or professional acceptance is claimed.

Local checks on Bun 1.5.0, PostgreSQL 18.6 and pinned Playwright Node 26.15.0:

- `bun --bun run verify:affected` passed boundaries, type checks, builds and 580 unit tests. `bun --bun tsc -p tsconfig.tests.json --noEmit` passed after the final permission assertions.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-period-alignment-ui.integration.ts` passed against disposable PostgreSQL.
- `RUN_GROUP_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-ui.integration.ts` passed with the pinned reference build. Automated Chromium verified the existing group workflow. The new preview was exercised by HTTP only.
- `bun --bun run contracts:check`, `bun --bun run lint`, `bun scripts/verify-ci-workflow.ts`, `bun scripts/parity/traceability.ts --check` and `git diff --check` passed.

## 2026-12-20 · M3-08 / AC-38 · Retained translation and independent approval

Base b315269e. The original period-alignment integration suite passed before
the change. Compared the single-result and independent-review behavior with
CurrencyTranslationService.cs at the AC-37 reference revision. The staff
component URL ending in `/translation` now accepts a reviewed preview digest
and the original selections via POST. GET returns the retained result,
digest and review status. POST to `/translation/approve` requires a different
manager and an explicit acknowledgement of the exact digest. Approval
recomputes the result from current approved inputs and requires byte equality.

Migration 202612200004_component_translation_review adds ComponentTranslation
and TranslationReview linked to the approved pin. Application roles must be
reprovisioned after migration. The prior application can be restored with the
append-only records in place. No earlier migration or business data changed.

The first test edit reused a local variable name. After renaming it,
`bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-period-alignment-ui.integration.ts`
passed on disposable PostgreSQL 18.6. Two identical submissions retained one
record. Concurrent approvals returned 200 and 400 with one review. Exactly
one event per action was recorded. The test rejects cross-firm and unassigned
access, wrong digest, changed evidence, missing CSRF, self-review and
prepare-only approval. Direct writes with a forged scope or digest failed.
Updates and deletion failed. A later membership revision blocked replay
while preserving history. The API and run screen still block calculation
pending translated perimeter and report reconciliation.

Bun 1.5.0 checks passed with 580 unit tests, both Angular builds and the
server build via `bun --bun run verify:affected`. Also passed
`bun --bun run contracts:check`, `bun --bun run lint`,
`bun scripts/verify-ci-workflow.ts`, `bun scripts/parity/traceability.ts --check`
and `git diff --check`. The new API is covered by HTTP and database assertions.
Staff review screens, transaction rates, carry-forward, internal packages
and execution of translated group runs remain open.

The first group browser run found the pin review checkbox still visibly
checked after changing ownership from 99.999999 to 100. A same-render
Angular regression test reproduced the discrepancy between the cleared
signal and the visible checkbox. Resetting the NgModel control on either
ownership or control changes fixes both states. The existing Playwright
assertion was unchanged. After correction:

- `bun --bun run ng test ui --watch=false --include='**/external-packs.spec.ts'` passed 6/6.
- `bun --bun run verify:affected`, `bun --bun run lint` and `bun --bun run contracts:check` passed again.
- `RUN_GROUP_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-ui.integration.ts` passed with pinned Node 26.15.0 and the local reference build. Automated Chromium exercised the group workflow, including fresh consent before pinning.

## 2026-12-20 · AC-38 · Approved translated runs and component-book invariants

The original period alignment test passed at a3fac5d7. Synced 845306ec
during implementation. Compared the translation and reserve inputs in
ConsolidationService.Runs.cs at the reference revision recorded for AC-37.
The JS foreign engine uses an explicit version and the retained translation
digest to identify its reserve line. The domestic golden manifest remains
unchanged. No cross-runtime hash equivalence is claimed for the new engine.

The initial controlled foreign method requires a matching accepted framework,
full-period control evidence, 100% ownership and economic interest, approved
aligned external packs and an independent translation review for each foreign
component. Perimeter approval, calculation, approval and current report reads
rebuild the translations. The new PostgreSQL guard compares foreign run lines
against the approved detail including the reserve, rate date, purpose and
observation. A balanced substitution of a closing observation for a historical
one was refused. No journal or match can assign the calculated reserve.

In the mixed Fastify/PostgreSQL fixture a USD parent contributed +12 cash
and -12 capital unchanged. The QAR component contributed USD +2.747250 cash,
-1.500000 capital and -1.040000 sales. The independently reviewed reserve
of -0.207250 reconciled the total to zero. The retained artifact preserved
the QAR and USD source identities and the approved run manifest. A USD
0.100000 debit and credit in an approved group journal invalidated the first
report. A second independent run approval retained the same component lines
and two separate group adjustments. Changing membership hid the stale report.
Missing translation approval, wrong framework, self-approval, foreign access
and 99.999999% economic interest were refused.

The ordered external pack snapshot contained versions [1, 1] both before
and after the two runs. Both SHA-256 readings were
`b8a6613db1f41c34798ad53aa2a595dfc854a6e839f0bdccdaacac245a80f3b0`.
See the preceding populated-book fixture for trial balance and adjustment
versions. The acquisition and ownership tests separately verify the approved
NCI statements. This evidence covers AC-38 across supported methods. It
does not certify combined foreign partial ownership, transaction rates,
carry-forward, internal packages or the translation review UI.

Migration 202612200005_translated_perimeter adds insert validation without
rewriting history. Roll back the application to close translated calculation
again and preserve the new records. No live database was used.

- `bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-period-alignment-ui.integration.ts` passed with PostgreSQL 18.6.
- `bun scripts/parity/rehearse-upgrade.ts` passed migration 108 to 304, replay, privilege checks and isolated restore. `bun --bun run db:typed-sql:check` passed.
- `bun --bun run verify:affected` passed boundaries, type checks, production builds and 581 tests. `bun --bun run contracts:check`, `bun --bun run lint`, `bun scripts/verify-ci-workflow.ts` and `bun scripts/parity/traceability.ts --check` passed. After extending the mixed fixture, test TypeScript compilation, lint and traceability checks passed again.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/{advanced-consolidation,intercompany,consolidation}-ui.integration.ts` with RUN_ADVANCED_BROWSER, RUN_MATCH_BROWSER and RUN_GROUP_BROWSER enabled passed all three PostgreSQL suites and four automated Chromium comparisons with Node 26.15.0. The new foreign run was exercised by HTTP, separate from these existing UI workflows.

## 2026-12-20 — M3-08 staff translation review

Started at 1d53e7b9 and synchronized with c3fa930e. Baseline server build,
48 scope workspace tests and the AC-36/38 integration passed. The new
translation/workspace GET reads a scoped retained receipt or prepares an
approved external pin using the calculator's taxonomy and direct rate set.
The Angular scope workspace binds each choice to its source line and
invalidates review on edit. The API still calculates all amounts and
independently replays the reviewed digest. No migration or public contract
change. Revert this milestone to remove the new panel and read route while
preserving all submissions and approvals.

- `bun --bun run ng test ui --watch=false --include='**/consolidation/*.spec.ts'` passed 90 tests in nine files, including stale, duplicated, mismatched and self-review cases.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-period-alignment-ui.integration.ts` passed on disposable PostgreSQL 18.6, including scope denial, exact observations, concurrent approval and retained receipt reads.
- `bun --bun run verify:affected` passed boundaries, type checks, production builds and 581 tests. `bun --bun run contracts:check`, `bun --bun run lint`, `bun scripts/verify-ci-workflow.ts` and `bun scripts/parity/traceability.ts --check` passed.
- Repeated the integration with `RUN_TRANSLATION_BROWSER=maker` and `RUN_TRANSLATION_BROWSER=peer` separately using pinned Node 26.15.0 for Playwright. Each used a fresh database and the matching fixture identity. Chromium exercised evidence changes, fresh consent, submission without self-review and independent approval. Both checked the retained or previewed sales amount −1.040000 and closing reserve −0.207250 USD, the panel at 390px, and browser and API errors.

Transaction rates, carry-forward, internal packages and combined foreign
partial ownership remain open. No live tenant or professional sign-off.

## 2026-12-20 — M3-08 transaction-date observations

Baseline b383c619 passed eight currency configuration tests and the original
PostgreSQL currency suite. Migration 202612200006_transaction_observations
adds TRANSACTION to the direct observation purpose constraint. Scope closing
rules, approval guards and immutable history are unchanged. Roll back the
application to stop new selections and retain the expanded constraint and
history. The previous build cannot replay transaction-based approvals.

The approved set held an average of 0.260000 and a transaction rate of
0.270000 on the same day. A documented −4 QAR sale produced −1.080000 USD
and a −0.167250 USD closing reserve on the transaction basis. The legacy
average request reproduced −1.040000 USD and −0.207250 USD. Both reconciled
through approval and group execution. The transaction date is attested in
line evidence and independently reviewed. It is not inferred from an invoice.

- `bun --bun run verify:affected` passed both Angular builds, server compilation, type checks, boundaries and 582 tests. Contracts, lint, workflow and traceability checks passed.
- `bun --bun run ng test ui --watch=false --include='**/consolidation/*.spec.ts' --include='**/currency-configuration.spec.ts'` passed 99 tests. Equal same-day rates cannot be interchanged without invalidating consent.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-period-alignment-ui.integration.ts` passed on PostgreSQL 18.6, also with RUN_TRANSLATION_BROWSER set separately to maker (transaction) and peer (average). Both Chromium journeys passed.
- `RUN_CURRENCY_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/currency-configuration-ui.integration.ts` passed with the local AC-37 reference build and pinned Node 26.15.0. The extra observation brought the expected audit count to six, including two rate additions. The first browser attempt timed out on the purpose selection. Using the named combobox passed the 390px and 1440px reference comparisons, draft additions, reload and independent approval checks.
- `bun scripts/parity/rehearse-upgrade.ts` passed 108 to 305 migrations, replay, privileges and isolated restore. `bun --bun run db:typed-sql:check` passed.

Carry-forward, internal packages, combined foreign partial ownership and
qualified acceptance remain open. No production operation.

## 2026-12-20 — lifecycle T, consolidation, elimination and independent review

The source requires reproducible inputs, adjustments, exceptions and
independent review against the group snapshots. This step is verified for
the D10 methods exercised by AC-36 through AC-38. Additional methods stay
open in M3-08. This does not certify delivery, retention or owner sign-off.

At e94a24a7 the new Angular test failed because −0.000001 appeared as
0.00. Both the approved scope report and the group overview now show six
places for controlled foreign translations. Using variable precision on
domestic reports changed the 1440px comparison. Restored their two-place
format and repeated the intercompany suite. The final 390px and 1440px
run screenshots matched the AC-37 reference byte for byte. No schema or API
change. Reverting this UI change restores rounded foreign report displays.

- `bun --bun run ng test ui --watch=false --include='**/consolidation/*.spec.ts' --include='**/audit/plan.spec.ts'` passed 125 tests, including the previously failing reserve display.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-period-alignment-ui.integration.ts` passed with RUN_TRANSLATION_BROWSER set separately to maker and peer. The peer browser approved the revised run after the group-only journal. Before approval no authoritative report appeared. After approval it showed −0.207250 USD CTA, 2.747250 cash and both adjustment rows. The mobile overview reconciled to 0.000000. PostgreSQL confirmed the reviewer identity, unchanged pack hashes and preservation of the previous run.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/{advanced-consolidation,intercompany,consolidation}-ui.integration.ts` with RUN_ADVANCED_BROWSER, RUN_MATCH_BROWSER and RUN_GROUP_BROWSER enabled passed advanced and membership cases. The intercompany comparison initially failed as described above. The corrected RUN_MATCH_BROWSER=1 rerun passed both browser phases and the PostgreSQL test, including consumption limits and unchanged component books.
- `bun --bun run verify:affected` passed builds, type checks, boundaries and 582 tests. Contracts, lint, workflow checks, traceability generation and verification passed. `bun test tests/lifecycle-register.test.ts tests/traceability-register.test.ts` passed all eight tests.

## 2026-12-20 — M3-08 domestic roll-forward

Baseline c4c2f16e. Compared scope creation and options with
ConsolidationService.Scopes.cs and ConsolidationScopeCreationQuery.cs in
the AC-37 reference. Migration 202612200007_domestic_scope_opening binds
the prior scope and approved run hash using the existing unique pair.
Selection requires consecutive periods for the same reporting client,
group, revision, currency, basis and fully owned domestic method. The API
rebuilds the prior run before pinning. The new opening engine includes
the prior scope and hash in the successor manifest. Existing initial
manifests are unchanged. Preserve the migration and successor records on
rollback. An older server cannot interpret the new opening manifest.

- `bun scripts/parity/rehearse-upgrade.ts` verified migrations 108 to 306, replay, role provisioning, privileges and isolated restore. `bun --bun run db:typed-sql:check` passed.
- `bun --bun run verify:affected` passed builds, type checks, boundaries and 583 tests. Lint, contract verification, workflow and traceability checks passed. Retested the integration fixture with the tests TypeScript project after adding second-period execution.
- `bun --bun run ng test ui --watch=false --include='**/consolidation/*.spec.ts'` passed 93 tests. `bun scripts/run-bun-tests.ts --integration apps/api/tests/{intercompany,consolidation,consolidation-period-alignment,advanced-consolidation}-ui.integration.ts` passed all four suites. Tests refused stale hashes before and after recalculation, a nonadjacent period, a mixed initial basis, another firm and missing CSRF.
- `RUN_MATCH_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/intercompany-ui.integration.ts` passed the two existing comparison journeys and a Chromium roll-forward with pinned Node 26.15.0. The fixture created H2 from H1 and reloaded the approved hash at 390px. The new draft had no pins, journals or approval. Submitting fresh H2 evidence produced an independently approved report with two component lines and zero repeated eliminations. H1 and the component snapshots stayed unchanged.

No live operation. Foreign opening reserves remain blocked pending the
accounting treatment of a nonzero opening on a complete current balance.
Internal packages and combined foreign partial ownership remain open.

## 2026-12-20 · M3-08 · Review a selected internal package

An independent group manager can ask for one internal component's source
status. The existing reporting checks re-evaluate the sealed composition,
latest ordered management, accounting and partner decisions, current
generation and retained artifact digests under the caller's transaction.
The workspace also matches the pin's calculation, versions, client, basis,
dates and currency. Missing package access and returned reviews both leave
the source unavailable. No bulk statement generation or approval write occurs.

- Base `6b3b17e0` followed by upstream period maintenance `26b94363`.
  `bun --bun run verify:affected` passed both production builds, boundaries,
  type checks and 583 tests. Lint, contracts, workflow and traceability checks passed.
- `bun --bun run ng test ui --watch=false --include='**/consolidation/*.spec.ts'`
  passed 93 tests, including clearing the selected component on pagination.
- `RUN_INTERNAL_REVIEW_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts`
  passed on isolated PostgreSQL with Chromium and pinned Node 26.15.0.
  At 1440px and 390px the reviewer checked the sealed package before and
  after management returned it. Approval stayed disabled. The server fixture
  required all three renewed decisions, checked unchanged retained counts and
  refused to show current status to the maker and after source access was revoked.
  An initial positive test lacked ADJUSTMENT_MANAGE. The fixture now exercises
  its absence, explicit grant and revocation without changing production permissions.

No migration or new route. Revert the workspace and reporting changes together.
Independent internal component approval, execution and archival replay remain open.

## 2026-12-20 · M3-08 · Independent domestic internal component approval

On the working tree based on `77549248` with the isolated workspace test
correction `06765553`, a reviewer can approve a fully owned domestic
internal component after checking the current package. The existing
approval route now requires the selected partner decision for that source.
The firm lock covers the fresh check and the append-only approval and
security event. Migration `202612200008_internal_component_review` binds
the decision with a foreign key and validates the scope, package, period,
composition and ordered review chain. External packs retain their trigger.
Rollback must retain the migration and approvals and stop internal
processing until the new decision reference is understood.

- `bun scripts/parity/rehearse-upgrade.ts` passed 108 to 307 migrations,
  replay, role provisioning, privileges and isolated restore.
  `bun --bun run db:typed-sql:check` passed.
- `bun --bun run verify:affected` passed type checking, production builds,
  boundaries and 584 tests. Lint, OpenAPI, contracts, traceability and
  workflow checks passed. The consolidation Angular suite passed 94 tests.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/{intercompany,consolidation,consolidation-period-alignment,advanced-consolidation}-ui.integration.ts`
  passed all four suites.
- `RUN_INTERNAL_REVIEW_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts`
  passed in 109.37 seconds including three Chromium journeys on pinned Node
  26.15.0. The current review enabled approval at 1440px and 390px, a
  returned review disabled it, and renewal required the new decision.
  Mobile approval persisted after a reload. SQL rejected superseded and
  maker evidence. Repeating the command produced no second approval.

The internal matching and perimeter gates stay closed. No internal group
execution, delivery, live data change or qualified acceptance is claimed.

The same period intake suite passed without the browser flag in 77.71
seconds after adding missing-CSRF refusal and a count of exactly one
approval audit event for the reviewer and partner decision. Tests type
checking and lint passed again.

## 2026-12-20 · M3-08 · Signed internal package execution

Based on `e4817d00`, synchronized through `06e712e4`. The reference
`ConsolidationService.Runs.cs` uses signed package allocations by destination.
The destination stores an ordered JSON array. The reporting facade now
rebuilds that array from the approved mapping and journals, compares
every field and both request and calculation digests, and supplies the
signed balances only under current review and staff access. Each manifest
source identifies its package, partner decision and one-based row.
Calculation, independent approval and report reads replay those inputs.

The PostgreSQL fixture used a fully owned annual QAR member, reviewed
IFRS-2029 profile, current approved composition and separate reviewers.
CASH 140, INVESTMENT 10, CAP -100, SALES -40 and RESERVE -10 agreed
at six places. A second calculation returned the same run. No report
appeared before review, access revocation suppressed the lines and current
report hash, and the entire source package was unchanged. The database
also rejected a balanced replacement of CASH by OTHER with a recalculated
manifest digest.

- `bun scripts/parity/rehearse-upgrade.ts` passed 108 to 308 migrations,
  replay, role checks and isolated restore. TypedSQL and contracts passed.
- `bun --bun run ng test ui --watch=false --include='**/consolidation/*.spec.ts'`
  passed 95 tests. The intercompany, consolidation, period alignment and
  advanced consolidation integration suites passed in independent processes.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts`
  passed in 95.47 seconds before the balanced substitution assertion.
  With `RUN_INTERNAL_REVIEW_BROWSER=1`, Chromium on pinned Node 26.15.0
  exercised five reviewer journeys at 390px and 1440px. These included
  the approved signed balances, the retained-delivery blocker and the
  unavailable report after revocation.

Rollback must retain migration `202612200009_internal_component_runs`
and history. Older builds cannot replay internal package runs. Internal
matching, mixed-source acceptance and retained deliverables remain open.

The first browser-enabled suite later reached a shared listener's HTTP
429 instead of the expected 403 on sibling access revocation. Moved only
the group fixture to its own Nest listener under the same limits. The
complete browser-enabled suite then passed in 110.15 seconds, including
that revocation assertion. `bun --bun run verify:affected` passed both
builds, boundaries, type checks and 584 tests. Test types and lint passed
again after listener isolation. The database also requires external packs
in mixed groups to match the accepted framework. Rehearsal and TypedSQL
passed again after that tightening.

Default PostgreSQL integration passed again in 84.73 seconds with the
final SQL and isolated group listener. Synced to `c45c431d` before
publication. The combined build, 584 unit tests, lint, contracts, CI
workflow and traceability checks passed.

### 2026-12-20 · M3-08 domestic internal delivery

Synced through `df45878a`. The existing retained group artifact now includes
the exact internal calculation hash, approved partner decision, sealed
composition id and manifest digest. Amounts use the existing six-place
decimal encoding. Build and issue replay the current approved report.
Historical payload access rechecks the actor's group authority, engagement
read and adjustment management grants on every pinned internal source.
The history list contains metadata only. No migration or route change.

The synthetic 2029 period fixture built and replayed a retained artifact,
denied a manager without source permission, rejected a stale digest,
issued independently, archived and downloaded the exact bytes. Revocation
denied archive replay and direct and issued downloads. An authorized
reader retained access. Isolated restore rejected changed partner evidence,
source relabelling and a duplicate component even with a recomputed outer
hash, leaving the target empty. The original package was unchanged.

- `bun --bun run verify:affected` passed boundaries, production builds,
  type checks and 584 tests. `bun --bun run lint`, `bun --bun run contracts:check`,
  `bun scripts/verify-ci-workflow.ts` and `bun scripts/parity/traceability.ts --check` passed.
- `bun --bun run ng test ui --watch=false --include='**/consolidation/*.spec.ts'`
  passed 95 tests including historical link visibility.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/{intercompany,consolidation,consolidation-period-alignment,advanced-consolidation}-ui.integration.ts`
  passed all four suites including external retention restore.
- `RUN_INTERNAL_REVIEW_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts`
  passed in 98.62 seconds with pinned Node for Playwright. All five automated
  Chromium journeys passed at 1440 and 390 px, including retrieval through
  the archived link before revocation and withheld download after revocation.

Local synthetic evidence only. No live release, backup or custody operation.
M3-08 remains partial for mixed sources, internal matching, foreign openings
and combined foreign partial ownership.

### 2026-12-20 · M3-08 aligned mixed sources

Based on `8408b966`. A separate synthetic 2029 group now exercises the
existing domestic execution path with both an independently approved
internal package and an independently reconciled and approved external
pack. Both members have full-year control. The fixture uses IFRS-2029
as the common period basis and framework, preserving all production
alignment checks. A separate local API listener isolates the request
budget for this group and closes with the other fixture listeners.

The first PostgreSQL run passed in 90.85 seconds. The approved report
contained the internal rows plus both external rows. The retained JSON
bound the internal partner decision and the external pack digest.

With the final before/after inventory assertion,
`RUN_INTERNAL_REVIEW_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts`
passed in 112.95 seconds. Ordered imports, adjustment journals, ledger
batches, underlying lines, versions and the external pack retained the same
digest and counts. The internal financial package remained identical.
Five automated Chromium journeys exercised the original single-member
workspace. The mixed group was exercised through HTTP and PostgreSQL.
`bun --bun run verify:affected` passed both builds and 584 tests.
`bun --bun run lint` and `bun scripts/parity/traceability.ts --check`
passed. No production or schema change. Internal matching, foreign
openings and combined foreign partial ownership remain open.

### 2026-12-20 · M3-08 domestic intercompany exposure

Based on `200e1778`. Migration `202612200010_internal_matches` replaces
the blanket refusal for a match involving an internal pin. Submission
and approval require a current approved domestic perimeter, the group's
period code and signed capacity for each identified account. The database
checks both seller and buyer roles under the existing firm lock. It
counts the full claim, including explained residuals. The application
also replays reviewed package lines under the current actor. The existing
external-only and outside-perimeter calculation rules remain in place.

The initial full match passed in the PostgreSQL period-intake fixture
in 96.30 seconds. It rejected incorrect sides, period and taxonomy,
an additional 0.000001 and a second reference against the same fully
claimed accounts. A direct insert of the duplicate claim was rejected.
The group-only amounts balanced without a component change.

The final partial match used balances −40 and +40 QAR, matched 35.123456
and retained gross exposure 9.753088. A manager without source access
could neither submit nor approve. After revocation the reviewer could
not load history or taxonomy options. Component hashes and versions
remained unchanged.

- `RUN_INTERNAL_REVIEW_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts`
  passed in 99.89 seconds including seven automated Chromium journeys at
  1440 and 390 px. The first browser run matched two displays of the same
  residual. The corrected test checks the expanded row and summary separately.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/{intercompany,consolidation,consolidation-period-alignment,advanced-consolidation}-ui.integration.ts`
  passed all four isolated suites.
- `bun --bun run ng test ui --watch=false --include='**/consolidation/*.spec.ts'`
  passed 96 tests. `bun --bun run verify:affected` passed production builds,
  boundaries, types and 584 tests. Lint, contract checks, CI workflow
  verification, traceability and final tools type checking passed.
- `bun scripts/parity/rehearse-upgrade.ts` passed 108 to 309 migrations,
  replay and role checks. `bun --bun run db:typed-sql:check` passed.

Synced through `5493fba2`. Keep matching closed on older application
versions. Do not delete retained matches or reverse migrations in place.
M3-08 remains partial for foreign openings and combined foreign partial
ownership. No production or live provider actions.

### 2026-12-20 · M3-08 foreign roll-forward with an exact zero opening

Based on `bb228b83`. Migration `202612200011_zero_translation_opening`
requires an independently reviewed zero closing reserve on each foreign
component. Scope creation verifies the exact approved adjacent run,
group revision, basis, policy and currencies. A successor uses its own
approved observations, binds the prior hash in the translation and
manifest, and uses a separate FX opening engine version. The UI checks
the prior digest and displays it with the reserve. Initial runs retain
their existing representation.

The fixture originally attempted a December observation in a rate set
ending in June. PostgreSQL refused it. A separately approved second-half
rate set now proves the change from 0.274725 to 0.275000. The zero case
passed, the nonzero case was excluded from the picker and rejected both
by HTTP and direct scope insertion, and a mismatched prior hash was
refused. The first browser run hit the normal HTTP 429 limit after the
second period. Browser runs now wait one normal window between periods.
A separate domestic assertion caught changed database error wording.
The original domestic refusal message was restored.

- With the pinned Node runner, `RUN_TRANSLATION_BROWSER=maker` and
  `RUN_TRANSLATION_BROWSER=peer` each ran
  `bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-period-alignment-ui.integration.ts`.
  Both passed in 77.15 and 79.88 seconds respectively including pacing.
  Automated Chromium verified the prior digest, zero reserve, current
  closing rate and read-only retained translation at 1440 and 390 px.
- `bun --bun run verify:affected` passed boundaries, builds, types and
  584 tests. `bun --bun run ng test ui --watch=false --include='**/consolidation/*.spec.ts'`
  passed 97 tests. Lint, contracts, CI workflow and traceability checks passed.
- After restoring the domestic error text, `bun scripts/parity/rehearse-upgrade.ts`
  verified 108 to 310 migrations, replay and role checks.
  `bun --bun run db:typed-sql:check` passed.
  `bun scripts/run-bun-tests.ts --integration apps/api/tests/{intercompany,consolidation-period-alignment,consolidation,advanced-consolidation}-ui.integration.ts`
  passed all four suites.

M3-08 remains partial. Nonzero reserves and foreign partial ownership
require qualified treatment. Preserve prior evidence on rollback. Older
servers cannot read the new translation or opening engine versions.
No deployment, live provider test or professional sign-off.

### 2026-12-20 · Period intake worker reuse

The browser shard in [run 50624941009](https://github.com/nirzaf/AuditSphereJS/actions/runs/50624941009)
reached the 180 s period intake limit. The same fixture passed in 125.80 s
in job 156214061361 at 850fbe7a. To reduce startup variance, the test now
forks one Bun worker per disposable PostgreSQL 18.6 fixture. It awaits each
package count or render result over IPC, retains separate worker credentials
and disconnects on teardown. Proof processing stays separate. No change to
application code, migrations, test deadlines or expected results.

Local Bun 1.5.0, one sample per profile, wall time from the Bun runner.
The earlier bb228b83 fixture sources were unchanged through 850fbe7a.
These measurements include fixture setup and are indicative only.

- `bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts`
  passed in 61.99 s with reuse, previously 96.30 s.
- With `RUN_INTERNAL_REVIEW_BROWSER=1` and pinned Node 26.15.0 for Playwright,
  all seven Chromium checks passed in a 65.18 s suite, previously 99.89 s.
- With `RUN_LARGE_STATEMENT=1 RUN_CANDIDATE_BROWSER=1` and the local reference
  build, the 104.57 s suite passed. Both Chromium checks passed, including
  retained PDF reopening. PDF, DOCX and XLSX each contained 300 positions.
- `bun --bun run verify:affected` passed including 584 unit tests.
  `bun --bun run build`, `bun --bun run lint`, `bun scripts/verify-ci-workflow.ts`
  and `bun scripts/parity/traceability.ts --check` passed.

Rollback restores the two fixture callers and removes period-intake-worker.ts.
This change supplies no additional live or professional acceptance.

### 2026-12-20 · Keep same-name components separate in approved group reports

The [pinned original report](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Accounting/Consolidation/ConsolidationService.Reports.cs#L48-L74) reads registered legal names, but groups by displayed name. That can net separate legal entities that share a label. The former JS projection also grouped by name and used display names even when the registered name was recorded.

The report now uses the registered name when available and the retained display name otherwise. Aggregation uses the pinned component identity, taxonomy code, and currency; group-only adjustments are distinct from every component. Only ambiguous labels get a component identifier. The decimal calculation, run manifest/hash, approval checks, and stored records are unchanged. New artifact component headers use the same registered-name lookup as [the pinned source export](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Accounting/Consolidation/ConsolidationService.Deliverables.cs#L85-L114), while component IDs in that manifest match the disambiguated report labels. Existing artifact reads and exact request replays still return the original stored bytes; this is not permission to recast or reissue a historic artifact.

Red on `1e9e533d`: the focused fixture merged three signed source lines from two same-name components into one 0.000001 row and coalesced a separate component with the adjustment label. The correction produces separate rows without changing the total or rounding. The PostgreSQL API fixture independently approves the real synthetic translation and group run, reads both components under their shared legal name, checks their exact six-place amounts and the new artifact, then replays the original artifact after a newer run. No UI edits, method approval, provider operation, rollout, or release-readiness classification change.

Corrected checks on the `1e9e533d` worktree: five focused Bun cases; 97 consolidation Angular cases; and the signed-in PostgreSQL/Chromium maker fixture in 169.19 seconds. The browser verified the existing translated successor screen; the same-name financial rows and artifact replay were asserted over the real signed-in API.

### 2026-12-20 · Preserve provenance on domestic component correction drafts

The [pinned .NET scope command](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Accounting/Consolidation/ConsolidationService.Scopes.cs#L73-L86) checks the source scope and component together, then [retains both on a new version](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Accounting/Consolidation/ConsolidationService.Scopes.cs#L144-L164). The existing JS correction form already requests those two identities; its signed-in API previously refused even a same-period, independently approved domestic external component.

The existing prepare authorization now permits a correction draft only for a fully owned, independently approved external component on the same firm, group, current perimeter revision, client reporting period, currency and domestic initial-consolidation basis. The new draft and its audit receipt retain the exact original scope/component IDs, and both the workspace and scope-options readbacks return them. Migration `202612200012` makes the link pair and exact earlier-component provenance database invariants. The old scope, pack, component and decisions stay unchanged. The draft has no inherited components, approvals or calculation. A correction requires a separate new package, ordinary preparation and independent review, before any subsequent workflow can proceed.

This is not approval of internal, translated or approved-prior-scope correction methods, a report reissue, production migration rehearsal, or full C15 replacement. Fictional fixture data only; no scope or grant expansion. If application rollback is needed, retain the new evidence and withdraw the correction command rather than detaching the stored source links.

On `85ba6b47`, [`consolidation-scope-correction-ui.integration.ts`](../../../apps/api/tests/consolidation-scope-correction-ui.integration.ts) signed into the real Nest API backed by disposable PostgreSQL, submitted the correction, and read back the new draft, original records and exact audit receipt. It rejected incomplete, wrong-scope, wrong-period, wrong-currency and unapproved source inputs. The membership fixture also passed (both suites took 17.975 s). The repository verification gate passed 587 Bun tests, strict compilation and both Angular production builds in 45.130 s; 97 consolidation Angular tests and migrated TypedSQL passed. The separate synthetic upgrade rehearsal passed 108 → 311 migrations with replay, role provisioning and two-firm restore. No live migration or source-system runtime comparison was run.

A separate local Chromium check at 390 CSS pixels signed in on the same disposable fixture, clicked **Correct source** in the original component workspace, followed the handoff, used the existing form to create the new version, and observed both source IDs on the resulting draft while perimeter approval remained disabled. It also checked the committed database and audit receipt (9.152 s). This direct browser check was supplemental; hosted CI runs the checked-in API regression. The existing translated-component regression passed with its two Chromium checks in 77.12 s.

#### Independent acceptance of the corrected result

The [pinned original calculation](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Accounting/Consolidation/ConsolidationService.Runs.cs#L23-L44) needs an approved exact perimeter, and the [report read](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Accounting/Consolidation/ConsolidationService.Reports.cs#L38-L46) selects and reviews a run within the requested scope, not the group's newest scope. The signed-in JS fixture now applies the already-supported synthetic domestic method, calculates and independently approves the original `+10.000000` / `-10.000000` run, and then completes the linked correction as a separate `+12.123456` / `-12.123456` run. The original pack cannot serve as a package in the correction draft. The replacement must be submitted, reconciled, independently approved and pinned; the component, perimeter and run then require their own existing reviews. The new report exposes no lines while its run is awaiting review. After acceptance, both scope-specific reports and distinct run hashes are readable, and the original persisted evidence and approval are unchanged. The test passed in 11.799 s on `7bd7e20e` with disposable PostgreSQL. It does not print, issue, replace, or reissue any client report, approve a new method, or claim a live or two-stack runtime rehearsal.

#### Restore both reviewed scope versions

On `bd932041`, the signed-in correction fixture also passed in 42.133 s with a PostgreSQL 18.6 logical backup and restore. It writes a custom-format dump from its disposable source database and restores it to a separately named database in the same test container. The fixture reapplies the existing local role provisioner in a disposable working directory rather than copying access-control lists or changing repository configuration. A new loopback API process verifies that it is connected as `auditsphere_api`, signs in as the restored authorized staff member, and rereads both separately approved scope reports and the group scope options. The fixture compares the exact six-place amounts, run IDs and hashes, retained source links and creation audit receipt; the original source database still serves its unchanged report afterward. This proves logical restoration of these synthetic records through the scoped API. It does not prove physical recovery, point-in-time restore, tenant custody, or measured production recovery targets.

#### Domestic correction from a retained internal package

The [pinned original source check](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Accounting/Consolidation/ConsolidationService.Scopes.cs#L73-L86) binds the component to the prior scope rather than requiring an external pack. On `be9a54ac`, the signed-in JS fixture reproduced a 400 for a retained internal component even after independent perimeter and run approval. The repair admits a draft on the existing wholly owned, domestic, initial basis only when the predecessor perimeter is approved and current, and the actor can still read the exact independently reviewed internal package and Partner decision. The original package can neither appear in the replacement options nor be pinned to the correction; the normal package, perimeter and run reviews still apply. Migration `202612200014` enforces current internal provenance and the no-reuse rule without changing the external source branch. The earlier external-only restriction in this handoff describes the initial slice, not the current domestic internal support.

The [statement-candidate fixture](../../../apps/api/tests/statement-candidate-fixture.ts) verified that an unapproved prior perimeter and a reviewer who lost package access are refused, the valid correction starts with no components or report, the retained original package cannot be reused, and the original approved figures remain unchanged. The changed C09 fixture and the external correction/restore regression passed together in 82.86 s on `be9a54ac`, using disposable PostgreSQL and synthetic records. This does not accept a newly issued financial package, initial translated or roll-forward corrections, or a production approval, rollout or recovery rehearsal.

#### Independently review a replacement internal package

The [pinned original component path](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Accounting/Consolidation/ConsolidationService.Components.cs#L90-L98) directs replacements to a new scope with a newly reviewed package. The synthetic C09/C15 integration follows that path past draft admission: it rebuilds the package with a corrected disclosure and unchanged financial totals, seals a new statement composition, and records separate management, accounting and Partner decisions. The predecessor's approval cannot approve the new component. The replacement component, perimeter and run have their own reviews. A new retained group build carries the new exact package, composition and Partner decision; its report has the same six-place amounts but a different run hash. The original report and archived artifact bytes remain unchanged. No issue or release of the replacement was attempted.

The evidence is the signed-in Fastify/PostgreSQL assertion in [`statement-candidate-fixture.ts`](../../../apps/api/tests/statement-candidate-fixture.ts). The companion Chromium checks exercise the existing package review screens, not the new correction steps. This does not cover changed ledger balances, translated corrections, live filing or production recovery, and does not change M3-08 or full-replacement status.

### 2026-12-20 · M3-08 domestic opening corrections

Base `b8218bae`. The [original scope command](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Accounting/Consolidation/ConsolidationService.Scopes.cs#L73-L86) binds both correction identities to the same authorized group and reporting period. The JS baseline accepted an initial domestic correction but returned 400 for the equivalent second-period draft. The new PostgreSQL fixture reproduced that rejection before the fix.

The fieldwork service and migration `202612200015_domestic_opening_corrections` require the same opening kind, prior scope and run hash as the source. Independent current-run verification still applies. Angular filters the choices and rejects a reset to initial. The regression fixture uses two approved first-half runs, rejects substitution via HTTP and a direct database insert, then corrects a second-half amount from 15.000000 to 14.999999. No components, approvals or journals are inherited. The corrected run manifest retains the selected first-half hash. A PostgreSQL 18.6 dump restored to an isolated database returns both first-half reports, both second-half reports, the scope options and the correction and opening receipts under the application database role.

- `RUN_OPENING_CORRECTION_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-scope-correction-ui.integration.ts` passed in 24.15s with pinned Node for Playwright. After replacing a synchronous test launcher that prevented local sign-in, Chromium saw only the original prior scope, created the correction at 390px and verified the prior scope link and hash after reload.
- `bun --bun run verify:affected` passed builds, type checking, boundaries and 596 Bun tests. The overview suite passed 11 baseline and 12 final tests. `bun --bun run test:ui` passed 2,608 tests across 259 files with two scrollTo emulator warnings. `bun --bun run contracts:check` matched schemas and OpenAPI.
- The Bun integration runner passed all six suites under `apps/api/tests` for consolidation-scope-correction-ui, intercompany-ui, consolidation-ui, consolidation-period-alignment-ui, advanced-consolidation-ui and period-intake-ui. Final lint, test type checking, CI inventory and traceability passed.

Apply the migration before enabling the new API path. For rollback, the prior application refuses new rolled-forward corrections. Retain all existing scopes, approvals and migration history. This change does not authorize foreign component corrections, nonzero reserve carry-forward or combined foreign partial ownership.

The first optional intercompany comparison lacked the reference build path. With `AUDITSPHERE_REFERENCE_BUILD` set to the retained AC-37 UI build, `RUN_MATCH_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/intercompany-ui.integration.ts` passed in 84.88s, including both intercompany comparisons and ordinary roll-forward.

### 2026-12-20 · M3-08 translated scope corrections

Base `b5b1eb23`. The [reference scope command](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Accounting/Consolidation/ConsolidationService.Scopes.cs#L73-L123) checks source identities, approved rates and prior run evidence. The JS period-alignment suite passed before extension in 25.51s. The additional positive case reproduced HTTP 400 for a reviewed foreign-operation component.

Fieldwork and migration `202612200016_translated_scope_corrections` require an approved translated perimeter and an independently approved external component. Corrections preserve reporting currency, policy, rate set, rate type, date and exact opening. An authorized preparer can load those settings from the existing scope options. The replacement receives no components, journals or approvals. New packages require independent reconciliation and approval, and a new translation requires independent review before perimeter approval.

- PostgreSQL 18.6 and Fastify exercised initial and zero-opening corrections. The tests reject a different firm, policy, set, date, rate type, component and opening, including a direct SQL-backed insertion using a different rate set. They reject premature perimeter approval and translation self-approval. The QAR 10.000000 component translated to USD 2.750000 and its QAR 12.000000 replacement to USD 3.300000 at 0.275000, with equal opposing liabilities. The original run remained unchanged. The replacement manifest retained the approved prior run hash.
- The expanded test hit HTTP 429 at calculation. It now waits for the remaining time in the first 60-second request window before the second period. No rate policy or test timeout changed.
- `RUN_TRANSLATION_BROWSER=maker bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-period-alignment-ui.integration.ts` passed in 72.31s with Node 26.15.0 for Playwright. Chromium checked the translation at 1440 and 390 pixels, followed the component handoff, loaded the original settings, created the correction and verified the source and opening after reload. The rerun waits for the destination URL because both screens display the correction source label.
- `bun --bun run verify:affected` passed boundaries, type checks, builds and 596 Bun tests. The overview suite passed 13 tests. `bun --bun run test:ui` passed 2,609 tests across 259 files with two scrollTo emulator warnings. Contract schemas and OpenAPI matched.
- The same integration with `RUN_TRANSLATION_BROWSER=peer` passed in 70.80s. The standard Bun integration runner passed consolidation-scope-correction-ui, intercompany-ui, consolidation-ui, consolidation-period-alignment-ui, advanced-consolidation-ui and period-intake-ui. Final lint, tooling and test type checking, CI inventory and traceability passed.

Apply the migration before enabling the updated command. Reverting the application restores the domestic-only admission rule. Retain all new scopes, approvals and migration history. The [reference calculation](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Accounting/CurrencyOperationCalculators.cs#L233-L249) adds opening reserve to movement. The [source test](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/tests/AuditSphereOps.Domain.Tests/LineTranslationTests.cs) checks the cumulative reserve but does not resolve its balancing entry for a previously balanced external pack. D10 treatment for nonzero openings and combined foreign partial ownership remains pending.

### 2026-12-20 · M3-08 component opening evidence

Base `c75c1160`. The [prior translation manifest in the reference](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Accounting/Consolidation/ConsolidationService.Scopes.cs#L105-L128) identifies approved component translations. The previous JS receipt carried only the group run hash. The existing period-alignment integration passed in 82.18s before the change.

- Fieldwork and migration `202612200017_component_opening_source` resolve the same client and currency pair against the immutable approved opening run and its reviewed translation lines. New receipts also bind the prior scope, component, digest and exact zero reserve. No monetary calculation changed.
- PostgreSQL 18.6 rejected initial records carrying fabricated history and new successor submissions with missing proof, a substituted component or digest, or an altered closing reserve even with a recomputed payload hash. The ordinary successor and its independently reviewed correction both pointed to the original approved source.
- `bun --bun run verify:affected` passed boundaries, server compilation, type checks, both production Angular builds and 596 Bun tests. `bun --bun run lint` and `bun --bun run contracts:check` passed including OpenAPI. `bun --bun run test:ui` passed 2,610 tests in 259 files with two scrollTo emulator warnings.
- `RUN_TRANSLATION_BROWSER=maker bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-period-alignment-ui.integration.ts` passed in 96.29s and the same command with `RUN_TRANSLATION_BROWSER=peer` passed in 77.21s. Pinned Node 26.15.0 ran the Playwright CLI against the production UI and disposable API. Both roles saw the expected prior translation digest, closing reserve and current amounts at 1440 and 390 px without page overflow.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/{consolidation-scope-correction-ui,intercompany-ui,consolidation-ui,consolidation-period-alignment-ui,advanced-consolidation-ui,period-intake-ui}.integration.ts` passed all six suites. The rate-limit wait remained active.
- A one-off upgrade rehearsal passed in 82.24s. A disposable `git archive c75c1160` used a copy of installed dependencies after comparing lockfiles, `setup:local`, `build:server` and its period-alignment fixture through approved successor creation. The harness applied the candidate migrations to that test container, called the candidate's compiled `replayTranslation` on the saved component and compared serialized bytes, SHA-256 and the entire stored run for equality. All matched. No production migration was performed.

Coordinate API and UI rollout with the new insert guard. Pause successor writes if an older writer must be restored. M3-08 remains partial for nonzero opening reserves and combined foreign partial ownership. D10 still needs professional confirmation.

## 2026-12-21 — Group report restore reconciliation

Base be725dcc. C15, M3-08 and lifecycle V. The original intercompany fixture passed in 23.05s. Adding a one-millionth change to the report and supplying a matching outer digest reproduced a missing rejection on the unchanged approved run. A caller must still source the expected digest from trusted evidence.

The fieldwork restore helper now reads exact JSON amount tokens, checks component identities and metadata, reconstructs the v1 input manifest with the existing consolidation calculation and compares the regenerated report to every supplied line before writing. This covers external packs, numbered internal allocations, translated lines and group-only adjustments. Completed files are linked from staging with the receipt last. Identical retries are safe. Different prior files are preserved. The target filesystem must support hard links. An old artifact with merged same-name components can fail current reconciliation. Preserve that original for independent review.

Local checks used Bun 1.5.0, isolated PostgreSQL 18.6, synthetic components and temporary directories.

- `bun test --tsconfig-override=tsconfig.tests.json ./packages/server/tests/{group-restore,consolidation-calculation}.test.ts` passed eight tests with 51 assertions. They covered an approved prior opening, a one-millionth change at a 13-digit magnitude, invalid UTF-8, existing files, interrupted restore, and the retained .NET calculation example.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/intercompany-ui.integration.ts` passed in 25.31s after the fix. The fixture rejected a changed amount, pack hash, revision and empty report with recalculated outer digests and no restore output. With `RUN_MATCH_BROWSER=1`, the first attempt lacked the reference path. Supplying `AUDITSPHERE_REFERENCE_BUILD` for the retained [AC-37 build](ac37-comparison.md) and the Node 26.15.0 Playwright fallback passed three Chromium checks in the 96.36s run, including issuance, archive and roll-forward.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-period-alignment-ui.integration.ts` passed in 70.85s including restore of a translated report with two identically named components.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts` passed in 82.86s. After retaining exact money tokens in the negative fixtures, the same suite with `RUN_INTERNAL_REVIEW_BROWSER=1` passed in 83.20s with seven Chromium checks. The fixture separately rejected substituted Partner evidence, changed source type and duplicate components. Node emitted module loader and colour warnings.
- `bun --bun run lint`, `bun --bun run verify:affected`, `bun --bun run contracts:check`, `bun scripts/verify-ci-workflow.ts` and `bun scripts/parity/traceability.ts --check` passed including both production builds and 604 Bun tests.

No migration or provider change. On rollback preserve original files and pause restore verification until the comparison and no-replacement protections are available. This is local reconciliation. The manifest cannot independently prove provider custody, reauthorize the run, or reconstruct a parent journal ID absent from v1. Live delivery, retention, multi-period archive policy and additional D10 methods remain open.

### 2026-12-21 · M3-08 translation policy at roll-forward

AuditSphereJS 9b5eb99dd07cb7cfd62f51a087ba027762846b5d, reference master 1f452b1068fc9efd1fe51c02a2d6eb97b07c2941. The existing translated successor command checks the exact original policy in addition to period, currency, group, reviewed run and closing reserve. The picker previously offered runs without checking the policy. The authorized scope options now include the prior scope's translationPolicyVersionId. The form selects the policy before the opening and clears the prior run on a policy change. Unidentified translated openings stay unavailable, including responses from earlier API versions. Domestic openings remain available without a policy.

Two independently approved QAR to USD policies shared the currency pair. In the PostgreSQL fixture the approved opening identified only the original policy. A request using the alternative with the correct opening hash returned 400 and created no scope. The original selection succeeded. In Chromium the preparer changed policies at the correction handoff. The opening hash disappeared, the incompatible option was absent, and switching back required a fresh selection. Loading the original settings restored the exact opening and the correction persisted after reload. The nonzero reserve refusal and independent approvals remain in force.

- Bun 1.5.0, disposable PostgreSQL 18.6, pinned Node 26.15.0 through AUDITSPHERE_NODE_BIN for Playwright. `bun --bun run test:ui --include=apps/ui/src/app/features/consolidation/overview.spec.ts` passed 13 baseline tests, failed the new policy case before implementation and passed 14 afterward. `bun --bun run test:ui` passed 2,664 tests in 262 files with two DOM scrollTo warnings.
- `bun --bun run lint`, `bun --bun run verify:affected` (611 tests, both Angular builds, server build and type checks), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.
- `RUN_TRANSLATION_BROWSER=maker bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-period-alignment-ui.integration.ts` passed in 78.29s and the peer run passed in 93.26s. `RUN_OPENING_CORRECTION_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-scope-correction-ui.integration.ts` passed in 41.92s including isolated restore. These exercised six automated Chromium journeys across the three runs.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/{intercompany-ui,consolidation-ui,advanced-consolidation-ui}.integration.ts` passed all three suites, including access, competing submissions, gross exposure, signed differences and independent method reviews.

No database migration, command, calculation or approval policy changes. For rollout, update the API first so translated openings have policy identity. Revert the UI and additive read field together for rollback. Nonzero opening reserve treatment and combined foreign partial ownership still require qualified D10 direction. No live provider or production operations.

## 2026-12-21 · M3-08 approved opening pages

Base `53d015ca`, Bun 1.5.0, isolated PostgreSQL fixture, Angular production build
and Chromium through the pinned Node 26.15.0 Playwright runner. The original
overview and correction tests passed. With two approved runs and 101 eligible
successor periods, page two incorrectly repeated the first successor before
the fix. The fieldwork controller and scope query now page approved pairs.
The overview clears the prior selection while preserving the preparation inputs.

- `bun --bun run test:ui --include=apps/ui/src/app/features/consolidation/overview.spec.ts` passed 15 tests including failed fetch, retry, stale selection and group reset.
- `bun --bun run build:server` and `bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-scope-correction-ui.integration.ts` passed. Verified 100, 100 and 2 distinct pairs across three pages, five invalid queries, substitution refusal and isolated restore.
- With `RUN_OPENING_CORRECTION_BROWSER=1` the first browser assertion misread a disabled option. Checking its native disabled property passed. Chromium at 390 px reached the second page, retained period, currency and method, submitted the only matching correction and reloaded the approved run hash.
- `bun --bun run lint`, `bun --bun run verify:affected` (622 Bun tests, type checks and both Angular builds), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.

The list is live. Concurrent approvals can move rows between pages. Creation
still validates the exact opening. The separate 500-period and 500-scope
limits remain. Revert the UI and additive query together to restore first-page
behavior. No migration, posting or approval change. D10 remains open for
nonzero opening reserves and combined foreign partial ownership.

`RUN_TRANSLATION_BROWSER=maker bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-period-alignment-ui.integration.ts` also passed AC-36 and AC-38 in 73.21 seconds, including the translated maker browser journey.

## 2026-12-21 · M3-08 scope creation recovery

Base `d6545c71`. An uncertain POST previously resolved against any one scope
with identical inputs, including a pre-existing version. A new Angular assertion
reproduced that false success after the original 15 tests passed. The form now
retains a per-submission UUID and checks the creator-scoped result and pinned
inputs. PostgreSQL enforces one version per firm, group, creator and key.
Recovery filters before the 500-row limit. Ordinary lists retain their limits.

Local Bun 1.5.0, disposable PostgreSQL, pinned Node 26.15.0 for Playwright.

- `bun --bun run test:ui --include=apps/ui/src/app/features/consolidation/overview.spec.ts` passed 15 tests including an unbound lookalike, mismatched currency and exact recovery without resending.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-ui.integration.ts` passed at baseline and after the change (20.14s), including revoked access. Adding all recovery checks here initially hit HTTP 429 on the final approval refusal. Moved the extra cases to the separate correction fixture and retained the rate limits and approval assertion.
- `RUN_OPENING_CORRECTION_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-scope-correction-ui.integration.ts` passed in 33.86s. Identical drafts, another actor, unknown and invalid keys, duplicate submission (409) and a direct duplicate insert (P2002) covered. Chromium at 390 px lost the committed response, recovered the exact ID after one POST and reloaded the approved opening hash. Both reviewed versions survived isolated restore.
- `bun --bun run lint`, `bun --bun run verify:affected` (type checks, both Angular builds and 622 tests), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.

Apply migration `202612210014_scope_creation_key` before the API, then update
the UI. Roll back UI before API and retain the nullable column and unique
index. No historical backfill. Recovery requires the original open form.
No production change or D10 policy decision.

## 2026-12-21 · M3-08 reporting period pages

Base `094bf94b`. Eligible periods and saved versions were each limited to 500
before the form could resolve its source. The original 15 overview tests and
PostgreSQL correction suite passed. The expanded fixture filled page one with
later periods and the original API rejected page two with HTTP 400.

Fieldwork now pages eligible reporting periods using the previous order.
Opening choices stay within that page. For corrections, the authorized group
query selects the exact original scope, eligible period and approved opening
before applying list limits. Angular clears period-dependent inputs on page
changes and retains the requested opening basis.

Bun 1.5.0, disposable PostgreSQL 18.6, local Chromium through pinned Node
26.15.0 with the production UI build.

- `bun --bun run test:ui --include=apps/ui/src/app/features/consolidation/overview.spec.ts` passed 16 tests. An empty page cannot submit the previous selection.
- `RUN_OPENING_CORRECTION_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-scope-correction-ui.integration.ts` passed in 33.39s. The suite accounted for 602 unique eligible periods and 202 opening pairs. Invalid pages, cross-firm and wrong-group lookups were refused. At 390 px Chromium used both pagers, returned to the first page, opened the correction directly and recovered the committed version after response loss. Isolated restore passed. After 500 additional versions displaced the source, exact correction and request recovery still found their records.
- `RUN_TRANSLATION_BROWSER=maker bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-period-alignment-ui.integration.ts` passed AC-36 and AC-38 in 93.35s, including policy changes and translated corrections.

No migration or approval change. Roll out the API before the UI and revert
the UI first. Lists are live, so concurrent changes may move periods. The
1,000-scope overview and 200-entry configuration pickers remain bounded.
D10 treatment of nonzero opening reserves and foreign partial ownership
remains pending.

`bun --bun run lint`, `bun --bun run verify:affected` (622 Bun tests, type
checks, server and both Angular builds), `bun --bun run contracts:check`,
`bun scripts/parity/traceability.ts --check` and
`bun scripts/verify-ci-workflow.ts` passed.

## 2026-12-22 · M3-08 translation settings

Base `28318680`. The original 16 Angular tests and PostgreSQL period alignment
suite passed. After adding 200 approved rate sets and 200 approved policies
ahead of the originals, the old correction lookup omitted the required rate
set and policy. The first regression assertion failed at the rate set list.

The staff scope query pages the two approved lists independently. A correction
selects the original approved IDs in the authorized firm before applying the
limits. The overview clears only dependent selections when changing pages.
No financial calculation, approval rule, database migration or D10 decision
changed. Roll out API before UI and revert UI first. Lists are live, so
concurrent approvals can change page boundaries.

Local Bun 1.5.0 and disposable PostgreSQL 18.6, production Angular UI and
Chromium via the pinned Node 26.15.0 Playwright runner.

- `bun --bun run test:ui --include=apps/ui/src/app/features/consolidation/overview.spec.ts` passed 17 tests, including out-of-date responses, dependent input resets and group changes.
- `bun --bun run build:server` and `bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-period-alignment-ui.integration.ts` passed. The fixture verified 203 distinct approved rate sets and 202 distinct approved policies, invalid pages, exact correction inputs and independent selection (88.91s).
- With `RUN_TRANSLATION_BROWSER=maker` the same suite passed in 81.39s. At 390 px Chromium selected USD on the second policy page, retained the approved opening across rate set pages, rejected the alternative policy for that opening, restored the original correction settings and verified the new scope after reload. The API also refused altered settings.
- `RUN_OPENING_CORRECTION_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/consolidation-scope-correction-ui.integration.ts` passed domestic correction, response recovery and isolated restore in 27.75s.
- `bun --bun run lint`, `bun --bun run verify:affected` (622 Bun tests, type checks, server and both Angular builds), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.

## 2026-12-22 · Group history restore

V, base 2529b693, Bun 1.5.0. The single-report restore verified a prior run reference syntactically but could not compare it with a supplied predecessor. [Offline recovery instructions](../../../packages/server/src/modules/fieldwork/README.md#restoring-a-linked-group-history) cover the new ordered inventory, isolated output and receipt. Existing single-report output stays compatible.

- Baseline `bun --bun run build:server`, `bun test packages/server/tests/group-restore.test.ts` (three passed) and `bun scripts/run-bun-tests.ts --integration apps/api/tests/intercompany-ui.integration.ts` passed with disposable PostgreSQL 18.6.
- Six focused tests passed after the change, including exact decimal replay, three linked reports, an omitted predecessor, duplicate scope, foreign firm, mismatched digest, conflicting destination, retry, translated reserve and offline command checks.
- The first optional browser comparison lacked the retained reference path. With AUDITSPHERE_REFERENCE_BUILD pointing at the AC-37 build and AUDITSPHERE_NODE_BIN at Node 26.15.0, `RUN_MATCH_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/intercompany-ui.integration.ts` passed in 102.75 s. Chromium exercised match review, run approval and roll-forward. The fixture then built the H2 report through the API. Restoring it with an otherwise valid H1 report from a different run left the destination empty. The actual H1 predecessor and H2 restored byte for byte with the expected run hashes and opening reference.

No migration, financial calculation, role, approval or live provider change. Rollback removes the new command and history export. Preserve original reports and receipts. Unverified items include external custody, calendar and policy continuity outside the v1 bytes, Purview and owner approval of multi-period retention.

Final checks passed with `bun --bun run lint`, `bun --bun run verify:affected` (629 unit tests, type checking and both production Angular builds), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check`, `bun scripts/verify-ci-workflow.ts` and `bun scripts/run-bun-tests.ts --integration apps/api/tests/intercompany-ui.integration.ts` (16.82 s).

## Component translation consistency

At `a422f10` on 2026-12-22, 11 existing calculation and recovery tests
passed. Two expanded cases reproduced a gap. A balanced component could
combine translated and domestic lines, and offline recovery published a
report containing two different translation digests for one component
when both the run and report hashes were recomputed. These synthetic
fixtures exercise internal consistency. They do not replace independently
trusted custody receipts.

The manifest calculator now compares each component's translation digest
and source currency across its lines, including the absence of translation.
This matches the single reviewed translation used by the live run builder.
Observations, rate purposes and rates may differ between lines. Independent
components may use different translations. The check changes no amount,
rounding, journal, manifest format, permission or ownership policy.

On Bun 1.5.0, `bun test packages/server/tests/{group-restore,consolidation-calculation}.test.ts`
passed all 11 tests with 85 assertions. Both row orders rejected mixed
evidence. Recovery rejected the inconsistent report before publishing files.
Valid domestic, translated and linked history cases passed. Preserve any
inconsistent retained report for review. Reverting the check would permit
mixed evidence again. D10 nonzero opening reserves and combined foreign
partial ownership remain open.

Lint, verify:affected (641 tests, strict checks and both Angular builds),
contracts:check, traceability and CI workflow checks passed. With
`RUN_TRANSLATION_BROWSER=maker`, the period alignment integration passed
in 81.26 s including two automated Chromium checks using the pinned Node
26.15.0 runner. The intercompany integration passed in 12.44 s. The mixed
evidence cases ran in the calculation and offline recovery tests.

## Rate observation consistency

On 2026-12-22 at `2a4a8f5`, 11 existing calculation and offline restore
tests passed. A new AC-38 test showed that a balanced manifest could reuse
an observation ID with two different rates. The live translation builder
reads one approved rate set per run. Its CurrencyObservation rows have
unique IDs and a unique combination of configuration, date, source currency,
target currency and rate type.

The manifest calculator now checks both directions within a run. One ID
must carry one currency pair, date, purpose and exact rate. A pair, date
and purpose must identify one observation in the run's rate set. The
reporting currency is fixed by the run. Repeated references across different
component approvals remain valid. The checks reject invalid calendar dates,
malformed IDs and the empty ID. Valid inputs retain their original manifest
bytes and decimal arithmetic.

On Bun 1.5.0, the two focused suites passed 12 tests and 100 assertions.
The new case checks both input orders, a shared observation on leap day,
conflicting rates, purposes, dates, currencies and IDs, and impossible
dates. It verifies internal consistency only. The original observation
still requires trusted source evidence. Reverting this guard would permit
conflicting references again. No changes to D10, ownership or reserve rules.

Lint, verify:affected (642 unit tests, strict checks and both Angular builds),
contracts:check, traceability and CI workflow validation passed. On disposable
PostgreSQL the period alignment integration passed in 77.72 s including two
automated Chromium checks with RUN_TRANSLATION_BROWSER=maker. Intercompany
checks passed in 13.01 s. The invalid observation cases ran as unit tests.

## UUID identity in calculation and history restore

At base `c35f711`, two new AC-38 regressions reproduced duplicate accounting evidence. The calculator accepted a balanced pair with one source UUID in two letter cases. A two-period offline history could also reuse one run UUID by changing its case.

Source uniqueness and approved translation comparisons now use case-insensitive identity within each component. The same source ID on a distinct component remains valid. Offline restore checks component, client and internal package uniqueness per report and run uniqueness across periods. Serialized identifiers, manifest hashes and receipt bytes retain their original spelling. The checks do not alter the D10 scope or establish external custody.

The focused calculator and restore suites passed 17 tests and 124 assertions. The fixtures check conflicting approvals, separately duplicated component, client and package IDs, and a reused run ID. Rejected histories and reports publish no files. Distinct two-period histories and two-package reports still restore successfully.

## R23-D10 launch boundary

The firm adopted D10 on 2026-12-23: wholly owned subsidiaries held all year, with the same year-end and policies, in QAR or a foreign currency. Each later case needs a partner to approve a worked example.

Found at `a689856e`: internal and translated perimeters already required control, 100% ownership and a full-period holding. A same-currency perimeter built from external packs did not, so a 75% owned or part-year subsidiary could be approved. Any independent group manager could also accept a later method.

Changed: `perimeterReadiness` applies the ownership and period check to both launch methods and states the reason. Migration `202612230008_wholly_owned_launch_perimeter` refuses a direct approval; it affects new approvals only. `acceptGroupProfile` needs an APPROVER for `METHOD_OWNER_APPROVAL` of any later method.

`apps/api/tests/consolidation-launch-perimeter-ui.integration.ts` covers partial ownership, 99.999999% economic interest, joint control, a mid-period acquisition and a disposal, each through HTTP and a direct database insert, plus an approved wholly owned group and the partner rule. Six existing consolidation and reporting-profile suites pass unchanged on disposable PostgreSQL. `period-intake-ui` stops locally at its first PDF export, before its group consolidation part, because the renderer needs Chromium's sandbox; CI runs it in full.

Limits: no real worked example has been accepted, and ownership evidence is checked for presence, not professional judgement. Rollback: drop the trigger and function, then revert the service change.

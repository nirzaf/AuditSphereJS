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

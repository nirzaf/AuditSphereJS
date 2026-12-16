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

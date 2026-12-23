# T156 Microsoft 365 nonproduction acceptance — 2026-10-04

## Identity

Task ID: T156 | Requirement IDs: R009, R020, R031, R052 | Implementing commit/branch: pending commit on `main` | Status: DONE for the approved nonproduction scope

## Intended and delivered outcome

Accepted the enabled Microsoft 365 subset: Entra staff identity mapping, scoped engagement discovery, and SharePoint/OneDrive versioned storage. Optional mail, directory synchronization, runtime site provisioning and webhooks are recorded as `NOT_APPLICABLE` under the T149 permission boundary. No tenant permission or production resource was changed.

## Files and contracts

- `tests/graph-storage.test.ts` adds deterministic coverage for access-token refresh, sanitized OAuth consent denial, throttling and ambiguous upload transport failure.
- `scripts/verify-task.mjs` runs the Graph storage unit suite before the credentialed live test for T156.
- `docs/tasks/13-microsoft365/T156-m365-release-gate.md` records the accepted scope and limitations.
- `docs/microsoft365/current-tenant.md` records the current verification state without secrets.
- `docs/evidence/T156/live-storage-2026-10-04-6ad456e8.json` preserves redacted per-provider evidence.
- `docs/guides/13-execution-ledger.md` records the reviewed status.

No schema, API contract, migration or dependency changed.

## Dependency evidence

No dependency changes. Tests use the existing Vitest suite, Node Fetch mocks and the existing live acceptance harness.

## Decisions

The T149 selected-folder scope remains in force. The live app permission was not revoked or modified. Disabled T152–T155 surfaces remain outside enabled acceptance scope and are individually recorded as `NOT_APPLICABLE`.

## Executed verification

| Command / test | Tested artifact and fixture | Actual result / exit status | Evidence |
| :--- | :--- | :--- | :--- |
| `pnpm verify:task -- T156` with `M365_ACCEPTANCE_ENV_FILE=.env.m365.acceptance` | `tests/graph-storage.test.ts`; synthetic SharePoint and OneDrive acceptance folders | Passed: 10 unit tests and 2 live provider tests; 0 failed, 0 skipped; exit 0 | Local run 2026-10-04; [redacted provider record](live-storage-2026-10-04-6ad456e8.json) |
| `pnpm verify:affected` | Boundaries, server/test typechecks, Angular production build and Vitest suite | Passed; 25 files, 114 tests; exit 0 | Local run 2026-10-04 |

Live checks verified immutable streamed bytes/hash, external-edit isolation, outside-selected-folder HTTP 403, and deleted-item fail-closed behavior. They created and deleted only the test's uniquely named synthetic files. The designated private environment was read from the ignored local file; no values were printed or recorded.

The unit cases exercise cache expiry via a controlled clock, a sanitized OAuth 400 consent-denied response, a Graph 429 response surfaced without automatic retry, and a transport failure after upload dispatch with exactly one request. They do not claim live tenant revocation or live Microsoft throttling.

The built-in browser displayed the mapped `auditp0-staff@easyguide.onmicrosoft.com` Staff Fixture identity and its one synthetic authorized engagement. It did not display the active-staff identity error. The client persona `auditp0-client-x` remains intentionally unmapped from internal staff authority.

## Acceptance criteria

- AC1 passes for enabled features: live mapped Staff Fixture sign-in and scoped engagement discovery are evidenced in T019 and the current browser observation; SharePoint and OneDrive passed live selected-folder checks.
- AC2 passes: all live file operations used synthetic acceptance folders and deleted only their own test files. No production resource or Graph grant was changed.
- AC3 passes within this adapter scope: provider evidence contains hashes/byte counts only; OAuth response details are not included in the thrown authentication error. T032/T034 cover scoped audited document access and provider-reference redaction.

## Recovery and authorization

The live harness removes its own synthetic objects and verifies that deleted references fail closed. It does not touch retained fixtures, tenant permissions, app registrations or credentials. No deployment or production action occurred.

## Review and next task

Reviewer: Codex evidence review | Review result: Pass for the approved nonproduction Microsoft 365 scope | Open blockers: Production retention/residency/readiness; no actual tenant consent revocation was performed | Next eligible task: T157 full source lifecycle acceptance

## Recheck — 2026-10-08

`pnpm test:m365:storage:live` passed against the existing designated nonproduction acceptance folders: SharePoint 1/1 and OneDrive 1/1, zero failures/skips. It verified exact version bytes and SHA-256 through buffered and streamed reads, selected-folder binding, outside-folder 403 denial, same-size external-edit isolation, staged-item cleanup and fail-closed reads after deleting only the test-created objects. The two redacted records are [SharePoint](live-storage-2026-10-08-56361a8d.json) and [OneDrive](live-storage-2026-10-08-56361a8d-onedrive.json). Both state `fixtureRetained: false` and contain only synthetic fixture hashes/byte counts and hashed provider identities.

The first run without network escalation failed before reaching Graph because the sandbox could not resolve `login.microsoftonline.com`; it created no objects. The same run was retried with network access after the existing explicit authorization for synthetic acceptance-folder tests, and passed. The configured private environment file was read without printing values. No Entra permission, app registration, user, local authority, retention policy or production resource changed. This refreshes selected-folder provider evidence only; it does not establish consent revocation, SharePoint retention behavior or production readiness.

## 2026-12-15 · UTC rendering and mapping regression

Angular CLI MCP list_projects and get_best_practices ran against angular.json. Bun on this Mac rendered a combined en-GB date and clock with “at” where the tested UI requires a comma. Five assertions failed and two workers timed out during concurrent builds. Shared UTC date and time formatting now joins the date and 24-hour clock explicitly. After the change `bun --bun run test:ui` passed 2,290 tests across 201 files and `bun --bun node_modules/@angular/cli/bin/ng.js build ui` passed. The source build was prepared separately from cc146bdf using a disposable copy of AuditSphereOps.Ui. See [C10](../C10/handoff.md) for mapping coverage. No live tenant or deployment involved.

## 2026-12-15 · Split editor

The existing Angular editor ran against the new period mapping API. [C10](../C10/handoff.md) records reference and target source-account captures, keyboard editing, reviewed creation, loss of the response and recovery on reload. This exercise used synthetic data and no external storage.

## 2026-12-15 · Mapping queue and workbench

The two Angular builds opened the second version from the queue and displayed the first approved version as its predecessor. [C10](../C10/handoff.md) includes the comparison and report impact captures. After Chromium lost access to a GL response body on a repeat run, the test now reads the actual sealed receipt ID in each UI, checks replay returns the same ID and opens that exact ledger. Both builds passed on rerun.

## 2026-12-15 · Statement layout editing

Both builds opened the validated second version and displayed the explicit predecessor. The author could edit the label, could not publish independently and had to review before saving. The target recovered the exact retained request after a lost acknowledgement and reload. See [C10](../C10/handoff.md) for the tested regions and verification limits.

## 2026-12-15 · Journal creation

[C11](../C11/handoff.md) records both UI builds exercising imbalance correction, exact totals, queue navigation and history. Target recovery after losing a successful creation response reopened the exact journal. No Angular changes or provider operations.

## 2026-12-15 · Journal action preview

The [C11 intake run](../C11/handoff.md) compared both Angular builds' exact submission preview at 390 and 1440 pixels. Confirm remained disabled until assent. The target submitted AJ-LIVE, and the reference refreshed from the same Nest API. Both showed the submitted timeline and withheld further preparer actions. No reviewer UI or .NET server acceptance is inferred.

## 2026-12-15 · Linked reversal

[Migration 036 and reversal evidence](../C11/handoff.md) covers opposite draft lines, duplicate requests, independent posting, scoped receipt recovery, retained snapshots and both Angular builds. The T103 and T104 recipes passed separately. No operational or management decision acceptance is claimed.

## 2026-12-15 · Plan selection, lost response and finalization

[Plan verification](../C11/handoff.md) records the initial HTTP 429, separate test listener and two passing Chromium scenarios. Both builds agreed on membership, totals and retained calculation hash at 390 and 1440 pixels. The target recovered the retained draft after the successful response was lost. No external posting was exercised.

## 2026-12-15 · Financial package source selection

[Source picker evidence](../C10/handoff.md) covers accepted GL lines, exact decimal selection, duplicate prevention and clearing linked inputs on mapping change in both Angular builds. The shared Nest service did not execute a package build.

## 2026-12-15 · Financial package draft

The [C10 browser run](../C10/handoff.md) exercised the Angular build form, worker result and retained draft in both builds. Chromium verified that the target now acknowledges supplied schedules even when the draft requires review. Totals and validation sections matched at 390 and 1440 pixels. Adjacent source review and presentation panels remain unverified.

## 2026-12-15 · C10 independent review

The [cash review fixture](../C10/handoff.md) verified approval replay after a lost response, stale refusal, required return reasons, persisted history and audit counts. All 58 screenshot pairs matched against the shared NestJS fixture. No live provider or release acceptance is inferred.

## 2026-12-15 · Cash digest regression

The [C10 digest run](../C10/handoff.md) matched six .NET outputs and all 58 screenshot pairs after storing FX evidence. This was an isolated synthetic run with no live provider or release acceptance.

## 2026-12-15 · Specialist preparation

The [C10 specialist run](../C10/handoff.md) verified the corrected period selection, asset preview, receipt recovery and stale save against an isolated NestJS fixture. All 62 screenshot pairs matched after explicitly selecting the intended period on the reference page. Independent specialist approval remains open.

### 2026-12-15 · Specialist inspection

Four disposable intake journeys passed, including six new screenshot pairs covering retained amounts, generation provenance and the independent review blocker. [C10 evidence](../C10/handoff.md) records the shared service and outstanding approval and identity checks. No release or production operation.

### 2026-12-15 · Period specialist history

The [C09 checks](../C09/handoff.md) include grant revocation and exact-value projection. The four intake browser journeys are regression coverage. They do not exercise a complete period evidence index. No deployment or external acceptance.

### 2026-12-15 · Period record

The [C09 evidence](../C09/handoff.md) records the two responsive workflow handoff comparisons and remaining index gap. [C10 evidence](../C10/handoff.md) covers package validation status only. No independent approval, release or deployment.

### 2026-12-15 · Period evidence index

[C09 evidence](../C09/handoff.md) records nine category counts, paging, retained proof comparisons, scoped handoffs and migration rehearsal. The fixture uses synthetic records only. Live workflow, migration and release acceptance remain open.

### 2026-12-15 · Reconciliation detail

[C09 evidence](../C09/handoff.md) covers item pagination, proof blockers, inspection bounds, read-only role checks and restoration. No approval, data conversion or deployment.

### 2026-12-15 · Reconciliation source picker

[C09 evidence](../C09/handoff.md) records the reproduced reference dropdown defect, tested target correction, generic preparation safeguards and historical lookup. No deployment or external acceptance.

### 2026-12-15 · Valuation preparation

[Focused evidence](../C09/handoff.md) covers generic reconciliation blockers, decimal previews, immutable historical receipts and responsive reference panels. No production data conversion, publication of new valuations, approval or deployment was exercised.

### 2026-12-15 · Historical assessment inspection

[C13 evidence](../C09/handoff.md) records ECL and inventory inspection, mismatch detection, journal and engagement isolation, browser panel comparisons and migration 050 rehearsal. Independent audit links and historical conversion remain open.

### 2026-12-15 · Accounting evidence queue

[C13 checks](../C09/handoff.md) cover scoped API results and browser navigation for the four supported evidence kinds. Linked audit results and two further evidence kinds are outstanding.

### 2026-12-15 · Journal-risk flags

[C13 evidence](../C09/handoff.md) records historical inspection, source warnings and browser comparisons. No live conversion or autonomous risk decision was performed.

### 2026-12-15 · Analytical input replay

[C13 evidence](../C09/handoff.md) covers historical replay, decimal precision and browser inspection. No live conversion or approval was performed.

### 2026-12-15 · Procedure evidence

[C13 checks](../C09/handoff.md) verify retained result scope, independent review indicators and paged selection. No new review decisions or production data changes were made.

### 2026-12-15 · Native accounting decisions

[C13 evidence](../C09/handoff.md) records serializable links and decisions, exact retries, blocked approval and browser recovery after loss of a committed response. No live data was changed.

## 2026-12-15 · C17 retained workpapers

[API, migration, restore and browser regression evidence](../C17/handoff.md). Draft privacy was exercised over HTTP. Workpaper browser acceptance, historical migration and live policy generation remain open.

## 2026-12-15 · C17 workpaper commands

[Command, restore and browser evidence](../C17/handoff.md) covers actor-owned autosave, receipt recovery and frozen submissions on an existing paper. Native procedure publication, historical conversion and independent backend comparison remain open.

## 2026-12-15 · Procedure workpaper advancement

[C17 synthetic checks](../C17/handoff.md) cover controlled creation, concurrent reopen, submission and exclusion of coincident revisions from accounting eligibility. Procedure result commands and independent review remain open.

## 2026-12-15 · C16 current planning basis

Target 76a9baa against source 433671ac1c75954eae3d2bdac0cfd3413705529a, ProcedureRiskBandEvaluator and AuditPlanningService. Governance and commercial readiness now select the latest assessment before checking independent approval, currency, mapping, finalized publication, row count and zero Decimal sum. Risk assessment reads published balances. Replacement drafts suspend reliance and old risk decisions require reassessment. No migration or contract change.

Bun 1.4.5 on macOS with disposable PostgreSQL passed verify:task T087 and T088, including replacement and self-approval cases. The tb-supersession integration initially hit ECONNREFUSED on local port 9000 and passed after starting isolated RustFS and Redis. The staged snapshot passed frozen install, verify:affected (296 Bun tests), lint, contracts:check and workflow validation. No browser or live-provider acceptance. Full policy equivalence and C17 procedure commands remain open. Roll back this slice by reverting its commit.

## 2026-12-15 · T035 build reuse and integration inventory

Baseline fab4aa11fad2a246f9309136742a89fc0c072090, [run 49640983918](https://github.com/nirzaf/AuditSphereJS/actions/runs/49640983918). Image took 184 s, shards 2 and 4 took 189 and 166 s. In six earlier pushes ending at 49638783621, summed Bun file durations were higher on shard 2 in five runs. Three proposal suites moved to shard 4. Four previously omitted files now cover practice rates, rate APIs, session revocation and PDF inspection in the regular gate. All 107 suites retain fresh processes. T035 now overlaps its host tests with the existing image build and consumes both background results once.

On macOS arm64 with Bun 1.4.5 the staged snapshot passed frozen installation, verify:affected (296 Bun tests and both Angular builds), lint, contracts:check, verify-ci-workflow and bun audit (992 packages, no findings). The four suites passed 13 tests directly. An unlisted integration probe failed inventory validation. Injected Chromium and image failures propagated 43 and 47 respectively, with the latter after real PDF, document and seccomp checks. Standalone T035 retains its own builds. No runtime, dependency, schema or contract changes. Revert the CI scheduling changes independently of the expanded inventory if hosted results regress. No PR timing or production workload claim.

## 2026-12-15 · C16 replay before approval and reliance

Base 027c985863be2325d0652da964fbe1f5051c21ee, reference 433671ac1c75954eae3d2bdac0cfd3413705529a. Traced AuditPlanningService approval and MaterialityEngineService.MatchesCurrentPolicy. Governance planning-basis and materiality-service now check the policy version, normalization, published input hash, raw calculation, rounding bounds and both derived thresholds. History pagination respects the engagement-wide head. No migration or wire changes. Preserve approvals and recalculate incompatible legacy records. A code revert reopens reliance on unchecked thresholds, so suspend affected approvals and fieldwork before rollback.

Bun 1.4.5, macOS arm64, PostgreSQL 18.6 fixtures. Both bun --bun run verify:task -- T088 and T087 passed. The lifecycle and persistence tests exercise altered hashes, stale approvals, one-micro-unit changes, normalized rounded profit, case-insensitive UUID separation, failed-write receipts and successful replay. bun scripts/run-bun-tests.ts --integration tests/tb-supersession.integration.ts passed with isolated storage. The tracked snapshot passed bun --bun run verify:affected (296 Bun tests and both Angular builds), bun --bun run lint, bun --bun run contracts:check and bun scripts/verify-ci-workflow.ts. No independent reference runtime or browser comparison. Saved benchmark replay does not prove historical grant provenance, manager rounding decision parity or complete AC-08/09.

## 2026-12-15 · C16 historical approval authority

Target 44181499a4f9a15f83787fc7b7c0f35d9d2b52cb against source 433671ac1c75954eae3d2bdac0cfd3413705529a, MaterialityEngineService.HasIndependentPartnerApprovalAsync. New and historical approvals check the target scoped MATERIALITY_APPROVE grant at the decision instant. PostgreSQL tests cover missing, future, expired, sibling and revoked authority. The initial fixture checked full readiness on a superseded import. The corrected test checks approval separately and requires readiness on the active import.

On macOS arm64, Bun 1.4.5, bun --bun run verify:task -- T086, T087 and T088 passed. The tracked snapshot passed bun --bun run verify:affected (316 Bun tests, both Angular builds), lint, contracts:check and bun scripts/verify-ci-workflow.ts. The T086 evidence records a .NET 11 comparison of the separate rounding evaluator. No schema or route change. Reverting removes the historical grant gate, so prevent approval and reliance until equivalent controls are restored. Actual historical grant migration, separate rounding decisions and browser parity remain unverified.

## 2026-12-16 · C16 manager decision persistence and API

Base 83177bfe04a8e99d6523bedc4592bd7793f122f9 against reference 433671ac1c75954eae3d2bdac0cfd3413705529a, MaterialityEngineService.ApplyPracticalRoundingAsync. The native engagement materiality controller, contracts, practice grade lookup and governance service now support explicit rounding and retain the original calculator for separation of duties. The target uses a scoped MATERIALITY_MANAGE grant and an effective AUDIT_MANAGER grade. Mapping real Manager and SeniorManager assignments remains an import acceptance item. Migration 058 adds linked draft revisions with database bounds and immutability. Preserve the decision rows, receipts and audit events on rollback. Suspend planning writes before reverting because older code does not understand independently adjusted thresholds.

Bun 1.4.5 on macOS arm64 and isolated PostgreSQL 18.6. The initial SQL helper delimiter error (42601) was corrected. bun scripts/parity/rehearse-upgrade.ts passed 108 to 149 migrations, replay, 30 table checks and two-firm restore. bun --bun run verify:task -- T086, T088 and T087 passed. Tests exercised missing grade/grant, hold, simultaneous conflicting commands, immutable history, invalid direct inserts, original bounds on repeated rounding, stale and self approval, independent approval, receipt replay and revocation. Nest/Fastify injection used the compiled controller and real guard with synthetic development auth and observed 401, 403, 400, 201 and 200 including reloaded provenance. The tracked snapshot passed verify:affected (316 Bun tests and both Angular builds), lint, contracts:check and bun scripts/verify-ci-workflow.ts. The versioned native route does not yet serve the Angular source command workspace. No browser journey or full .NET workflow comparison for this change.

## 2026-12-16 · C16 staff materiality decisions

[Staff command evidence and rollback](../T086/handoff.md) covers the immutable receipt migration, manager and partner separation and recovery. bun --bun run verify:task -- T088 and bun --bun run verify:task -- T087 passed including lifecycle and risk regression checks. Browser, historical data and independent source acceptance remain open.

## 2026-12-16 · Staff planning read

[Plan evidence and rollback](../T086/handoff.md) covers scoped grants, effective approval, rounded thresholds, current red clearance and owner, suspension after a replacement draft, and exact reporting-context selection. Task recipes T086, T087 and T088 passed. Independent source acceptance remains open.

### 2026-12-16 · C16 planning

See [the reviewed-period evidence](../T086/handoff.md#2026-12-16--c16-reviewed-reporting-period) for exact benchmark, rounding, approval, stale routing, restore and browser results. Fieldwork still requires a finalized trial balance. Independent .NET workflow and release acceptance remain open.

### 2026-12-16 · Staff risk identification

[Risk evidence](../T087/handoff.md#2026-12-16--c16-staff-risk-identification) records migration rehearsal, scope and revocation, idempotency, input immutability, downgrade prevention, screenshot comparisons and rollback. No independent .NET persistence or release acceptance.

### 2026-12-16 · C16 planning context

[Independent API evidence](../T087/handoff.md#2026-12-16--independent-planning-api-comparison) records the source build, 13 source tests, target task checks, shared Arabic fixture and review invalidation. Four target reviewed commands remain open.

## 2026-12-16 · C16 risk decisions

[Scope, baseline, commands, migration and rollback](../T087/handoff.md#2026-12-16--reviewed-assessment-independent-clearance-and-assignment). T087 and T088 passed with the independent Partner requirement. Three target Chromium journeys passed against disposable data. Procedure linkage, cross-system comparisons and release acceptance remain open.

## 2026-12-16 · Procedure links

[Verification and rollback](../C17/handoff.md#2026-12-16--reviewed-procedure-risk-links) cover the eighth planning command on retained procedures. T087, API, database, Angular and Chromium checks passed. Full fieldwork parity and release qualification remain open.

## 2026-12-16 · C14 configuration

Eight currency operations and review panel checks passed locally. See docs/evidence/C14/handoff.md for revisions, migration rehearsal, permissions and visual coverage. Remeasurement and full replacement acceptance remain open.

## 2026-12-16 · C14 calculator differential

See docs/evidence/C14/handoff.md for .NET and TypeScript schedule and GL digest comparisons. Staged tracked snapshot passed verify:affected (320 Bun tests and both Angular builds), lint, contracts:check, CI policy and bun audit (992 packages). No workflow acceptance claimed.

## 2026-12-16 · Client accounting profiles and FX choices

Four new operations, 330 HTTP candidates. See docs/evidence/C14/handoff.md for exact revisions, concurrent edits, migration rehearsal, scoped choices and remaining acceptance. The remeasurement workspace, submission, inspection and approval remain open.

## 2026-12-16 · C14 retained FX workpapers

Workspace, submission, inspection and independent decision bring the matrix to 334 HTTP candidates. See docs/evidence/C14/handoff.md for concurrent reviews, migration rehearsal, exact visual comparisons, semver remediation and open acceptance.

## 2026-12-16 · Assigned accounting task owners

The accounting workspace now reads scoped task counts. See docs/evidence/C14/handoff.md for the exact profile revision journey, owner summary comparisons and authorization limits. The matrix records 335 HTTP candidates.

## 2026-12-16 · Integration shard balance

See docs/benchmarks-ci.md for the five-run sample and rollback. On the staged checkout with Bun 1.4.5, bun --bun run verify:affected passed including 320 Bun tests and both Angular builds. Lint, contracts:check, bun scripts/verify-ci-workflow.ts and bun audit passed (992 packages). Both reassigned financial suites passed via bun scripts/run-bun-tests.ts --integration tests/practice-expense-receipts.integration.ts tests/practice-trial-balance.integration.ts. Hosted duration and PR performance require separate measurement.

## 2026-12-16 · C15 group creation and membership

From main 180ef13, four consolidation operations bring the matrix to 339 HTTP candidates. See docs/evidence/C15/handoff.md for two reference cases, migration and restore, the isolated NestJS suite, 17 Angular tests and exact Chromium perimeter comparisons. D-P34 is provisional. Scope options and version creation are next.

## 2026-12-16 · C15 scope options and initial drafts

From main 32d94fd, two more operations bring the matrix to 341 HTTP candidates. See docs/evidence/C15/handoff.md for reference and target testing, exact picker screenshots, stale submission recovery, migration and rollback. Next verify the draft scope workspace and deliverable history after successful creation.

## 2026-12-16 · C15 scope workspace and ownership

From main 63f7cb6 the matrix covers 347 HTTP candidates. The staged checkout passed bun --bun run verify:affected (320 Bun tests and both Angular builds), lint, contracts:check, bun scripts/verify-ci-workflow.ts and bun audit (992 packages). See docs/evidence/C15/handoff.md for the PostgreSQL race, migration and restore, three reference cases, browser journey and limits of draft-only histories. External pack intake is next.

## 2026-12-16 · C15 retained pack review

From e455885 against a4bbafa, six external pack operations bring C15 to 18/42 partial candidates. See docs/evidence/C15/handoff.md for D-P37, migration 161, reference test, 205-line race and browser evidence. Local verify:affected, lint, contracts and audit passed. Pinning, migration of legacy digests, hosted verification and parity remain open.

## 2026-12-16 · C15 external component submission and approval

From 6cacdb6 against a4bbafa, C15 has 20/42 partial operation candidates and the matrix has 355 HTTP candidates across 970 entries. See docs/evidence/C15/handoff.md for migration 162, independent approval, stale perimeter and visual checks. Local verify:affected, lint, contracts and audit passed. Internal package validation, operational acceptance and full parity remain open.

## 2026-12-16 · C15 intercompany matching

Baseline 3900741 against a4bbafa. Submission, independent approval, paged history, unresolved exposure and approved external taxonomy suggestions bring C15 to 22/42 partial operation candidates and the matrix to 357 HTTP candidates across 970 entries. See docs/evidence/C15/handoff.md for migration 163, source and target checks, browser comparisons and limitations. Journals, runs, internal packages, acceptance and full parity remain open.

## 2026-12-16 · C15 restricted perimeter and elimination journals

Baseline 6293911 against a4bbafa. Approval, journal creation, return, resubmission and independent approval bring C15 to 27/42 partial operation candidates and the matrix to 362 HTTP candidates across 970 entries. See docs/evidence/C15/handoff.md for migration 164, exact balancing, transactional reservations, browser evidence and D-P40 differences. Translated scope approval, internal packages, calculation runs, operational acceptance and full parity remain open.

## 2026-12-16 · C15 restricted calculations and reports

Baseline e8f1738 against a4bbafa. Calculation and independent review bring C15 to 29/42 partial operation candidates and the matrix to 364 HTTP candidates across 970 entries. See docs/evidence/C15/handoff.md for migration 165, the reference hash, currentness checks and D-P41. Internal packages, translation, deliverables, migration equivalence and operational acceptance remain open.

## 2026-12-16 · C15 retained group deliverables

Baseline 1ea6339 against a4bbafa. Build, issue, archive, by-ID and latest-issued detail and download bring C15 to 36/42 partial operation candidates and the matrix to 371 HTTP candidates across 970 entries. The list reads retained summaries. See docs/evidence/C15/handoff.md and D-P42 for authority, byte integrity, replay and acceptance limits. Internal package pinning and five advanced operations still lack handlers.

## 2026-12-16 · C15 advanced schedule and execution evidence

Baseline b5c0d96 against a4bbafa. The advanced workspace, schedule submission and approval, execution and separate execution approval bring C15 to 41/42 partial operation candidates and the matrix to 376 HTTP candidates across 970 entries. See docs/evidence/C15/handoff.md and D-P43. Internal component registration, approved FX evidence, ownership hierarchies, oversight and operational acceptance remain open.

## 2026-12-16 · C15 validated package intake

6118ed8 against a4bbafa. All 42 consolidation operations now have candidate handlers (377 HTTP candidates across 970 matrix rows). The worker-backed QAR submission and missing-composition denial passed, including concurrent submission, database rejection and a two-width Chromium panel comparison. Four integration suites, 83 Angular tests, 329 Bun tests and the 108 to 168 migration rehearsal passed. See docs/evidence/C15/handoff.md. Next verify exact composition and independent review authority before allowing internal approval or downstream calculations. C15 remains partial.

## 2026-12-16 · C10 primary statement calculations

Base dfe46b3 versus a4bbafa. The two primary statements and six notes match compiled .NET synthetic output. Five focused Bun tests, 334 total Bun tests and 29 source presentation tests passed. See docs/evidence/C10/handoff.md. No change to the 377 HTTP candidates. The draft presentation still needs supplementary statements, authorized source binding, immutable revisions, artifact composition and review.

## 2026-12-16 · C10 statement draft presentation

Base c7db3c7 against a4bbafa. The worker-backed single-period draft now presents four statements and notes using an authorized published layout. The two supplementary statements matched compiled reference fixtures. The financial position table matched at 390 and 1440 pixels. See docs/evidence/C10/handoff.md for the half-even rounding correction and test coverage. There are 378 HTTP candidates across 970 rows. Next verify source identities and review chronology for the v8 builder before persisting revisions. Pin history, comparative package binding, export and approval remain open.

## 2026-12-16 · C10 source identities

Base 9546b7f versus a4bbafa. New packages persist immutable statement row identities. The v1 note digest matched both compiled .NET vectors. The worker, draft browser check and 108 to 169 migration rehearsal passed. See docs/evidence/C10/handoff.md. Next bind the full package and uncapped review history at PostgreSQL timestamp precision. The draft remains unpinnable.

## 2026-12-16 · C10 presentation source hashes

Base 133238b versus a4bbafa. Five single-period .NET manifest vectors matched, including 51 decisions and microsecond timestamps. The worker-backed draft comparison and review replay passed. See docs/evidence/C10/handoff.md. Pinning remains disabled pending verified snapshot and authority checks.

## 2026-12-16 · C10 immutable single-period drafts

Base b1199ee versus a4bbafa. Save, history and exact snapshot retrieval bring the matrix to 381 HTTP candidates across 970 rows. Concurrent save, audit, review invalidation, reload and the 108 to 170 migration rehearsal passed. See docs/evidence/C10/handoff.md. Independent content review and artifact rendering remain open.

## 2026-12-16 · C10 content review

Base dfb86dd versus a4bbafa. Independent content review adds two handlers, now 383 HTTP candidates across 970 rows. The worker-backed PostgreSQL and Chromium fixture verified return, approval, replay, preparer exclusion and historical state. The migration rehearsal passed through 171 migrations. See docs/evidence/C10/handoff.md. Candidate readiness and pinned artifacts remain open.

## 2026-12-16 · C10 draft PDF and local role correction

Base 7af07d3 against a4bbafa. A synthetic six-page statement rendered twice with identical bytes. Independent content checks leave mechanical failures unresolved. Fixed missing API grants on both retained statement tables and verified them through the 171-migration rehearsal. See docs/evidence/C10/handoff.md. Worker dispatch, immutable artifact retention and download remain open.

## 2026-12-16 · C10 worker PDF receipts

Base 75bef48 against a4bbafa. The isolated 172-migration rehearsal, affected checks, contracts, lint and synthetic browser integration passed. Concurrent downloads retained one audited PDF. Returning the source before completion blocked retention. See docs/evidence/C10/handoff.md for role provisioning, limits and open format and promotion checks.

## 2026-12-16 · C10 Excel downloads

From e6dd792 against 785f442, the worker produced a workbook matching all 89 cells in one compiled reference fixture. Open XML validation, Chromium downloads, historical retrieval, affected checks and the 173-migration rehearsal passed. See docs/evidence/C10/handoff.md for scope and rollback. Desktop Office verification remains open.

## 2026-12-16 · C10 Word downloads

Base 412bb86 against 785f442. The 174-migration rehearsal and Chromium download checks passed. One Word fixture matched the complete .NET XML tree. A second corrected one amount to the declared half-even policy. See docs/evidence/C10/handoff.md for reference versions and remaining limits.

## 2026-12-16 · C10 candidate command

Base 75bd91b against 785f442. Added staged candidate rendering and a unique PDF receipt. The 175-migration rehearsal, browser refusal, database refusal of incorrect checks and separate candidate rendering passed. Successful promotion through the full API and worker remains open. See docs/evidence/C10/handoff.md for rollback limits.

### 2026-12-16 — Candidate PDF

[C10](../C10/handoff.md) records the synthetic candidate receipt and Chromium download. Live storage, signing and release remain unverified.

### 2026-12-16 — Statement composition

[C10](../C10/handoff.md) verified the retained PDF, Word and Excel digests and one immutable receipt on synthetic data. Signing and live provider acceptance remain open.

### 2026-12-16 — Formal review

[C10](../C10/handoff.md) records synthetic offline management evidence, accounting and partner decisions. No live client approval, signature or release was performed.

### 2026-12-16 — Staff queue

[C10](../C10/handoff.md) records scoped 101-package pagination and Chromium selection recovery on synthetic data. No provider action or production acceptance.

### 2026-12-16 — Client package recovery

[C10](../C10/handoff.md) verified a synthetic signed-in portal approval after a dropped reply. No live client records, signing or provider actions.

### 2026-12-16 — C10 CP-20

On 03ad490 plus the staged renderer and tests, bun --bun run verify:affected passed with both Angular builds and 356 backend tests. Lint, contracts:check, bun scripts/verify-ci-workflow.ts and bun audit passed in a tracked-file snapshot excluding the existing untracked .agents directory. The audit checked 992 packages. See C10 CP-20 for the .NET digest comparison and T049 storage recovery. No UI, worker or release acceptance claimed.

### 2026-12-16 — C10 CP-21

From 55a6812 with staged changes, bun --bun run verify:affected passed both Angular builds and 356 backend tests. Lint, contracts:check, bun scripts/verify-ci-workflow.ts and bun audit passed on a tracked snapshot excluding the existing untracked .agents directory. No audit findings across 992 packages. bun --bun run verify:task -- T049 passed with local RustFS. See CP-21 for worker, browser, migration and rollback evidence. No deployment.

Repeated the same checks after integrating 0231377 and renumbering the additive migration to 090. All passed, including 356 backend tests, T049, and the combined workflow-task and package integration runs recorded under CP-21.

### 2026-12-16 — C10 CP-22

Base c7886da plus the staged package acknowledgement changes. bun --bun run verify:affected passed both Angular builds and 356 backend tests in the tracked snapshot excluding existing untracked .agents. Lint, contracts:check, bun scripts/verify-ci-workflow.ts, T020, T029 and T049 passed. bun audit reported no findings for 992 packages. bun --bun run test:ui --include='apps/ui/src/app/features/portal/package*.spec.ts' passed seven tests. See CP-22 for the two Chromium journeys, migration and rollback limitations. No deployment.

### 2026-12-16 — C10 CP-23

08ac918 plus staged exports. bun --bun run verify:affected passed both Angular builds and 365 backend tests. Lint, contracts:check, bun scripts/verify-ci-workflow.ts and bun audit passed in a tracked snapshot excluding existing untracked .agents. No findings across 992 packages. T049 passed with isolated RustFS. See CP-23 for worker role tests, browser downloads, Open XML validation, PDF limitations and rollback. No deployment.

### 2026-12-16 — C10 comparative drafts

[CP-24](../C10/handoff.md) records the real two-period staff draft, retained text, Chromium navigation and refused pin. No cross-engagement operational acceptance, client release or deployment.

### 2026-12-16 — Combined staff source verification

[CP-25](../C10/handoff.md) records the .NET hash comparison, saved staff snapshot and stale historical workbook checks. No client acceptance, operational replacement or deployment.

### 2026-12-16 — Client acknowledgement of comparative figures

[CP-26](../C10/handoff.md) covers client-safe current totals, retained evidence and revoked access. Sealed comparative report approval, production acceptance and deployment remain open.

### 2026-12-16 — Sealed comparative approval

[CP-27](../C10/handoff.md) records the linked-period financial fixture, three-format composition, client PDF and recovered management decision, including stale refusal. No external signing, issuance or deployment.

### 2026-12-16 — Comparative review eligibility

[CP-28](../C10/handoff.md) documents review return and reapproval, sibling grant loss during worker processing, staff browser checks and portal access to sealed reports. No production actions.

### 2026-12-16 — Formal decision recovery

[CP-29](../C10/handoff.md) verifies receipt recovery, conflicts and denial after grant changes against PostgreSQL. No production actions.

### 2026-12-16 — Formal approval chain

[CP-30](../C10/handoff.md) records the .NET domain suite and target nine-decision sequence. Release readiness comparison remains open.

### 2026-12-16 — Scheduled grants

[T021](../T021/handoff.md) records grant timing and the cash review refusal checks. No live provider or deployment actions.

### 2026-12-16 — Scheduled workflow and finance access

[T021](../T021/handoff.md) records three PostgreSQL regressions and the active client limit check. No external provider actions.

### 2026-12-20 — D01 fee balance preflight

The Commercial fee agreement and Finance fee settlement read the next balance
draft prerequisite within their existing scoped snapshots. The text separates
linking the engagement, accepting its exact letter terms, applying the full
advance, and verifying approved **internal** financial-package publication.
The last check cannot yet be verified by billing; an issued client bundle is
not a substitute. This change does not alter the 50/50 split, payment rules,
existing agreements, invoice drafting authority, posting, or client delivery.
The [Revision 2.3 decision record](../../parity/handoff/2026-12-20-owner-decisions-adopted.md)
does not grant operational or professional approval.

To repeat the scoped checks: run `bun scripts/run-bun-tests.ts --integration
apps/api/tests/fee-agreements-ui.integration.ts apps/api/tests/fee-payments-ui.integration.ts`
with a local disposable PostgreSQL runner, then `bun --bun run test:ui
--include=apps/ui/src/app/features/commercial/fee-agreement.spec.ts`. The browser
check renders the built Finance fee settlement with synthetic HTTP responses;
it is separate from the PostgreSQL integration. No live records, channels or
deployment were used.

On base `76028b9f`, `verify:affected` passed 572 backend tests, strict types
and both Angular production builds. Lint and contract checks passed. Both
PostgreSQL 18.6 HTTP suites passed, including the 0.01 QAR shortfall and then a
fully paid advance without publication evidence. The existing balance draft
response was still refused and no balance allocation was written. All 32
affected Angular tests and the 390/1440-pixel Chromium checks passed. No
acceptance or route-mapping score changed.

### 2026-12-20 — D04 materiality draft rate guidance

The planning screen previously used 1% for every benchmark, including profit
before tax (PBT), whose policy range is 5–10%. It now retains 1% only as an
editable suggestion when the server's existing range accepts it. It leaves
other rates blank, validates the typed rate before preview, and clears the
prior rate and rationale when the benchmark or reporting context changes.
Existing calculation inputs, formulas, ranges, ±5% rounding, risk routing,
approvals and recorded assessments are unchanged. This does not create an
Administrative methodology setting. A separate qualified, independently
reviewed setting and version lineage are needed before supplying a different
firm suggestion.

Scoped verification: `bun --bun run test:ui
--include=apps/ui/src/app/features/audit/plan.spec.ts`; `bun --bun run
verify:task -- T085` uses only disposable PostgreSQL. The browser witness
renders the built Planning route with a synthetic API and did not exercise
Partner approval.

### 2026-12-20 — D09 current EQR readback

The staff completion workspace now separates an unrecorded applicability
decision, an explicit Partner finding that quality review is not required,
an outstanding or returned review, and a concurrence that actually covers
the current report. After a report is reissued, the previous concurrence
remains in the record and the screen describes it as not current. The
review basis remains at its existing scoped read endpoint. The completion
read neither configures firm criteria nor changes reviewer assignment,
report approval, signing, or release checks.

Verified on base `50a33030`: 572 backend tests, strict types and both
Angular production builds, lint/contracts and a freshly migrated PostgreSQL
TypedSQL check. The existing AC-10 PostgreSQL HTTP fixture observed missing
applicability, a required review, requested changes, concurrence for the
first report, the stale display after reissue, and a fresh concurrence for
the new report. All 62 scoped Angular tests passed. A separate pinned
Chromium synthetic API fixture at 390 and 1440 CSS pixels observed the missing,
not-required and stale states without submitting any request. No provider
operation, professional applicability decision or deployment was performed.

### 2026-12-20 — D09 Partner applicability from the staff completion workspace

The existing versioned EQR applicability command is now available from the
completion page to the effective Engagement Partner. The current decision,
rationale and reviewer are read back from existing scoped records; for a
required review, the options use the existing active assignment, capability
and independence checks. An incomplete reviewer list cannot establish a
required review. No decision is selected by default. The Partner must review
the exact revision, and after an unconfirmed outcome the current revision
is read again and only the original request may be retried. Draft content
and pending requests are isolated to the current engagement and session.

Verified on `be29848b`: `verify:affected` passed 572 backend tests, strict
TypeScript and both Angular production builds. Lint, contracts, CI inventory
and 67 scoped Angular tests passed. The existing AC-10 integration fixture
on disposable PostgreSQL passed with the Partner seeing the independent
reviewer option and recording revision 1, while the independent reviewer
sees the retained decision without Partner controls. Pinned Chromium
against a loopback synthetic API verified keyboard submission, bounds and
readback at 320, 390 and 1440 CSS pixels; the separate reviewer saw no
applicability editor. No migration, existing approval bypass, firm-wide
criteria decision, signing/release change, provider operation or rollout.

### 2026-12-20 — D02 truthful assembly deadline readback

The completion workspace no longer calls the timestamp of an unsigned
or superseded opinion a report signature. It keeps an observed archive
or scheduled freeze visible even when a current signature is unavailable.
The approved UTC-calendar target from the actual current signature is
identified separately from the recorded enforcement deadline. If the
policy target is earlier, the screen asks for review without rescheduling
anything or making a jurisdiction-specific compliance conclusion. The
existing committed release-triggered schedule, hold behavior, retention,
readiness and archive controls are unchanged. The exact source distinction
remains open for the qualified Records owner: T004 calls for UTC midnight
60 calendar days after signature approval, while the current job is
committed 60 × 24 hours after the final-release transition.

Evidence: five pure UTC/scope/retained-state tests; 51 Angular completion
suite tests; on loopback Chromium at 320 and 1440 CSS pixels the four
unsigned, advisory, scheduled-warning and historical states do not write;
AC-10 on disposable PostgreSQL observes an actual recorded but unsigned
opinion without a signature clock. No legal report date is inferred from
an opinion creation timestamp. No activation or deployment.

### 2026-12-20 — D09 retained applicability history

Completion now opens the existing engagement-scoped applicability history
on request when a staff member has read access but no applicable editing
command. The assigned Partner sees the same version history in the edit
panel. The current decision and earlier dated rationales are separate;
missing, partial or contradictory history is not shown as an empty record.
The read-only view never offers a command or changes whether a reviewer
may concur. It does not configure firm criteria or authorize a report.

Verified on `d440de7f`: the ordinary synthetic AC-10 PostgreSQL HTTP
workflow recorded a second Partner decision and read both immutable
revisions with their original rationale and named reviewer reference.
The scoped viewer's existing role could read without an edit control.
Strict builds and 577 backend tests, lint, contracts, fresh TypedSQL,
and 73 scoped Angular tests passed. Pinned Chromium at 320 and 1440 CSS
pixels proved keyboard open/close, distinct current and historic rationale,
one existing scoped read per open and no writes. No provider activity,
new access grant, approval command, or rollout.

### 2026-12-20 — D05 current critical-confirmation clearance status

Completion now shows the authoritative registered critical-confirmation
count at the Partner-clearance action and links unresolved items to the
existing confirmations workspace. It does not offer the command unless
its current scoped read confirms the effective Partner, the eligible
engagement state, the exact current SRM, and no unresolved registered
critical cases. The existing transactional command still rechecks all
requirements. A stale clearance is not labeled current or used to enable
an opinion. There is no override, permission change, or signing action.

Verified on `54b85af8`: 580 backend tests, both production Angular builds,
strict types, lint, contracts, CI inventory and 54 Angular completion
cases. Disposable PostgreSQL observes one critical case blocking the
current SRM before a separately reviewed response, and zero unresolved
before the existing legitimate Partner command. Fresh TypedSQL matches.
Pinned Chromium at 320 and 1440 CSS pixels verified the blocked reason,
linked evidence, absence of a stale clearance readout, and a single
keyboard-initiated synthetic command only after a fresh eligible basis.
No deployment or change to professional policy.

## Revision 2.3 D03 / M2-07 — Service applicability in the audit plan (2026-12-20)

The existing scoped audit-plan read answers with an explicit unavailable state for an identified non-financial-audit service instead of loading or displaying financial-audit materiality, risk, workpaper or programme controls. The work area cites the selected service and links back to the engagement. A named financial-statement audit retains the ordinary audited read. Legacy records without a route retain their existing planning read, without a new permission or any change to professional lifecycle requirements. Neither commercial terms nor this read approve a non-audit planning or reporting profile. Existing scoped staff checks, command rules, and review receipts are unchanged.

Evidence on the `1d53e7b9` baseline: `verify:affected` passed module boundaries, strict checks, both Angular production builds and 581 unit tests (39.750s); focused `plan.spec.ts` passed 33 tests. AC-52 passed against a freshly built Fastify API and disposable PostgreSQL 18.6 (25.835s): the two authorized staff views for Agreed-upon Procedures and Internal Audit return applicability only; the Financial Statement Audit view still decodes its normal plan. Pinned Chromium using the built staff UI and a delayed loopback fixture at 320 and 1440 CSS pixels showed the route reason, no fieldwork or command requests, and a keyboard-operable return link (2.371s). The complete staff UI suite passed 2,559 tests across 257 files (79.730s). Lint, contract consistency and workflow validation passed, as did migrated TypedSQL (15.880s) and the offline Linux publisher integrity fixture. No provider, professional acceptance, new mapping, backend rollout or replacement readiness is claimed.

### 2026-12-20 — AC-08 materiality planning fixture after D03

Main runs 50615748456 and 50615944696 failed integration shard 3 when
the materiality fixture requested a plan for the unrecognized service label
`statutory-audit`. Reproduced on e94a24a7 at the strict plan decoder.
Aligned both the fixture engagement and its template with the existing
`FinancialStatementAudit` route. Production routing, plan decoding and
authorization are unchanged.

`bun scripts/run-bun-tests.ts --integration tests/materiality-persistence.integration.ts apps/api/tests/acceptance-unsupported-route-ui.integration.ts`
passed both disposable PostgreSQL suites. The supported route exercised
rounding, independent approval and staleness. Unsupported services remained
unavailable for audit planning and could not reach an audit opinion.

## Revision 2.3 D03 / M2-07 — Audit applicability at the engagement entry (2026-12-20)

The existing scoped engagement projection distinguishes a named financial-statement audit, a named service without the financial-statement audit workflow, and an unclassified legacy record. A legacy display name is not a service classification. The staff workspace does not offer statutory audit planning, fieldwork, completion, opening-balance verification, subsequent-events checks or audit progress for the named out-of-scope services. It describes the distinction and keeps shared tools, the original hold checks, and the existing routes and authorization rules. This is a display and readback change, not a new permission, professional service profile, or completion approval.

Local evidence on baseline `c4c2f16e`: `verify:affected` (38.838s) passed boundaries, strict checks, both Angular production builds and 582 unit tests. The focused engagement specs passed 17 tests. On disposable PostgreSQL 18.6, AC-52 verifies the applicability readback plus the retained plan contract for both named non-audit routes, a financial statement audit and a record with an unclassified legacy name. Repaired AC-08 continued to exercise the existing materiality approvals and retained evidence (both suites in 47.843s). Built Chromium validated the applicable links, hidden audit progress, retained PBC navigation and focus at 320, 390 and 1440 CSS pixels (1.601s) with loopback-only synthetic data. The full staff Angular suite passed 2,569 tests across 258 files (94.760s). Lint, contracts, workflow validation, migrated TypedSQL (15.752s), and the offline Linux publisher fixture (0.658s) passed. No provider acceptance, new mapping, or replacement readiness is claimed.

### Workspace applicability response · 2026-12-20

Hosted run 50619779215, integration shard 5, failed the exact engagement
object assertion in `workspace-ui.integration.ts`. Reproduction at
`77549248` plus local consolidation work showed the extra
`financialAuditWorkflowApplies: false` introduced in `6b3b17e0`.
The fixture uses `StatutoryAudit`, distinct from the current
`FinancialStatementAudit` service key. Kept the full object comparison
and added the explicit false value. No production route or grant changed.

`bun scripts/run-bun-tests.ts --integration apps/api/tests/{workspace,acceptance-unsupported-route}-ui.integration.ts`
passed both suites, including true applicability for the canonical service
and scoped denial. The combined local build and 584 unit tests passed.

## Revision 2.3 D07 — Read the exact Finance preview policy applied by a report (2026-12-20)

The Finance Admin can now look up an exact policy version without depending on the recent 50-proposal history. The existing firm-wide Finance manager or reviewer scope can read a retained approval, compare it with the effective version at lookup, and open the independent decision references. Version zero is the built-in default, never a recorded approval. Pending and other firms’ revisions remain unavailable. The lookup records no decision and changes neither settings nor billing, collection, valuation or accounting rules. Applied versions and evidence are not rewritten.

Local evidence on `e4817d00`: `verify:affected` passed boundaries, strict checks, both production builds and 584 unit tests (62.140s); the focused Finance Admin Angular spec passed 5 tests. The signed-in AC-39/AC-40 Fastify fixture on fresh PostgreSQL 18.6 passed (15.821s), including a version recorded on an earlier report and absent from the newest 50 proposals, the built-in default, independent review, current versus earlier policy, and no new approval from reads. The retained billing and collection measures are unchanged. The full staff Angular suite passed 2,574 tests across 258 files (85.840s). Migrated TypedSQL (9.499s), offline Linux publisher checks, lint, API contract consistency, and the workflow/dependency policies passed. Built pinned Chromium at 320/1440 CSS pixels (2.082s) verified keyboard lookup and disclosure, no panel overflow or mutation requests, and an unchanged effective setting using synthetic loopback responses. No professional Finance sign-off, production settings, new capability mapping, or rollout is claimed.

### 2026-12-20 · D02 / CTRL-02 retained workflow evidence after final release

The signed-in workflow API now reads the release ID, bundle digest and upload-freeze instant retained by the final-release transition. For an archived engagement the lock transition must refer back to that same release transition. The summary uses the selected bundle's exact report approval and local archive, the enforcement deadline for that transition, and a secondary copy observation only for the selected archive and manifest version and digest. Newer observations from another bundle do not replace the retained evidence, and a missing schedule does not acquire an inferred deadline. The response shape and role checks are unchanged.

The [pinned original freeze service](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Records/FileFreezeService.cs#L19-L61) retains the exact signed report and keeps an amendment from moving an existing freeze. This change aligns evidence selection, not scheduling: it does not change the existing release-triggered timer, legal holds, retention, issuance, signing, scope, or provider behavior. No external archive, production, or qualified Records acceptance is claimed.

On `e053b650` with this patch, the existing AC-30/35 signed-in Fastify test passed on fresh PostgreSQL 18.6 (1/1, 13.76 seconds runner wall). It proved the scoped countdown and archived readback with a later unselected bundle, archive and deadline in the same synthetic engagement. `verify:affected` passed strict checks, both production Angular builds and 584 Bun tests. The fixture is `apps/api/tests/audit-deliverables-early-lock-amendments-ui.integration.ts`; this milestone did not edit the independently owned Angular screen traversal, mobile overflow or screenshot evidence. Those stay in the [screen-render handoff](../../parity/handoff/2026-12-20-screen-render-claim.md) for responsive, accessibility and visual follow-up. This backend read does not itself verify visual or browser parity.

### 2026-12-20 · D09 / AC-10 pin review to the current applicability revision

[Revision 2.3 M2-03](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#M2-03) requires an engagement-level rationale, eligible independent reviewer and completion evidence. The existing review-basis token now includes the exact Partner applicability decision ID. If the Partner revises the rationale without changing the named reviewer or the draft report, a not-yet-recorded submission still needs a fresh read. The accepted record also retains the applicability ID in its append-only audit event. Exact retries of recorded decisions remain recoverable as historical receipts. Applicability criteria, permission checks, signatures, and provider behavior are unchanged; no professional sign-off or currently approved history is rewritten.

On `f84aa09b` with this patch, the existing signed-in Fastify AC-10/23/24 suite on fresh PostgreSQL 18.6 passed (1/1, 17.49 seconds runner wall). It proved a same-reviewer revision leaves the report and numeric case revision unchanged, refreshes the basis token, and permits the next ordinary recorded decision only using the new basis; the retained event names that exact applicability decision. `verify:affected` passed strict checks, both Angular builds and 584 Bun tests. No Angular, route ledger or browser screenshot files changed, and no new acceptance class or deployment is claimed.

### 2026-12-20 · AC-11 / K engagement reminders after file freeze

The [original reminder query](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/EngagementDeadlineReminderQuery.cs#L41-L46) returns no engagement reminders once a scoped file freeze is committed, and [checks again before returning](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/EngagementDeadlineReminderQuery.cs#L149-L176). The JS engagement reminder read now does the same using the retained release and linked lock transition shared with workflow readback. A due date, hold, stored stage alone, or unrelated archive observation is not freeze evidence. The underlying task and due date are not changed. The portfolio calendar, PBC waiting reminders, dispatch, and external custody remain separate. No access rule, archive schedule, or UI fixture changed.

On `8dff07f2` with this patch, the signed-in Fastify requests against fresh PostgreSQL 18.6 passed in the existing AC-30/35 and AC-11 suites (2/2, 32.795 seconds combined runner wall). The authorized reader saw an overdue task before the normal audit lock, then no reminders after the exact linked freeze. The same task was still open in the database. Open-engagement milestones, calendar, and normal reminder tests stayed green. `verify:affected` passed 584 Bun tests, strict checks and both production builds; lint, contracts and workflow policy passed. This records a bounded backend alignment, not provider, visual or cutover proof.

### 2026-12-20 · AC-11 / K portfolio calendar excludes frozen files before paging

The [original portfolio deadline query](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/PortfolioQuery.Deadlines.cs#L34-L104) excludes frozen engagements before counting and slicing a page, and rechecks observed engagements before returning. The JS calendar now excludes only matching committed local release and file-lock evidence before collecting either kind of date. It rechecks the same scoped freeze evidence with existing access checks in a fresh snapshot; if an observed engagement froze during the read, the stale page is withheld. A timer, hold or archive label alone never excludes work. Stored deadlines, professional authority and external custody are unchanged.

With the patch on `5c661dd0`, the ordinary signed-in Fastify suites against fresh PostgreSQL 18.6 passed AC-30/35 and AC-11 (2/2, 33.515 seconds combined). Before the normal lock, the first page contained the earlier task from the engagement being archived and 24 tasks from an active engagement. After the lock, the existing 26 active tasks filled exactly 25 and 1 rows across the two pages, with the correct `hasMore` flags, and the archived task stayed open in storage. The generated TypedSQL snapshot passed fresh migrated verification (9.685 seconds); 585 Bun tests, both builds, strict checks and 45 existing Angular portfolio tests passed. No browser fixture, policy, or provider behavior changed. This is bounded backend evidence, not visual or cutover proof.

### 2026-12-20 · AC-34 / K historical copy readback

[Reviewer evidence and reproduction commands](../UI/archive-copy-2026-12-20.md) cover manifest and target matching, the historical plan, phone-width rendering and two local PostgreSQL integrations on 93d3c8af plus this change. The generated matrix now identifies the tested archive screen and 11 HTTP operations. No migration or contract change.

Passed `bun --bun run verify:affected` (both Angular builds, 586 Bun tests), `bun --bun run test:ui` (2,584 tests in 259 files, two scrollTo environment warnings), `bun --bun run lint`, `bun --bun run contracts:check`, `bun scripts/verify-ci-workflow.ts`, `bun test tests/parity-matrix.test.ts` (8) and `bun scripts/parity/traceability.ts --check`. Live SharePoint and Purview acceptance remain open.

### 2026-12-20 · J / AC-31 release candidate review

[Release checkpoint verification](../UI/release-checkpoint-2026-12-20.md) documents the four reproduced failures, UI changes and both browser-enabled PostgreSQL runs on a4856d53 plus this patch. The generated matrix links five HTTP operations and the release route. No migration, contract, authorization or audit changes.

Passed `bun --bun run verify:affected` (both Angular builds and 586 tests), `bun --bun run test:ui` (2,586 tests across 259 files with two scrollTo environment warnings), `bun --bun run lint`, `bun --bun run contracts:check`, `bun scripts/verify-ci-workflow.ts` and `bun scripts/parity/traceability.ts --check`. Live D06 signing and external delivery remain open.

### 2026-12-20 · AC-07 annual renewal identity and period reference

The [original portfolio renewal query](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/PortfolioQuery.Renewals.cs#L54-L95) searches the registered legal name and only links a renewal to the matching annual preparation. The JS renewal read uses the same legal name for display, search and ordering, with the recorded client display name retained when a legacy row has no separate legal name. The read now uses the existing annual preparation date rule, so the suggested period follows leap-year anniversaries consistently. Links still carry the same exact source engagement and service. No creation, commercial approval, fees, permissions, or professional acceptance changed.

On `93d3c8af` with the patch, both signed-in Fastify integration suites (renewals and annual engagement preparation) passed against fresh disposable PostgreSQL (32.355 seconds combined). The test compares the scoped portfolio card with its actual annual preparation destination: both use the February 29 start and February 27 next end, and no extra engagement is created by opening the link. Registered names, historical name fallback, existing scoped visibility and annual fee independence are covered. The initial check also passed strict validation, both production builds, 585 Bun tests, 45 existing Angular portfolio tests, lint, contracts, workflow and migrated TypedSQL. This change does not claim visual or cutover parity.

### 2026-12-20 · SEC-02 / AC-46 initial setup

On bfc7ce20 plus this change the shell stopped making staff session requests during initial setup. The form now refuses contradictory eligibility, clears proof and review together and locks pending or uncertain input. [Local reproduction and results](../UI/initial-setup-2026-12-20.md) cover 31 focused Angular tests and Chromium before and after a simulated administrator binding. No migration, API, policy or tenant changes.

Passed `bun --bun run verify:affected` (both Angular builds and 586 tests), `bun --bun run test:ui` (2,589 tests in 259 files, two scrollTo environment warnings), `bun --bun run lint`, `bun --bun run contracts:check`, `bun scripts/verify-ci-workflow.ts`, `bun test tests/parity-matrix.test.ts` (8) and `bun scripts/parity/traceability.ts --check`. Live tenant consent, selected resource access and D08 operating evidence remain open.

### 2026-12-20 · M2-07 risk links in the audit plan

[Reproduction and limits](../UI/plan-risk-links-2026-12-20.md) cover risk-specific retained procedures, engagement mismatch rejection, unavailable access, review navigation, attach, transfer and removal. On b5988948 plus this change, the browser-enabled PostgreSQL intake integration and T087 recipe passed. No migration or contract change.

Passed `bun --bun run verify:affected` (586 Bun tests and both production builds), `bun --bun run test:ui` (2,592 tests, 259 files, two scrollTo environment warnings), `bun --bun run lint`, `bun --bun run contracts:check`, `bun scripts/verify-ci-workflow.ts`, `bun test tests/parity-matrix.test.ts` (8) and `bun scripts/parity/traceability.ts --check`. Full versioned planning approval, named reviewer coverage, impact review and D03 professional scope remain open.

### 2026-12-20 · M2-07 risk routing at planning and submission

On 9528031f plus the [T088 change](../T088/handoff.md), the task recipes T055, T087 and T088 passed, along with the browser-enabled fee and engagement workflow integration. The server checks current risk assessments, owners and Partner clearances and retains their identifiers. The engagement read uses the same routing rules. No schema or API shape changes.

Passed `bun --bun run verify:affected` (586 tests, both builds), `bun --bun run lint`, `bun --bun run contracts:check`, `bun scripts/verify-ci-workflow.ts`, `bun scripts/parity/matrix.ts --check` and `bun scripts/parity/traceability.ts --check`. Complete planning approval and impact review, significant risk procedure and reviewer coverage, and non-audit professional scope remain open.

### 2026-12-20 · M2-07 recorded planning evidence

[Fieldwork start snapshot and PostgreSQL checks](../T088/handoff.md#2026-12-20--m2-07-fieldwork-start-snapshot). The approved publication, assessment, adoption, risk routing, staffing and saved milestone versions can be traced from the same transition. No classification change. Full plan coverage, impact review, professional decisions D01–D10 and live acceptance remain open.

### 2026-12-20 · M2-07 current engagement terms

[Accepted terms at planning approval](../T088/handoff.md#2026-12-20--m2-07-accepted-terms-at-planning-approval) covers original and amended letter references. No provider or live mail was used. Full planning applicability, impact review and qualified decisions remain open.

### 2026-12-20 · M2-07 fieldwork scope drift

[Progress check and regression evidence](../T088/handoff.md#2026-12-20--m2-07-fieldwork-progress-and-scope-changes) covers period and service profile changes after fieldwork starts. This is a partial impact check. No decision or acceptance status changed.

### 2026-12-20 · M2-07 procedure amendments

[Procedure amendment evidence](../T088/handoff.md#2026-12-20--m2-07-procedure-amendments-after-approval) separates planning changes from ordinary fieldwork. The progress check applies to new snapshots. Impact decisions, approval renewal and wider acceptance remain partial.

### 2026-12-20 · M2-07 Partner impact review

[Partner impact review](../T088/handoff.md#2026-12-20--m2-07-partner-impact-review) covers changed plan inputs, stale decisions, blocked submission and approval renewal through the internal lifecycle API. A synthetic accepted commercial letter was pinned at renewal in the eleven-state integration. No external delivery or owner approval was inferred.

### 2026-12-20 · M2-07 staff plan renewal

[Staff plan renewal](../T088/handoff.md#2026-12-20--m2-07-staff-plan-renewal) was exercised from the Angular plan through the staff controller to the PostgreSQL lifecycle decision and subsequent archive lock. This is a scoped synthetic journey. M2-07 stays partial.

### 2026-12-20 · M2-07 renewal authority

[Plan renewal authority](../T088/handoff.md#2026-12-20--m2-07-renewal-authority) now includes the effective Partner assignment on the internal command and receipt replay. Initial planning approval, significant-risk response and reviewer coverage remain partial.

### 2026-12-20 · M2-07 commercial links

[Commercial links at approval](../T088/handoff.md#2026-12-20--m2-07-commercial-links-at-approval) covers the original engagement activation and the current letter's fee agreement and quotation. Full mandate, framework, staffing and significant-risk coverage remain open.

### 2026-12-20 · M2-07 qualitative risk changes

[Qualitative risk revisions](../T088/handoff.md#2026-12-20--m2-07-qualitative-risk-changes) join the planning comparison separately from materiality-based risk routing. Significant-risk procedure coverage and named reviewers remain open.

### 2026-12-20 · M2-07 initial staff sign-off

[Initial staff sign-off](../T088/handoff.md#2026-12-20--m2-07-initial-staff-sign-off) covers the assigned Partner's initial fieldwork decision and recorded commercial evidence. Full M2-07 acceptance remains open.

### 2026-12-20 · M2-07 shared team and schedule checks

[Team and schedule checks](../T088/handoff.md#2026-12-20--m2-07-shared-team-and-schedule-checks) apply to staff and internal starts with an issued letter or activation. This evidence does not cover framework selection, all service mandates or independent significant-risk reviewer assignment.

### 2026-12-20 · M2-07 reporting-period approval

[Reporting-period approval](../T088/handoff.md#2026-12-20--m2-07-reporting-period-approval) exercises an activated engagement with an independently accepted trial balance, approved mapping, reviewed workprogram and assigned Partner. The period and publication evidence paths remain distinct.

### 2026-12-20 · M2-07 activated approval in Chromium

[Activated approval in Chromium](../T088/handoff.md#2026-12-20--m2-07-activated-approval-in-chromium) passed in an isolated copy of the finance fixture with PostgreSQL read-back. Both publication journeys also passed. These local checks leave the professional scope and external acceptance gates open.

### 2026-12-20 · M2-07 planned responses

[Response read-back and risk linking](../T087/handoff.md#2026-12-20--m2-07-planned-responses) passed against the disposable period fixture in Chromium. A recorded response alone establishes neither reviewer assignment nor completeness of procedures.

### 2026-12-20 · M2-07 significant risk coverage

[Significant risk coverage](../T087/handoff.md#2026-12-20--m2-07-significant-risk-coverage) now rejects missing applicable retained links, including after unlinking. The database checks cover approval, renewal and submission. The Chromium journeys cover unchanged eligible plans.

### 2026-12-20 · M2-07 native workprogram links

[Native links and impact review](../T087/handoff.md#2026-12-20--m2-07-native-workprogram-links) passed database, HTTP and Chromium checks. Migration 202612200013 and role provisioning are required before use. Named reviewer assignment remains open.

### 2026-12-20 · M2-07 named reviewers

[Significant risk reviewer checks and isolated upgrade evidence](../T087/handoff.md#2026-12-20--m2-07-named-reviewers) cover independent Partner assignment, signed plan read-back and loss of current review authority. Full service mandates, reporting framework and edition, and D03 remain open.

### 2026-12-20 · M2-07 service profile comparison

[Partner review of the prior and current scope](../T088/handoff.md#2026-12-20--m2-07-service-profile-comparison) covers profile changes and changed reporting dates. The engagement profile alone does not establish an approved accounting framework or edition under the HTML checklist's D03.

### 2026-12-20 · AC-48 bounded statement layouts

[500-line statement read-back](../C26/ac48-queued-statement.md#2026-12-20--500-mapped-lines) covers local persistence, replay, browser editing and queued downloads. The original size ceiling remains enforced. Staging load, live alerts and owner workload acceptance are outstanding.

### 2026-12-20 · W local portal membership review

Baseline `bffaa55c`. Firm-wide administrators now see the number of unrevoked local portal memberships separately from distinct staff grant holders. The PostgreSQL aggregate uses the existing firm filter and repeatable-read snapshot. It returns no portal addresses, IDs or session details. No grants, schema, commercial access, closeout authority or live provider permissions changed.

- Before changes, two administration contract tests and the PostgreSQL tenant administration suite with both Chromium journeys passed.
- `bun --bun run test:ui --include='**/admin/access-contracts.spec.ts'` passed all three tests. Absent data remains unavailable and malformed counts fail decoding.
- `RUN_ADMIN_PROJECT_PROGRESS_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/m365-tenant-connection.integration.ts` passed in 9.41s with synthetic PostgreSQL data, local identity endpoints and pinned Playwright Node. Three unrevoked memberships across two people included an archived engagement, pending activation and a disabled identity. A second client had only revoked access. The unrelated firm was excluded. A subsequent revocation reduced the first count to two. Preparers and scoped administrators were denied, including after withdrawal of the administrator's firm-wide grant.
- Chromium verified selection, zero and clearing, the Microsoft 365 caveat and panel fit at 390 and 1280 pixels. The network assertion initially found a missing workspace availability route in the fixture. Registering the production portfolio controller resolved it. The final access review observed only GET requests, no HTTP errors and no uncaught page exceptions.

The count is evidence for a restricted review. It does not prove effective sign-in rights, Microsoft 365 guest or sharing revocation, or a completed client exit. W and X remain open.

`bun --bun run verify:affected` passed both builds, boundaries, type checks and 589 Bun tests. `bun --bun run test:ui` passed 2,604 tests across 259 files with scrollTo emulator warnings. Lint, contracts, OpenAPI, CI inventory and traceability passed. The final fixture and browser edits also passed both test and tools TypeScript checks.

### 2026-12-20 · M2-07 planning mandate evidence

[Planning approval and renewal](../T088/handoff.md#2026-12-20--m2-07-signed-mandate-evidence) now retain the verified signed copy and distinguish receipted proposal evidence from accepted terms. M2-07 remains partial. Group capability editions are scoped to consolidation and do not establish an individual engagement's reporting edition. D03 professional acceptance remains pending.

### 2026-12-20 · M2-07 accounting basis in plan review

[Planning evidence](../T088/handoff.md#2026-12-20--m2-07-reporting-period-basis) distinguishes a period's accounting basis from a published trial balance. The client period may state Accrual or Statutory without establishing the applicable financial reporting standard, edition or adoption policy. Those D03 items and complete service mandate acceptance remain open.

### 2026-12-20 · M2-07 accepted offer and restricted proposal review

[Plan approval and renewal](../T088/handoff.md#2026-12-20--m2-07-accepted-proposal-review) bind the accepted quotation to the mandate. Commercial text requires the existing firm-wide commercial grant and planning approval authority. Different profile labels prompt review. Neither a service label nor an accounting basis establishes a reporting framework, edition or adoption rule. D03 qualified acceptance remains pending.

### 2026-12-20 · M3-08 domestic opening corrections

[Consolidation correction and restore](../C15/handoff.md#2026-12-20--m3-08-domestic-opening-corrections) verified a second-period replacement with the exact approved opening through the API, Chromium and an isolated PostgreSQL restore. Migration 202612200015 is required. No production change was made. D10 treatment of nonzero reserves and combined foreign partial ownership remains pending.

### 2026-12-20 · M3-08 translated component corrections

[Foreign component corrections](../C15/handoff.md#2026-12-20--m3-08-translated-scope-corrections) retain approved translation settings and require new independent reviews. Migration 202612200016 is required. Scope remains limited to supported fully controlled external packs. Nonzero reserve carry-forward and combined foreign partial ownership still require qualified D10 treatment.

### 2026-12-20 · M3-08 component opening evidence

[Fieldwork roll-forward evidence](../C15/handoff.md#2026-12-20--m3-08-component-opening-evidence) binds the exact reviewed prior component and digest. PostgreSQL rejected altered evidence and both Chromium roles verified the approved source at desktop and mobile widths. Six integration suites, both builds, lint, contracts, 596 backend and 2,610 Angular tests passed. Nonzero reserves and combined foreign partial ownership remain open under D10.

### 2026-12-20 · M2-07 accepted letter history

[Plan mandate evidence](../T088/handoff.md#2026-12-20--m2-07-accepted-letter-history) covers exact letter download, amended proposal comparison, dispatch chronology and revoked access. Local T088 checks, three integrations, Chromium, lint, builds, 596 backend and 2,611 Angular tests passed. D03 reporting policy remains open.

### 2026-12-20 · M2-07 successive letter amendments

[Approval and renewal](../T088/handoff.md#2026-12-20--m2-07-successive-letter-amendments) now reflect the latest accepted amendment. Local T065, T088, integration, browser, build and lint checks passed with 598 backend and 2,611 Angular tests. Prior issued versions remain unchanged. D03 remains open.

### 2026-12-21 · M2-07 commercial amendment workflow

[Commercial document amendment entry](../T065/handoff.md#2026-12-21--m2-07-commercial-amendment-workflow) passed two successive Chromium edits and planning renewal. T065, builds, lint, contracts, integrations, 598 backend and 2,612 Angular tests passed locally. D03 remains open.

## 2026-12-21 — M2-07 managerial mandate check

[Post-submission mandate changes](../T088/handoff.md#2026-12-21--m2-07-mandate-at-managerial-review) block managerial approval and permit reasoned rework. The direct command, two Chromium planning flows and unchanged eleven-state lifecycle passed. M2-07 remains partial. A recovery route for changes after managerial approval needs an owner decision.

## 2026-12-21 — M2-07 audit reporting profile evidence

[Internal audit profile recording and independent stage evidence](../T088/handoff.md#2026-12-21--m2-07-audit-reporting-profile-evidence) passed local migration, concurrency, retention and authority checks. Explicit planning review, renewal and qualified D03 acceptance remain open.

## 2026-12-21 — M2-07 reporting profile in the plan

[The Partner plan now records the reviewed reporting profile and decision](../T088/handoff.md#2026-12-21--m2-07-reporting-profile-in-the-plan). Two Chromium workflows, PostgreSQL, builds, lint, 598 backend and 2,615 Angular tests passed. M2-07 remains partial for profile coverage and professional acceptance.

## 2026-12-21 — M2-07 reporting profile changes

[Pending profile and prior approved values](../T088/handoff.md#2026-12-21--m2-07-reporting-profile-changes) passed four Chromium journeys, local PostgreSQL, 598 backend tests and 2,618 Angular tests. M2-07 remains partial for professional adoption and coverage.

## 2026-12-21 — M2-07 reporting profile workspace

[Scoped profile preparation and independent decision recording](../T088/handoff.md#2026-12-21--m2-07-reporting-profile-workspace) passed six Chromium journeys, the eleven-state PostgreSQL fixture, 598 backend tests and 2,625 Angular tests. Legacy coverage and qualified adoption remain open.

## 2026-12-21 — M2-07 earlier audit profiles

[Earlier audit evidence](../T088/handoff.md#2026-12-21--m2-07-earlier-audit-profiles) covers the issued-letter link, portal evidence recheck, independent approval, newer activation invalidation, six automated Chromium scenarios and isolated migration replay and recovery. No external verification or professional adoption is claimed.

## 2026-12-21 — M2-07 current plan at renewal

[Partner renewal details](../T088/handoff.md#2026-12-21--m2-07-current-plan-at-renewal) passed local builds, automated tests and both PostgreSQL and Chromium planning fixtures. Current team, source and schedule are visible on eligible renewals. Professional decisions and external acceptance remain separate.

## 2026-12-21 — M2-07 managerial plan comparison

[Managerial review after submission](../T088/handoff.md#2026-12-21--m2-07-managerial-plan-comparison) rejected changed planning evidence and permitted ordinary return for Partner renewal in isolated PostgreSQL. Six automated planning journeys and the completion and release suites passed. No change to post-managerial authority.

## 2026-12-21 — M2-07 staff return for rework

[Staff rework](../T028/handoff.md#2026-12-21--m2-07-staff-return-for-rework) passed the isolated PostgreSQL workflow and seven automated Chromium journeys, including the reasoned Partner return and schedule revision. No live or post-managerial authority is claimed.

## 2026-12-21 — M2-07 staff fieldwork submission

[Staff submission evidence](../T028/handoff.md#2026-12-21--m2-07-staff-fieldwork-submission) covers the preparer HTTP action, Partner Chromium confirmation, current evidence and scoped replay. No external acceptance claimed.

## 2026-12-21 — M2-07 period workprogram submission

[Period and import verification](../T088/handoff.md#2026-12-21--m2-07-period-workprogram-submission) covers the locked governance comparison, reporting submission, expired approval and subsequent review evidence. No contract or migration changes. M2-07 remains partial.

## 2026-12-21 — M2-07 current workprogram evidence

[Completion regression and three PostgreSQL suites](../T028/handoff.md#2026-12-21--m2-07-current-workprogram-evidence) cover catalog and applicable total checks, independent review and supersession. No browser or external acceptance claimed. M2-07 remains partial.

## 2026-12-21 — M2-07 procedure membership

[Equal-count replacement regression and migration rehearsal](../T028/handoff.md#2026-12-21--m2-07-procedure-membership) establish membership checks for new submissions only. No historical backfill. The remaining adoption and policy gates stay open.

## 2026-12-21 — M2-07 staff workprogram handoff

[One transaction for completed procedures and managerial handoff](../T028/handoff.md#2026-12-21--m2-07-staff-workprogram-handoff) covers the actual staff submission, replay, rollback and browser checks. Procedure entry, policy and external acceptance remain open.

## 2026-12-21 — M2-07 staff procedure editor

[Staff workprogram adoption and review](../T092/handoff.md) covers the standard catalog, scoped paper detail, revision conflict, independent return, correction, acceptance and browser evidence. T092 remains partial for durable draft and batch work. No external acceptance.

## 2026-12-21 — M2-07 private procedure drafts

[Local verification and rollout requirements](../T092/handoff.md#2026-12-21--m2-07-private-procedure-drafts) cover private reload, concurrent saves, batch rollback and review isolation. Post-managerial recovery and external acceptance remain open.

## 2026-12-21 — M2-07 navigation before autosave

[Local checks](../T092/handoff.md#2026-12-21--m2-07-draft-navigation) verified a blocked route change and saved correction in Chromium. The DOM test covers the unload event. No offline storage or recovery policy change.

## 2026-12-21 — M2-07 procedure applicability

[Editor and PostgreSQL checks](../T092/handoff.md#2026-12-21--m2-07-procedure-applicability) verified reasoned exclusion and reinstatement for an assigned Partner. The new snapshot checks apply to versioned requests. No change to D03 or later review policy.

## 2026-12-21 — M2-07 engagement-specific procedures

[Staff additions](../T093/handoff.md#2026-12-21--staff-additions) preserved all 165 standard procedures. The additional planning step survived a Chromium reload, independent review and submission. Both request formats refused late changes after approval. Separate professional scope and review decisions remain pending.

## 2026-12-21 — Release checklist compatibility

[AC-30/35 regression and rerun](../T093/handoff.md#2026-12-21--partner-approval-release-checklist) preserve a future release step during Partner approval. Earlier phases still require rework. Local verification includes three PostgreSQL suites and 17 Chromium journeys.

## 2026-12-21 — M2-05 standard catalogue preview

[Catalogue review checks](../T092/handoff.md#2026-12-21--m2-05-standard-catalogue-preview) verified version selection, concurrent confirmation and protection against silent replacement. Tenant provisioning and independent template adoption remain separate.

## 2026-12-21 — M2-05 library section navigation

[Main library PostgreSQL and Chromium verification](../C17/independent-catalogue-2026-12-17.md#2026-12-21--main-library-section-navigation) covered the 100-row page boundary, literal search and published version selection. Independent engagement adoption and live tenant access remain open.

## 2026-12-21 — M2-05 published firm procedure links

[Fieldwork evidence](../T093/handoff.md#2026-12-21--m2-05-published-firm-procedure-links) records an independently published procedure linked to an engagement-specific step. Local migration rehearsal, lint, both builds, 599 Bun tests, 2,649 UI tests, three task suites and the 11-state lifecycle with 17 automated Chromium journeys passed. Verify broader template reuse and live tenant acceptance separately.

## 2026-12-21 — M2-07 currency at plan approval

[Planning evidence](../T088/handoff.md#2026-12-21--m2-07-currency-at-plan-approval) records currency drift, a stale Partner confirmation, a successful isolated renewal and the desktop and mobile comparison. Local lint, production builds, T088, 601 Bun tests, 2,650 Angular tests and 18 Chromium journeys passed. Historical plans without a currency pin, D03 and later-stage recovery remain separate limitations.

## 2026-12-21 — Group report restore reconciliation

[Local C15 evidence](../C15/handoff.md#2026-12-21--group-report-restore-reconciliation) covers exact signed amounts, retained report replay and preservation of earlier restores. PostgreSQL, build, contract, lint, unit and automated browser checks passed. No live Microsoft 365, Purview, backup storage or production data was accessed. External custody and retention remain unverified.

## 2026-12-21 — OPS-04 filesystem monitoring

[Local C26 verification](../C26/handoff.md#2026-12-21--ops-04-filesystem-growth-and-capacity) passed isolated filesystem and WAL monitoring, lint, builds and 608 Bun tests. This adds no provider permission or tenant configuration. Live capacity monitoring and alert delivery remain unverified.

## 2026-12-21 — OPS-04 queue freshness

[Worker samples](../C26/handoff.md#2026-12-21--ops-04-queue-sample-freshness) now expose when each successful Redis observation began. Local regression and queue runtime tests passed. This leaves live operator acceptance open.

## 2026-12-21 — W scheduled staff assignments

[Local evidence](../T019/handoff.md#2026-12-21--w-scheduled-grants-and-invitation-timing) verifies the grant start boundary for administrator review, copyable invitations and signed-in first access. The two PostgreSQL suites and two automated Chromium checks passed. External tenant access disposition remains open.

## 2026-12-21 — W client assignment review

Base 4e37c455. The restricted administrator access response adds a distinct scheduled holder count for each client. The Angular panel reconciles the two holder counts with the existing roster before displaying the read-only staff breakdown. Account status, assignment history, revocation, expiry, firm-wide authority and portal membership rules are unchanged. No migration or external API change.

- Bun 1.5.0, PostgreSQL 18.6, local synthetic identity provider, pinned Node 26.15.0 for Playwright. With AUDITSPHERE_NODE_BIN configured, `RUN_ADMIN_PROJECT_PROGRESS_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/m365-tenant-connection.integration.ts` passed before (25.81s) and after (26.51s), including two automated Chromium journeys. One current holder and two scheduled holders mapped to two distinct people. The disabled account appeared in both categories. Revoking the second person's two future assignments reduced the scheduled count to one. Existing preparer and scoped administrator denials passed.
- Chromium checked the expanded list at 390 and 1280 pixels, an empty second client and 26 scheduled-only staff on a third client. Show more revealed the final person exactly once. Clearing the client removed the list. The review made no writes.
- `bun --bun run test:ui` passed 2651 tests including missing, zero and invalid scheduled totals. The DOM emulator warned about scrollTo. `bun --bun run verify:affected` passed both builds, type checks and 609 tests. `bun --bun run lint`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.

An older server without the new count leaves the staff breakdown unavailable. Roll back the panel and projection together. The T156 live storage recipe was outside this local access review and was not run. No live tenant actions or provider revocations were authorized or performed. External access disposition remains open.

## 2026-12-21 — AC-34 local staff and destination verification

[Local archive checks](../C17/archive-target-recheck-2026-12-21.md) verified changed assignments, target revisions and identity bounds. Both PostgreSQL suites, automated Chromium review and 69 focused Angular tests passed. No provider activity or live storage acceptance occurred.

## 2026-12-21 — AC-34 client-bound archive destinations

[Local migration, PostgreSQL and browser evidence](../C17/archive-client-target-2026-12-21.md) covers per-client revisions and historical unbound targets. Registration callers must include the client ID. No live provider or tenant acceptance was attempted.

## 2026-12-21 — Secondary archive activation evidence

Base 87d41295. The [reference proof check](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Records/ArchiveCopyService.cs#L444-L507) uses the latest selected-site check and latest observation of each resource. The secondary archive route had checked only a supplied verified capability and connection ID. Both local activation paths now require matching consent and exact current evidence. PostgreSQL compares the observation instants without truncation. The archive path locks the firm, session, draft and connection and rechecks administrator authority. Working and archive activations check for conflicting library use.

Bun 1.5.0, disposable PostgreSQL 18.6, synthetic staff and simulated Microsoft responses. The archive and selected-resource suites passed at baseline. With the pinned Node 26.15.0 tooling fallback configured, the final checks passed.

- `RUN_ARCHIVE_COPY_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/admin-m365-pbc-records-copies-ui.integration.ts apps/api/tests/m365-selected-resources.integration.ts apps/api/tests/m365-tenant-connection.integration.ts` passed in separate processes (38.20s, 8.66s and 7.31s). Signed-in HTTP activation refused incomplete evidence, a 25-hour-old observation, incorrect identity, root and permission, a one-microsecond discrepancy, failed or superseded reads and future evidence. Refusals before success created no archive binding or activation event. A valid set passed and the same drive was refused for working activation. A seeded working binding then prevented another archive activation. The automated archive browser check covered local historical read-back, not administration form entry.
- `bun --bun run build:server`, `bun --bun run lint`, `bun --bun run verify:affected` (609 tests, type checks and both Angular builds), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.

No migration, wire format or live tenant change. Older incomplete observations require a fresh authorized verification. If rollback is needed, suspend activation until the checks are restored. This verifies local activation only. Linking each copy target to an exact activation, observing live group permissions, reading back provider bytes and verifying retention remain separate. No live T156 storage recipe or provider action was run.

### 2026-12-21 · Copy target activation binding

Base `7147e771`, AC-34. Reporting binds each new target and its digest to an exact same-firm Microsoft 365 activation. The Microsoft 365 facade checks the pinned draft revision, connection, destination and current proof at registration, request and plan read. The tenant must be a non-nil UUID. No new request fields. Migration `202612210008_archive_resource_binding` preserves unbound history and checks new operation inserts against the client and activated destination. [Rollout and rollback](../../microsoft365/verification-and-troubleshooting.md#copy-target-activation-binding) require suspending requests during version changes and registering new revisions for legacy targets.

- Bun 1.5.0, pinned Node Playwright fallback, disposable PostgreSQL, synthetic identities and observations. `RUN_ARCHIVE_COPY_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/admin-m365-pbc-records-copies-ui.integration.ts apps/api/tests/m365-selected-resources.integration.ts` passed before (26.50s and 7.28s) and after (31.71s and 13.81s). HTTP tests refused tenant, site, drive and root mismatches and stale proof even after replacement activation. Fresh registration worked, history stayed readable and a direct operation insert against an unbound client target failed. Automated Chromium exercised reviewer read-back. No interactive admin or live tenant test.
- `bun --bun run migration:rehearse` passed 108 to 324, replay, roles, retained evidence and restore. `bun --bun run build`, `bun --bun run lint`, `bun --bun run verify:affected` (609 passed, 0 failed), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.
- No provider actions or live T156 storage recipe. External group permissions, file read-back and retention remain open. Operations remain blocked externally.

### 2026-12-21 — M2-05 copied template integrity

[T092 evidence](../T092/handoff.md#2026-12-21--m2-05-copied-template-integrity) records PostgreSQL rollback, retained history, five blocked gates, 611 affected tests and 18 automated browser journeys. No provider or staging operations. Firm template and industry reuse remain open.

### 2026-12-21 — Complete published firm template review

[T093 evidence](../T093/handoff.md#2026-12-21--m2-05-complete-firm-templates) records 102 supplemental steps over three pages in synthetic PostgreSQL and a two-step Chromium journey. The baseline remains intact. No provider action or deployment. Industry applicability, live workspace access and qualified decisions remain open.

### 2026-12-21 — M2-05 task-plan industry selection

[Published industry selection and preview](../C08/engagement-workflow-plan-2026-12-16.md#2026-12-21--m2-05-industry-variations) passed 52 focused Angular tests, the full UI suite, affected verification and an automated PostgreSQL-backed Chromium journey. Tenant-backed workspace acceptance remains open.

## 2026-12-21 — W portal review by engagement

[Local role, database, Angular and Chromium checks](../T019/handoff.md#2026-12-21--w-portal-memberships-by-engagement) passed for the restricted offboarding review. The client total reconciles with per-engagement counts before display. This does not establish external access disposition or permit automatic archival. W remains partial.

## 2026-12-21 — OPS-02 and AC-48 assessment timings

[Five local Chromium and PostgreSQL runs](../C26/ac48-mixed-sessions.md#2026-12-21-assessment-browser-timings) measured answer saves and confirmed persisted assessment outcomes after reload. The original RUN_EVIDENCE_BROWSER=1 route without the timing flag passed before and after the test change (40.13s and 28.84s for the full client acceptance suite). Lint, verify:affected (both production builds, type checks and 611 Bun tests), traceability and CI inventory passed. Omit MEASURE_ASSESSMENT_BROWSER to retain the original uninterrupted session. No production code, limits or provider configuration changed. D08 and sustained staging measurements remain pending.

## 2026-12-21 — AC-48 multi-period intake

[Local technical validation and retry](../C26/ac48-intake-envelope.md#2026-12-21-multi-period-persistence-and-retry) passed for 100,000 rows in five distinct reporting periods. The refusal for a single period of that size remains. This evidence does not establish GL capacity, sustained staging performance or D08 agreement.

## 2026-12-21 — AC-48 accounting cancellation

[HTTP and PostgreSQL regression checks](../T044/handoff.md#2026-12-21--accounting-upload-disconnects) verified rollback of uncommitted trial balance and ledger imports on observed disconnects during lock waits and row insertion. This does not undo a previously committed period. Staging proxy behavior, the operating envelope and D08 remain open.

## 2026-12-21 — AC-48 staff import cancellation

[Staff upload verification](../T044/handoff.md#2026-12-21--staff-import-cancellation) covers both Cancel import controls, fresh receipt checks, and a three-period HTTP import interrupted during its second transaction. Retry preserved the first validated source. Operating targets and staging acceptance remain open.

## 2026-12-21 — Trial balance partial rejection

[Local task checks and five automated browser journeys](../T044/handoff.md#2026-12-21--partial-rejection-recovery) include a real duplicate refusal with an earlier sealed period. No new staging, workload approval, professional decision or provider evidence. AC-48 and OPS-02 remain open.

## 2026-12-21 — M2-07 refreshed procedure coverage

[Local checks](../T087/handoff.md#2026-12-21--m2-07-refreshed-procedure-coverage) include a two-tab risk link update and protected applicability edits. No change to approval policy or external acceptance status.

## 2026-12-21 — M3-08 policy-bound opening selection

[Consolidation verification](../C15/handoff.md#2026-12-21--m3-08-translation-policy-at-roll-forward) covers same-pair policy substitution, zero-reserve rollover and domestic correction. The selected policy is required by the existing translated opening command. D10 professional acceptance remains open.

## 2026-12-21 — Large offboarding reviews

[Local PostgreSQL and component checks](../C04/handoff.md#2026-12-21--large-task-and-legal-hold-reviews) cover later-page changes to tasks and legal holds at unchanged counts. External access disposition, other population limits and production workload acceptance remain open.

## 2026-12-21 — Large archive reviews

[Local integration evidence](../C04/handoff.md#2026-12-21--large-archive-reviews) covers 10,002 archives, frozen review evidence, and later-page changes with no change to the outstanding count. Production volume and external custody remain unverified.

## 2026-12-21 — Large document request reviews

[Disposable integration checks](../C04/handoff.md#2026-12-21--large-document-request-reviews) cover 10,001 unresolved retained requests, native publication pages, revisions and duplicate detection. Finance limits and external disposition remain open.

## 2026-12-21 — Large unposted invoice reviews

[Local checks](../C04/handoff.md#2026-12-21--large-unposted-invoice-reviews) cover an equal-count transition at 10,001 invoices, stale review refusal and prior receipt recovery. No professional decision or external verification changed.

## 2026-12-21 — Finance population limits

[Local AC-05 evidence](../C04/handoff.md#2026-12-21--finance-population-limits) confirms the reference limits, independent observations and finance revocation. External access disposition remains unverified.

## 2026-12-21 — Audit plan statutory schedule

[Local API and Chromium checks](../T088/handoff.md#2026-12-21--current-statutory-schedule-in-the-audit-plan) cover schedule revision changes through managerial rework. No change to professional decisions or provider acceptance.

## 2026-12-21 — Audit plan line-item risk

[Local T087 evidence](../T087/handoff.md#2026-12-21--mapped-line-item-risk-in-the-audit-plan) covers signed allocation balances, thresholds and qualitative escalation on the selected current mapping. M2-07 and the outstanding professional decisions remain open.

## 2026-12-21 — Earlier mandate review

[Local T088 verification](../T088/handoff.md#2026-12-21--receipted-proposal-service) covers the accepted service on earlier mandates, including restricted access and revocation. This leaves M2-07 partial.

## 2026-12-21 — Post-managerial plan checks

[Local completion evidence](../T088/handoff.md#2026-12-21--completion-plan-comparison) covers unchanged plan references through authorization and release, refusal after a scope change, retained receipts and the Partner warning. M2-07 remains partial pending the post-managerial recovery policy and outstanding scope decisions.

## 2026-12-21 — Release checkpoint binding and freeze

[Local T129 results](../T129/handoff.md) cover atomic issue, exact retries, rollback, historical evidence and upload denial before countdown. Workflow J remains partial pending production signing assurance and live delivery.

## 2026-12-21 — Confirmation and issue ordering

[Local T129 race evidence](../T129/handoff.md#2026-12-21--confirmation-review-and-release-lock-order) covers both PostgreSQL lock orders for the critical response review. D05 and external delivery remain open.

## 2026-12-21 — Pending portal PDF at release

[Local T129 upload ordering](../T129/handoff.md#2026-12-21--pending-pdf-upload-at-release) verified denial of a waiting final chunk and staff completion at the release stage. Live SharePoint upload acceptance remains open.

## 2026-12-21 — Workprogram and library references at sign-off

[Partner review evidence](../T088/handoff.md#2026-12-21--pinned-workprogram-at-partner-review) covers initial approval and renewal against the adopted catalogue and saved library versions. Tenant workspace reuse and professional acceptance remain open.

## 2026-12-21 — Workspace provider retry

[T064 evidence](../T064/handoff.md#workspace-provider-retry) covers the local worker and administrator paths for ARCH-06 and M1-06. Live SharePoint provisioning, provider recovery and mail acceptance remain open.

## 2026-12-21 — Manual workspace throttling

[T064](../T064/handoff.md#administrator-workspace-retry) records simulated throttling before background discovery, verified binding preservation and API retry refusal. Live tenant and delivery acceptance remain open.

## 2026-12-21 — Effective workspace deadlines

[T064](../T064/handoff.md#operator-workspace-deadlines) records the operator overview, discovery, preview and receipt checks. A displayed deadline does not prove provider recovery. Live acceptance remains open.

## 2026-12-21 — Uncertain outcome monitoring

[T041 evidence](../T041/handoff.md#ops-04--uncertain-outcomes--2026-12-21) covers current PostgreSQL counts, redaction, stale samples and worker role checks. OPS-04 still requires independent delivery evidence.

## 2026-12-21 — Compiled worker monitoring

[T041](../T041/handoff.md#worker-metrics-rehearsal) verified two scheduled observations through the protected listener and clean shutdown. Independent paging and live operations acceptance remain open.

## 2026-12-21 — Workspace provisioning under local service roles

[T064](../T064/handoff.md#restricted-workspace-logins) exercised separate non-owner API and worker connections with a loopback provider. Production database roles, tenant consent and live delivery remain unverified.

## 2026-12-21 — restricted commercial mail expiry

From `b5d36df7`, [T037 recovery](../T037/handoff.md#restricted-commercial-mail-expiry)
reproduced and corrected worker SQLSTATE 42501 in disposable PostgreSQL 18.6.
`bun scripts/parity/rehearse-upgrade.ts` passed 108 → 328 migrations, replay,
two restores and worker-only execution among service logins. API and reporting
execution were denied. `bun --bun run monitor:rehearse` recovered in 120.00 s
after the failed sample, with no commercial mail pass failure and clean SIGTERM.
Bun 1.5.0 lint, verify:affected (622 passed), contracts:check, verify:task -- T037
(2 passed), traceability and CI inventory passed. No UI changes, tenant actions
or release qualification. Restricted new sends and external acceptance remain open.

## 2026-12-21 — Commercial dispatch with separate service logins

From `a93dac5d` synchronized with `2a40d838`, [T037](../T037/handoff.md#restricted-commercial-dispatch),
[T062](../T062/handoff.md) and [T072](../T072/handoff.md#restricted-receipt-and-voucher-delivery)
record the restricted delivery, operator retry and payment evidence.
`bun scripts/parity/rehearse-upgrade.ts` verified 108 → 329 migrations,
replay, both restores and separation of discovery, review and dispatch.
Bun 1.5.0 lint, verify:affected (622 passed), contracts:check, traceability,
CI inventory and task recipes T037, T062 and T072 passed. No UI changes,
interactive browser session, live provider operations or release qualification.

## 2026-12-21 — AC-34 secondary copy readback

From `5226c8da`, [archive copy evidence](../C17/archive-copy-readback-2026-12-21.md)
records the false observation, corrected reviewer experience and rollback.
Bun 1.5.0 lint, verify:affected (622 passed, both Angular builds), contracts:check,
traceability and CI inventory passed. The UI records and archive-record specs
passed 69 tests. The archive copy, audit-release-archive, early-lock-amendments
and compliance-archive-deadline integrations passed, including the existing
signing fault injections, isolated restore and Partner re-arm. Automated
Chromium exercised the reviewer readbacks. No live secondary copy was performed.

## 2026-12-21 — CI advisory correction

The first AC-34 commit's hosted audit failed. [T005](../T005/handoff.md)
records the patched transitive pins, clean install, new task recipe, initial
local timeouts and unchanged passing reruns. Hosted verification is required
on the new revision. No live provider actions.

## 2026-12-21 · Approved opening pages

[Local C15 evidence](../C15/handoff.md#2026-12-21--m3-08-approved-opening-pages)
covers three pages of approved run and period pairs and a Chromium correction
with its original approved hash. M3-08 remains partial under D10.

## 2026-12-21 · Scope creation recovery

[C15 recovery evidence](../C15/handoff.md#2026-12-21--m3-08-scope-creation-recovery)
covers a dropped response after commit, actor-specific recovery and revocation.
The open form can confirm its own saved version. D10 remains pending.

## 2026-12-21 · Reporting period navigation

[C15 evidence](../C15/handoff.md#2026-12-21--m3-08-reporting-period-pages)
covers 602 eligible periods, corrections beyond 500 versions, refused
cross-firm and wrong-group reads and domestic and translated Chromium
workflows. M3-08 remains partial pending D10.

## 2026-12-22 · Approved translation settings

[C15 evidence](../C15/handoff.md#2026-12-22--m3-08-translation-settings)
covers independent rate set and policy pages, exact original settings for
correction and domestic and translated Chromium regression journeys.
M3-08 remains open for nonzero opening reserves and foreign partial ownership.

## 2026-12-22 · OPS-04 selected-site binding observations

[T041 evidence](../T041/handoff.md#2026-12-22--ops-04-selected-site-binding-observations)
covers local configuration drift, probe failures and the age of recorded
verification evidence. Live permission drift, external alert delivery and
operator acknowledgement remain unverified. No browser surface changed.

## 2026-12-22 · AC-46 selected-site capability

[T149 evidence](../T149/handoff.md#2026-12-22--ac-46-selected-site-capability)
covers a simulated control-site failure, blocked activation and successful
recheck in a disposable installation. Live provider acceptance and the D08
scope decision remain open.

## 2026-12-22 · OPS-04 release and freeze failures

[T041 evidence](../T041/handoff.md#2026-12-22--ops-04-release-and-freeze-failures)
records local PostgreSQL rollback, event redaction and recovery. AC-48 remains
partial pending staging load and independent alert delivery.

## 2026-12-22 · M4-08 signature-based enforcement schedule

[T131 evidence](../T131/handoff.md) supersedes the release-time scheduling
limitation in the 2026-12-20 assembly readback for new releases. Existing
schedules retain their recorded date. D02, historical reconciliation, due-time
write protection during outages and secondary archive acceptance remain open.

## 2026-12-22 · M4-08 overdue engagement content

[Local T131 evidence](../T131/handoff.md) covers the register, milestone
revisions and task actions, dependencies and evidence rules with no worker.
The release and isolated recovery regression passed. Other content paths,
D02 reconciliation and live retention remain open.

## 2026-12-22 · Standalone and template engagement tasks

[T131](../T131/handoff.md#2026-12-22--m4-08--engagement-task-creation)
records the PostgreSQL outage and automated Chromium checks for task
creation. No provider action or live archive acceptance.

## 2026-12-22 · Deferred requests after release

[T131](../T131/handoff.md#2026-12-22--m4-08--deferred-client-evidence-requests)
records the single request and pack refusal checks. Only synthetic local
engagement states were exercised.

## 2026-12-22 · Completion gate explanations

[T088](../T088/handoff.md#2026-12-22--completion-gate-explanations)
covers changed plan sections at Partner approval and delivery, incomplete
comparisons and the automated Chromium review. Later reopening remains gated.

## 2026-12-22 · OPS-04 · Unresolved archive deadlines

[T041](../T041/handoff.md#2026-12-22--ops-04--unresolved-archive-deadlines)
records the local deadline, worker access loss, recovery and shutdown
checks. External alert delivery and acknowledgement remain open.

## 2026-12-22 · Client-site staff review

[Local identity, scope and concurrent confirmation checks](../C17/client-site-staff-review-2026-12-22.md) passed. External access disposition remains open.

## 2026-12-22 · Queue archive boundaries

[Task queue verification](../T131/handoff.md#2026-12-22--m4-08--task-queue) covers local action flags and related Chromium journeys. External retention remains open.

## 2026-12-22 · M2-07 · Issued-letter portal mandate

[Earlier audit planning](../T088/handoff.md#2026-12-22--m2-07--issued-letter-portal-mandate) checks the recorded portal evidence before a reporting profile exists. D03 and post-managerial recovery decisions remain open.

## 2026-12-22 · V · Group history restore

[Local multi-period restore evidence](../C15/handoff.md#2026-12-22--group-history-restore) covers linked reports and refusal of a valid but unrelated prior run. External custody and the retention policy remain open.

## 2026-12-22 · Client archive authority and history

[Step X regression evidence](../C04/client-archive-restore-2026-12-18.md#2026-12-22--client-archive-authority-and-history) covers profile access, concurrent restore, snapshot continuity and Chromium reloads. External revocation remains open.

## 2026-12-22 · AC-48 statement precision

[Angular, renderer and PostgreSQL-backed Chromium checks](../C26/ac48-statement-size.md#2026-12-22--spreadsheet-precision-during-review) cover spreadsheet guidance for drafts and saved snapshots. Numeric cell precision and the staging workload remain open.

## 2026-12-22 · M4-08 archive attempts

[Archive deadline checks](../T131/handoff.md#2026-12-22--m4-08--archive-retry-deadlines) cover informational reminders, failed enforcement attempts, Partner retry, Chromium countdown and restricted local recovery. Historical and live provider review remain open.

## 2026-12-22 · M4-08 pending release

[Pending-release content checks](../T131/handoff.md#2026-12-22--m4-08--content-before-final-release) cover the day-60 boundary, retained receipt and task controls. Actual freeze and external custody remain distinct.

## 2026-12-22 · OPS-04 pending release monitoring

[Worker and migration checks](../T041/handoff.md#2026-12-22--ops-04--pending-release-monitoring) cover signed reports awaiting release. The new aggregate view requires migration before the worker rollout. External alert delivery remains open.

## 2026-12-22 · Pending assembly review

[Completion review checks](../T131/handoff.md#2026-12-22--m4-08--pending-assembly-review) distinguish the signed-report cutoff from a scheduled freeze. Live records acceptance remains outstanding.

## 2026-12-22 · J and M4-08 signed release evidence

[Release and bundle regressions](../T129/handoff.md#2026-12-22--authorized-report-at-release)
passed against isolated PostgreSQL, including SHA-256 comparison of two staff
downloads. Automated Playwright covered the pending and countdown displays.
Live signing, external delivery, historical deadline review and provider
retention remain open. The traceability count stays at 283 of 314.

## 2026-12-22 · M4-08 post-signing procedure

[The workprogram regression](../T092/handoff.md#2026-12-22--post-signing-procedure-cutoff)
verified refusal and readback at the assembly deadline before any worker run.
D02 exception handling and external retention remain pending.

## 2026-12-22 · M4-08 fieldwork intake

[The procedure and schedule intake regression](../T093/handoff.md#2026-12-22--pending-release-fieldwork)
passed on disposable PostgreSQL. This covers local controls only. No live
archive, tenant or provider action was taken.

## 2026-12-22 · Archive worker privileges

[An isolated provisioned role probe](../T131/handoff.md#restricted-worker-verification)
confirmed that the local worker cannot read the scoped hold predicate or the
release transition columns. This blocks restricted-role assurance even when
the isolated owner-run workflow succeeds. No tenant or production test ran.

## 2026-12-22 · Signed report through delivery and archive

[Direct and candidate release](../T129/handoff.md#2026-12-22--approval-identity-in-direct-and-candidate-release)
and [completion readback](../T131/handoff.md#2026-12-22--report-identity-during-assembly)
passed with competing approvals on isolated records. The certificate fixture
and local browser journeys do not establish live signing or external custody.
Worker access, D02, D06 and provider acceptance remain pending.

## 2026-12-22 · AC-34 retained copy warning

[CI regression and local verification](../T131/handoff.md#2026-12-22--retained-release-summary)
cover unverified copy status for a retained bundle without transition history.
The live SharePoint evidence gate remains open.

## 2026-12-22 — Engagement countdown with a sealed profile

[T131](../T131/handoff.md#2026-12-22--records-profiles-and-the-engagement-lock)
reproduced a premature freeze indicator and verified the corrected countdown
and committed lock in disposable PostgreSQL. Automated browser checks covered
the pending and countdown views. Live retention and D02 remain open.

## 2026-12-22 — Client offboarding and archive evidence

[T052](../T052/handoff.md#2026-12-22--offboarding-review-consistency) passed
the local replay, recovery, export and isolated restore checks. Chromium
covered authorized and restricted archive controls. The v1 summary does not
contain underlying findings. Live access disposition and tenant exit remain open.

## 2026-12-22 — Commercial currency at plan review

[T088](../T088/handoff.md#2026-12-22--m2-07--fee-agreement-currency)
verified the fee agreement and quotation comparison in disposable PostgreSQL.
Twenty automated browser journeys passed for the surrounding planning workflow.
No provider verification or new currency policy is implied.

## 2026-12-22 — Engagement letter clearance

[T065](../T065/handoff.md#2026-12-22--opportunity-specific-clearance) verified
the denied and allowed opportunity decisions in PostgreSQL and Chromium.
T088 passed the surrounding lifecycle journey. Live signing and external
delivery remain outside this evidence.

## 2026-12-22 — Archive task controls

[T131](../T131/handoff.md#2026-12-22--release-deadline-scope-for-content-changes)
verified rejection of unrelated schedules in task and time reads and writes.
Both Chromium journeys passed. This does not qualify the restricted worker,
external copies or retention.

## 2026-12-22 — OPS-02 and AC-48 interactive GL limit

[Ledger intake evidence](../C26/ac48-intake-envelope.md#2026-12-22-interactive-ledger-persistence-and-retry)
covers authenticated persistence and exact replay at 5,000 lines, independent
row and journal refusals, and checks of totals, provenance and seal events in
disposable PostgreSQL. The larger proposed file and staging qualification
remain open. No runtime, schema, contract or permission changes.

## 2026-12-22 — OPS-04 upload response loss

[Five local disconnects](../T041/handoff.md#2026-12-22--interrupted-upload-monitoring)
produced five correlated warnings and five counter increments, including one
after a partial commit. Production alert delivery and external reconciliation
remain open.

## 2026-12-22 — AC-46 selected-site connection identity

[Replacement connection checks](../T064/handoff.md#2026-12-22--retain-the-tested-sharepoint-connection)
blocked manual and automatic rechecks before simulated Graph access and
protected prior evidence during publication. Live Microsoft 365 verification
and D08 remain open.

## 2026-12-22 — AC-46 stale administrator results

[Workspace list and review checks](../T064/handoff.md#2026-12-22--current-workspace-and-repository-status)
distinguished a refreshed client from an older engagement binding and
rejected a stale location review. This was local simulated-provider evidence.

## 2026-12-22 — M1-06 repository navigation

[Independent client histories](../T064/handoff.md#2026-12-22--engagement-repository-pagination)
passed local API and desktop and mobile Chromium checks. Live site provisioning
and external access evidence remain open.

## 2026-12-22 — W local staff membership review

Base `ffe7ac52`, Bun 1.5.0, PostgreSQL 18.6 Testcontainers and pinned Node
26.15.0 for Playwright. The restricted Users & Access response adds
`staffMemberships` per client and engagement from the existing repeatable-read
snapshot. Angular checks the selected client's total against distinct
engagement rows before displaying the count and expandable list. The existing
grant and portal review remain separate. No schema, permission or write change.

- `bun --bun run test:ui --include=apps/ui/src/app/features/admin/access-contracts.spec.ts` passed six tests including zero, missing, negative, duplicate and mismatched membership evidence.
- With the pinned runner configured, `RUN_ADMIN_PROJECT_PROGRESS_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/m365-tenant-connection.integration.ts` passed in 12.91 seconds. Three local assignments remained after revoking scheduled grants. The API denied a non-administrator and omitted another firm's records and a membership-only user's ID and email.
- Both automated Chromium journeys passed. Offboarding showed one engagement with three assignments, cleared the selection for a different client with zero, then expanded 25 rows to 26 for one member with no grants. The panel fit 390 and 1280 pixel widths. The browser recorded no writes or failed requests during that review.
- `bun --bun run lint`, `bun --bun run verify:affected` (637 Bun tests, type checks and both Angular builds), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.

[Review instructions](../../microsoft365/permission-matrix.md#staff-engagement-memberships-during-offboarding).
External access disposition still requires authorized tenant evidence. Local
membership does not establish current access or authorize automatic archival.

## 2026-12-22 — M1-06 primary workspace readiness

[Local T064 verification](../T064/handoff.md#2026-12-22--administration-workspace-totals)
covered stale locations, connection replacement and the administration
overview at desktop and mobile widths. Simulated Graph leaves tenant
acceptance and D08 open.

## 2026-12-22 — OPS-02 sparse period intake

[Local checks](../T044/handoff.md#2026-12-22--sparse-period-evidence) preserved
split and normalized evidence while reducing measured memory on sparse
trial balances. The single-period and GL workload decisions and staging
checks remain open.

## 2026-12-22 — OPS-03 / AC-49 isolated recovery

The [T162 local recipe](../T162/handoff.md) checked missing WAL, restored
financial and approval records, API export bytes, backup alerts and queue
recovery. Staging RPO/RTO and independent custody remain pending.

## 2026-12-22 — OPS-04 backup gap detection

[Local backup monitoring](../T162/handoff.md#2026-12-22--backup-identity-and-current-wal-configuration)
detected disabled WAL archiving after historical success and rejected
receipts from another cluster. No live scheduler or pager was changed.

## 2026-12-22 — M4-08 archive retry evidence

[The authenticated retry test](../T131/handoff.md#2026-12-22--archive-retry-without-a-recorded-release)
refused a failed legacy deadline without a recorded release and preserved
its due date after the release was recorded. Restricted worker permissions,
historical reconciliation and live secondary retention remain open.

## 2026-12-22 — M4-08 local freeze time

[The completion clock](../T131/handoff.md#2026-12-22--recorded-archive-lock-time)
uses the recorded lock linked to the release. Both scheduled and manual
lock timestamps passed local verification. No external retention was tested.

## 2026-12-22 — M2-07 advance split

[Planning checks the agreement advance](../T088/handoff.md#2026-12-22--planning-advance-split)
against the 50% used for activation. Both adjacent four-decimal values failed
closed in PostgreSQL. This does not resolve D01 or D03.

## 2026-12-22 — M4-08 retry evidence

[Partner retry receipts](../T131/handoff.md#2026-12-22--archive-retry-receipts)
require a matching release and a failed predecessor. A valid legacy retry
and nine conflicting receipts passed the local API regression. Restricted
worker verification and external retention remain open.

## 2026-12-22 — OPS-04 archive monitoring

[Conflicting archive release references](../T041/handoff.md#archive-release-conflicts)
are visible during countdown, including when another release masks a failed
attempt in the engagement-wide count. The warning cannot authorize a retry
or determine the correct release. Live alert routing remains open.

## 2026-12-22 — M4-08 restricted worker hold check

[Scheduled hold deferral](../T131/handoff.md#restricted-worker-hold-deferral)
now uses existing worker permissions. After hold release the restricted
freeze still fails on the transition lookup with SQLSTATE 42501. The
engagement and archive remain unchanged. Worker acceptance remains open.

## 2026-12-22 — M4-08 completed jobs

[Completed jobs without a committed freeze](../T131/handoff.md#completed-job-without-a-freeze)
now have a distinct escalation and aggregate count. Restricted worker
freeze authority and live alert delivery remain open.

## AC-49 missing WAL

[Physical recovery verification](../C26/ac49-physical-recovery.md#missing-wal-and-server-exit)
now checks the server exit and refusal to promote before supplying WAL.
Staging recovery objectives and independent host loss remain open.

## M3-08 component translation consistency

[Calculation and offline replay](../C15/handoff.md#component-translation-consistency)
reject different approved translations within one component. Line-specific
rates remain supported. No change to D10 interim policy.

## M3-08 rate observation consistency

[Consolidation replay](../C15/handoff.md#rate-observation-consistency)
checks observation identities and calendar dates across components.
External custody and the remaining D10 decisions are open.

## M3-06 critical response chronology

[The confirmation gate](../C17/d05-critical-response-2026-12-20.md#response-review-timing)
requires a reliable review after request approval. The local workflow
does not establish external dispatch, respondent identity or D05 acceptance.

## M3-06 confirmation audit attribution

[Response events](../C17/d05-critical-response-2026-12-20.md#confirmation-audit-attribution)
use the reviewer or preparer stored on the response. This does not establish
respondent identity, live delivery or D05 acceptance.

## M3-06 · Staff response records

The [manual response workflow](../T112/handoff.md) uses the owner's
existing-grant decision. Synthetic staff sessions exercised direct
entry and independent review with separate identities. No Microsoft 365
permissions changed. A reference to retained correspondence does not
demonstrate custody, sending, receipt or live provider verification.

### M3-06 response history based on 57c4fc3

Lint, affected builds, 644 unit tests, 22 Angular tests and T112 passed.
The local Docker socket was initially unavailable. After OrbStack startup
the fixture received a stale token refusal following a grant change.
Refreshing the fixture's case token resolved it without changing access
checks. The final fee integration (177.38 s) checked 12 retained revisions,
the ten-row history limit, previous rejection, signed difference and
revocation. Mobile Chromium expanded read-only history after reload
(8.5 s browser run). Release integration passed in 16.71 s. Synthetic
data only. See [T112](../T112/handoff.md#previous-response-revisions)
for scope and remaining limits.

### M3-06 recorded reminder evidence based on 086623b

After local storage recovery, the first T112 browser run found that
editing reminder evidence could leave the review checkbox checked.
Resetting the Angular signal form field cleared the visible acknowledgement.
The same browser assertion passed on rerun (10.2 s), including incomplete
entry, independent review and mobile history after reload. The fee
integration (188.01 s) covered invalid dates, future reminders, blank
fields, actor override, nonresponse and preservation of previous evidence.
Release and bundle integration passed in 31.43 s. These tests used
synthetic data and disposable PostgreSQL. No external reminder was sent.
See [T112](../T112/handoff.md#reminder-evidence) for compatibility limits.

### M3-06 alternative procedures based on 7ff83da

Lint, affected builds, 644 unit tests, 24 Angular tests, T112 and T113
passed locally. The disposable PostgreSQL fee fixture (170.16 s) checked
critical and direct-response denials, invalid references, dual-grant
self-review refusal, mismatched review type, insufficient work and
repeated review. Chromium (10.8 s) exercised partial input, nonresponse
submission, independent acceptance, subsequent critical designation,
direct reply and mobile inspection of the earlier conclusion. The
completion gates and release suites passed with the interim D05 policy.
See [T112](../T112/handoff.md#alternative-procedures-for-a-nonresponse).
No live provider or owner acceptance is inferred.

### M3-06 finalized upload receipts based on 247504a

The first PostgreSQL fixture exposed a Prisma upload default of 15,728,640
against the existing SQL limit of 15,000,000. The corrected default passed
without a fixture override. Chromium initially timed out after editing
alternative evidence. The test now waits for the visible acknowledgement
reset before checking it again.

Final local lint, affected builds, 644 unit tests and 24 Angular tests
passed. Document upload integration (11.55 s) used synthetic PDF bytes
and simulated Graph storage to verify finalization, uploader, engagement
and digest checks. The T112 fee fixture (200.96 s) used synthetic upload
metadata to exercise missing records, incorrect hash, invalid source and
provider locator injection. Chromium (14.9 s) checked partial receipt
entry, independent review and mobile history. Release integration passed
in 18.62 s. See [T112](../T112/handoff.md#original-upload-receipts) for
the boundary between a receipt check and live original-file custody.

### M3-06 verified original downloads based on 93365a1

Lint, affected builds, 644 unit tests, 24 Angular tests and T034 passed.
The combined fixture first hit HTTP 429 after Chromium finished. The
browser scenario now uses a separate test listener with the same
security controls and disposable PostgreSQL database. No limits changed.
T112 passed on rerun (146.53 s fee fixture and 11.01 s release fixture).
Mobile Chromium downloaded current and historical CSV files and compared
both saved digests to the receipt (11.5 s). The API rejected missing CSRF,
wrong scope, criticality-only access, stale revisions and wrong version
or hash. Equal-length corrupt bytes failed verification. Revoking review
access during retrieval prevented attachment and recorded an abort.
See [T112](../T112/handoff.md#verified-original-downloads) for limits.

### Dependency audit recovery after e10efc3

CI 51163977924 failed the static audit with six advisories. Bun reported
exact parent pins for domutils 4.0.2 and es-toolkit 1.52.0. Scoped
overrides select 4.1.2 and 1.53.1 respectively. Remove each override
when its parent resolves a patched version without it. Recheck the frozen
install and audit before removal. Local frozen install and moderate audit
passed (991 packages, zero findings), as did lint, affected builds,
644 unit tests, 24 Angular tests, contract checks and T112 including
the 11.4 s Chromium download workflow. No audit threshold changed.

### M2-07 advance agreement consistency based on 43cdd5d

[Billing and planning](../T088/handoff.md#billing-and-planning-advance-agreement)
now compare the same exact advance percentage. Lint, affected builds,
644 unit tests, T088, T147 and fee payments with period-plan Chromium
checks passed. D01 and D03 remain pending. No production data changed.

### M2-07 scheduled fee amounts based on f2bc262

[Fee milestone reconciliation](../T088/handoff.md#fee-milestone-reconciliation)
passed lint, affected builds, 645 unit tests, T088, T147 and the payment
integration with activation and period-plan browsers. The revised
activation capture also passed focused ESLint and tool type checking.
Natural readiness captures retain small raster differences. D01 and
D03 decisions, post-managerial recovery and live acceptance remain open.

## 2026-12-23 — M2-07 commercial mandate

[Proposal currency at acceptance](../T062/handoff.md#2026-12-23--proposal-currency-at-acceptance)
covers the commercial evidence used by planning. Post-managerial recovery,
service coverage, template reuse and D03 remain open.

## 2026-12-23 — SEC-01 commercial authority

[Portal proposal read authority](../T062/handoff.md#portal-proposal-read-authority)
covers local contact expiry and same-engagement isolation. External onboarding,
identity freshness and live tenant acceptance remain open.

## 2026-12-23 — SEC-01 acceptance retries

[Acceptance receipt authority](../T062/handoff.md#acceptance-receipt-authority)
covers expired local contact authority on same-key retries. Live external
identity freshness and onboarding remain unverified.

## 2026-12-23 — OPS-02 and AC-48

[Four-minute paced session measurements](../C26/ac48-mixed-sessions.md#2026-12-23-paced-session-workload)
cover local HTTP and server timings across 45 sessions. Staging and live
provider acceptance remain open.

## 2026-12-23 — OPS-02 ledger memory

[Ledger measurements and browser checks](../C26/ac48-intake-envelope.md#incremental-ledger-fingerprints)
cover the existing interactive import size. Larger staged imports remain open.

## 2026-12-23 — OPS-02 staged ledger validation

[Numbered ledger preflight](../C26/ac48-intake-envelope.md#numbered-ledger-preflight)
checked 250,000 synthetic postings locally. Durable staged import, recovery
and authorization remain open.

## 2026-12-23 — OPS-02 staged uploads

[Two-part HTTP recovery](../C26/ac48-intake-envelope.md#private-postgresql-ledger-staging)
passed locally. Full-size persistence, final publication and D02 remain open.

## 2026-12-23 — OPS-02 and AC-48 stored ledger review

[Full-size staged persistence and API process recovery](../C26/ac48-intake-envelope.md#stored-ledger-review-and-process-recovery)
passed in separate local scenarios. Atomic publication, production-scale
load and external acceptance remain open.

## 2026-12-23 — OPS-02 and AC-48 stream publication

[250,000-line ledger through atomic publication](../C26/ac48-intake-envelope.md#atomic-stream-publication)
passed locally. Staging, concurrent load, professional acceptance, the
separate stream journal-risk attestation and the upload UI remain open.

## 2026-12-23 — Angular recovery

[Two-part browser recovery](../C26/ac48-intake-envelope.md#multi-part-browser-recovery)
passed locally. Large browser runs and staging acceptance are still pending.

## 2026-12-23 — Full-size local browser run

[Chromium recovered the 250,000-line upload](../C26/ac48-intake-envelope.md#full-size-browser-recovery).
Concurrent staging acceptance remains pending.

## 2026-12-23 — Explicit staged flags

[Stream flag verification](../C26/ac48-intake-envelope.md#stream-flag-proof)
passed at 250,000 lines. A separately accepted two-journal stream passed
both browser permission scenarios. Interactive analysis above 5,000
journals and staging acceptance remain outside this evidence.

## 2026-12-23 · Restricted API login, library and communication register

Base `1090210`, Bun 1.5.0, disposable PostgreSQL 18.6, synthetic data.

The provisioned `auditsphere_api` login held no privilege on the technical
library or the engagement communication register. The role provisioner now
grants SELECT and INSERT on the three tables, UPDATE on the version status,
approver and publication time, and UPDATE on the entry's `createdAt`, which
PostgreSQL requires for the row lock. The entry guard still refuses every
update and the version and note guards are unchanged.

`restricted-api-login.ts` runs a child process that holds only that password
login. The technical library, communication register and access invitation
integrations each passed with it. `bun --bun run verify:affected` and
`bun --bun run lint` passed.

A static comparison of service database calls with the grants still shows
refusals in budgets, engagement staffing, invoice payment terms, client merge,
fee invoice drafts, adjustment dispositions, representation reads at
completion and Microsoft 365 setup writes. It is a text search, so each needs
an execution under the restricted login before it is fixed or dismissed.
Deployed databases need `bun --bun run db:roles` or equivalent grants. None
was changed.

## 2026-12-23 · Restricted logins, remaining refusals

Base `0f07ad35`, Bun 1.5.0, disposable PostgreSQL 18.6, synthetic data. This
follows up the refusals listed in the section above.

### What failed

Integration suites connected as the database owner, so they passed although
the deployed logins had no right to the data. With those rights applied, these
flows were refused:

| Login | Flow |
| --- | --- |
| `auditsphere_api` | Engagement budgets, milestone plans, client merges, invoice payment terms, adjustment dispositions |
| `auditsphere_api` | Marking an invoice paid or void, and the ledger posting that locks its payments |
| `auditsphere_api` | Billing account, receipt and allocation locks, expense settlement, certification review, confirmation response review |
| `auditsphere_api` | Reading the signed representation at completion, release and archive |
| `auditsphere_api` | Fee agreement state after the letter terms are accepted |
| `auditsphere_api` | A client's acceptance of the portal terms at first sign-in |
| `auditsphere_api` | Reconciling mail with an unknown outcome |
| `auditsphere_worker` | Sending queued mail: the recipient check and the delivery result |
| `auditsphere_worker` | Removing unfinished template asset uploads |
| `auditsphere_worker` | Automatic fee-invoice drafting, which is off by default. **Still refused**, see below |

### What changed

- `packages/server/scripts/login-role-grants.ts` now holds the rights that
  `db:roles` applies. The new ones name single columns where the flow updates
  or reads only part of a row. PostgreSQL needs an update right on one column
  to lock a row. Those columns are creation or receipt times, and a guard on
  each table refuses a real update of them.
- Migration `202612230011_outbound_recipient_check` adds
  `outbound_recipients_current`. Before sending queued mail the worker asks it
  whether the frozen recipients of that message are still current. It locks the
  contact and routing rows as before and answers only yes or no, so the worker
  still cannot read contacts. The suite changes each condition on its own:
  address, role, active state, validity dates, routing dates and revocation.
- The portal terms receipt is inserted with only the columns the login may set.
  The database supplies the identity path and the completion time. The narrow
  right was correct and the service was wrong.
- The Partner authority check reads only the grant columns it uses.
- Every integration suite now serves HTTP requests with the rights of
  `auditsphere_api` and runs worker jobs with those of `auditsphere_worker`.
  See [the testing guide](../../guides/07-testing-and-invariants.md#database-rights-in-integration-tests).
- `login-table-rights.integration.ts` compares the source with the granted
  rights and lists the ones withheld on purpose.

### Still withheld

- The API login has no Microsoft 365 setup writes. The installation, tenant
  connection, selected-site and folder-template screens therefore fail in a
  deployment that uses that login. Four suites cover them as the owner.
  Whether the API login may write that setup or an operator does it stays an
  owner decision.
- Automatic fee-invoice drafting does not work under the worker login. It
  checks the bytes of the engagement letter and the signed PDF, which that
  login may not read. It is off by default. Finance can draft the invoice by
  hand. The D01 work must give it a check that does not expose the documents.

### Checks

- 155 of the 161 integration suites ran locally with the login rights; 151
  passed. `document-version` and `document-templates` need the PDF renderer,
  whose browser sandbox does not start in this container.
  `audit-completion-releases-bundles-ui` found a missing update right on the
  release issue key: issuing a completed audit release would have failed. It
  passes with the right. `fee-payments-ui` found the drafting gap above.
- The source comparison had checked tables only. It now also checks the columns
  that Prisma writes name, and lists each withheld right with its reason.
- The first version of these grants was too wide. It let the worker read
  contact addresses, stored commercial documents and signed PDFs, which the
  [permission matrix](../../microsoft365/permission-matrix.md#commercial-dispatch-and-operator-review)
  excludes. `rehearse-upgrade.ts` refused it before anything was committed. The
  function above replaced those grants. The rehearsal now also checks routing
  rows, signed PDFs and the new function.
- `scheduler` failed once, because granting the rights one statement at a time
  (1,233 ms) outlasted Prisma's limit for starting a transaction on a busy
  machine. They are now sent as one batch (127 ms) and the suite passes. No
  limit was raised.
- Rerun on the final code: `notifications`, `audit-release-archive-ui` (89 s),
  `commercial-mail-delivery` (122 s), `fee-payments-ui` (580 s here, 258 s in
  the last CI run), `scheduler` and `login-table-rights` passed. In
  `fee-payments-ui` the automatic drafting step runs with the owner's rights.
- `verify:affected`, `lint`, `contracts:check`, `verify-ci-workflow`, both type
  checks of tests and tools, the upgrade rehearsal (108 to 344 migrations) and
  the worker monitor rehearsal passed.
- Not run to completion locally: `period-intake-ui`, `pdf-renderer`, `clamav`,
  `foundation` and `local-services`. CI runs them.
- The `permission denied` refusals that remain in the logs of `audit-chain`
  and `audit-write` are the ones those suites expect.

Deployed databases need this migration and `bun --bun run db:roles` or
equivalent grants. None was changed. Rolling back the code needs no database
change, because the function and the added rights can stay.

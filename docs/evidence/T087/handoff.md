# Task handoff

## Identity

Task ID: T087 — Risk colours and mandatory review routing
Requirement IDs: per the task card (docs/tasks/)
Implementing commit/branch: main, the commit that adds this handoff
Status: IN_REVIEW (ledger). This handoff records the recipe added for the DoD recipe rule; it is not an acceptance review.

## Intended and delivered outcome

Adds the recorded verification recipe in `scripts/verify-task.mjs` for T087, so `pnpm verify:task -- T087` runs the checks this task depends on. Colour derivation, append-only risk assessments and the RISK_PARTNER_CLEAR gate are exercised. Routing into workprograms (ledger note: remaining) is not covered. The colour rule is the open correction STE-JS-03 in the index.

## Files and contracts

- `scripts/verify-task.mjs`: the T087 recipe.
- No migration, contract or dependency change for this entry.

## Decisions

Recipe rule: docs/07-definition-of-done-additions.md item 1 (proposed). Adoption is owner-pending; the recipe was added because the current AGENTS.md requires one per task.

## Executed verification

| Command | Actual result |
| :--- | :--- |
| `pnpm verify:task -- T087` (build:server, contracts:check, risk (tests/risk.integration.ts)) | exit 0 on 2026-10-08 |

## Acceptance criteria

Not re-reviewed here. The recipe proves the listed tests run and pass; it does not prove the card's acceptance criteria against a reviewer's reading.

## Recovery and authorization

No data or migration change. No merge or deployment is authorized by this handoff.

## Review and next task

Reviewer: pending independent review
Review result: pending
Open blockers: independent review of the card acceptance criteria.
Next eligible task by dependency order: not assigned.

## Verification addendum (2026-10-08)

This addendum supersedes the stale limitations above about the broad stale/invalidation assertion and the not-regenerated differential report. `tests/risk.integration.ts` now asserts the exact invalidated-materiality refusal because this fixture explicitly supersedes the Trial Balance and creates a `MaterialityInvalidation`; it does not claim to test the separate stale-publication branch. `pnpm migration:differential` regenerated the output: 53 checks, 50 matches, 0 differences and 3 `SUPERSEDED` cases (including the former risk-band matrix). `pnpm verify:task -- T087` passed with exit 0, including Testcontainers PostgreSQL integration. `pnpm verify:affected` passed on retry: 33 files / 176 tests. The first restricted run hit Windows loopback `EACCES` in three tests; the authorized retry succeeded. The recorded prior unit test result and the independent-review limitation remain unchanged.
Stop after this task; do not implement the next one without assignment.

## Correction STE-JS-03: risk colour from balance against TE and PM (2026-10-08)

Finding 4 of `docs/00-index.md` section 3 (CURRENT section 4, line 198). The colour came from likelihood times magnitude, which CURRENT does not define. It is corrected as follows.

- The colour is computed from the absolute balance of the named account in the latest published trial balance, against the approved materiality's tolerable error (TE) and planning materiality (PM). Boundaries follow the approved D05 default (`docs/decisions/T003-methodology-defaults.md`): GREEN iff |balance| < TE; AMBER iff TE <= |balance| < PM; RED iff |balance| >= PM. A significant estimate or fraud risk forces RED regardless of amount, which covers the "high inherent risk" override in the card.
- The rule version is `STE-RISK-BAND-2026.2`. Rows written under `STE-RISK-BAND-2026.1` keep their recorded scores and stay valid under that version (`risk_band_derivation_check` branches on the version).
- The service refuses an assessment when no materiality is approved, when the approved materiality is invalidated, when it is stale against the latest publication, or when the account is not in the published rows. The caller cannot supply a balance, TE or PM.

Changed files:
- `prisma/migrations/202610080008_risk_colour_balance_t087/migration.sql` (new): nullable likelihood and magnitude; balance, TE, PM, account and materiality columns; the derivation check per rule version; an input check for the new version.
- `prisma/schema.prisma`: `RiskBandAssessment` gained the balance fields and a relation to `MaterialityAssessment`.
- `packages/server/src/modules/governance/materiality.ts`: `riskBand(inputs, significant, fraudRisk)`.
- `packages/server/src/modules/governance/risk-service.ts`: `assessRiskBand` reads the published balance and the approved materiality.
- `packages/contracts/src/index.ts`: `assessRiskSchema` now takes `accountCode`, `significant` and `fraudRisk`; the result schema carries the balance figures. `packages/contracts/schema.json` and `openapi.json` regenerated.
- `apps/web/src/module-workspace.ts`: the assessment form collects an account code instead of likelihood and magnitude.
- `tests/materiality.test.ts`, `tests/risk.integration.ts`: rewritten for the new rule, boundaries, staleness and the database constraints.
- `fixtures/characterization/materiality.json`: the `risk-band-matrix` case is annotated `supersededBy` and is no longer asserted. The legacy record is kept.

Executed verification:

| Command | Actual result |
| :--- | :--- |
| `pnpm db:generate`, `pnpm contracts:generate`, `pnpm build:server`, `pnpm openapi:generate`, `pnpm contracts:check` | Contracts match runtime definitions; OpenAPI matches API decorators. The first `contracts:generate` ran before the rebuild and wrote the old schema, so it was re-run after the build. |
| `pnpm exec tsc -p tsconfig.tests.json --noEmit` | Exit 0 |
| `pnpm exec vitest run tests/materiality.test.ts` | 14 passed (14) |
| `node --import tsx --test tests/risk.integration.ts` | pass 1, fail 0 (PostgreSQL 18.6 in Testcontainers) |
| `pnpm lint` | `LINT_EXIT=0` |
| `pnpm verify:affected` | `AFFECTED_EXIT=0`; Test Files 33 passed (33); Tests 176 passed (176) |
| `pnpm verify:task -- T087` | Exit 0; contracts check passed; risk integration pass 1, fail 0 |

Limitations:
- The stale-materiality assertion accepts either "stale" or "invalidated"; the test does not distinguish them.
- `docs/migration/inventory/differential.json` still records `risk-band-matrix` as MATCH from the legacy rule. It was not regenerated.
- AC1 (boundary colours) and AC2 (high inherent risk) are covered by the unit and integration tests above. AC3 (junior cannot satisfy red manager execution) rests on the existing `minimumRiskOwnerRank` rule and the owner-rank checks in the integration test. No reviewer has read the card's acceptance criteria against this change.

Reviewer: pending independent review
Review result: pending
Open blockers: independent review of the card acceptance criteria.
Next eligible task by dependency order: not assigned.

## 2026-12-15 · C16 current planning basis

Target 76a9baa against source 433671ac1c75954eae3d2bdac0cfd3413705529a, ProcedureRiskBandEvaluator and AuditPlanningService. Governance and commercial readiness now select the latest assessment before checking independent approval, currency, mapping, finalized publication, row count and zero Decimal sum. Risk assessment reads published balances. Replacement drafts suspend reliance and old risk decisions require reassessment. No migration or contract change.

Bun 1.4.5 on macOS with disposable PostgreSQL passed verify:task T087 and T088, including replacement and self-approval cases. The tb-supersession integration initially hit ECONNREFUSED on local port 9000 and passed after starting isolated RustFS and Redis. The staged snapshot passed frozen install, verify:affected (296 Bun tests), lint, contracts:check and workflow validation. No browser or live-provider acceptance. Full policy equivalence and C17 procedure commands remain open. Roll back this slice by reverting its commit.

## 2026-12-16 · Staff planning read

[Plan evidence and rollback](../T086/handoff.md) covers scoped grants, effective approval, rounded thresholds, current red clearance and owner, suspension after a replacement draft, and exact reporting-context selection. Task recipes T086, T087 and T088 passed. Independent source acceptance remains open.

### 2026-12-16 · C16 planning

See [the reviewed-period evidence](../T086/handoff.md#2026-12-16--c16-reviewed-reporting-period) for exact benchmark, rounding, approval, stale routing, restore and browser results. Fieldwork still requires a finalized trial balance. Independent .NET workflow and release acceptance remain open.

### 2026-12-16 · C16 staff risk identification

Baseline e50dcca7d20406515526f1dbddd4c63aa3542860 passed [49656883829](https://github.com/nirzaf/AuditSphereJS/actions/runs/49656883829), 15 jobs, 107 integration files, 14 live browser tests and both asset receipts. Fetched source master a4bbafa0c5ab2568253fb2d74de1727f8c56166a differs from the source build checkout 433671ac1c75954eae3d2bdac0cfd3413705529a only in three documentation files. Compared AuditPlanningCommandWorkspace, AuditPlanningService, AuditPlanWorkspaceQuery and RiskSeverities with the Angular audit plan.

Migration 202612160061_identified_risk retains the assertion, drivers, significance decision, response and optional controls on RiskItem. Legacy entries retain their prior representation. Governance accepts CREATE_RISK through existing staff planning state, preview, actions and receipt lookup. Staff responses add canCreateRisk. The audit plan preserves the full 4,000-character description. For descriptions over the existing v1 limit of 2,000 characters the v1 list directs readers to the audit plan. The staff receipt decoder rejects changed reviewed fields even when the result ID matches. Significant risks cannot be downgraded through the existing band service or a direct assessment insert.

Bun 1.4.5 on macOS arm64. bun scripts/angular-mcp.ts call list_projects '{}' and get_best_practices '{}' ran before Angular changes. bun --bun run db:generate and bun scripts/parity/rehearse-upgrade.ts passed 108 to 152 migrations, replay, grants, 30 table checks and two-firm restore. bun --bun run build:server and bun --bun run ng build ui passed. bun --bun run verify:task -- T087 passed. bun --bun run test:ui --include='**/audit/plan.spec.ts' --include='**/audit/planning-command-state.spec.ts' passed 69 tests. A byte-checked tracked snapshot excluding the existing untracked .agents passed bun --bun run verify:affected (316 tests, strict checks, both Angular builds), lint, contracts:check, bun scripts/verify-ci-workflow.ts and bun audit (992 packages, zero findings). Matrix unchanged at 970 rows.

RUN_PLANNING_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts passed in 27.07 s. Synthetic PostgreSQL coverage includes missing and revoked authority, invalid fields, altered significance, concurrent retry with one audit event, immutable inputs, 4,000-character description and legacy projection, receipt recovery and both downgrade refusals. Chromium on pinned Node compared the filled identification panel byte for byte at 390 and 1440 pixels (SHA-256 prefixes db52ec5cc77b45 and 14af1e0a44e43f). Both builds previewed and required review. The target confirmed and reloaded one saved row. Both used the same Nest API. Independent server comparison, staff assessment, owner and Partner commands and broader visual acceptance remain open.

Rollback by stopping staff creation and reverting the UI entry point. Keep the migration, compatible reader, downgrade guards and retained receipts. No release or deployment.

### 2026-12-16 · Independent planning API comparison

Target baseline 4c7aa1e7221748b886b34ed93d4b5e4f43c6c4bf passed [49658810325](https://github.com/nirzaf/AuditSphereJS/actions/runs/49658810325), 15 jobs with 107 integration files, 14 live browser tests and both asset receipts.

Built an unmodified git archive of source master a4bbafa0c5ab2568253fb2d74de1727f8c56166a in a disposable directory with the pinned macOS arm64 .NET 11.0.101 SDK verified against the Microsoft SHA-512 manifest. The first restore through the /var alias lost project references. Restoring via the physical /private/var path corrected the graph. The parallel build exited without diagnostics. The serial command dotnet build tests/AuditSphereOps.Api.Tests/AuditSphereOps.Api.Tests.csproj --no-restore --nologo -m:1 -p:UseSharedCompilation=false -v:minimal passed with zero warnings and errors in 96.46 s. A separate disposable postgres:19.0 container bound to loopback served dotnet test tests/AuditSphereOps.Api.Tests/AuditSphereOps.Api.Tests.csproj --no-build --filter 'FullyQualifiedName~AuditPlanningCommandReceiptApiTests' --logger 'trx;LogFileName=planning.trx'. All 13 TRX results passed in 123 s with zero skips. This covers the source's eight command round trips, explicit context, foreign or revoked receipt access, multiline risk and two milestone cases. The container stopped after the run.

The target now shares active team resolution between the plan and command previews. The fieldwork facade supplies accounting input generation. Source evidence, staffed owner options and generation participate in review hashes. Only calculation accepts explicit mapping pins. No database change. A previous unexecuted preview requires fresh review after upgrade or rollback. Preserve existing receipts.

The target test reproduces ArabicMultilineCanonicalPreviewAndReceiptRemainExactOverHttp with the same area, assertion and 4,000 UTF-16 units including CRLF and tab in each narrative. The first comparison used an old English area in a whitespace check. After correcting the fixture, both APIs preserved the text in the canonical preview and receipt. The target also rejected the old review after a staffing change and changed the review basis after ledger acceptance despite identical visible mapping and team. RUN_PLANNING_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts passed on PostgreSQL 18.6 in 29.30 seconds including both Chromium region comparisons against the shared Nest fixture. bun --bun run build:server and verify:task for T086, T087 and T088 passed. The byte-compared tracked snapshot passed verify:affected (316 Bun tests, strict checks and Angular builds), lint, contracts:check, bun scripts/verify-ci-workflow.ts and bun audit (992 packages, zero findings).

The independent comparison covers the described fields and assertions. Full receipt bytes, different authorization models, account-based band inputs, reviewed assessment, assignment, clearance, procedure links and milestones remain open. Source score multiplication conflicts with CURRENT 478–481 and the approved target balance rule. Keep that distinction explicit.

## 2026-12-16 · Reviewed assessment, independent clearance and assignment

Target base 1c5a19f5d721337843214e84361ab600aed48caf, reference a4bbafa0c5ab2568253fb2d74de1727f8c56166a. Governance, the staff planning command contract and Angular audit plan now handle ASSESS_RISK, CLEAR_RISK and ASSIGN_RISK_OWNER. Migration 202612160062_reviewed_risk_band retains older rules, validates STE-RISK-BAND-2026.3 and rejects assessor self-clearance. Prior self-clearances no longer satisfy report authorization. Preserve the migration and receipts on rollback. Stop reviewed writes before rolling back the app and reconcile any affected historical approvals before release.

The reference multiplies scores. CURRENT L478–481 and L518 and D05 take priority. The target asks for the account, preserves scores and uses absolute balance, TE, PM and overrides. Existing red clearance before assignment remains mandatory. These differences preclude exact visual and behavioural parity. Procedure linkage remains open.

On macOS arm64, Bun 1.4.5, synthetic PostgreSQL fixtures and the pinned Playwright runner:

- `bun --bun run verify:task -- T087` and `bun --bun run verify:task -- T088` passed. Boundary cases include 14999.999999, -15000 and 20000 with TE 15000 and PM 20000.
- `bun --bun run test:ui --include='**/audit/plan.spec.ts' --include='**/audit/planning-command-state.spec.ts'` passed 70 tests.
- `RUN_PLANNING_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts` passed in 28.23 s. Checked rejected inputs, missing permission, stale and duplicate requests, self-clearance at the database, derived manager grade and recovered receipts. Chromium exercised context, identification, assessment at 390 and 1440 px, red clearance and assignment with reload. New routing checks cover the target only.
- `bun scripts/parity/rehearse-upgrade.ts` passed 108 to 153, replay, grants, 30 table checks and two-firm restore.
- On a tracked snapshot excluding the existing untracked .agents directory, `bun --bun run verify:affected` (316 Bun tests and both Angular builds), `bun --bun run lint`, `bun --bun run contracts:check`, `bun scripts/verify-ci-workflow.ts` and `bun audit` passed. Audit checked 992 packages with no findings.

## 2026-12-16 · Procedure links

[Verification and rollback](../C17/handoff.md#2026-12-16--reviewed-procedure-risk-links) cover the eighth planning command on retained procedures. T087, API, database, Angular and Chromium checks passed. Full fieldwork parity and release qualification remain open.

### 2026-12-20 · Retained procedure risk routing

[Plan readback evidence](../UI/plan-risk-links-2026-12-20.md) covers the review path and the limits of the retained register. On b5988948 plus the UI change, `bun --bun run verify:task -- T087` passed the server build, contracts and AC-08/09 risk integration (24.95 seconds). No server policy, schema or contract change. M2-07 remains partial.

### 2026-12-20 · Current risk routing on entry and submission

On 9528031f plus the [T088 changes](../T088/handoff.md), `bun --bun run verify:task -- T087` passed the build, contracts and PostgreSQL 18.6 risk integration (16.21 seconds). The gate and engagement read agreed on unassessed, Green, Amber, Red, assigned and revoked-owner cases. The approved materiality flag remained true throughout the routing changes.

### 2026-12-20 · M2-07 planned responses

Baseline `85ba6b47`. The regression failed because the plan dropped the response saved at identification. The scoped staff plan now returns the response on its risk routing row and Angular displays it as plain text under a disclosure for that risk. An absent response on a significant risk has its own warning. No migration, capability, risk band, clearance rule or provider change. Reviewer responsibility, mandatory response coverage at approval and framework selection remain separate open work.

- `bun --bun run test:ui --include=apps/ui/src/app/features/audit/plan.spec.ts` went from one failure and 42 passes to 43 passes. This includes HTML-like text, legacy missing values and separation across risk rows.
- `bun --bun run verify:task -- T087` passed the server build, contracts, OpenAPI and risk integration (10.86s). `bun --bun run verify:affected` passed boundaries, type checks, production builds and 587 Bun tests. Lint and CI inventory passed.
- `RUN_NATIVE_PROCEDURE_RISK_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts` passed in 85.60s with Bun 1.5.0, PostgreSQL 18.6 and Playwright via pinned Node 26.15.0. Chromium opened both responses after each procedure move and unlink. The 4,000-character Arabic text with CRLF and tab matched exactly over HTTP and in the DOM and wrapped at 390 pixels. The English response stayed separate and the link returned to the selected procedure.

### 2026-12-20 · M2-07 significant risk coverage

On `863f8022`, PostgreSQL accepted a start even though the assigned and independently cleared significant risk had no linked procedure. The regression failed with “Missing expected rejection.” The shared lifecycle evaluation now checks the identified significance and latest assessment, requires a nonblank assertion and response, and uses the latest risk link on an applicable procedure in the same firm, client and engagement. A Red balance alone still follows the existing band policy. Readiness and approval use the same coverage check.

`bun --bun run verify:task -- T087` passed risk integration (9.54s). `bun --bun run verify:task -- T088` passed contracts, OpenAPI, materiality (10.98s) and lifecycle (11.03s). The expanded fixture initially used an invalid exclusion status. The corrected NA_APPROVED case verifies that an excluded procedure cannot qualify. A failed start leaves no transition or receipt. An applicable link enables approval. An unlink blocks renewal and submission without a digest and a subsequent relink restores coverage with a changed digest.

`bun --bun run verify:affected` passed builds, type checking and 587 tests. Lint and CI inventory passed. `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed in 20.64s including both Chromium approval journeys. These browser checks cover unaffected approvals. The negative coverage scenarios were database tests. Bun 1.5.0, PostgreSQL 18.6 and pinned Node 26.15.0 for Playwright.

No migration or new contract code. The current link source is the retained procedure register. A significant risk without such a link remains blocked, including engagements that only have native procedures. Native catalogue linking, named reviewer assignment and professional profile acceptance are open.

### 2026-12-20 · M2-07 full Angular test resolution

The focused plan tests passed but the combined UI build generated a shared chunk importing `@angular/cdk/bidi` from the workspace root. Vitest could not resolve this UI dependency, leaving 2,556 passes and one suite that failed to load. The UI Vitest aliases now include that subpath of the existing pinned CDK. `bun --bun run test:ui` passed all 2,599 tests in 259 files (68.25s), with DOM emulator scrollTo warnings. Lint and `bun --bun run verify:affected` passed including 587 Bun tests. No runtime or lockfile change.

### 2026-12-20 · M2-07 native workprogram links

Baseline `31aaed59`. The existing risk editor and reviewed command now support the current financial-statement audit workprogram. Migration `202612200013_workprogram_risk_links` adds append-only WorkprogramRiskLink revisions with actor, procedure and risk references, a same-engagement and current-adoption check, and consecutive revisions. Provision SELECT and INSERT for the API after migration. No existing data is rewritten. The staff fieldwork read adds a separate workprogramProcedures array. The plan groups those links by risk without offering retained workpaper commands. The digest retains the earlier representation until a native link decision exists. An unlink advances the digest. Rollback after new links have been recorded requires keeping those decisions readable and reconciling approvals before reverting application code.

Verification used Bun 1.5.0, disposable PostgreSQL 18.6, compiled Nest controllers and Chromium via Node 26.15.0. No provider action or deployment.

- `bun scripts/run-bun-tests.ts --integration tests/acceptance-workprogram.integration.ts` passed in 22.49s. Tested exclusion and reinstatement, revision gaps, cross-engagement refusal, a replacement adoption and no automatic carry-forward.
- `bun --bun run verify:task -- T087` and `bun --bun run verify:task -- T088` passed contracts, OpenAPI, risk, materiality and lifecycle. A native cash procedure restored coverage after a retained unlink. Submission waited for impact review and a subsequent native unlink removed coverage.
- `RUN_NATIVE_PROCEDURE_RISK_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts` passed in 94.01s. The HTTP fixture covered authority, stale requests, duplicate submission, immutable history, audit events, link and unlink. Chromium verified retained link changes, reviewed and saved WF-02-01, reloaded the selection, and confirmed the link on the plan without a retained paper action. An initial run used a stale Angular bundle. The next caught an unrelated service label change from fixture setup. The final run used the completed build and scoped the temporary audit service to adoption and linking.
- Lint, CI inventory, traceability, `bun --bun run verify:affected` (both builds, type checks and 587 tests), and `bun --bun run test:ui` (2,600 tests across 259 files) passed. The DOM emulator logged scrollTo warnings. The fixture uses the disposable migration owner. Production role rollout and an upgrade rehearsal on retained data remain unverified.

Named review responsibility, mandate and framework/edition acceptance remain separate.

### 2026-12-20 · M2-07 named reviewers

Baseline `bd932041`. CURRENT lines 478–481 assign Red risk review to the Partner. Governance now resolves an independent current Partner for significant financial-statement risks. Plan approval and renewal pin the reviewer and assignment alongside the assessment and execution owner. The plan distinguishes a proposal from the reviewer in the last approved plan. Existing clearances stay intact. An older snapshot without those references needs impact review for a significant risk. No schema, production grants or data changed in this slice.

- `bun --bun run verify:task -- T087` and `bun --bun run verify:task -- T088` passed risk, materiality, lifecycle and contract checks. Revocation retained historical clearance and prevented renewal.
- `RUN_NATIVE_PROCEDURE_RISK_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts` passed in 84.39s. Chromium checked proposed responsibility with linked procedures.
- `RUN_PERIOD_PLAN_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/fee-payments-ui.integration.ts` passed in 161.00s. In an isolated PostgreSQL clone, Chromium verified the proposal, Partner sign-off, separate Manager ownership and persisted review assignment after reload. Both runs used pinned Node for Playwright.
- Follow-up to the native links change at `bd932041`. `bun scripts/parity/rehearse-upgrade.ts` passed on two synthetic firms from 108 to 312 migrations, including replay, restore and role provisioning. The API could select and insert links only. Worker and report roles could not write them. Production rollout and rehearsal on retained customer data remain unverified.
- `bun --bun run test:ui --include=apps/ui/src/app/features/audit/plan.spec.ts` passed all 45 plan tests. `bun --bun run test:ui` passed 2,601 tests across 259 files with two scrollTo emulator warnings. `bun --bun run verify:affected` passed both builds, type checks, boundaries and 588 tests, including assessor and owner conflicts. Lint, CI inventory and traceability passed.

The group profile fixture for AC-29 does not establish an individual audit's reporting framework or edition. Those choices and full service mandate coverage remain open under the requirements checklist's D03.

## 2026-12-21 — M2-07 refreshed procedure coverage

Base 4e26b45d. [Plan refresh and two-tab regression](../UI/plan-risk-links-2026-12-20.md#2026-12-21--refreshing-the-current-procedure-links). Changed the audit plan component, its spec and the intake and plan renewal browser journeys. No server, contract, database, approval or provider changes. Reverting the UI change can restore stale coverage and lose unsaved edits on manual refresh.

- Bun 1.5.0, disposable PostgreSQL 18.6 and Node 26.15.0 for Playwright via AUDITSPHERE_NODE_BIN. `bun --bun run test:ui --include=apps/ui/src/app/features/audit/plan.spec.ts` passed 63 baseline tests, reproduced stale coverage with the first added test and passed 65 after the fix. `bun --bun run test:ui` passed 2,663 tests across 262 files with two DOM scrollTo warnings.
- `bun --bun run verify:task -- T087`, `bun --bun run verify:task -- T092`, `bun --bun run lint`, `bun --bun run verify:affected` (611 Bun tests, type checks and both production builds), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed in 67.68s with 19 Chromium journeys and 11 lifecycle states. `RUN_NATIVE_PROCEDURE_RISK_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts` passed in 82.06s with one additional Chromium journey. D03 and recovery after managerial approval remain open.

## 2026-12-21 — Mapped line-item risk in the audit plan

Base `ab7b6046`, Bun 1.5.0. The plan returned an empty array for a valid selected mapping. Fieldwork now carries the approved allocation area through the existing signed allocation calculation. Governance groups by destination, statement section and area, nets six-place amounts and applies the existing absolute thresholds before display rounding. The [methodology defaults](../../decisions/T003-methodology-defaults.md) put equality at tolerable error in amber and equality at planning materiality in red. The plan explains qualitative triggers and shows the review roles. The Angular decoder accepts up to the 5,000 allocation limit.

The breakdown is advisory. It uses the matching current draft or approved assessment, identified risks and applicable current risk assessments. A stale mapping removes the rows. No change to risk assignments, approval permissions, migrations or persisted mapping evidence. Reverting this change restores the empty breakdown.

- `bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts` passed on the baseline. The new draft assertion failed against that build. The implementation passed the draft, adjusted approval, account-specific critical estimate and remapping assertions with disposable PostgreSQL.
- `bun test packages/server/tests/plan-fsli.test.ts` passed both tests, including signed offsets, equality and combined indicators. `bun --bun run verify:task -- T087` passed the compiled server, contracts and risk integration. `bun --bun run test:ui --include=apps/ui/src/app/features/audit/plan.spec.ts` passed all 66 tests.
- `RUN_PLANNING_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts` passed in 139.44s with `AUDITSPHERE_REFERENCE_BUILD` pointing to the Angular browser build from AuditSphere 1f452b1 and `AUDITSPHERE_NODE_BIN` pointing to Node 26.15.0. Four signed-in automated Chromium journeys covered context selection, account assessment, red routing and procedure links. The new table showed two red rows, Partner review and the critical estimate reason without panel overflow at 390 and 1280 pixels. The existing context and identification comparisons passed at 390 and 1440 pixels.
- The first run lacked the reference path. The next showed a one-pixel vertical offset for the identified-risk form. Its comparison retains both natural screenshots and uses the existing fractional-origin alignment with exact image equality. The routing fixture then lacked Partner staffing. Concurrent Partners were rejected by the unique index. The corrected fixture confirms grants alone cannot clear risk, records a single active Partner handover, checks clearance and assignment, and restores the original Partner with a new appointment.
- `bun --bun run lint`, `bun --bun run verify:affected` (type checks, both production builds and 617 Bun tests), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed. The line-item panel has local functional evidence. Professional scope, template reuse and full M2-07 acceptance remain open.

# Task handoff

## Identity

Task ID: T086 — Calculate PM, TE, SAD and manager rounding
Requirement IDs: R036 (planning materiality formula), R037 (TE range, lines 475), R038 (SAD range, line 476), R039 (practical rounding within plus or minus 5 %, line 477)
Implementing commit/branch: `main`, the commit that contains this handoff
Status: IN_REVIEW

## Intended and delivered outcome

Calculate planning materiality (PM) and derive tolerable error (TE) and the SAD threshold from it, on the `Decimal6` primitive with half-to-even rounding. Manager rounding may move PM by at most 5 % of the computed value. The calculator refuses out-of-range percentages and non-positive bases. The computed (raw) and applied PM are both stored, so the rounding is visible and bounded.

This is an existing-implementation change to the governance module.

Not delivered: the Angular preview that mirrors the formulas (card checklist item 52). The Angular module is presentation-only and does not calculate materiality.

## Files and contracts

- `packages/server/src/modules/governance/materiality.ts`: `calculateMateriality` (PM, TE, SAD, raw and rounded PM), `roundingPolicyMessage` (the exact ±5 % test), `materialityInputHash` with prefix `materiality.v2`, binding the normalization, the applied value and the policy.
- `packages/server/src/modules/governance/materiality-service.ts`: refuses rounding outside the limit before persistence.
- Migration `prisma/migrations/202610080005_materiality_dn07/`: CHECK `materiality_rounding_check` (`raw IS NULL OR (raw > 0 AND ABS(planning − raw) * 100 <= raw * 5)`), so every writer is bound by the limit.
- `packages/contracts/src/index.ts`: `roundedPlanningMateriality` on the calculation input and `rawPlanningMateriality` on the assessment.
- Tests: `tests/materiality.test.ts` (12 tests), `tests/materiality-persistence.integration.ts` (1 test, many steps). `scripts/verify-task.mjs` gains the T086 recipe.

No unrelated change. The migration is shared with T085 and is additive. No dependency changes; the lockfile is unchanged.

## Dependency evidence

No dependency changes. `pnpm-lock.yaml` is unchanged; SHA-256 `0fce85b5559c504fb084b1acfa6b080de5f95c68b9f75afb6b3449db08acbfb1`.

## Decisions

- D19 (DN-07), owner-approved 2026-10-08: CURRENT TE (50–75 % of PM) and SAD (3–5 % of PM) ranges; manager rounding limited to plus or minus 5 %.
- D05 (numeric boundaries and rounding): the calculation order follows it.

## Executed verification

| Command / test | Tested artifact and fixture | Actual result / exit status | Evidence |
| :--- | :--- | :--- | :--- |
| `pnpm verify:task -- T086` | Prisma generate, `tsc -b`, contracts check, materiality unit, materiality PostgreSQL | exit 0 | Contract schemas and OpenAPI match; unit 12 of 12; persistence 1 of 1 on PostgreSQL 18.6 (33.9 s) |
| `pnpm exec vitest run tests/materiality.test.ts` | Unit file | 12 of 12 passed | Includes the rounding boundary (21,000 accepted; 21,000.000001 refused) and the zero-denominator refusal |
| `pnpm verify:affected` | Full suite (see T085 for the timing failure and rerun) | exit 0 on the rerun | 32 of 32 files; 167 of 167 tests |
| `pnpm lint` | ESLint and boundaries | exit 0 | Boundaries passed |

## Acceptance criteria

- **AC1 (approved golden calculations pass exactly).** `tests/materiality.test.ts` reproduces the quoted revenue-driven figures and the CURRENT rounding example: computed PM 20,000 rounded to 21,000 gives TE 15,750 and SAD 1,050, all to six places. Status: met.
- **AC2 (out-of-range percentages and rounding beyond the limit fail).** Rate, TE and SAD ranges are refused at and just outside their boundaries. Rounding of 21,000.000001 and of 22,000 against a computed 20,000 is refused in code; the persistence test refuses a rounded 60,000 through the service; `materiality_rounding_check` refuses an out-of-limit raw insert. Status: met.
- **AC3 (zero denominator never yields Infinity, NaN or a false approval).** `calculateMateriality` throws for a zero benchmark, and `roundingPolicyMessage` refuses a zero computed PM. The database check also requires `raw > 0`. The zero case is proven in code; no separate database insert test covers it. Status: met in code, partly proven in the database.

## Recovery and authorization

A refused calculation writes nothing. The migration is additive, and a code rollback does not drop its CHECK. No merge, deployment or production data repair is authorized by this handoff.

## Review and next task

Reviewer: pending independent review
Review result: pending
Open blockers: none for the recorded checks. The Angular formula preview (checklist item 52) remains open.
Next eligible task by dependency order: not assigned. The next NOT_STARTED ledger row is T090; this handoff does not check its dependencies.
Stop after this task; do not implement the next one without assignment.

## 2026-12-15 · C16 practical rounding differential

Target 44181499a4f9a15f83787fc7b7c0f35d9d2b52cb, source 433671ac1c75954eae3d2bdac0cfd3413705529a. Compiled the unchanged src/AuditSphereOps.Application/Audit/MaterialityPracticalRounding.cs (SHA-256 84bb809484875a8010046acee8d89ad83b6270604ca5bb3188f6cd7d8ad5ab5b) and the MaterialityFigures record declaration from MaterialityCalculator.cs with .NET SDK 11.0.100, Release, invariant culture. No source checkout changes. The first TSV column supplies three computed and three proposed amounts to Evaluate with unused benchmark and line count set to 1. The second column records reject or the three amounts at F2 and signed percentage deltas at F4. All 19 frozen cases passed on Bun 1.4.5.

A separate sweep used PM 1, 100, 20000 and 99999999999999.99, TE 70% and SAD 5% rounded half-even to cents. For each base vary PM, TE then SAD individually by -600 to 600 basis points inclusive at six decimal places. The compiled server and .NET produced identical LF-delimited output for 14,412 proposals, including 2,090 refusals (cmp and SHA-256 34d3b225b802066131e5f73b28d5bee48e8f034b55c65150e90d30b82345566a). Refusal text was excluded. D19's existing direct PM calculation keeps its strict six-place limit. The new evaluator supports explicit three-threshold proposals. Manager authorization, append-only decisions, API and Angular integration are still open.

## 2026-12-16 · C16 manager decision persistence and API

Base 83177bfe04a8e99d6523bedc4592bd7793f122f9 against reference 433671ac1c75954eae3d2bdac0cfd3413705529a, MaterialityEngineService.ApplyPracticalRoundingAsync. The native engagement materiality controller, contracts, practice grade lookup and governance service now support explicit rounding and retain the original calculator for separation of duties. The target uses a scoped MATERIALITY_MANAGE grant and an effective AUDIT_MANAGER grade. Mapping real Manager and SeniorManager assignments remains an import acceptance item. Migration 058 adds linked draft revisions with database bounds and immutability. Preserve the decision rows, receipts and audit events on rollback. Suspend planning writes before reverting because older code does not understand independently adjusted thresholds.

Bun 1.4.5 on macOS arm64 and isolated PostgreSQL 18.6. The initial SQL helper delimiter error (42601) was corrected. bun scripts/parity/rehearse-upgrade.ts passed 108 to 149 migrations, replay, 30 table checks and two-firm restore. bun --bun run verify:task -- T086, T088 and T087 passed. Tests exercised missing grade/grant, hold, simultaneous conflicting commands, immutable history, invalid direct inserts, original bounds on repeated rounding, stale and self approval, independent approval, receipt replay and revocation. Nest/Fastify injection used the compiled controller and real guard with synthetic development auth and observed 401, 403, 400, 201 and 200 including reloaded provenance. The tracked snapshot passed verify:affected (316 Bun tests and both Angular builds), lint, contracts:check and bun scripts/verify-ci-workflow.ts. The versioned native route does not yet serve the Angular source command workspace. No browser journey or full .NET workflow comparison for this change.

## 2026-12-16 · C16 staff materiality commands

Baseline 98d1d7ea95086fb23a1d66f5380daea694b44b2d. Source a4bbafa0c5ab2568253fb2d74de1727f8c56166a, AuditPlanningCommandWorkspace. Migration 202612160059 adds immutable PlanningReceipt and scoped role provisioning. The governance planning commands and controller share the existing domain transaction. Four staff routes, no v1 schema changes. The Angular decoder imports now use explicit JavaScript specifiers after NodeNext checking rejected extensionless paths.

macOS arm64, Bun 1.4.5, disposable PostgreSQL 18.6, synthetic second publication. bun --bun run verify:task -- T086 passed including materiality-persistence.integration.ts (6.77 s). Nest/Fastify responses passed the Angular decoders. A hold after preview refused both operations without receipts. Missing XSRF, changed request reference, independent approval, concurrent retries, original snapshot after approval, actor isolation, wrong hash, revoked access and deletion refusal were checked. bun --bun run test:ui --include='**/audit/plan.spec.ts' passed 26 tests. Angular MCP list_projects and get_best_practices ran before import edits.

The tracked snapshot passed bun --bun run verify:affected (316 Bun tests, both Angular builds), bun --bun run lint, bun --bun run contracts:check, bun scripts/verify-ci-workflow.ts and bun audit (992 packages, no findings). The workspace's untracked .agents directory was excluded. bun scripts/parity/rehearse-upgrade.ts passed 108 to 150 migrations, replay, roles, 30 table checks and isolated restore for two synthetic firms. Roll back by withdrawing the staff routes and retaining receipts and grants for controlled recovery. No destructive downgrade.

No browser or independent .NET workflow comparison here. The native assessment lacks the source calculation narrative, qualitative notes and mapping version. Source selection, plan reads, risk commands and migrated historical receipts remain open.

## 2026-12-16 · Staff audit plan read and reporting context

Baseline b9e08c67a820f591a8fedd06cfb9387218d130b6 against master a4bbafa0c5ab2568253fb2d74de1727f8c56166a. The reference checkout at 433671ac1c75954eae3d2bdac0cfd3413705529a has no Angular differences from that tip. Added audit-plan and the planning subset of fieldwork GET, period mapping selection, effective grants, native assessment and routing projections, and shared Angular decoding. No migration or v1 contract change. Revert the read routes and matching UI together. Retain assessment and receipt history.

macOS arm64, Bun 1.4.5, disposable PostgreSQL 18.6. Angular CLI MCP list_projects and get_best_practices ran before edits. bun --bun run verify:task -- T086, T087 and T088 passed. Exercised future read denial, manager-only rounding, independent approval, suspended risk reliance, wrong engagement, draft mapping, unknown mapping, single-context selection and exact QAR 9999999999999.999999. bun --bun run test:ui --include='**/audit/plan.spec.ts' passed 27 tests. Tracked snapshot excluding untracked .agents passed bun --bun run verify:affected (316 tests and both Angular builds), bun --bun run lint, bun --bun run contracts:check, bun scripts/verify-ci-workflow.ts and bun audit (992 packages, no findings).

After bun --bun run build:server and bun --bun run ng build ui, RUN_PLANNING_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts passed in 24.36 s. Pinned Playwright on Node 26.15.0 used both Angular builds with one isolated Nest server. Selected, refreshed and checked the approved mapping and asset option. Initial mobile raster comparison differed with the missing milestone panel. Restored the panel with explicit availability and captured the full selector border at each width. The desktop capture needed a taller viewport. A fixture variable shadowed the plan URL and extra requests exhausted the intake rate limit. Separate URLs and a dedicated planning application preserve all original revocation checks. Final byte-identical selector screenshots in dist/parity-planning have SHA-256 18f63ee45d1d6af70798d0b6e72c85269e5ceaa41342269e0e34ae4120125125 at 390 px and f1a8e68d7f062f2898aef8e4a5739e9084addb4e23c47ae86bd2d37375525ab0 at 1440 px.

The selector comparison does not cover the full screen or independent .NET results. Calculation against period mappings, multiple-context comparison, source risk attributes, owner workflow, statutory schedule, populations, findings, line stratification and full fieldwork remain incomplete. The target reports limited planning explicitly. Existing native assessments do not inherit the identity of a reviewed period mapping.

### 2026-12-16 · C16 reviewed reporting period

Started from 45b6be027010b22e8e99c70e45c8529bf2d25e10 on main, green [run 49653677373](https://github.com/nirzaf/AuditSphereJS/actions/runs/49653677373) in 284 seconds, 15 jobs, 107 integration files, 14 browser tests and both asset receipts. Source master a4bbafa0c5ab2568253fb2d74de1727f8c56166a differs from the reference build checkout 433671ac1c75954eae3d2bdac0cfd3413705529a only in documentation.

Migration 202612160060_period_materiality and the governance, fieldwork and Angular audit-plan changes bind calculation receipts to a reviewed mapping. The staff response adds canCalculateMateriality. The publication API keeps its required publication ID. D19 governs the four financial benchmarks. No normalized profit adjustments are inferred. D18 retains the finalized balance gate for fieldwork.

On macOS arm64 under Bun 1.4.5, bun --bun run db:generate and bun scripts/parity/rehearse-upgrade.ts passed 108 to 151 migrations, replay, grants, 30 table checks and isolated restore for two synthetic firms. bun --bun run build:server and bun --bun run ng build ui passed. RUN_PLANNING_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts passed in 24.42 seconds. Both Angular builds used one isolated Nest API. Chromium compared the selector at 390 and 1440 pixels, previewed both calculations and required review. The target confirmed and reloaded the rationale. This does not compare independent .NET persistence or the whole screen.

The PostgreSQL fixture covers denied authority, mismatched source pins, rate precision, competing retries, receipt recovery, forged digest and immutable inputs. Assets 9999999999999.999999 QAR gave PM 100000000000.000000, TE 75000000000.000000 and SAD 5000000000.000000. Manager rounding to 101000000000.000000 and independent approval yielded a RED risk. The stale second draft was refused after inputs changed. A direct period update was also refused during test development. The final test creates and approves version three through staff endpoints and verifies the old selection returns 409, assessment becomes STALE and band clears.

bun --bun run verify:task -- T085, T086, T088 and T087 passed individually. bun --bun run test:ui --include='**/audit/plan.spec.ts' passed 28 tests. A tracked snapshot excluding the pre-existing untracked .agents directory passed bun --bun run verify:affected (316 Bun tests and both Angular builds), lint, contracts:check, bun scripts/verify-ci-workflow.ts and bun audit (992 packages, zero findings). Matrix check retained 970 rows. No deployment. For rollback stop period writes and retain the migration, compatible reader and immutable history. An old binary assumes publication IDs on every assessment.

### 2026-12-16 · C16 planning context

[Independent API evidence](../T087/handoff.md#2026-12-16--independent-planning-api-comparison) records the source build, 13 source tests, target task checks, shared Arabic fixture and review invalidation. Four target reviewed commands remain open.

# Task handoff

## Identity

Task ID: T088 — Version-bound planning approval and fieldwork unlock
Requirement IDs: per the task card (docs/tasks/)
Implementing commit/branch: main, the commit that adds this handoff
Status: IN_REVIEW (ledger). This handoff records the recipe added for the DoD recipe rule; it is not an acceptance review.

## Intended and delivered outcome

Adds the recorded verification recipe in `scripts/verify-task.mjs` for T088, so `pnpm verify:task -- T088` runs the checks this task depends on. Materiality approval binds the exact published version; START_FIELDWORK refuses stale or unapproved plans. The first recipe run failed because the lifecycle test exceeded its 120 s limit (104 s on the idle rerun). The limit is now 240 s and the rerun passed.

## Files and contracts

- `scripts/verify-task.mjs`: the T088 recipe.
- No migration, contract or dependency change for this entry.

## Decisions

Recipe rule: docs/07-definition-of-done-additions.md item 1 (proposed). Adoption is owner-pending; the recipe was added because the current AGENTS.md requires one per task.

## Executed verification

| Command | Actual result |
| :--- | :--- |
| `pnpm verify:task -- T088` (build:server, contracts:check, materiality-persistence (tests/materiality-persistence.integration.ts), lifecycle (tests/lifecycle.integration.ts)) | exit 0 on 2026-10-08 |

## Acceptance criteria

Not re-reviewed here. The recipe proves the listed tests run and pass; it does not prove the card's acceptance criteria against a reviewer's reading.

## Recovery and authorization

No data or migration change. No merge or deployment is authorized by this handoff.

## Review and next task

Reviewer: pending independent review
Review result: pending
Open blockers: independent review of the card acceptance criteria.
Next eligible task by dependency order: not assigned.
Stop after this task; do not implement the next one without assignment.

## 2026-12-15 · C16 current planning basis

Target 76a9baa against source 433671ac1c75954eae3d2bdac0cfd3413705529a, ProcedureRiskBandEvaluator and AuditPlanningService. Governance and commercial readiness now select the latest assessment before checking independent approval, currency, mapping, finalized publication, row count and zero Decimal sum. Risk assessment reads published balances. Replacement drafts suspend reliance and old risk decisions require reassessment. No migration or contract change.

Bun 1.4.5 on macOS with disposable PostgreSQL passed verify:task T087 and T088, including replacement and self-approval cases. The tb-supersession integration initially hit ECONNREFUSED on local port 9000 and passed after starting isolated RustFS and Redis. The staged snapshot passed frozen install, verify:affected (296 Bun tests), lint, contracts:check and workflow validation. No browser or live-provider acceptance. Full policy equivalence and C17 procedure commands remain open. Roll back this slice by reverting its commit.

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

### 2026-12-16 · C16 planning context

[Independent API evidence](../T087/handoff.md#2026-12-16--independent-planning-api-comparison) records the source build, 13 source tests, target task checks, shared Arabic fixture and review invalidation. Four target reviewed commands remain open.

## 2026-12-16 · C16 risk decisions

[Scope, baseline, commands, migration and rollback](../T087/handoff.md#2026-12-16--reviewed-assessment-independent-clearance-and-assignment). T087 and T088 passed with the independent Partner requirement. Three target Chromium journeys passed against disposable data. Procedure linkage, cross-system comparisons and release acceptance remain open.

### 2026-12-20 · CTRL-02 staff progress after an evidenced fieldwork start

The original [progress read](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/EngagementProgressQuery.cs#L301-L322) includes the lifecycle's live blockers and [labels stage 6 Audit fieldwork](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/EngagementProgressQuery.cs#L505-L514). The [original lifecycle](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Acceptance/EngagementLifecycleQuery.cs#L361-L395) checks the current independently approved plan before showing fieldwork. The JS single-engagement progress read covers a directly commenced legacy financial-statement audit where the exact version's committed start still agrees with the current independently approved materiality and finalized publication. It displays the existing next review gate. Merely storing a stage, losing the applicable approved basis, or having an unsupported task plan cannot establish progress. The existing scoped read, restricted blocker view and session check remain in force. The response does not approve work or create a transition.

Verification uses the existing `verify:task -- T088` recipe, plus the progress/onboarding and task-versus-gate suites, strict builds and Angular progress contracts. The PostgreSQL lifecycle fixture sends a normal signed-in HTTP request after the real guarded Partner start, observes the missing workprogramme-submission gate without inventing a percentage, then reads again after a newer materiality draft suspends the prior approval. This milestone does not cover commenced engagements with an activated commercial source, return-to-fieldwork transitions, the grouped or portfolio views, visual equivalence, or any deployment/provider or professional approval.

On `5fb992a4` with this change, T088 passed in 54.113 seconds; the engagement-creation progress/API and AC-51 PostgreSQL suites passed in 14.642 seconds combined. Migrated TypedSQL passed in 9.036 seconds. All 586 Bun tests, strict type checks and both production builds passed in 39.548 seconds, with lint, contracts and CI workflow checks also green. The 61 focused Angular tests passed, and the existing three Chromium progress, list and grouped progress regressions passed in the 14.983-second browser-enabled PostgreSQL run. Chromium did not exercise the new stage-six assertion; the signed-in API fixture did.

### 2026-12-20 · M2-07 risk routing at planning approval and submission

Baseline 9528031f. In the PostgreSQL lifecycle fixture a new unassessed risk on an otherwise ready engagement did not register a planning blocker. The new assertion failed before the change. The workflow preview and locked command now apply the same assessment, ownership and clearance checks used at managerial handover. Submission rechecks them to catch subsequent changes. The engagement identity reports planning unavailable when the routing check fails, even with independently approved materiality.

The lifecycle test adds an isolated risk after the last ready read. It verifies refusal without a transition or command receipt. With a real Red assessment and Partner clearance, the command still refuses missing ownership. After assignment to a qualified manager, the same command succeeds and its transition evidence contains the exact risk, assessment, assignment and clearance identifiers. The test rolls back this scenario and continues the original lifecycle journey. The risk integration also checks Green, Amber, Red, missing clearance, missing owner, successful assignment and revoked staffing.

No new dependency, schema or transport contract. Existing gate codes are reused. Previous transitions remain unchanged. Reverting the governance and engagement read changes restores the former gate timing. This check does not establish that the entire planning package is approved as a single version or that every significant risk has a named reviewer and applicable procedure.

Passed on Bun 1.5.0 with disposable PostgreSQL 18.6 using `bun --bun run verify:task -- T088` (materiality persistence 9.80 seconds and lifecycle 29.29 seconds). The T087 risk and T055 acceptance cases also passed. With the pinned Node 26.15.0 Playwright runner, `RUN_NATIVE_ENGAGEMENT_WORKFLOW_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/fee-payments-ui.integration.ts` passed in 142.44 seconds. Chromium verified the scoped planning workflow and its START_FIELDWORK evidence read. The risk-specific command and refusal assertions ran in PostgreSQL integration tests. Node reported loader deprecation and terminal color warnings.

### 2026-12-20 · M2-07 fieldwork start snapshot

Baseline `a36adab8`. A successful Partner `START_FIELDWORK` now retains a versioned planning snapshot in the existing locked transition and audit event. The actor, time and engagement revision belong to the transition. The snapshot records scope and dates, publication sequence and digest, import, mapping approval and taxonomy, assessment input hash and policy version, adopted catalogue and workprogram state digest, reviewed count, current risk routing, effective engagement and grade assignments and latest persisted milestone revision. Preview reads create no approval. The roster used for risk routing also supplies the assignment references. No staff names, schedule notes or client document contents are copied.

`tests/lifecycle.integration.ts` checks the saved second schedule revision and exact staffing identifiers with an independently cleared Red risk. In a separate committed start it checks empty staffing and absent schedule, compares the evidence to the current publication, assessment and workprogram, verifies the audit copy, reads authenticated progress, replays the command and observes rejection of stale progress after a replacement assessment. Existing approvals were left intact. No migration, new dependency or public command schema change. Reverting this change stops recording new snapshots.

Bun 1.5.0 and disposable PostgreSQL 18.6. `bun --bun run verify:task -- T088` passed server compilation, contracts, OpenAPI, materiality persistence (27.40s) and lifecycle (20.69s). `bun scripts/run-bun-tests.ts --integration tests/risk.integration.ts` passed (19.40s) and `bun scripts/run-bun-tests.ts --integration apps/api/tests/statutory-milestones-ui.integration.ts` passed (7.17s). `bun --bun run verify:affected` passed both Angular production builds, type checks, boundaries and 586 unit tests. Lint, CI workflow and traceability checks passed.

M2-07 remains partial. The snapshot records available evidence without treating missing assignments or dates as approval of the team or schedule. It does not establish a complete service mandate and framework, every significant risk response and reviewer, a review-time concurrency token or an impact and reapproval workflow. Normal procedure execution also changes the workprogram digest.

`RUN_NATIVE_ENGAGEMENT_WORKFLOW_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/fee-payments-ui.integration.ts` passed in 138.06s with the pinned Node 26.15.0 Playwright runner. Chromium checked the scoped planning workflow. Database assertions verified the internal snapshot. Node emitted loader and terminal color warnings.

### 2026-12-20 · M2-07 accepted terms at planning approval

Baseline `314eec05`. Governance records the engagement service profile and the commercial module's verified proposal, risk decision, letter ID and SHA-256, dispatch and acceptance references in the fieldwork start snapshot. The same acceptance check supplies the decision and the reference. It does not copy respondent details, correspondence, evidence references or PDF content. An engagement without a commercial basis records a null letter. Existing commercial engagements still require acceptance of the latest terms.

`bun scripts/run-bun-tests.ts --integration apps/api/tests/engagement-letter-terms-ui.integration.ts` passed (35.34s) on Bun 1.5.0 and disposable PostgreSQL 18.6. The fixture checked unrelated scope, pending signed PDF verification, exact verified original, unaccepted amendment and renewed acceptance with distinct evidence. `bun --bun run verify:task -- T088` passed server build, contracts, OpenAPI, materiality (22.66s) and lifecycle (12.31s) including the null-letter start. `bun --bun run lint`, `bun --bun run verify:affected` (586 tests and both Angular builds) and CI workflow validation passed.

The commercial test verified the reference and lifecycle gate. The full committed start used the legacy fixture. A commercial start with every planning prerequisite together, impact review and independent legal or provider acceptance remain open. No new dependency, migration or HTTP schema. Reversion stops recording the additional fields without rewriting historical evidence.

`RUN_NATIVE_ENGAGEMENT_WORKFLOW_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/fee-payments-ui.integration.ts` passed (131.05s). The pinned Node 26.15.0 runner exercised the scoped planning read in Chromium. The amended letter assertions ran in the API integration. Loader and terminal color warnings were present.

### 2026-12-20 · M2-07 fieldwork progress and scope changes

Baseline `6dd66db3`. The authenticated PostgreSQL lifecycle fixture reproduced HTTP 200 on a fieldwork progress read after changing the engagement period start alone. The direct financial statement audit projection now checks the recorded approval version, firm, client, engagement, service route, service profile and both period boundaries before reporting the current stage. Older transitions without a snapshot retain the existing publication and materiality checks. A snapshot that predates the profile field only matches an unset profile.

After the change the real progress endpoint returned HTTP 409 with `progress.evidence-unsupported` for each independent edit to period start, period end and service profile. Restoring the approved values restored HTTP 200 without rewriting the transition. This is a read-side safeguard. Approval renewal, command-time impact review and the separate activated commercial workflow remain open.

Bun 1.5.0 with disposable PostgreSQL 18.6. `bun --bun run verify:task -- T088` passed materiality (23.12s), lifecycle (12.89s), build, contracts and OpenAPI. `bun --bun run verify:affected` passed boundaries, type checks, both Angular builds and 586 unit tests. Lint and workflow checks passed. `RUN_PROGRESS_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/engagement-creation-ui.integration.ts` passed (15.59s) with three Chromium runs under pinned Node 26.15.0. These checked the progress tracker and release blockers. The scope edits ran through authenticated HTTP. No migration or schema change. Reverting the projection removes this comparison.

`bun --bun run verify:task -- T028` also passed the lifecycle journey (12.21s) and Nest API contracts (280ms).

### 2026-12-20 · M2-07 procedure amendments after approval

Baseline `5c9bbd31`. Fieldwork now supplies a deterministic digest of planning decisions, separate from the execution state digest. The locked start records the digest and direct fieldwork progress compares it under the existing scoped read. The digest includes catalogue identity, adopted procedure IDs, codes and due phases, latest applicability decisions, retained definitions, risk-link revisions including explicit unlink, and wording revision numbers. It never copies paper contents. Earlier records without this digest retain their previous checks.

On Bun 1.5.0 and disposable PostgreSQL 18.6, `bun scripts/run-bun-tests.ts --integration tests/acceptance-workprogram.integration.ts` passed (25.50s). Adding an ad hoc procedure and restoring applicability after exclusion both changed the plan. Submission, return, rework and independent review left it unchanged. The lifecycle fixture checked current links, removal, relinking and retained wording changes. In the final isolated transaction the production progress projection returned a result before a native wording amendment and withheld it afterward. The rollback kept the independent materiality test intact.

`bun --bun run verify:task -- T088` passed build, contracts, OpenAPI, materiality and lifecycle. `bun --bun run verify:affected` passed type checks, both production builds and 586 tests. Lint and workflow checks passed. After extending the transaction assertion, `bun scripts/run-bun-tests.ts --integration tests/lifecycle.integration.ts` passed (29.08s), as did test compilation and targeted ESLint. `RUN_PROGRESS_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/engagement-creation-ui.integration.ts` passed (27.11s) with Chromium and pinned Node 26.15.0. Browser coverage exercised the tracker and release blockers. Amendment checks ran against PostgreSQL.

This comparison guards progress reads. It does not supply an impact decision or Partner renewal after an amendment. The digest alone cannot establish significant-risk coverage or reviewer assignment. No HTTP schema or migration changed. Reverting the change removes the comparison and stops recording new digests.

### 2026-12-20 · M2-07 Partner impact review

Baseline `dd430aa7`. The internal lifecycle gates now identify changed planning sections and provide a digest of the reviewed inputs. `REAPPROVE_PLAN` rechecks the latest versioned approval and current planning requirements, requires an assigned authorized Partner, reason, expected engagement version and reviewed digest, and appends the decision linked to the previous approval. It stays in fieldwork. A stale digest or unchanged plan cannot create a new approval. Submission blocks until changed sections have been reviewed. Existing callers can still start fieldwork without the optional initial digest. A supplied initial digest is checked. Earlier starts without a versioned snapshot retain legacy submission rules.

The PostgreSQL lifecycle test verifies changed scope and procedure wording, review by the wrong role, missing reason or digest, stale inputs, blocked submission, replay, preserved approval history and restored progress. The canonical journey replaces materiality with identical figures under a new decision, adds accepted commercial terms, rejects a stale review, approves the amended basis and proceeds through all eleven states and archive lock. It also verifies at delivery that earlier terms cannot cover a different period.

Bun 1.5.0 and PostgreSQL 18.6. `bun --bun run verify:task -- T088` passed materiality (28.94s) and lifecycle (30.83s). `bun --bun run verify:task -- T028` passed lifecycle (32.34s), API contracts (243ms), server build, contract and OpenAPI checks. `bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed (33.13s). The same runner passed `apps/api/tests/acceptance-unsupported-route-ui.integration.ts` (20.34s) and `apps/api/tests/audit-completion-gates-ui.integration.ts` (26.35s). Lint, workflow checks, traceability and `bun --bun run verify:affected` passed, including both Angular builds and 586 unit tests. The first canonical attempt referenced a fixture signature before initialization. Moving specimen setup ahead of the commercial letter corrected it. Concurrent local Prisma generation disrupted two builds. Sequential regeneration and verification passed.

Regenerated JSON Schema and OpenAPI. No new dependencies, migration, state or authority grant. A rollback must retain support for reading any committed renewal commands. The command is available through the internal lifecycle API. A staff-facing review screen, explicit review of every significant risk response, named reviewer coverage, complete service and framework applicability, and professional owner decisions remain open.

`RUN_PROGRESS_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/engagement-creation-ui.integration.ts` passed in 20.28s with three Chromium checks on Node 26.15.0. Browser coverage exercised progress and release blockers. The Partner command was exercised by the integration suite.

### 2026-12-20 · M2-07 staff plan renewal

Baseline `99795736`. The Angular audit plan lists the changed sections and reporting period for an eligible Partner. The reason and review checkbox are required. Editing the reason resets confirmation. A stale or uncertain result disables further approval until a new read. A successful response must confirm the fieldwork state and next version. The session-protected `POST /api/ui/engagements/:id/audit-plan/renewal` checks the scoped read and lifecycle grants, membership, current Partner grade and assignment, explicit review, version, digest, reason and idempotency key. It invokes the same locked lifecycle command as the internal API. No migration or new dependency. Removing the staff action and optional preview restores the previous internal-only path.

The PostgreSQL 18.6 canonical-state fixture checks an authorized preview, a reviewer without the action, missing CSRF protection, role refusal, unconfirmed review, a stale digest, approval, replay and absence of the action after renewal. The opt-in browser path uses local development sign-in and a disposable Partner identity. `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed in 40.54s on Bun 1.5.0 with pinned Node 26.15.0 for Playwright. Chromium verified changed terms and materiality, the panel at 390px and 1280px, reason edit resetting confirmation, approval, success, refresh and removal of the action. The first attempt detected two 404s in the isolated shell. Registering the real portfolio controller corrected both. The rerun had no observed page errors, console errors or HTTP error responses. Node emitted loader and terminal color warnings.

`bun --bun run test:ui --include=apps/ui/src/app/features/audit/plan.spec.ts` passed 39 tests, including invalid section lists, blocked planning, double-click prevention, refusal and uncertain response handling. Remaining coverage includes full professional framework and service profiles, named significant-risk reviewers and a complete initial planning approval screen. No external mail, provider operations or production records were involved.

Final checks passed with `bun --bun run verify:task -- T088` (materiality 25.41s and lifecycle 26.12s), `bun --bun run verify:affected` (586 tests, type checks, boundaries and both production builds), `bun --bun run lint`, workflow and traceability validation. `bun --bun run test:ui` passed 2,595 tests across 259 files with two jsdom scrollTo warnings. The standard `bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` path also passed (24.04s).

### 2026-12-20 · M2-07 renewal authority

On base `fe000dff`, the new PostgreSQL assertion in `tests/lifecycle.integration.ts` failed with “Missing expected rejection” when the internal command accepted a valid digest from a scoped approver without the engagement assignment. The lifecycle service now checks the effective Partner grade and exact engagement assignment before reading a renewal receipt. The assignment ID accompanies the decision and audit event. This change leaves initial fieldwork authorization and existing stored approvals unchanged. There is no migration or API contract change.

The regression covers membership and grant alone, grade alone with that authority, successful approval with both grade and assignment, one audit event across replay, and refusal after assignment revocation. The command matrix supplies an assigned Partner to keep testing the underlying state and evidence rules.

Bun 1.5.0 and PostgreSQL 18.6 passed `bun --bun run verify:task -- T088` (contracts and OpenAPI matched, materiality 49.93s, lifecycle 15.60s), `bun --bun run verify:affected` (boundaries, type checks, both Angular production builds and 586 tests in 40.73s for the unit run), `bun --bun run lint`, `bun scripts/verify-ci-workflow.ts` and `bun scripts/parity/traceability.ts --check`. With pinned Node 26.15.0 for Playwright, `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed the Chromium staff renewal and all 11 canonical states in 46.68s. Loader and color warnings remain. This is synthetic local evidence only.

### 2026-12-20 · M2-07 commercial links at approval

On `6322d14f`, the signed-letter PostgreSQL fixture reproduced a planning reference for a proposal whose fee agreement was linked to another engagement. The commercial reader now checks both the engagement's agreements and the proposal's agreement in the same firm and client. Ambiguous links, a different proposal, a different linked engagement or a mismatched quotation refuse acceptance. The exact linked agreement and quotation join the accepted letter evidence. An unlinked proposal can still supply existing letter evidence without claiming an agreement link.

The governance snapshot retains the activation ID, decision, acceptance path and review basis when available. The original activation and the current letter approval are separate facts. The terms comparison includes both. A versioned plan missing a now-present link requires Partner review before submission. Unversioned engagements keep their existing path. No migration, financial posting, commercial write, contract change or provider operation is introduced. Removing these checks would reopen the mismatch, so preserve all historical evidence during rollback.

Bun 1.5.0 with disposable PostgreSQL 18.6 passed `bun scripts/run-bun-tests.ts --integration apps/api/tests/engagement-letter-terms-ui.integration.ts` (93.86s, including matching and mismatched links), `bun --bun run verify:task -- T088` (materiality 159.67s, lifecycle 73.04s, contracts and OpenAPI), `bun --bun run verify:affected` (boundaries, type checks, production builds and 586 unit tests in 22.76s for the unit run), `bun --bun run lint`, `bun scripts/verify-ci-workflow.ts` and `bun scripts/parity/traceability.ts --check`. With Node 26.15.0 for Playwright, `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed (27.61s). Chromium exercised the Partner renewal. PostgreSQL checks verified the activation reference, a terms-only change after linking the same offer, blocked submission, rollback of that test link, and progression to archive. Node emitted loader and terminal color warnings.

### 2026-12-20 · M2-07 qualitative risk changes

Base `92e297db`. The fieldwork facade reads only the latest revision for each scoped native qualitative risk. The immutable event identity is unique by firm, client, engagement, risk and revision. The ordered digest persists across lifecycle version increments and excludes narratives and session details. A missing historical field and an empty register compare equally. Existing qualitative decisions absent from the prior snapshot require impact review. The approval snapshot and its audit copy carry the digest. No schema or API changes.

The fee workflow fixture exercises actual qualitative risk writes, denied changes and replay. A separate rolled-back lifecycle fixture simulates a prior approval with a different digest and checks that only risks are flagged and submission is held. Neither fixture establishes complete significant-risk response coverage or independent reviewer assignment.

With Bun 1.5.0 and disposable PostgreSQL 18.6, `bun --bun run verify:task -- T088` passed (contracts, OpenAPI, materiality 38.52s and lifecycle 34.90s). `bun --bun run verify:affected` passed boundaries, type checks, both production builds and 586 tests (11.88s unit run). `bun --bun run lint`, `bun scripts/verify-ci-workflow.ts` and `bun scripts/parity/traceability.ts --check` passed. With pinned Node 26.15.0 for Playwright, `RUN_NATIVE_QUALITATIVE_RISK_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/fee-payments-ui.integration.ts` passed in 171.07s. Chromium exercised a significant risk, recovered its rating acknowledgement, independently cleared it and assigned an owner. Database checks covered revision changes, unchanged replay and held writes, and a separate engagement with no events. Node emitted loader and terminal color warnings.

### 2026-12-20 · M2-07 initial staff sign-off

Base `1e9e533d`. The staff audit-plan read now offers initial approval to the assigned Engagement Partner when the current financial-statement audit has eligible planning evidence, commercial evidence, an assigned manager and preparer, and a saved schedule for its reporting period. The Angular form shows the mandate basis, reporting dates, trial balance publication, reviewed planning count, assigned team and milestone dates. The Partner enters a reason and confirms review. The staff controller chooses `START_FIELDWORK` for `POST /api/ui/engagements/:id/audit-plan/approval`. Renewal uses its separate endpoint. The existing lifecycle service validates the locked version and reviewed digest, then writes the transition, audit and receipt in one transaction.

For an issued legacy letter, the snapshot now pins its proposal revision, current independent clearance, advance invoice and receipt. It reuses activation checks and compares the proposal dates to the engagement. Existing staff renewal remains distinct from initial approval. No database migration or new package. Existing approvals missing a now-applicable mandate reference require impact review. Older direct lifecycle calls have a separate compatibility path. Professional framework, edition, full mandate coverage and named significant-risk reviewers remain open.

`bun --bun run build:server`, `bun --bun run lint`, `bun scripts/verify-ci-workflow.ts`, `bun scripts/parity/traceability.ts --check` and `bun --bun run verify:task -- T088` passed (contracts and OpenAPI, materiality 33.91s, lifecycle 42.71s). `bun --bun run test:ui --include=apps/ui/src/app/features/audit/plan.spec.ts` passed 41 tests. `bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed in 44.51s on Bun 1.5.0 and PostgreSQL 18.6. It covered missing staffing and schedule, reviewer refusal, CSRF protection, required confirmation, stale digest, approval, replay and all 11 canonical states through archive lock.

`bun --bun run verify:affected` passed boundaries, type checks, both production builds and 586 tests in 33.31s for the unit run. With pinned Node 26.15.0 for Playwright, `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed in 60.61s. Chromium exercised both forms, checked layout at 390px and 1280px, verified confirmation reset, submission and removal after success, with no observed HTTP or console errors. Node emitted loader and terminal color warnings. This is a local synthetic journey for the receipted proposal path. The activation-backed initial path has no separate browser receipt yet.

### 2026-12-20 · M2-07 shared team and schedule checks

The internal start command on `9730e46d` accepted a reviewed digest without a manager, preparer or schedule. The PostgreSQL regression failed with “Missing expected rejection”. For an issued letter or activation the shared service now requires the assigned Partner, manager, preparer and period-matched schedule. The approving Partner must present the current digest. Incomplete plans have no digest. A revoked Partner cannot replay a start receipt. A missing manager blocks both renewal and submission. The initial decision and audit record the actual Partner assignment. Historical direct starts without either commercial record retain their existing compatibility path. No schema or wire format changes.

`bun --bun run build:server` and `bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed with Bun 1.5.0 and PostgreSQL 18.6 (64.85s integration run). The same fixture checks the commissioned audit from lead through archive. Revocation cases roll back inside the disposable database.

`bun --bun run verify:task -- T088` passed contracts, OpenAPI, materiality (26.07s) and lifecycle (19.79s). `bun --bun run verify:affected` passed boundaries, type checks, both production builds and 586 tests (17.54s unit run). `bun --bun run lint`, `bun scripts/verify-ci-workflow.ts` and `bun scripts/parity/traceability.ts --check` passed. `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed (19.32s), including both Chromium forms with pinned Node 26.15.0. Loader and terminal color warnings remain.

### 2026-12-20 · M2-07 reporting-period approval

On `ee1d866d` a sealed, independently accepted trial balance with a reviewed mapping and approved materiality still returned FINALIZED_TRIAL_BALANCE_MISSING and MATERIALITY_STALE. The first correction also rejected two periods with the same dates. A reviewed explicit mapping now identifies its exact period and dataset. Date-only selection remains ambiguous. The lifecycle gate requires the worker validation receipt, exact current source, independent approvals, replayable accounting and materiality basis, activation and linked accepted commercial terms. A finalized import excludes period reliance. The staff review distinguishes mapping version from publication sequence.

`bun --bun run build:server` and `bun scripts/run-bun-tests.ts --integration apps/api/tests/fee-payments-ui.integration.ts` passed (162.21s, Bun 1.5.0 and PostgreSQL 18.6). The fixture verified ambiguity, wrong dataset and changed dates, the missing workprogram refusal, all nine reviewed planning procedures, real scoped Partner approval and the period, dataset and mapping IDs on the transition. It rechecked the unchanged plan and rolled back that start before continuing the remaining finance scenarios. `bun --bun run test:ui --include=apps/ui/src/app/features/audit/plan.spec.ts` passed 42 tests including ambiguous source refusal and period mapping display. This is database and component evidence for the period path. It does not verify the activated path in a browser, rounded period assessments, multiple mappings or separate books. No database migration or new dependency.

After syncing with `b830db27`, lint, CI inventory, traceability, `bun --bun run verify:task -- T088` (including contracts, materiality and lifecycle), and `bun --bun run verify:affected` (builds, type checks and 587 Bun tests) passed. The finance suite passed again in 144.03s. The canonical state suite with `RUN_PLAN_RENEWAL_BROWSER=1` passed in 22.81s, including Chromium initial and renewed approval for the publication path at 390 and 1280 pixels.

### 2026-12-20 · M2-07 activated approval in Chromium

On `8d35fb14` with the browser fixture changes, `RUN_PERIOD_PLAN_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/fee-payments-ui.integration.ts` passed in 177.99s. The optional step copies the synthetic PostgreSQL 18.6 fixture inside its disposable container after planning review. An initial fixture tried to assign its own Partner and PostgreSQL refused it. A different staff member now assigns the team. The default Node failed the runner pin, so both browser suites used `AUDITSPHERE_NODE_BIN` pointing to Node 26.15.0 with Bun 1.5.0 driving the integration suites.

The production Angular build and Nest staff controllers used development sign-in over loopback. Chromium checked the accepted letter, reporting-period balance, mapping version, named team, nine reviewed procedures and filing cutoff. At 390 and 1280 pixels the approval panel fit without horizontal overflow. Editing the reason cleared confirmation. Reconfirming and submitting returned HTTP 200, removed the panel and displayed the successful start with no console, page or HTTP errors. A database read confirmed FIELDWORK_EXECUTION, exactly one version increment, one START_FIELDWORK transition and the expected period, dataset and mapping without a publication ID. The original finance suite completed separately in the same run.

`RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed both publication journeys (43.22s overall). `bun --bun run verify:task -- T088`, `bun --bun run verify:affected` (both builds and 587 tests), lint, CI workflow and traceability checks passed. No production data, migration, provider operation or contract change. Framework, edition, remaining mandates, significant-risk responses, named reviewers and D03 profiles remain open.

### 2026-12-20 · M2-07 significant risk coverage

[Significant risk coverage](../T087/handoff.md#2026-12-20--m2-07-significant-risk-coverage) now rejects missing applicable retained links, including after unlinking. The database checks cover approval, renewal and submission. The Chromium journeys cover unchanged eligible plans.

### 2026-12-20 · M2-07 native workprogram links

[Native links and impact review](../T087/handoff.md#2026-12-20--m2-07-native-workprogram-links) passed database, HTTP and Chromium checks. Migration 202612200013 and role provisioning are required before use. Named reviewer assignment remains open.

### 2026-12-20 · M2-07 named reviewers

[Significant risk reviewer checks and isolated upgrade evidence](../T087/handoff.md#2026-12-20--m2-07-named-reviewers) cover independent Partner assignment, signed plan read-back and loss of current review authority. Full service mandates, reporting framework and edition, and D03 remain open.

### 2026-12-20 · M2-07 service profile comparison

Baseline `ebc216ba`. The approving Engagement Partner can see the current engagement service profile at initial approval and renewal. For a scope change, the review also shows the profile in the preceding approved snapshot and any changed reporting dates. Historical gaps are labelled “Not recorded”. The comparison uses the same snapshot and current engagement as the approval digest. No migration, write payload, grant or professional policy changed.

- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed in 20.84s with pinned Node for Playwright. PostgreSQL and HTTP checks covered separate changes to materiality, commercial terms and scope, rejection of the stale digest, reviewer refusal and all 11 canonical states. Chromium at 390 and 1280 pixels verified initial approval, the missing prior profile and the new profile before renewal. Unchanged dates were not repeated.
- `bun --bun run test:ui --include=apps/ui/src/app/features/audit/plan.spec.ts` passed 46 tests including changed dates and malformed previous scope. `bun --bun run verify:affected` passed boundaries, type checks, both builds and 588 Bun tests. Test type checking, lint and CI inventory passed after extending the stale digest assertion.
- `RUN_PERIOD_PLAN_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/fee-payments-ui.integration.ts` passed in 191.30s. Chromium verified the engagement profile with accepted terms, assigned reviewers, approval and reload.
- `bun --bun run verify:task -- T088` passed contracts, OpenAPI, materiality and lifecycle. `bun --bun run test:ui` passed 2,602 tests across 259 files with two scrollTo emulator warnings. Traceability passed.

The engagement service profile and proposal label can differ in the current fixture. Neither supplies an approved reporting edition. Full mandate and reporting policy acceptance remain open.

### 2026-12-20 · M2-07 signed mandate evidence

Base `91704076`. Commercial acceptance returns the validated signed copy ID, SHA-256, verification ID and review instant only for a verified signed response. Governance binds these to the terms comparison and approval digest. The audit plan shows the review time and any receipted proposal revision independently during approval and renewal. No document bytes, contact details or reviewer reasons are added to this browser response. No migration or permission change.

Earlier snapshots without a PDF field compare against the original acceptance's unique verification only if it existed by approval time. The comparison preserves every other historical field. No historical transition is updated. Bun tests cover changed letters, changed acceptances, explicit nulls, different copies and hashes, invalid dates and late verification.

- Baseline on the original code passed the engagement-letter integration and 46 plan tests. After the change, `bun scripts/run-bun-tests.ts --integration apps/api/tests/engagement-letter-terms-ui.integration.ts` passed AC-03 in 26.99s, including a later rescan and the selected verification. `bun --bun run test:ui --include='**/audit/plan.spec.ts'` passed 47 tests.
- `RUN_PERIOD_PLAN_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/fee-payments-ui.integration.ts` passed in 175.46s with pinned Node for Playwright. Chromium exercised the signed-letter path in a disposable PostgreSQL copy. The saved transition matched the selected verification and signed PDF digest. A subsequent label correction concerned the receipted-only path.
- `bun --bun run test:ui` passed 2,605 tests in 259 files including the label correction, with two scrollTo emulator warnings. Lint passed.
- `bun --bun run verify:affected` passed both builds, type checking, boundaries and 593 Bun tests. `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed in 21.07s. Chromium verified the receipted-only label and revision, then renewal with an accepted letter and receipt, without asserting a signed PDF for email acceptance. Both journeys checked narrow and desktop widths.
- `bun --bun run verify:task -- T088` passed contracts, OpenAPI, materiality and lifecycle checks. CI inventory and traceability checks passed.

Full service mandate, engagement reporting framework and edition, and qualified D03 review remain open.

### 2026-12-20 · M2-07 reporting period basis

Base `b6c808fe`. Governance retains the selected reporting period's accounting basis in the approval source and digest. The Partner can compare the current and previous basis during renewal. Existing snapshots without the label can match only via their exact period ID, relying on the immutable basis constraint in migration 202612180191. Explicit differences still require impact review. No data rewrite, new migration, change to authority or publication fallback.

- `bun --bun run test:ui --include='**/audit/plan.spec.ts'` passed 47 tests before and 48 after. Component assertions cover changed labels, malformed values and conflicting publication input.
- `bun --bun run verify:affected` passed boundaries, builds, type checking and 595 Bun tests. Historical source tests retain mapping differences, reject cross-period inference and preserve publication evidence. Lint, test type checking and CI inventory passed. `bun --bun run test:ui` passed 2,606 tests in 259 files.
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed in 38.34s. Chromium checked publication approval and renewal without a reporting-period basis.
- `RUN_PERIOD_PLAN_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/fee-payments-ui.integration.ts` passed in 160.74s. The PostgreSQL fixture rejects date-only selection between competing periods, checks the selected Accrual mapping and unchanged renewal, and compares the saved browser approval to the scoped period after Partner confirmation. Chromium used pinned Node and narrow and desktop layouts.
- `bun --bun run verify:task -- T088` passed the server build, contracts, OpenAPI, materiality and lifecycle tests.

An accounting basis alone does not establish an approved engagement reporting framework or edition. Those remain open with full mandate coverage and qualified D03 acceptance.

### 2026-12-20 · M2-07 accepted proposal review

Base `4a4d65e1`. The commercial facade revalidates the accepted response, dispatch and quotation bytes. The approval records the decimal-string revision and SHA-256 alongside the proposal and letter identifiers. Older letters can use the same immutable acceptance and proposal when comparing terms. Explicit pins are preserved. No new migration or grant. The immutable terms and response constraints are in 202612150008.

An assigned planning Partner with current firm-wide commercial authority sees the accepted proposal's profile, scope, deliverables, timeline, dependencies and exclusions. Different engagement and proposal labels prompt review. The server excludes pricing, contacts and response evidence from that projection. No commercial prose is copied into the planning transition.

- `bun scripts/run-bun-tests.ts --integration apps/api/tests/engagement-letter-terms-ui.integration.ts` passed AC-03 in 24.80s, including reissued letters and cross-engagement refusal.
- `bun --bun run verify:affected` passed boundaries, type checks, both builds and 596 Bun tests. `bun --bun run lint`, test type checking, CI inventory and traceability passed. `bun --bun run test:ui` passed 2,607 tests in 259 files with scrollTo emulator warnings. Component checks cover long revision strings, escaped scope, empty exclusions, malformed terms and profile differences.
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed in 29.93s. HTTP checks distinguish planning, client-only commercial, firm-wide commercial and revoked authority. The digest remains stable across access changes. Chromium checked approval and renewal after revocation. PostgreSQL retained the accepted quotation digest and revision without proposal scope text.
- `RUN_PERIOD_PLAN_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/fee-payments-ui.integration.ts` passed in 153.34s. Chromium checked the signed response, standard engagement versus IFRS audit proposal, scope, timeline, deliverables, exclusions, profile warning, narrow and desktop layout, confirmation and reload. Browser runs used pinned Node for Playwright and disposable PostgreSQL data.
- `bun --bun run verify:task -- T088` passed contract, OpenAPI, materiality and lifecycle checks.

Reporting framework, edition, adoption and qualified D03 review remain open. No framework is inferred from the proposal profile.

### 2026-12-20 · M2-07 accepted letter history

Base `4230ceea`. The baseline canonical state integration passed in 29.18s. Material amendments can change the scope and deliverables while the original proposal remains unchanged. Commercial and governance now project the exact letter digest, amendment indicator, authorization time, dispatch and client response times and channels to an assigned Partner with firm-wide commercial authority. The audit plan labels the original proposal for comparison after amendment and links to the accepted document through the existing guarded download. No migration, copied response narrative or digest format change.

- `bun scripts/run-bun-tests.ts --integration apps/api/tests/engagement-letter-terms-ui.integration.ts` passed in 30.53s after correcting a duplicate fixture variable. The amended letter matched the new document and digest. Mismatched dispatch and client references returned no projection. A subsequent dispatch dated before authorization was stale and could not be replayed or accepted.
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed in 42.46s. A Partner with a client-only commercial grant could not read the terms. Firm-wide authority enabled an exact byte download with no-store caching. After revocation the next read omitted the terms and a copied link returned 403. The plan digest stayed constant across authority changes. Chromium exercised the initial plan and renewal without commercial details.
- `RUN_PERIOD_PLAN_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/fee-payments-ui.integration.ts` passed in 176.56s. Chromium verified authorization, email dispatch and signed-letter acceptance. The SHA-256 of the downloaded engagement letter matched the displayed digest. The approval panel fit at 390 and 1280 px, approval succeeded and the saved transition retained the separate signed PDF verification. Browser runs used the pinned Node Playwright runner and local synthetic fixtures.
- `bun --bun run verify:affected` passed both Angular builds, server build, type checks, boundaries and 596 Bun tests. `bun --bun run lint`, `bun --bun run tsc -p tsconfig.tests.json --noEmit` and `bun --bun run verify:task -- T088` passed including contracts, OpenAPI, materiality and lifecycle. `bun --bun run test:ui` passed 2,611 tests in 259 files with two scrollTo emulator warnings. Amended letter display was verified by the Angular component test and API integration. Only the original letter was downloaded through Chromium.

D03 still needs professional confirmation. A group reporting profile cannot supply the individual engagement's reporting framework, edition or adoption rules. Existing correspondence predating authorization requires reconciliation before use.

### 2026-12-20 · M2-07 successive letter amendments

Base `3b7565ce`. [T065](../T065/handoff.md#2026-12-20--ac-03-successive-amendments) documents the failing regression and corrected generation. Planning now shows the current amended terms separately from the original proposal for Partners with commercial authority. If read-back is unavailable, the UI directs the Partner to the accepted document. The plan continues to bind the letter digest without copying the scope narrative.

- `RUN_PERIOD_PLAN_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/fee-payments-ui.integration.ts` passed in 174.07s with pinned Node for Playwright. Chromium approved the initial signed-letter plan. The disposable PostgreSQL fixture recorded two separately authorized, dispatched and accepted amendments through Fastify. The first changed scope and cleared exclusions. The second changed deliverables. At renewal Chromium checked all five resulting fields, the original proposal comparison, current email acceptance, absence of the old PDF verification, and 390 and 1280 px layout. Each downloaded letter matched its displayed SHA-256. The renewed transition referenced the final document and digest.
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed in 15.93s, including approval and renewal without commercial access.
- `bun --bun run verify:affected`, `bun --bun run lint`, `bun --bun run verify:task -- T088` and `bun --bun run test:ui` passed with both Angular builds, 598 backend tests, 2,611 Angular tests in 259 files, contracts, OpenAPI, materiality and lifecycle. Angular reported two scrollTo emulator warnings.

D03 professional review, framework, edition and adoption remain outstanding. No live correspondence was sent.

## 2026-12-21 — M2-07 mandate at managerial review

Base `b6b236b2`. In `packages/server/src/modules/governance/lifecycle.ts`, managerial approval compares the current accepted letter and linked fee agreement against the latest versioned Partner approval. A superseding letter without acceptance requires client agreement. A changed accepted reference requires Partner impact review. The successful transition references the approval it checked. Historical engagements without a planning manifest retain their existing gates.

- `bun --bun run build:server` and `bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed the baseline (29.11s). The added test then failed against the old command with “Missing expected rejection” for a superseding letter.
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed (37.33s, disposable PostgreSQL, Bun 1.5.0, pinned Node 26.15.0 for Playwright). Chromium approved the initial plan and reviewed changed inputs. Direct managerial commands in isolated transactions rejected the new letter and a newly linked fee agreement without a receipt. Both allowed a reasoned return to fieldwork at the unchanged version. The unchanged mandate referenced the renewed approval and completed all eleven states.
- `bun --bun run verify:affected` passed type checks, boundaries, both Angular builds and 598 tests. `bun --bun run lint` and `bun --bun run verify:task -- T088` passed, including schema and OpenAPI checks, materiality persistence and lifecycle.

No migration, contract or provider change. Roll back by reverting this change while retaining historical evidence. Post-managerial amendment recovery, professional D03 confirmation, framework and edition remain open. No concurrent commercial mutation or final-issue guarantee is inferred.

## 2026-12-21 — M2-07 audit reporting profile evidence

Compared main `781251f1` and read-only AuditSphere master `1f452b10` (ClientAccountingService.Capabilities.cs). The internal audit-only service records explicit framework, edition, period rule, accounting method, review hierarchy and template family. It narrows the source client scope to the activated audit and current period, using the engagement currency. It retains one evidence reference per stage and revision. Creating a new version requires matching engagement and profile versions. Independent decisions exclude the author. No public administration endpoint, live provider or deployment was introduced.

- `bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed (32.63s). Expanded `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed (22.27s). Two concurrent creations returned one success and one conflict. Disposable PostgreSQL rejected mismatched client scope, self-approval, edits and deletion. The service refused a preparer, unknown engagement, blank edition or reference, stale revisions and duplicate decisions. Independent acceptance of a replacement succeeded. Chromium exercised both existing planning journeys, not profile administration.
- `bun --bun run migration:rehearse` passed from 108 to 317 migrations including replay, API read/append privileges, denied mutation and worker/report writes, and isolated two-firm restore. Migration `202612210001_audit_reporting_profile` is additive. Apply with the normal role provisioning step. For rollback revert the service and keep the retained tables and history.
- `bun --bun run verify:affected`, `bun --bun run lint`, `bun --bun run verify:task -- T088` passed with Bun 1.5.0, both Angular builds, 598 backend tests, schema/OpenAPI, materiality and lifecycle checks.

The internal evidence record alone cannot approve a plan or constitute live professional adoption. Bind the selected profile to review and renewal and confirm D03 applicability separately.

## 2026-12-21 — M2-07 reporting profile in the plan

Base `26d3b142`. Initial approval, renewal, submission and managerial review now use the latest immutable audit profile with matching period, currency and independent method-owner decision. A pending replacement blocks sign-off. The framework, edition, currency, period rule, accounting method, review hierarchy, template family, revision and exact decision are bound to the reviewed plan. Private evidence references stay out of the response. No profile preserves the earlier path and digest without asserting adoption.

- `bun --bun run verify:affected`, `bun --bun run lint` and `bun --bun run verify:task -- T088` passed including 598 backend tests, type checks, both Angular production builds, contracts, OpenAPI, materiality persistence and lifecycle.
- `bun --bun run test:ui` initially exposed a reused TestBed. Separate renders and an explicit refusal fixture cover malformed profiles without fetching fieldwork. Focused plan tests passed 53/53 and the full rerun passed 2,615 tests in 259 files. Two emulator scrollTo warnings remained.
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` initially caught a reused commercial history selector. The profile now has a separate selector. The unchanged privacy assertion and both Chromium workflows passed with pinned Node 26.15.0, Bun 1.5.0 and disposable PostgreSQL (35.81s). Checked 390/1280 px, initial approval without a profile, renewal showing all seven fields, no commercial download, pending replacement refusal, earlier digest rejection, exact stored revision and decision, and progression through all eleven states.

No migration in this change. Retain the preceding profile tables on rollback. Reverting enforcement requires review of any profile-backed approvals. D03 professional adoption, profile coverage and recovery after managerial approval remain open.

## 2026-12-21 — M2-07 reporting profile changes

Base `cfa05b21`. The authorized Partner sees a profile revision and a specific blocker when independent approval is missing or the period or currency differs. During renewal, prior values come from the last approved plan. The workspace shows only changed prior fields and distinguishes an initial profile from a replacement. No schema, permission or provider changes.

- `bun --bun run build:server` and `bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed before changes (28.32s). After correcting TypeScript narrowing of the blocked result, the expanded direct command and HTTP journey passed (40.50s).
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed (39.71s, local PostgreSQL 18.6, Bun 1.5.0, pinned Node 26.15.0 for Playwright). Four Chromium journeys covered initial approval, profile introduction, pending revision 3 without controls, and revision 4 showing changed edition and template against approved revision 2 at 390 and 1280 px. The HTTP test excluded reviewer access to the notice, refused approval while pending and withheld the unapproved draft. A currency mismatch had no approval digest. Managerial approval referenced the newest renewed plan.
- `bun --bun run verify:affected`, `bun --bun run lint`, `bun --bun run verify:task -- T088`, and `bun --bun run test:ui` passed. Both Angular production builds, 598 backend tests, 56 focused plan tests and 2,618 Angular tests across 259 files passed. Existing scrollTo emulator warnings remained. The test TypeScript project passed again after adding the currency case.

Revert this milestone to remove the comparison and notices without changing retained approvals. D03 adoption, absent-profile coverage and post-managerial recovery remain open.

## 2026-12-21 — M2-07 reporting profile workspace

Base `b81896f0`. The audit plan now links to a scoped reporting profile editor. The staff session guard protects GET and POST at `/api/ui/engagements/:id/audit-plan/reporting-profile`. The ordinary plan response supplies availability without draft text. The existing locked service rechecks authority, activation, hold, version, scope and independent authorship. The read digest binds the staff actor, engagement state version, dates, currency, activation, revision identity and decision. The only workspace commands create a revision or record an existing method-owner approval reference. The client reloads after success and requires a fresh read on an uncertain result. No migration or external operation.

- `bun --bun run build:server` and `bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed before changes (30.42s). The expanded PostgreSQL 18.6 test passed (37.52s). Checked staff roles, unknown engagement, missing CSRF, unchanged entries, wrong actor digest, independent approval, supersession, duplicate submission and stale author view after a decision. Arbitrary stages and blank references were refused. Readback excluded evidence reference text.
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed (38.70s, Bun 1.5.0 and pinned Node 26.15.0 for Playwright). Six Chromium journeys covered initial approval, renewal, preparing revision 3, pending review, recording independent approval for the manager's revision 4 and comparing against the last approved profile. Creation and approval panels fit at 390 and 1280 px. The manager wrote revision 4 via HTTP. Browser checks used the assigned Partner.
- Corrected the initial decoder syntax error and the component fixture's control lookup and change detection. All seven new tests passed, covering first entry, reconfirmation, wrong result version, invalid reads and recovery after 409 and 503. `bun --bun run test:ui` passed 2,625 tests in 260 files with two existing scrollTo warnings. `bun --bun run lint`, `bun --bun run verify:affected` and `bun --bun run verify:task -- T088` passed, including both production builds, 598 backend tests, schemas, OpenAPI, materiality persistence and lifecycle.

Revert the UI and staff endpoints together to remove workspace access. Retain every saved profile and approval. Coverage of legacy engagements without an activated profile, professional D03 adoption and post-managerial recovery remain open.

## 2026-12-21 — M2-07 earlier audit profiles

Base `5fa69374`. The governance lifecycle and reporting profile service now resolve a current activation or, for earlier audits only, a scoped issued letter backed by the original portal transition. The latter requires matching proposal, period, currency, independent clearance, settled advance and receipt. The profile editor and lifecycle recheck the source. The editor and plan explain activation changes. Migration `202612210002_legacy_reporting_profile` permits exactly one scoped source per revision and leaves existing decisions intact. No new route, permission or automatic approval.

- Baseline `bun --bun run build:server` and `bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed (27.56s). The expanded PostgreSQL fixture checks mismatched currency and receipt, missing and unknown letter references, independent decision, source replacement and renewed plan scope. Corrected the test to use the evidence evaluator for blockers and to expect renewal after recording a new reporting profile, including both changed sections when materiality also changes.
- `bun --bun run migration:rehearse` verified 108 → 318 migrations, replay, role provisioning and both restore points for two synthetic firms. `bun --bun run verify:task -- T088` passed contracts, OpenAPI, materiality persistence and lifecycle. `bun --bun run test:ui` passed 2,625 tests in 260 files with two DOM emulator scroll warnings.
- `bun --bun run lint`, `bun --bun run verify:affected` (both Angular builds, type checks, boundaries and 598 Bun tests) and `bun scripts/verify-ci-workflow.ts` passed. `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed in 44.66s with Bun 1.5.0 and pinned Node 26.15.0. Six automated Chromium scenarios covered opening and closing the earlier audit editor with empty fields and disabled submission, initial approval, renewal, draft entry, pending review, independent decision and comparison. Earlier audit writes were verified over authenticated HTTP.

Preserve both source keys and saved revisions on rollback. An older client expecting a non-null activation cannot safely read letter-backed revisions. Keep the compatible reader and stop new letter-backed entry if rollback is needed. D03 adoption, non-audit services and post-managerial recovery remain open.

## 2026-12-21 — M2-07 current plan at renewal

Base `ffbd9930`. The authorized Partner renewal projection in plan-approval.ts includes the current reviewed procedure count, trial balance publication or period mapping, staff names and roles and four milestone dates from the same lifecycle evaluation. The plan template and decoder share the initial approval presentation and validation. Changed sections remain visible. Older payloads can omit currentPlan. The summary does not reconstruct earlier staffing or dates. No migration, authorization, digest or command change. Revert the projection and display together to remove the additional information.

- `bun --bun run verify:affected` passed boundaries, type checks, both production Angular builds and 598 Bun tests. `bun --bun run lint`, `bun --bun run verify:task -- T088` (contracts, OpenAPI, PostgreSQL materiality and lifecycle), test and tool TypeScript checks and CI shard inventory passed. `bun --bun run test:ui` passed 2,626 tests across 260 files including malformed renewal details, with two DOM scroll warnings.
- Bun 1.5.0 with pinned Node 26.15.0 for automated Chromium. `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed six browser journeys and all 11 states on isolated PostgreSQL (59.99s). The fixture checks the Partner response and denial of renewal details to the reviewer. `RUN_PERIOD_PLAN_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/fee-payments-ui.integration.ts` passed (185.76s), including four browser journeys for period approval, scope and deliverable changes and renewal. Both source types showed the assigned team, procedure count and filing cutoff at approval and renewal.

Post-managerial recovery and professional service and reporting profile decisions remain open. No provider or production activity.

## 2026-12-21 — M2-07 managerial plan comparison

Base `d1b33b43`. In governance/lifecycle.ts, managerial approval now uses the same comparison as submission against the latest versioned Partner plan. It reuses the evaluated risk routing and retains the completion checks. No database, contract, new state or permission changes. Older engagements without a versioned approval keep the existing completion path.

- Baseline `bun --bun run build:server` and `bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed (28.33s). The newly added schedule revision produced a missing expected rejection before the fix. On isolated PostgreSQL 18.6, the expanded suite passed (36.23s). Preview and command reject a changed draft report date, service profile, amended letter and new fee link without a successful receipt. The manager returned each to fieldwork. The assigned Partner renewed the schedule and scope cases independently and the next evaluation reported an unchanged plan. The unmodified fixture advanced through all 11 states.
- `bun --bun run verify:task -- T088` passed contracts, OpenAPI, materiality and lifecycle including a new approved assessment with unchanged amounts. The gate reports the plan change alongside outstanding workprogram, SRM and confirmation checks. `bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-completion-gates-ui.integration.ts apps/api/tests/audit-completion-releases-bundles-ui.integration.ts` passed both suites.
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed six automated Chromium planning journeys and the lifecycle fixture (37.66s) before adding the final preview and renewal assertions. Managerial refusals were tested through the service. Bun 1.5.0, Node 26.15.0 for Playwright. `bun --bun run verify:affected` passed boundaries, type checks, production builds and 598 tests. Lint, CI inventory and parity traceability passed.

Reverting the lifecycle comparison reopens the stale approval path. Retain all historical approvals and rework decisions. Amendments after managerial approval remain a separate decision. No live acceptance claimed.

## 2026-12-21 — M2-07 staff return for rework

[Managerial rework evidence](../T028/handoff.md#2026-12-21--m2-07-staff-return-for-rework) covers the audit plan action, authenticated refusals and replay, retained hold and revised schedule through renewal and resubmission. Lint, tool and test type checks, CI inventory, traceability and `bun --bun run verify:task -- T088` passed. Later-stage recovery remains open.

## 2026-12-21 — M2-07 staff fieldwork submission

[Fieldwork submission](../T028/handoff.md#2026-12-21--m2-07-staff-fieldwork-submission) retained the return reason through renewal and rejected a superseded workprogram confirmation. `bun --bun run verify:task -- T088` passed contracts, materiality persistence and lifecycle checks. Later-stage recovery remains open.

## 2026-12-21 — M2-07 period workprogram submission

At baseline 48af1438, a period approval could start fieldwork but reporting still required a finalized legacy import. The reporting command now asks governance to replay the locked approval comparison for engagements without such an import. It requires the unchanged versioned decision, accepted dataset, materiality mapping and assessment. The existing import path, authorization, count checks, submission digest, schema and API contracts remain intact.

- Bun 1.5.0, disposable PostgreSQL 18.6, pinned Node 26.15.0 for Playwright. After `bun --bun run build:server`, `RUN_PERIOD_PLAN_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/fee-payments-ui.integration.ts` passed before (142.49s) and with expanded coverage (170.46s). Four Chromium journeys exercised approval, scope and deliverables amendments and Partner renewal. Node emitted module loader and colour warnings.
- The ordinary native planning fixture checked absent approval, matching assessment and changed period. The disposable browser database also exercised real procedure events and service submission. No finalized import existed. Amended terms blocked the write, stale catalog version failed after renewal, and version 1 matched the subsequent review gate's submission, assessment, dataset, mapping and approval. These submission checks ran through services, not browser clicks.
- `bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed the eleven-state import flow (23.08s). `bun --bun run verify:affected` passed boundaries, types, web and UI production builds and 598 Bun tests. `bun --bun run lint` and `bun --bun run verify:task -- T028` and `-- T088` passed including contracts. Revert the scoped code change for rollback. Later-stage recovery, professional scope and external acceptance remain open.

## 2026-12-21 — M2-07 currency at plan approval

At 2ee83e0a the canonical lifecycle reproduced an engagement currency change from QAR to USD with no changed plan sections before a reporting profile existed. The first test placement ran after profile approval and hit the separate scope check. Repeating before profile creation isolated the missing currency comparison. Synced unrelated budget work at 5be4582b.

The governance lifecycle records the engagement currency in new approvals and includes it in the scope digest. The staff plan and Partner review show this value separately from the validated trial balance currency. A missing approved reporting profile is explicit. No conversion is performed. The comparison uses only dimensions recorded by the previous decision. A currency change alone cannot be established retrospectively on a pre-change snapshot that never recorded currency.

- Bun 1.5.0, PostgreSQL 18.6, disposable canonical engagement. `bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` reproduced the failure and then passed with submission blocked on USD, the stale USD approval refused after a second change to EUR and a successful USD renewal in an isolated rolled-back transaction. The final browser run repeats these checks.
- `bun --bun run verify:task -- T088` passed contracts, OpenAPI, materiality persistence and lifecycle. `bun --bun run lint` and `bun --bun run verify:affected` passed types, boundaries, both production builds and 601 tests. `bun --bun run test:ui` passed 2,650 tests across 261 files. The simulated DOM warned about scrollTo.
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed the 11-state lifecycle and 18 automated Chromium journeys in 59.51s with the pinned Node 26.15.0 Playwright runner. At 390 and 1280 pixels the review displayed QAR as previous, USD as current and QAR for the trial balance. Submission was unavailable and the panel fit both widths. Node emitted module loader and colour warnings.

No migration, production or live provider change. Refresh pending approval previews after upgrade. Reverting the application would stop currency checks on new approvals. Retain the immutable evidence and assess any intervening scope changes before rollback. D03 and recovery after managerial approval remain open.

## 2026-12-21 — Current statutory schedule in the audit plan

At 75ee1871 the baseline canonical lifecycle passed but the new revision
assertion failed. The plan always returned null even after a schedule was
saved. The reference AuditPlanWorkspaceQuery.cs lines 75 and 159 include
the authorized statutory milestone result. Governance now uses the practice
reader inside the existing transaction. The standalone endpoint retains its
denial behavior. An absent or inaccessible schedule supplies no dates to the
composite plan. No schema, contract, editing permission or policy change.

Local verification on Bun 1.5.0 and disposable PostgreSQL 18.6 passed:

- `bun --bun run verify:task -- T088`, `bun scripts/run-bun-tests.ts --integration apps/api/tests/statutory-milestones-ui.integration.ts` and `bun --bun run test:ui --include=apps/ui/src/app/features/audit/plan.spec.ts` (65 component tests).
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` with pinned Node 26.15.0 for Playwright. All 11 lifecycle states and 19 automated Chromium journeys passed. The HTTP fixture checked the missing schedule, revision 1 and revision 2 with no preparer configuration authority. During rework the panel showed February 12 instead of February 10 and the April 30 cutoff. It fit at 390 and 1280 pixels. Node emitted loader and color warnings.
- `bun --bun run lint`, `bun --bun run verify:affected` (both production builds, type checks and 615 tests), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts`.

Rollback hides the panel data again without changing saved revisions. D03,
post-managerial amendment recovery and external acceptance remain open.

## 2026-12-21 — Receipted proposal service

Baseline `39bc2659`, synchronized with `04db4f1b`. The earlier proposal path displayed a generic audit route and revision. The commercial facade now returns the accepted service and issue time from the unique scoped letter at that revision. Governance includes this projection on initial approval and renewal only when the Partner has current firm-wide commercial access. The Angular plan decodes bounded text, displays the service separately from any subsequent accepted terms and renders the date in UTC. No fee, letter body, receipt or provider data added. No migration, change to approval evidence or new permission. Revert the projection and display together to restore the previous view.

- Bun 1.5.0, disposable PostgreSQL. `bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed the baseline in 39.00s. The new assertion failed on the missing field. The implementation passed in 45.05s, covering the initial and renewed plan, planning-only access, client-limited access, firm-wide access, revocation and unchanged plan digest.
- `bun --bun run verify:task -- T088` passed server build, contract verification, materiality persistence and lifecycle tests. `bun --bun run test:ui --include=apps/ui/src/app/features/audit/plan.spec.ts` passed 67 tests including literal rendering and invalid response rejection. `bun --bun run lint`, `bun --bun run verify:affected` (both builds, type checks, 617 Bun tests), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed in 70.27s with Node 26.15.0 for Playwright via `AUDITSPHERE_NODE_BIN`. All 19 automated Chromium journeys and 11 states passed. At 390 and 1280 pixels the initial review showed the service from a 200-character fixture and the letter issue date without panel overflow. The renewal after revocation showed the revision without the protected details. This is local evidence only. Post-managerial recovery and D03 professional scope remain open.
- Final lint and the non-browser canonical state suite passed again with the 200-character service (27.45s for the suite).

## 2026-12-21 — Completion plan comparison

Base `f087ffd1`, synchronized with `3467a561`. M2-07 requires impact review after changes to an approved plan. Governance now compares the latest versioned plan through the same section comparison used at submission and managerial review. Reporting rechecks before a new opinion, signature approval, release candidate or delivery. The completion workspace flags a stale plan without returning the underlying proposal. Successful authorization and release transitions record the plan approval ID. Existing authorized signature and release retries retain their original result. No schema, permission or lifecycle edge changed. Earlier engagements without versioned plan evidence keep their existing gates.

- Bun 1.5.0 and disposable PostgreSQL. `bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed at baseline in 36.34s. Adding the late scope change reproduced a missing expected rejection at opinion recording. After the command changes the suite passed in 41.09s including scope drift before signing and release, idempotent receipt recovery, blocked lifecycle transitions and all eleven normal states.
- `bun --bun run verify:task -- T088` and `bun --bun run verify:task -- T028` passed materiality persistence, lifecycle, API contracts and server builds. `bun --bun run lint`, `bun --bun run verify:affected` (type checking, both production builds and 617 Bun tests), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-completion-gates-ui.integration.ts apps/api/tests/audit-completion-releases-bundles-ui.integration.ts apps/api/tests/audit-release-archive-ui.integration.ts apps/api/tests/acceptance-reporting-profiles-freeze-ui.integration.ts tests/compliance-archive-deadline.integration.ts` passed all five suites. They include ordinary release candidate creation, bundle issuance, archive recovery and deadlines. The scoped drift fixture tests the final delivery write directly, without a separate financial-package candidate.
- `bun --bun run test:ui --include=apps/ui/src/app/features/audit/completion.spec.ts` passed 54 tests. `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` with Node 26.15.0 for Playwright via `AUDITSPHERE_NODE_BIN` passed all 20 automated Chromium journeys and 11 states in 74.34s. The Partner saw the stale plan and blocked opinion and bundle controls at completion, with no observed console or response errors. The warning fit at 390 and 1280 pixels. Both successful transitions retained the reviewed plan reference.

The approved return to fieldwork is from managerial review only. Who may reopen work later, which approvals must be repeated and how a signed report must be superseded remain owner decisions. Do not change the stored state or overwrite signed artifacts to work around the block. Reverting this safeguard reopens the stale-plan path. Preserve approval history and suspend affected releases if a rollback is necessary. No provider or production operation was performed.

## 2026-12-21 · Pinned workprogram at Partner review

M2-05 and M2-07 on main from `af026884`. The original review displayed a count of completed planning procedures without identifying the adopted programme or the firm versions used. The baseline canonical PostgreSQL test and 67 Angular plan tests passed. New assertions reproduced the missing catalogue code and acceptance of inconsistent references.

Fieldwork `workprogram-readiness.ts` and `public.ts` project the adopted catalogue and per-version links from the ordered procedure rows. Governance `lifecycle.ts` and `plan-approval.ts` return this evidence for Partner approval and renewal. The audit plan view and decoder display it and reject malformed or inconsistent counts, digests or duplicate version IDs. Existing snapshots, commands and permissions remain unchanged. No migration or new dependency. Release the API before the UI, and revert the UI first if rolling back.

- `bun --bun run test:ui --include=apps/ui/src/app/features/audit/plan.spec.ts` passed 68 tests. The initial and renewal paths include the no-library case and invalid counts.
- `bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed on disposable PostgreSQL 18.6 in 70.49s. A single linked procedure and a 102-row published template kept distinct version IDs despite matching digests. Both were present after revocation of library access, without source wording. The reviewer received no Partner approval action.
- Bun 1.5.0 lint, verify:affected (617 Bun tests and both Angular builds), contracts:check, traceability and CI workflow verification passed.
- `bun --bun run verify:task -- T088` passed the server build, contracts, materiality persistence and lifecycle tests.
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed in 125.96s with pinned Node 26.15.0 for the Playwright runner. Twenty local Chromium journeys included expanding the catalogue details for sign-off and renewal, checking one and two linked procedures on separate versions, absence of restricted text and 390/1280 px panel fit.
- `RUN_PERIOD_PLAN_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/fee-payments-ui.integration.ts` passed in 196.41s including four Chromium journeys on the restored reporting-period fixture. Initial approval and amendment renewal showed the adopted programme. The application checks used synthetic local services. No live workspace, post-managerial reopening rule or D03 approval is established by these tests.

## 2026-12-22 · Completion gate explanations

At 62e6242d the 11-state lifecycle suite and 54 completion tests passed.
A new scope-change assertion reproduced a generic message at Partner
approval. The component test reproduced the missing explanation in the
gate row. Governance now names only the sections in the existing comparison.
An incomplete comparison gives a verification warning without attributing a
change to any section. Angular decodes the existing nullable detail and
renders it as text next to the corresponding gate. Missing details from
earlier payloads remain supported.

- `bun --bun run test:ui --include=apps/ui/src/app/features/audit/completion.spec.ts` passed 55 tests, including literal markup and a gate with no explanation.
- `bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed on disposable PostgreSQL 18.6. Scope and milestone changes appeared together. An amendment invalidating accepted terms removed the partial list. Approval and delivery gates agreed with the signing warning without disclosing the new service profile value. Refused commands left no receipt or transition.
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed 20 automated Chromium journeys with AUDITSPHERE_NODE_BIN set to pinned Node 26.15.0. At 390 and 1280 pixels the stale row explained scope impact without disclosing the amended value. Opinion recording and bundle assembly stayed disabled.
- `bun --bun run verify:task -- T088` and `bun --bun run verify:task -- T028` passed materiality, lifecycle and API contract checks.

No schema, permissions, command or approval changes. Reverting the message and
display restores generic explanations. The approved return remains limited to
managerial review. Later reopening authority, repeated approvals, signed report
supersession and D03 profile scope still require owner decisions.

Bun 1.5.0 lint, verify:affected (both Angular builds, type checks and
625 Bun tests), contracts:check, traceability and CI workflow checks passed.
`bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-completion-gates-ui.integration.ts apps/api/tests/audit-completion-releases-bundles-ui.integration.ts apps/api/tests/audit-release-archive-ui.integration.ts apps/api/tests/acceptance-reporting-profiles-freeze-ui.integration.ts tests/compliance-archive-deadline.integration.ts` passed all five suites.

## 2026-12-22 · M2-07 · Issued-letter portal mandate

Base 2e0e047b, Bun 1.5.0, disposable PostgreSQL 18.6. The original canonical test passed in 36.02 s. Replacing only the recorded advance receipt in a later portal transition left the initial fieldwork preview unblocked before a reporting profile existed. Governance now compares current evidence with the latest portal activation using the same five references as the earlier reporting profile path. It never rewrites an approval or selects an older activation to satisfy the check.

`bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed in 35.75 s after the expanded test. Each changed proposal reference, clearance, invoice or receipt withheld the preview and digest. The locked fieldwork command rejected the stale review without a receipt or start transition. After approval, incomplete evidence blocked renewal, fieldwork submission, managerial approval and the completion check. The fixture rolled back each synthetic history and completed the valid 11-state workflow.

No migration, role, contract or currency policy change. Reverting the comparison restores the earlier gap. An incomplete historic activation needs evidence review. No later-stage reopening authority, signed-report replacement or non-audit methodology was assumed.

- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed with the pinned Node 26.15.0 Playwright runner (20 Chromium journeys in the 105.60 s integration run). The new inconsistent evidence checks run in PostgreSQL. Browser coverage exercises the normal approval, change, rework and signing workflows.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-completion-gates-ui.integration.ts apps/api/tests/audit-completion-releases-bundles-ui.integration.ts apps/api/tests/audit-release-archive-ui.integration.ts apps/api/tests/acceptance-reporting-profiles-freeze-ui.integration.ts tests/compliance-archive-deadline.integration.ts` passed all five suites.
- `bun --bun run verify:task -- T088`, `bun --bun run verify:task -- T028`, `bun --bun run verify:affected` (626 unit tests and both Angular builds), `bun --bun run contracts:check`, `bun --bun run lint`, `bun --bun tsc -p tsconfig.tests.json --noEmit`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.

## 2026-12-22 · M2-07 · Fee agreement currency

At 73aeb4ef, the disposable canonical fixture inserted a USD 50,000 agreement for a QAR 50,000 accepted quotation with the same proposal and quotation IDs. Billing rejected the terms. The fieldwork evaluation returned no blocker. The regression failed at START_FIELDWORK in 32.86 s. The transaction was rolled back.

Commercial letter evidence now uses the same Prisma Decimal and currency comparison as billing when an agreement exists. The existing letter and quotation reads supply the fields. No fee, currency, conversion rate or additional client data enters the planning response. No change to schema, transport, invoicing policy, historical approvals or authority. Inspect inconsistent retained terms before proceeding. Reverting this check would permit the discrepancy again.

After the server build on Bun 1.5.0, `bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts apps/api/tests/engagement-letter-terms-ui.integration.ts` passed on isolated PostgreSQL 18.6 (44.36 s and 22.58 s). The mismatch produced CLIENT_ACCEPTANCE_STALE without a plan digest or approval for start, renewal, submission and managerial review. The completion guard required impact review. The matching QAR agreement still produced a terms change for review, and the valid workflow reached archive. The signed PDF acceptance and agreement ownership cases passed.

The T088 recipe now includes both regression suites. `RUN_PLAN_RENEWAL_BROWSER=1 bun --bun run verify:task -- T088` passed materiality, lifecycle, signed letter and canonical state checks with 20 automated Chromium journeys using the Node 26.15.0 Playwright fallback. The currency discrepancy was exercised in PostgreSQL. The browser covered ordinary approval, rework and late plan changes. `bun scripts/run-bun-tests.ts --integration apps/api/tests/billing-fee-invoices-ui.integration.ts` passed in 12.71 s. Lint, verify:affected (637 unit tests, both Angular builds and type checks), contracts:check, traceability and workflow checks passed. D03, late reopening authority and external acceptance remain open.

## 2026-12-22 — Planning advance split

At `eb498a5`, a disposable PostgreSQL transaction linked the approved QAR 50,000 quotation to an agreement with a 49.9999% advance. The schema permits the percentage. The existing activation check requires exactly 50%, yet START_FIELDWORK returned no blocker. The regression failed in 18.08 s and the transaction rolled back.

Planning now compares the stored Prisma Decimal with the 50% used for agreement creation and activation. The existing scoped query reads the percentage. No additional commercial data leaves the service. A different split requires reconciliation. Do not rewrite a retained agreement or apply a new billing rule. Reverting the guard would allow the discrepancy again.

After rebuilding, the canonical state integration passed in 24.16 s. Advances of 49.9999% and 50.0001%, plus the existing currency mismatch, each produced CLIENT_ACCEPTANCE_STALE without a plan digest or approval at start, renewal, submission and managerial review. Completion required impact review. A matching 50% agreement still allowed review of the changed mandate. The fee agreement integration passed in 7.84 s. These are isolated database checks. Professional scope under D03 and recovery beyond managerial review remain open.

Lint, verify:affected (641 unit tests, type checks and both Angular builds), contracts:check, traceability and CI workflow validation passed. The T088 integrations passed individually with the same build. Materiality persistence and lifecycle passed in 11.40 s and 12.30 s. With RUN_PLAN_RENEWAL_BROWSER=1 and the pinned Node 26.15.0 Playwright fallback, the canonical fixture passed all 11 states and 20 automated Chromium journeys in 70.85 s. The payment and signed-letter integrations passed in 143.80 s and 10.14 s. Browser journeys exercised normal planning and renewal. The percentage mismatch was tested directly in PostgreSQL.

## Billing and planning advance agreement

At 43cdd5d the canonical PostgreSQL regression failed in 10.56 s. The
billing terms check accepted a 49.9999% advance even though the planning
gate rejected the same agreement. The shared quotation comparison now
uses Prisma Decimal equality against DEFAULT_ADVANCE_PERCENT for both.
This uses the existing agreement fields and changes no stored agreement,
invoice, milestone or D01 release policy.

The canonical regression rejects 49.9999%, 50.0001% and a different
currency, and accepts the matching 50% agreement. It exercises the
billing predicate and planning lifecycle inside rolled-back fixture
transactions. The regression does not issue an invalid invoice.
RUN_PLAN_RENEWAL_BROWSER=1 with T088 passed (canonical suite 58.51 s).
T147 passed receivables and billing. RUN_PERIOD_PLAN_BROWSER=1 with
fee-payments-ui.integration.ts passed in 146.48 s including four browser
runs. Reverting this change would restore inconsistent acceptance.

## Fee milestone reconciliation

At f2bc262 a rolled-back PostgreSQL test accepted a QAR 50,000 agreement
with 50% terms but milestones of 24,999.999999 and 25,000.000001. The
new assertion failed in 10.59 s. The planning and billing checks now
compare both scheduled amounts against the creation rule. Calculate the
advance once with half-even rounding to two places and subtract it from
the agreed fee to retain the full balance precision. Activation checks
the same pair before treating the advance as paid.

Preserve the prior terms-only check when no milestones exist. That
case cannot establish payment. A partial schedule, a shifted split with
the correct total, or an incorrect residual now fails. No invoice,
agreement or payment is rewritten. Reverting the comparison reopens
the mismatch. The D01 publication gate is unchanged.

The fee-split unit test covers both half-cent directions and six-place
remainders. The canonical fixture checks both loaded and separately
queried schedules, planning refusal and absence of an approval digest.
T088 and T147 passed. The fee-payments fixture with RUN_ACTIVATION_BROWSER
and RUN_PERIOD_PLAN_BROWSER both set to 1 passed in 154.18 s including
five Chromium scenarios.

The natural readiness captures differed at rounded edges (10 pixels
at 390 px and 49 at 1440 px in the first run). Both builds placed the
panel at the same viewport coordinates, but document offsets differed
by 104 and 52 pixels respectively. Following intake.live.ts the test
retains natural captures and gives both panels a temporary independent
paint layer, verifies unchanged bounds, compares exact PNGs and restores
the original style. Both paired comparisons passed without pixel masks
or tolerances. The original unaligned PNGs were not identical.

## 2026-12-23 · R23-D04 sample tolerable misstatement

The adopted rule is `R23-D04` in the [decision register](../../decisions/register.json).
The planning and fieldwork terminology is recorded in the
[C20 evidence](../C20/materiality-finance-controls-2026-12-20.md#r23-d04-planning-terminology).
This change adds the materiality service messages, the `apps/web` materiality
list and the sample rule.

- Every new account-balance and ledger cut-off sample states a tolerable
  misstatement. PostgreSQL refuses a missing or zero value and any value above
  the performance materiality of the assessment the population was planned
  under (`202612230006_sample_tolerable_misstatement`).
- Request change: both sampling commands now require `tolerableMisstatement`
  as a fixed six-decimal string. Earlier selections are unchanged and show none.
- The bands, the 50–75% and 3–5% ranges and the ±5% rounding rule are unchanged.

Open: the planning screen offers no profit-before-tax normalisation. The
materiality service API accepts recorded one-off adjustments naming a second
person with materiality approval authority, but that person takes no action of
their own on the adjustment. The `apps/web` sampling form records a note only.
The sampling screens have no browser run in this change.

Rollback: revert the commit and restore the two preview functions from
migrations `202612170174` and `202612170183`.

### D04 sampling browser verification

On top of `af90fd3`, the combined local PostgreSQL and Chromium run passed with

```sh
RUN_NATIVE_TB_SAMPLING_BROWSER=1 RUN_NATIVE_GL_CUTOFF_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/fee-payments-ui.integration.ts
```

The trial balance preview distinguished a 100000.000000 selection threshold
from 1.000000 tolerable misstatement. Recovery of the original receipt retained
the latter amount. The independent ledger reviewer saw 1.000000 on the
selection before approval. The first combined run reached HTTP 429 during a
later review-note request. A separate rate-limited listener for the ledger
browser journey resolved the fixture contention. The negative sample checks
reject unexpected HTTP errors. See [partner review](../C20/materiality-finance-controls-2026-12-20.md#r23-d04-partner-review-of-profit-adjustments)
for published balance adjustments.

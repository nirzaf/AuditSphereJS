# C17 · Workpaper records linked from C13

## 2026-12-15 · Retained workpaper inspection

Target main f325fac852283c1a932492e21dd7ec148b25fde6 and read-only source master 6213c33cc9b7ce82fc17ce6837830517d51fb7c6. Traced AuditRecordQueries.WorkpaperAsync, AuditPlanningService.LoadWorkpaperDraftAsync and WorkpaperCommandWorkspace.DraftView.

GET /api/ui/audit/workpapers/{id} reads immutable content and only the caller's retained draft. An active draft reports TARGET_CHANGED if the current paper revision, client input generation or retained policy generation differs. Non-active drafts fall back to shared content. Existing IDs without content fail closed. The local mapping requires staff membership, engagement read and fieldwork write or finalize capability. Equivalence to the source role set and publication locks remains open.

Migration 055 adds two owner-loaded tables with API SELECT only. The parent procedure determines the engagement. Preserve both tables on application rollback. The previous service cannot serve the new endpoint. No conversion of historical client data was performed.

The policy generation and physical locations are retained snapshots. Live firm policy invalidation, movement tracking, native procedure creation, draft save/discard, submission, command state, receipt recovery, workpaper UI and independent .NET execution remain open. The accounting browser comparisons use one NestJS service for both Angular builds.

## Synthetic verification on macOS arm64 with Bun 1.4.5

- `bun scripts/parity/rehearse-upgrade.ts` passed 108 to 146 migrations, replay, role checks and isolated restore of two synthetic firms.
- `bun --bun run build:server` and `RUN_INTAKE_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts` passed in the final run (integration 76.71 s). The API returned ordered 64-bit revisions, electronic and physical references, stale private work and clean reviewer fallback. Revoked rights, missing content, another engagement and attempted deletion were rejected. Four accounting browser journeys passed. The first run exposed a race between receipt visibility and the intercepted POST. The test now waits for the simulated network failure before checking the captured request ID.
- Tracked snapshot excluding the untracked skill directory passed `bun --bun run verify:affected` (296 tests and both Angular builds), `bun --bun run lint` after matrix regeneration, `bun --bun run contracts:check` and `bun scripts/verify-ci-workflow.ts`.

## 2026-12-15 · Native workpaper command workspace

Started from target main 9b675ae260805825bcaf01e57f792c1832f7affd and source master 6213c33cc9b7ce82fc17ce6837830517d51fb7c6. Compared WorkpaperCommandWorkspace, WorkpaperCommandContracts and AuditPlanningService.Workpapers. The Angular command client uses state, prepare-save, preview, actions, receipts and recover. The separate legacy draft, discard and submit adapters remain open.

Migration 056 adds an append-only command history with one submission per paper and a unique firm, actor and request identity. The API has SELECT and INSERT. The server serializes publication on the scoped engagement and client, validates the session and grant, and records the command, before and after snapshots, original receipt and audit reference in the same transaction. Shared reads include only the submitted content and the caller's own draft. A discarded draft can restart with expected revision zero while the stored revision continues to increase.

The source updates its linked procedure during submission. The target retains immutable procedure metadata and records the procedure ID and new paper revision in the event. Native procedure advancement, subsequent independent procedure review, firm policy changes, source freeze equivalence, conversion of historical commands and byte comparison of hashes against a running .NET service remain open. Existing fieldwork capability, phase and engagement hold checks govern writes. Keep the command history on rollback and stop workpaper writes until the prior reader can reconcile drafts and frozen submissions. An older reader alone would show stale content.

### Verification on synthetic data, macOS arm64 and Bun 1.4.5

- `bun scripts/parity/rehearse-upgrade.ts` passed 108 to 147 migrations, replay, grants and isolated two-firm restore.
- `bun --bun run build:server` and `RUN_INTAKE_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts` passed (80.01 s integration). Concurrent identical saves returned one receipt. The test rejected changed content, stale saves, incorrect acknowledgement, missing assent, submission during a hold and history deletion. It verified other-actor isolation, discard, restart, submission replay and original receipt recovery after later changes.
- All five automated Chromium journeys passed. The first two workpaper runs failed on post-submit reload, with HTTP 429 responses on the shared test server. The final run used a dedicated local NestJS listener with unchanged security. The working panel matched byte-for-byte at 390 and 1440 pixels. The reference Angular build autosaved, the target build reloaded and submitted after assent, and both reloaded a single frozen revision 9007199254740994 with the exact conclusion. Both frontends used NestJS. This does not compare independent backend behavior.
- Angular decoder imports in the backend test conflicted with NodeNext resolution. Exercised those decoders through the real browser instead. `bun --bun run test:ui --include='**/workpaper*.spec.ts'` passed 68 tests. A tracked snapshot excluding untracked skills passed `bun --bun run verify:affected` (296 Bun tests and both Angular builds), `bun --bun run lint`, `bun --bun run contracts:check` and `bun scripts/verify-ci-workflow.ts`.

## 2026-12-15 · Opening a procedure workpaper and advancing its status

Target main 1ec6668414c58bba6e7e15c0306af8259998e3ff against source master 6213c33cc9b7ce82fc17ce6837830517d51fb7c6. Traced AuditProgramService.GetOrCreateWorkpaperAsync, AuditPlanningService.SubmitWorkpaperCoreAsync and the two explicit direct-write refusals in UiEndpoints.Fieldwork.cs.

Migration 057 adds a read-only retained effective definition and a security-invoker CurrentAuditProcedure view. The local API role gains INSERT on RetainedWorkpaper and RetainedWorkpaperContent for native creation. Definitions, imported procedures and retained results stay read-only. Creation locks the scoped engagement, rechecks authority and records creation in the same transaction. Applicable planned procedures enter IN_PROGRESS. The view reads the frozen SUBMIT revision as a PostgreSQL bigint and reports SUBMITTED without editing the imported row. The accounting queue, inspection, candidate selection and workpaper command state now consult this view. Old review hashes are preserved when there is no native submission.

An explicit direct write to either legacy result route returns request.invalid, as required by the source. Native procedure result commands, independent reviews, programme adoption, loading verified definitions from real historical records, current policy invalidation and attachment synchronization remain open. This implementation refuses creation on missing controlled definitions or incomplete existing records. The test fixture provisions effective definitions directly. Before downgrading, stop workpaper writes, preserve the new tables and reconcile status and permissions. Earlier code does not project native procedure advancement.

### Verification on macOS arm64 with Bun 1.4.5

- `bun scripts/parity/rehearse-upgrade.ts` passed 108 to 148 migrations, replay, privilege checks and an isolated two-firm restore.
- `bun --bun run build:server` and `RUN_INTAKE_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts` passed (final integration 85.64 s). Two simultaneous opens returned one ID and one audit event. Tested scope denial, hold, missing definition, effective wording, both legacy refusals, native creation through frozen revision 2, reopening, exact 9007199254740994 advancement on a separate paper and exclusion of an unrelated retained result at the same revision.
- All five automated Chromium journeys passed on the final run. The browser exercises the existing editor against NestJS, while the new opening route was exercised through HTTP. One intermediate comparison of the journal reversal at 1440 pixels differed at nine table-corner pixels by one level per affected channel. The harness now waits two animation frames after scrolling before capturing. Byte equality remains required. The successful rerun cannot establish that the timing issue will never recur.
- Tracked snapshot excluding untracked skills passed `bun --bun run verify:affected` (296 tests and both Angular builds), `bun --bun run lint`, `bun --bun run contracts:check` and `bun scripts/verify-ci-workflow.ts`. The focused `bun --bun run test:ui --include='**/workpaper*.spec.ts' --include='**/audit/plan.spec.ts'` passed 94 tests. No independent .NET runtime or deployment was exercised.

## 2026-12-16 · Planning procedure and paper reads

[Planning checks](../T086/handoff.md) exercised the current procedure association before and after opening a paper, the IN_PROGRESS transition, lossless revision 9007199254740993, unrelated paper exclusion, draft privacy and 403 after revocation. The retained definitions feed the plan. Full program selection, result decisions and completion parity remain open.

## 2026-12-16 · Reviewed procedure risk links

Base 839dff557ee7f01320c42a4b5e4343489cbd2e35 on main and read-only master a4bbafa0c5ab2568253fb2d74de1727f8c56166a, both dated 16 December in Qatar. Compared AuditPlanningCommandWorkspace.cs, AuditProgramService.LinkRiskAsync and the fieldwork selector. The reference replaces the procedure risk ID. The target retains the imported procedure and appends a scoped link revision, including explicit unlink. No existing imported link data was inferred. Imported link migration remains open.

Governance authorizes FIELDWORK_WRITE and ENGAGEMENT_READ through the staff planning flow. Fieldwork reads the effective procedure status and exact result revision under the engagement lock. The basis includes the link revision to reject stale previews even after a link is removed. Migration 202612160063_procedure_risk permits the action, enforces same-engagement identified risk, contiguous revisions and immutable rows. The new history, audit event and receipt commit together. Roll back application readers and writers together, retain the new table and history and reconcile links before resuming prior readers.

The fieldwork endpoint marks its retained subset explicitly. Angular displays the source risk control on the audit-fieldwork route and loads identified choices from the plan. The full source workspace remains separate. No complete programme, independent review, sampling or pixel equivalence claim.

Local macOS arm64, Bun 1.4.5, disposable synthetic data, pinned Playwright runner:

- `bun --bun run db:generate` and `bun scripts/parity/rehearse-upgrade.ts` passed 108 to 154 migrations, replay, API grants and isolated two-firm restore.
- `bun --bun run verify:task -- T087` passed. `bun --bun run test:ui --include='**/audit/plan.spec.ts' --include='**/audit/fieldwork.spec.ts' --include='**/audit/planning-command-state.spec.ts'` passed 116 tests after restoring the full resource shape. Receipt tests reject changed result revision or status.
- `bun --bun run build:server`, `bun --bun run ng build ui` and `RUN_PLANNING_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts` passed. Final integration took 35.55 s. The API rejected missing authority, foreign procedures and stale previews. PostgreSQL rejected a cross-engagement link. Concurrent identical submissions produced one revision and receipt. Retrieval after unlink returned the original receipt. Four Chromium journeys passed. The fourth linked, replaced and unlinked a risk with reviewed confirmation and reload. Screenshots and control bounds checked at 390 and 1440 px. Earlier HTTP 429 during synthetic sign-in led to independent rate-limited browser test applications. No production limits changed.
- Tracked snapshot excluding existing untracked .agents passed `bun --bun run verify:affected` (316 tests and both Angular builds), `bun --bun run lint`, `bun --bun run contracts:check`, `bun scripts/verify-ci-workflow.ts` and `bun audit` (992 packages, no findings).

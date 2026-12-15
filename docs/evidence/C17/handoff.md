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

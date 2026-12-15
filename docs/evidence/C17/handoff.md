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

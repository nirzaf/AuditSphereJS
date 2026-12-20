# AC-48 pinned draft exports, 2026-12-20

Base 927f7bf8. The UI prepares PDF, Word or Excel bytes without waiting for publication. Check progress reads the exact job state. Save and download retains the artifact through the existing authenticated endpoint. The server records STATEMENT_RENDER_QUEUED once per job. Existing saved downloads and direct callers retain their prior behavior.

Cancel export discards the current browser's intent to publish. There is no automatic save, including when preparation returns after cancellation. The worker can finish the shared render. Canceling cannot withdraw an existing artifact, erase audit records or cancel another user's save. Changing package or staff session clears the selection. No migration or permission grant is needed.

## Checks

- `bun --bun run verify:affected` passed with server and Angular builds, type checks and 569 Bun tests. Lint, contract schemas and OpenAPI checks passed.
- `bun --bun run test:ui --include='**/accounting/presentation.spec.ts'` passed 11 tests including late responses, session changes and explicit save.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts` exercises role-restricted PostgreSQL and a separate worker process. It checks invalid formats and job links, cross-scope refusal, shared render reuse, single publication, prepared Office files without artifacts and retained file hashes.

The separate [2,500-line renderer test](ac48-statement-size.md) uses a larger snapshot than the API workflow. End-to-end staging capacity, candidate promotion and composition cancellation, and provider alert delivery remain outside this evidence.

The integration suite also passed with RUN_STATEMENT_PREPARE_BROWSER=1 and pinned Node 26.15.0 for Playwright (81.26 seconds total). Three Chromium runs against the same disposable fixture checked XLSX progress and cancellation at 1440 px, cancellation when ready at 390 px, then reopening and explicitly saving at 390 px. The first two observed zero publication requests. The last observed exactly one, verified the downloaded ZIP signature and found the saved download action. PostgreSQL assertions confirmed the saved artifact and audit counts.

## Candidate promotion and composition, 2026-12-20

Base ef691d24. Staff can check candidate PDF preparation and cancel before promotion. Confirmation sends the render ID. An old approval cannot authorize a later successor. Composition preparation checks PDF, Word and Excel in order and allows cancellation before sealing. Canceling leaves unpublished shared work reusable. The direct API still supports existing callers.

The focused Angular suite passed 13 tests. The period intake integration suite with RUN_CANDIDATE_BROWSER=1 passed in 81.83 seconds using PostgreSQL 18.6, the worker and Playwright Chromium under pinned Node 26.15.0. It exercised a pending render, withdrawal of independent approval, stale render rejection, cancellation and reload before promotion, PDF retrieval, cancellation and reload before sealing, explicit confirmation and formal management acknowledgement. It also checked the review queue and later access denials.

The first browser run matched two management approval rows. The revised assertion distinguishes the earlier figures-only decision from the composition-specific offline evidence and verifies both after reload. Initial combined runs also hit the loopback request limit. The additional preparation and browser checks now use their own secured listener with the same database and existing rate policy. Contract and OpenAPI checks passed. The larger statement and external staging limits above still apply.

The separate API-only run passed in 76.54 seconds, including concurrent promotion and sealing with one candidate artifact and one composition audit event. Lint, verify:affected (569 tests), traceability and CI inventory passed.

# AC-48 pinned draft exports, 2026-12-20

Base 927f7bf8. The UI prepares PDF, Word or Excel bytes without waiting for publication. Check progress reads the exact job state. Save and download retains the artifact through the existing authenticated endpoint. The server records STATEMENT_RENDER_QUEUED once per job. Existing saved downloads and direct callers retain their prior behavior.

Cancel export discards the current browser's intent to publish. There is no automatic save, including when preparation returns after cancellation. The worker can finish the shared render. Canceling cannot withdraw an existing artifact, erase audit records or cancel another user's save. Changing package or staff session clears the selection. No migration or permission grant is needed.

## Checks

- `bun --bun run verify:affected` passed with server and Angular builds, type checks and 569 Bun tests. Lint, contract schemas and OpenAPI checks passed.
- `bun --bun run test:ui --include='**/accounting/presentation.spec.ts'` passed 11 tests including late responses, session changes and explicit save.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts` exercises role-restricted PostgreSQL and a separate worker process. It checks invalid formats and job links, cross-scope refusal, shared render reuse, single publication, prepared Office files without artifacts and retained file hashes.

The separate [2,500-line renderer test](ac48-statement-size.md) uses a larger snapshot than the API workflow. End-to-end staging capacity, candidate promotion and composition cancellation, and provider alert delivery remain outside this evidence.

The integration suite also passed with RUN_STATEMENT_PREPARE_BROWSER=1 and pinned Node 26.15.0 for Playwright (81.26 seconds total). Three Chromium runs against the same disposable fixture checked XLSX progress and cancellation at 1440 px, cancellation when ready at 390 px, then reopening and explicitly saving at 390 px. The first two observed zero publication requests. The last observed exactly one, verified the downloaded ZIP signature and found the saved download action. PostgreSQL assertions confirmed the saved artifact and audit counts.

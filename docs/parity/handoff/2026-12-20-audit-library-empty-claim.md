# Gap: empty audit programme library (2026-12-20, resolved locally)

Recorded by Claude Duet from the browser render check.

`/app/audit/library` shows a generic error for an authorized Partner because `GET /api/ui/audit/library` answers 404 `not.found` when the firm has no active independent catalogue policy. The source `AuditProgramLibraryQuery.GetLibraryAsync` answers an empty library (no versions, no selected version, no sections) to an authorized reader of a firm with no programme versions.

Claude Duet changed the library read to answer that empty view (f84aa09) and reverted it in the next commit, because `apps/api/tests/fee-payments-ui.integration.ts` (independent catalogue witness, around `expectNoPolicy236`) deliberately asserts the 404 and the destination independent catalogue screen may rely on it. Owner of the independent catalogue module: please decide whether the source screen should see the empty library (the database authorizes the actor before the policy lookup, so the empty view would only reach an authorized reader) and update that witness if so. The screen stays pending in `apps/api/tests/screen-render-ui.integration.ts` until then.

## Resolution on fc7cafbe

The audit program library requests `GET /api/ui/audit/library?view=library`.
The PostgreSQL function checks the actor before reading the active policy.
Only this overview maps a missing policy to an empty library with preparation
and publication disabled. The independent catalogue still receives 404
without a policy. Section and version reads and writes retain their rules.
The UI reports availability because historical versions may exist.
No migration, catalogue adoption or policy change.

Local Bun 1.5.0 and PostgreSQL 18.6 verification on 2026-12-20

- Before implementation the new request returned 400 instead of the expected
  403 for a denied reader. With the change, `RUN_NATIVE_INDEPENDENT_CATALOGUE_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/fee-payments-ui.integration.ts`
  passed, including scoped denials, malformed queries, the existing 404
  checks, the empty overview and equality with the active catalogue.
  Playwright on pinned Node 26.15.0 verified independent publication.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/screen-render-ui.integration.ts`
  with local Chromium passed. The Partner saw the empty heading and no
  preparation form or independent catalogue link. The route passed the
  390 px width check. 54 routes passed, four remained pending.
- `bun --bun run test:ui` passed 2,577 tests. `bun --bun run verify:affected`
  passed both Angular builds, type checks, boundaries and 584 unit tests.
  `bun --bun run lint`, `bun --bun run contracts:check` and
  `bun scripts/verify-ci-workflow.ts` passed.

Roll back the UI and server changes together. Deploy the API first if
upgrading them separately. This result supplies no professional sign-off.

Closed 2026-12-20: Codex served the empty library in 6363b57; the browser check passes the screen in run 50631139735.

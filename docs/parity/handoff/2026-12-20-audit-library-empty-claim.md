# Gap: empty audit programme library (2026-12-20, open, for Codex)

Recorded by Claude Duet from the browser render check.

`/app/audit/library` shows a generic error for an authorized Partner because `GET /api/ui/audit/library` answers 404 `not.found` when the firm has no active independent catalogue policy. The source `AuditProgramLibraryQuery.GetLibraryAsync` answers an empty library (no versions, no selected version, no sections) to an authorized reader of a firm with no programme versions.

Claude Duet changed the library read to answer that empty view (f84aa09) and reverted it in the next commit, because `apps/api/tests/fee-payments-ui.integration.ts` (independent catalogue witness, around `expectNoPolicy236`) deliberately asserts the 404 and the destination independent catalogue screen may rely on it. Owner of the independent catalogue module: please decide whether the source screen should see the empty library (the database authorizes the actor before the policy lookup, so the empty view would only reach an authorized reader) and update that witness if so. The screen stays pending in `apps/api/tests/screen-render-ui.integration.ts` until then.

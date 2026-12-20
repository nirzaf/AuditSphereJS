# Saved client portal links

On base `5c661dd0`, a signed-in native client opening a saved
`/portal/requests/:id` link could not see the published follow-up that the
portal's request list displayed. The old screen expects a different payload,
including arrays for fields that are unavailable on a text-only publication.

After a successful session refresh, the Angular guard directs native client
accounts to the existing text-request screen for the same validated UUID.
Invalid IDs return those clients to the portal. Staff go to their own workspace.
Earlier portal accounts keep the original screen. The server still decides
whether the current membership can see the request. No API, authorization,
storage or database changes were needed.

## Local verification

Synthetic staff and client accounts used PostgreSQL 18.6 and the production
Angular build with Bun 1.5.0 and the pinned Node 26.15.0 Playwright CLI.

- `RUN_NATIVE_PORTAL_PBC_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/fee-payments-ui.integration.ts`
  reproduced the missing follow-up before the fix. Chromium then opened the
  existing request from the portal and the saved link at 390 px, verified
  the follow-up and reply availability, and found no file picker. The
  reviewed reply was recorded once and its receipt recovered after a lost
  response. External notifications remained disabled.
- The first successful browser run shared the communications fixture's IP
  quota and a later API read returned 429. The optional browser now uses
  the same isolated listener helper as the other browser scenarios with
  the full HTTP security configuration. No limit or deadline changed.
  The complete rerun passed in 170.97 s, including the communications read.
- `RUN_NATIVE_PORTAL_JOURNAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts`
  passed in 79.07 s. The saved journal link and the published queue opened
  the same sealed draft. After one reviewed decision and lost-response
  recovery, the original link showed the retained signed-in decision
  without another disposition form or horizontal overflow at 390 px.
- `bun --bun run test:ui` passed 2,584 tests, including seven route guard
  cases. `bun --bun run verify:affected` passed both production builds and
  585 tests. Lint, test type checking, matrix tests, workflow checks and
  traceability validation passed.

This evidence covers signed-in local navigation and the two tested workflows.
Live Microsoft consent, access disposition, SharePoint uploads and delivery
remain open. Rolling back the client guard restores the prior URL handling.

# Client-site staff review · 2026-12-22

Local SEC-01 and W evidence on main at b804aa92 plus this change, Bun 1.5.0, disposable PostgreSQL 18.6. No migration or response shape change. Existing previews must be refreshed. Reverting this change restores the earlier review logic.

The existing AC-34 fixture passed before changes. Adding simultaneous confirmations reproduced two HTTP 200 responses. The updated service checks the administrator inside the transaction and serializes submissions before rebuilding the review. The fixture now observes one 200, one 409 and one blocked receipt. A reviewer gets 403. Replacement of the remote item invalidates a preview. A foreign ready workspace, a foreign staff identity or a missing binding prevents review and submission. Exactly 500 distinct staff across two engagements are returned once each. A 501st blocks both previews and submission with no operation recorded.

Passed locally:

- `bun scripts/run-bun-tests.ts --integration apps/api/tests/admin-m365-pbc-records-copies-ui.integration.ts` (1 passed, 13.54 s final run).
- `bun --bun run verify:task -- T019` and `bun --bun run verify:task -- T018` (identity and scope suites).
- `bun --bun run test:ui --include=apps/ui/src/app/features/admin/workspaces.spec.ts` (7 passed).
- `bun --bun run lint`, `bun --bun run verify:affected` (both Angular builds, server build, type checks, 626 tests), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check`, `bun scripts/verify-ci-workflow.ts`.

The policy exposes no dedicated site rows by default. The synthetic HTTP test enables only local intents. No browser journey through these disabled controls, live provider action, access revocation or tenant acceptance is claimed. D08 remains interim.

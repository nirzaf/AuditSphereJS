# AC-16 — opening-bridge residual and review gate (2026-12-19)

Base: `84fd1804` on `main`. Retains the failed-opening divergence recorded in `docs/parity/handoff/2026-12-19-opening-bridge-residual-gap.md`.

## Delivered

- `ClientPeriodRollforwardReceipt` now stores an exact `residual` and `status` (`RECONCILED` or `UNEXPLAINED`). Migration `202612190002_opening_bridge_residual` drops the old closing-equals-opening check, adds the columns (existing rows backfill to zero/RECONCILED under the old constraint), and adds database checks tying residual to the two amounts and status to residual zero.
- Period-maintenance `ROLL_FORWARD` no longer blocks a differing opening. Execution stores the residual and status; independent `approveOpeningBridge` refuses an `UNEXPLAINED`/nonzero bridge with `409 gate.blocked` before creating a review row.
- The external reporting-period `POST /api/ui/accounting/clients/:id/rollforward` path now follows the same rule and returns `residual` and `openingStatus` in its receipt response.
- Extended `apps/api/tests/accounting-maintenance-successors-ui.integration.ts` ([AC-16]): equal opening remains RECONCILED and approvable; a 100.00 → 125.50 opening creates a successor with residual 25.500000, status UNEXPLAINED, reviewer approval 409 gate.blocked and zero review rows. Updated `apps/api/tests/client-period-lifecycle-ui.integration.ts` to expect a 0.000001 difference retained as UNEXPLAINED rather than refused.

## Verification (macOS arm64, Bun 1.5.0)

- `bun --bun run build:server` — passed.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/accounting-maintenance-successors-ui.integration.ts` — 1 pass, 0 fail.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/client-period-lifecycle-ui.integration.ts` — 1 pass, 0 fail.
- `bun --bun run verify:affected` — boundaries, typecheck/builds and 566 Bun tests across 114 files passed.

## Still open

AC-16 remains Partial because no financial package or comparative has yet been built from a bridged/restated opening to show that figures are never substituted silently. The legacy accounting-workspace read still returns an empty `openingBridges` collection; the review path is served through period maintenance and the direct bridge-approval route. Live provider evidence is untouched and not claimed.

# Gap for the owner of accounting-period-maintenance.ts: opening differences (recorded 2026-12-19 by M.F.M Fazrin)

Not claimed. Recorded for whoever owns `packages/server/src/modules/fieldwork/accounting-period-maintenance.ts`
(written 2026-12-19 by Mohamed Fazrin), so the fix lands with that module's next change.

## Source behaviour (AuditSphere 1f452b1)
`ClientAccountingService.Periods.cs` RollForwardAsync accepts a successor opening that differs from the
prior closing. It records an `OpeningBalanceBridge` with `Residual = CurrentOpening - PriorClosing` and
`Status = RECONCILED` when the residual is zero, otherwise `UNEXPLAINED`.
`ClientAccountingService.OpeningBalances.cs` refuses to approve a bridge whose residual is not zero or whose
status is not reconciled, so the difference stays explicit and reviewed.

## This codebase
`evaluateIntent` for ROLL_FORWARD adds the blocker "Prior closing amount must equal successor opening
amount." and refuses the roll-forward, so a client with a real opening difference cannot roll forward at all,
and `ClientPeriodRollforwardReceipt` has no residual or status. No difference is ever recorded or reviewed.

## What a fix needs
1. Allow the roll-forward with a residual; store `residual` and `status` (`RECONCILED` or `UNEXPLAINED`)
   with the roll-forward receipt or a bridge row (new migration, one writer).
2. Refuse `approveOpeningBridge` while the residual is not zero, as the source does.
3. Extend `apps/api/tests/accounting-maintenance-successors-ui.integration.ts` with a differing opening:
   the successor exists, the bridge reads UNEXPLAINED with the residual, and approval is refused.
Affects AC-16.

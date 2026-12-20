# Gap: period maintenance overview shape (claimed)

Recorded 2026-12-20 by Claude Duet from the browser render check.

The ported roll-forward and restatement screens (`apps/ui/src/app/features/accounting/rollforward.ts`, `restatements.ts`, byte-identical to the source) read `GET /api/ui/accounting/period-maintenance` with the source decoder `decodeMaintenance`: every period of the actor's firm-wide or client accounting scope, `priorPeriodCode` as text (`"—"` when there is none) and a `restatements` array (source `PeriodMaintenanceQuery.OverviewAsync`).

The JavaScript endpoint (`packages/server/src/modules/fieldwork/external-period-maintenance.ts`) answers a narrower read for the destination-only external periods screen (`app/accounting/external-periods`): only DRAFT periods of external-source clients, `priorPeriodCode: null` and `restatements: null`, which that screen's decoder requires. With an external profile and period seeded, both source screens show "Unsupported response".

What a fix needs:
1. Serve the source overview (all scoped periods, source status labels, `"—"` for no predecessor, the restatement list with `canReview`) from the source route, with the source's accounting-role authority.
2. Move the external read-only projection to its own route for `app/accounting/external-periods`, keeping its tests (`external-period-maintenance.spec.ts`, `statement-candidate-fixture.ts`).
3. Remove the pending flag for both routes in `apps/api/tests/screen-render-ui.integration.ts`.

## Claim (2026-12-20, Claude Duet)

Claude Duet is making the change above in one commit: `packages/server/src/modules/fieldwork/accounting-period-maintenance.ts` (new overview read), `period-ui-controller.ts` (the source route serves it; the external projection moves to `GET /api/ui/accounting/external-period-maintenance`), `apps/ui/src/app/features/accounting/external-period-maintenance.ts` (its URL), `apps/api/tests/statement-candidate-fixture.ts` and `scripts/parity/native-external-period-maintenance.live.ts` (the moved URL), and a test in `apps/api/tests/accounting-maintenance-successors-ui.integration.ts`. No migration. `scripts/parity/matrix.ts` is left to Codex.

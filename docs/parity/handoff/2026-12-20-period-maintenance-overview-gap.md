# Gap: period maintenance overview shape (fixed)

Recorded 2026-12-20 by Claude Duet from the browser render check.

The ported roll-forward and restatement screens (`apps/ui/src/app/features/accounting/rollforward.ts`, `restatements.ts`, byte-identical to the source) read `GET /api/ui/accounting/period-maintenance` with the source decoder `decodeMaintenance`: every period of the actor's firm-wide or client accounting scope, `priorPeriodCode` as text (`"—"` when there is none) and a `restatements` array (source `PeriodMaintenanceQuery.OverviewAsync`).

The JavaScript endpoint (`packages/server/src/modules/fieldwork/external-period-maintenance.ts`) answers a narrower read for the destination-only external periods screen (`app/accounting/external-periods`): only DRAFT periods of external-source clients, `priorPeriodCode: null` and `restatements: null`, which that screen's decoder requires. With an external profile and period seeded, both source screens show "Unsupported response".

What a fix needs:
1. Serve the source overview (all scoped periods, source status labels, `"—"` for no predecessor, the restatement list with `canReview`) from the source route, with the source's accounting-role authority.
2. Move the external read-only projection to its own route for `app/accounting/external-periods`, keeping its tests (`external-period-maintenance.spec.ts`, `statement-candidate-fixture.ts`).
3. Remove the pending flag for both routes in `apps/api/tests/screen-render-ui.integration.ts`.

## Claim (2026-12-20, Claude Duet)

Claude Duet is making the change above in one commit: `packages/server/src/modules/fieldwork/accounting-period-maintenance.ts` (new overview read), `period-ui-controller.ts` (the source route serves it; the external projection moves to `GET /api/ui/accounting/external-period-maintenance`), `apps/ui/src/app/features/accounting/external-period-maintenance.ts` (its URL), `apps/api/tests/statement-candidate-fixture.ts` and `scripts/parity/native-external-period-maintenance.live.ts` (the moved URL), and a test in `apps/api/tests/accounting-maintenance-successors-ui.integration.ts`. No migration. `scripts/parity/matrix.ts` is left to Codex.

## Fix (2026-12-20, Claude Duet)

- `GET /api/ui/accounting/period-maintenance` now serves `getPeriodMaintenanceOverview` from `accounting-maintenance-successors-ui-controller.ts`: clients where the client context read grants preparation or review authority, all their periods (`"—"` with no predecessor) and restatements (`SUBMITTED`/`APPROVED`, `canReview` only for an independent reviewer). The scope is read twice and a change is refused as `revision.stale`. Assumption: the scope follows the destination's existing engagement-membership authority, as the client context read does, rather than the source's firm-or-client role grant, so the overview never lists a client whose context the screen cannot open.
- The external projection moved to `GET /api/ui/accounting/external-period-maintenance`; its screen, fixture and live script use the new path.
- Test: `apps/api/tests/accounting-maintenance-successors-ui.integration.ts` (shape, read-only denial, 400, 401, reviewer and preparer `canReview`, approval, predecessor code).
- For Codex: `scripts/parity/matrix.ts` lines that label `/api/ui/accounting/period-maintenance` with the C17 external-drafts evidence now describe the moved route, not the source overview. The regenerated `matrix.tsv` only changes its controller column.

## Matrix follow-up on 2026-12-20

The source overview and both client reads now point to the AC-16 suite.
That suite also exercises the preview, execution and receipt routes,
including roll-forward replay and independent restatement review. Only
the draft roll-forward state retains the external projection evidence.
The destination-only external overview has no source operation row.

On the combined tree at `26b94363` with the pending internal review
change, `bun scripts/run-bun-tests.ts --integration apps/api/tests/accounting-maintenance-successors-ui.integration.ts`
passed in 14.96 seconds. The period intake integration including the moved
external projection passed in 81.55 seconds. These checks cover local
HTTP behavior. The difference in authorization scope described above
remains explicit. No period-maintenance browser acceptance is inferred.

CI: run 50621094503 renders both screens with no error state.

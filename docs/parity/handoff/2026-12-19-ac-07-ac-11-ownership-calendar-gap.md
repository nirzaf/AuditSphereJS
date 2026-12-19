# AC-07 / AC-11 gap closure: ownership generation invalidation and calendar evidence (2026-12-19)

## Files changed

- `packages/server/src/modules/commercial/client-relationships-ui.ts` — creating or revoking a client relationship now advances `Client.inputGeneration` for both clients inside the existing advisory-locked transaction; an idempotent repeat revoke does not advance it.
- `apps/api/tests/client-relationships-ui.integration.ts` — asserts both clients' generation advances on create and first revoke, and does not advance on an already-revoked repeat.
- `apps/api/tests/acceptance-commercial-planning-ui.integration.ts` — AC-07 replaced a direct generation DB bump with the real relationship command and added assertions; AC-11 adds public holiday, two-engagement conflict and changed-deadline coverage.
- `apps/api/tests/statutory-milestones-ui.integration.ts` — tagged the existing statutory milestone revision/deadline suite `[AC-11]` (coverage already present).

## AC-07 coverage added

- Ownership change recorded through `POST /api/ui/clients/:id/relationships` (PARENT, 60%); both `ac2` and `ac1` generations increase.
- Before: engagement-scoped accepted decision makes onboarding `partnerRisk.status === CURRENT` and the 2027 opportunity acceptance current. After: partner risk is `STALE` with blocker `PARTNER_ACCEPTANCE_STALE`, and `isCurrentUnconditionalAcceptance` is false.
- Retained prior-year sign-off (engagement-scoped `ClientAcceptanceDecision` on the archived 2025 engagement), current-year and 2027 opportunity decisions are unchanged rows; prior-year evidence never becomes current for the 2026 engagement.
- Renewals response: the client's row is the 2026 source engagement, next period 2027-01-01 to 2027-12-31 with `UPCOMING` status (as of 2026-12-19), firm-wide `canReadPriorFees` true.
- After the ownership change, the acceptance workspace has no current decision and `canStartContinuance` is true; POST continuance opens generation 3 with a Pending CONTINUANCE decision for the client.
- Annual preparation for 2027 (source 2026 engagement) returns the 10 `requiresFreshWork` items including Client commercial consent, Partner continuance and Materiality, and the 2027 period fields.

## AC-11 coverage added

- `PUBLIC_HOLIDAY` availability on Wednesday 2026-12-16 (480 minutes) reduces the week's capacity from 1440 to 960 and unavailableMinutes to 1440; planned 1800 reads 187.5% and over-allocated.
- A second active engagement allocated to the same preparer in the same week returns both engagement labels in the grid allocations; planned 1920, 200%, over-allocated.
- Statutory milestones: preview and save cutoff 2027-03-31 (revision 1), preview cutoff 2027-04-30 shows the `plan revision 1` amendment note, save gives revision 2; both plan revisions remain in the DB with the original dates; the earlier resource planning receipt is still returned unchanged after the deadline change.

## Verification

- `bun --bun run build:server` — pass (integration tests import `@auditsphere/server` from `dist`).
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/acceptance-commercial-planning-ui.integration.ts` — 1 pass / 0 fail.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/client-relationships-ui.integration.ts` — 1 pass / 0 fail.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/statutory-milestones-ui.integration.ts` — 1 pass / 0 fail.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/resource-planning-ui.integration.ts` — 1 pass / 0 fail.
- `bun --bun run boundaries` — pass.
- `bunx --bun eslint` on the four changed files — pass.
- `bunx --bun tsc -p tsconfig.tests.json --noEmit` — 9 errors, all in other writers' in-progress files (`tests/practice-rates.integration.ts`, `tests/practice-time-entries.integration.ts`); none in changed files. Full `bun --bun run typecheck` stops at those errors.

## Remaining limits and risks

- No schema/migration change. No new AuditEvent: `AuditEvent.engagementId` is required and client relationship commands are client-scoped; the change is inside the existing authorized, advisory-locked transaction. Relationship rows remain retained history.
- The AC-07 renewals assertion is anchored to current date 2026-12-19 (`UPCOMING`, 2027 next period).
- AC-07 proves the annual preparation's `requiresFreshWork` list and a new pending continuance; it does not create the next-year engagement or finish a new acceptance decision.
- The other modified files in the working tree (e.g. `prisma/schema.prisma`, `practice-analytics.ts`, cross-firm/practice-economics/period-intake tests) belong to other writers and were not touched.

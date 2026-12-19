# AC-16 accounting-workspace opening-bridge read (2026-12-19, task-16)

Base: `acbc866b`. Write scope used: `packages/server/src/modules/fieldwork/accounting-profile.ts` and the existing AC-16 suite. No schema/migration, no audit-completion/audit-release files, no traceability registers, no package.json/CI edits, no commit.

## Delivered

- `accountingClient` (`GET /api/ui/accounting/clients/:id`) now returns `openingBridges` for the displayed reporting periods instead of `[]`, and `canReviewOpening` from the actor's current review authority (`ADJUSTMENT_POST` / `REVIEW_RESOLVE` / `FIELDWORK_FINALIZE` on a readable engagement). Each bridge has the contract the ported UI already decodes: id, successor periodId, priorPeriodId, sourcePackageId, sourceHash, priorClosing/currentOpening/residual (6 dp), status (stored `RECONCILED`/`UNEXPLAINED`), evidence, original approval (first review) approvedBy/approvedAt, priorRevision string, `current`, `canReview`, `reviewBlocker`, and the current review id/reviewer/date when current.
- `current` is true only when the latest retained review matches the prior period's current revision and the bridge source hash, and no approved `ClientPeriodRestatement` has superseded the bridge's `sourcePackageId`. A restated prior close therefore marks the opening review stale and supplies the blocker `The prior closing was restated; review the bridge against the restated closing basis.`; an `UNEXPLAINED` bridge is never `current` and cannot be reviewed. Stale/reviewable states follow the direct bridge approval rules (independent reviewer, reconciled, current review authority).
- Extended `apps/api/tests/accounting-maintenance-successors-ui.integration.ts` ([AC-16]): the suite now includes `PeriodIntakeController`; after approving the FY2025 restatement it reads the client workspace as preparer and reviewer and asserts 2 bridges. FY2028 UNEXPLAINED bridge: residual 25.500000, status UNEXPLAINED, current false, canReview false, blocker about the unexplained residual, no approval/current review. FY2026 RECONCILED bridge: residual 0.000000, priorRevision 2, original approvedBy reviewer, current false after the restatement (stale), the reviewer canReview true with the restated-close blocker, the preparer cannot review, and no current review id is exposed. `canReviewOpening` true only for the reviewer.

## Verification

- `bun --bun run build:server` -> exit 0 (tests import `@auditsphere/server` from dist, so this was required).
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/accounting-maintenance-successors-ui.integration.ts` -> 1 pass, 0 fail, 24.9 s.
- `./node_modules/.bin/tsc -p tsconfig.tests.json --noEmit` -> exit 0.
- `bun --bun run boundaries` -> passed.

## Limits / remaining AC-16 gap

- No financial-package or comparative was built from the bridged/restated opening. The AC-16 seeded FY2025 packages carry placeholder build requests (`{mappingVersionId, adjustmentPlanId}`) that fail `readPackageRequest`/`packageValidationStatus`, so a genuine `comparativeSource` proof needs real validated package fixtures and was not attempted within this slice. AC-16 stays Partial on that point.
- The stored opening `status` is `RECONCILED`/`UNEXPLAINED`; the ported UI's revalidation wording branches on `status === 'APPROVED'` and sends `reason: null` unless so. A stale RECONCILED bridge would be rendered as a first-time approval (and the server would require a reason for re-confirmation). UI not changed (not in this task's files); this is a follow-up.
- `accountingClient` still requires the existing workspace `FIELDWORK_WRITE` scope (`scope()`), so only workspace-authorized staff can read bridges; reviewer-only users need the same workspace grant (the test adds client-wide `FIELDWORK_WRITE` grants for the read). No new permission was added.

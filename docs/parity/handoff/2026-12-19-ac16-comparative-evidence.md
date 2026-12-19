# AC-16 comparative restatement / opening-bridge evidence (2026-12-19, task-21)

Base `a2220f03`. Files: `packages/server/src/modules/reporting/package-comparative.ts`, `packages/server/src/modules/reporting/package-build.ts`, `apps/api/tests/accounting-maintenance-successors-ui.integration.ts`. No audit-completion/audit-release/accounting-profile/schema/migration or shared-register edits; no commit.

## Delivered

- `comparativeOptions`: excludes any package superseded by an approved `ClientPeriodRestatement` (`originalPackageId`), and marks the restated revised package with `restated: true`, `restatementId`, `restatementBasis` (additive fields; UI decoder ignores extras).
- `comparativeSource`: refuses the superseded original (`...superseded by an approved restatement of the prior period; select the restated package.`) and any other non-revised package for a restated prior period (`The prior period was restated; compare only to its approved restated package.`); returns `restatement: { id, revisedBasis, evidenceReference }` for the approved restated package. It also refuses a comparative when the current period has an `UNEXPLAINED` opening bridge (`...unexplained opening balance residual...`) and returns `openingBridge: { id, residual, status, evidence }` when reconciled.
- `packageDetail` adds `comparativeRestatement` and `comparativeOpeningBridge` (null when absent); no existing field changed.
- AC-16 test: FY2025 packages are now genuine validated package fixtures (real BuildFinancialPackage request + `packageRequestHash`, 11 required validations, supplementaryHash, operation result ids/digests; chart APPROVED with a ledger account; mapping review row). `GET /api/ui/engagements/:id/financial-package-inputs` before restatement lists pkgId1+pkgId2 (`restated:false`); after the approved restatement only pkgId2 is listed with `restated:true` and a restatement id/basis. Direct `comparativeSource` calls: pkgId1 (superseded) refused; pkgId2 accepted with its restatement binding; a FY2028 request (25.500000 UNEXPLAINED opening bridge) is refused for the unexplained residual.

## Verification

- `bun --bun run build:server` -> exit 0 (dist rebuilt; an earlier syntax slip in package-comparative.ts briefly broke the shared dist and was fixed).
- `./node_modules/.bin/tsc -p tsconfig.tests.json --noEmit` -> exit 0.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/accounting-maintenance-successors-ui.integration.ts` -> 1 pass, 0 fail, 17.2 s.
- `bun --bun run boundaries` -> passed.

## Limits

- No financial package was actually built end-to-end from a comparative: the AC-16 mapping/plan fixtures still cannot reproduce a finalized snapshot for packageStatement, so the proof is at comparative selection/validation (options + comparativeSource), not a completed package whose figures tie to the restatement. Building that needs a full validated FY2026 dataset/mapping/plan fixture (not attempted).
- `comparativeRestatement` / `comparativeOpeningBridge` in packageDetail are untested (no completed package detail in this suite).
- Only the AC-16 suite was run after these reporting changes. `period-intake-ui.integration.ts` / `statement-candidate-fixture.ts` exercise comparativeSource/comparativeOptions/packageDetail too and should be run before merge.
- The opening-bridge comparative gate is conservative: any UNEXPLAINED bridge on the matched current period blocks selection; there is no override/acknowledgement path.

# F01 — acceptance review completeness and independence

Date: 2026-12-14. Source: parity audit `AuditSphereJS_vs_AuditSphere_Audit_2026-12-14.md`, finding F01, reviewed against `main` 075af7f.

## Finding confirmed in code
`recordAcceptanceAnswer` wrote `status: 'REVIEW_COMPLETE'` on every answer without setting a completer. `clearAcceptanceCase` checked only that status and compared `completedBy` with the actor, which passes when `completedBy` is null. A partial answer set could therefore be cleared by any actor holding `RISK_PARTNER_CLEAR`, and an edit after clearance left the case `REVIEW_COMPLETE` so it could be re-cleared without a fresh completion.

## Change
- `packages/server/src/modules/commercial/acceptance.ts`: answers always leave the case `DRAFT`; an edit after completion or clearance bumps `reviewVersion` and erases completion and clearance metadata; completion is refused unless the case is `DRAFT` and complete; clearance requires `REVIEW_COMPLETE` with a recorded completer, re-checks the answer set, and refuses the completer. Every command takes a row lock on the case (`SELECT ... FOR UPDATE`).
- `packages/server/src/modules/governance/lifecycle.ts`: Key 2 also requires the cited case to name a completer and a clearer different from the completer, matching the clearance row.
- `prisma/migrations/202612140001_acceptance_case_completeness_f01`: `AcceptanceCase_status_evidence_check`, added `NOT VALID` so it binds new writes without rewriting history. The migration comment gives the query that lists earlier rows to review before `VALIDATE CONSTRAINT`.
- `tests/acceptance-cases.integration.ts`: partial answers stay draft and cannot be cleared; a full but uncompleted set cannot be cleared; the database rejects status without evidence; a second completion is refused; an edit after completion or clearance reopens the review and blocks clearance until a new completion.

## Commands and results (Bun 1.4.4 local; repo pins 1.4.5)
- `bun --bun run boundaries` passed; `bun --bun run build:server` and `tsc -p tsconfig.tests.json --noEmit` passed.
- `bun scripts/run-bun-tests.mjs --integration tests/acceptance-cases.integration.ts` 1 pass. With the two source files reverted, the same test fails.
- Integration: billing-gates, commercial-crm, commercial-onboarding, idempotency, lifecycle, apps/api proposal-acceptance: 6 of 6 pass.
- `bun --bun run test`: 176 pass, 0 fail.

## Limitations
Not reviewed independently. Existing rows that break the new constraint were not inspected; no production database was touched.

# T072 handoff — immutable receipt vouchers

Status: `IN_REVIEW` (independent review pending). One receipt identity per settled invoice, replayable under the originating operation key, immutable by database trigger.

- AC1: one payment event yields one receipt identity despite retries (`tests/billing-gates.integration.ts` — a different key cannot mint a second receipt).
- AC2: ROUTING TO THE DESIGNATED CFO/FD REMAINS OPEN — client contact roles do not exist yet (T053) and receipt dispatch is not wired to the T037 notification service.
- AC3: receipt issuance is separate from settlement; no failure path reverses or duplicates the cleared payment (settlement is committed before receipt creation).

Commands: `pnpm verify:task -- T072`.

## Restricted receipt and voucher delivery

2026-12-21, Bun 1.5.0, disposable PostgreSQL 18.6. See the [T037 dispatch
migration and rollback notes](../T037/handoff.md#restricted-commercial-dispatch).
`bun --bun run verify:task -- T072` passed onboarding and billing gates.
`bun scripts/run-bun-tests.ts --integration apps/api/tests/fee-payments-ui.integration.ts`
passed in 137.71 s with separate worker credentials and simulated delivery.
A voucher addressed before the finance route changed was blocked. Each current
voucher and settlement receipt matched its frozen recipient, subject, body and
document digest once. The next pass claimed nothing. A development rerun had
mixed an older migrated fixture with a changed provisioner. The final fixture
provisions immediately after deployment on a fresh database. No live mail sent.

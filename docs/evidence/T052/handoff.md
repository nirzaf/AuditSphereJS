# T052 handoff — client legal profiles and organizational hierarchy

Status: `IN_REVIEW` (independent review pending). Clients carry legal name, Tax ID, legal form, address and ACTIVE/SUSPENDED/ARCHIVED status; the hierarchy is a self-referencing parent link with a bounded cycle walk in the service and a self-parenting CHECK in the database (`packages/server/src/modules/commercial/directory.ts`, migration `202610040010_commercial_crm`).

- AC1: an organizational cycle is rejected (`tests/commercial-crm.integration.ts`).
- AC2: similar legal names remain distinct clients — no implicit merging (proven).
- AC3: editing the address never rewrites the issued-letter snapshot, which pins the client name at issuance and is immutable (proven over the full dual-key letter flow).

Commands: `pnpm verify:task -- T052`. UI wiring of the entities screen to the real directory API remains open.

## Response contract and OpenAPI follow-up — 2026-10-05

The directory endpoint now returns an explicit client/contact projection with ISO timestamps; client creation, profile update and parent assignment each have a distinct response schema. The projection omits persistence-only firm and creator fields. Generated OpenAPI now documents the success bodies, and profile update explicitly returns HTTP 200 to match its contract. `pnpm contracts:check`, `apps/api/tests/contracts.integration.ts` and the shared `tests/commercial-crm.integration.ts` passed; `pnpm verify:affected` passed with 30 Vitest files/137 tests and an Angular production build. The connected entities screen remains open, so T052 stays `IN_REVIEW`.

## 2026-12-15 · Firm and engagement scope

The CRM directory now limits nested contacts and profiles to the authorized client for scoped readers. The firm-wide manager retains the organizational tree. Client creation verifies the parent belongs to the same firm. Profile and parent changes check the target, in addition to checking the engagement used to enter the workspace. [T053](../T053/handoff.md) describes the shared code and fixtures. `bun --bun run verify:task -- T052` exited 0 with one PostgreSQL 18.6 integration test in 86.36 seconds. No migration or external action.

## 2026-12-15 · Offboarding extension

[Client offboarding](../C04/handoff.md) adds a separate retained review on the client profile. `bun --bun run verify:task -- T052` passed the build and the PostgreSQL commercial CRM regression, 1/1 in 132.66 s. The client archive and fee-payment tests cover the extension, including browser recovery. Missing evidence sources are described in C04.

## 2026-12-22 · Client archive authority and history

[Step X regression evidence](../C04/client-archive-restore-2026-12-18.md#2026-12-22--client-archive-authority-and-history) covers profile access, concurrent restore, snapshot continuity and Chromium reloads. External revocation remains open.

## 2026-12-22 — Offboarding review consistency

[Failure and scope](../C04/client-archive-restore-2026-12-18.md#2026-12-22--retained-offboarding-evidence).
The commercial readiness, closeout and archive services share evidence checks.
The T052 recipe now includes client-archive-ui.integration.ts. No database
migration, access change, new API field or archive format change.

On 0c12997c plus this change, Bun 1.5.0, PostgreSQL 18.6 Testcontainers
and the pinned Node 26.15.0 Playwright fallback, the following passed.

- `RUN_CLIENT_ARCHIVE_BROWSER=1 bun --bun run verify:task -- T052` ran CRM
  and client archive integrations. Automated Chromium verified the restricted
  client, authorized restore and re-archive with reloads at 1280 and 390 px.
  The API tests also observed 409 gate.blocked for inconsistent historical
  status and impossible access acknowledgements on replay and recovery.
- `bun --bun run test:ui --include=apps/ui/src/app/features/clients/client-workspace.spec.ts --include=apps/ui/src/app/features/clients/client-offboarding-readiness.spec.ts` passed 41 tests.
- `bun --bun run lint`, `bun --bun run verify:affected` (634 tests including
  three new evidence checks, both Angular builds and type checks),
  `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check`
  and `bun scripts/verify-ci-workflow.ts` passed.

Keep immutable receipts for investigation if blocked. Reverting the service
checks would allow contradictory receipts again. No external tenant tested.

`bun scripts/run-bun-tests.ts --integration apps/api/tests/billing-fee-invoices-ui.integration.ts apps/api/tests/fee-payments-ui.integration.ts` passed both isolated suites (36.79 s and 129.72 s).

## Calendar-only relationship and routing dates — 22 December 2026

[Signed-in PostgreSQL evidence](../C04/commercial-calendar-dates-2026-12-22.md)
covers historical ISO dates, retention and effective boundaries. Verification
included the existing T052 CRM and archive regression. No archive behavior,
recipient permission or provider delivery changed.

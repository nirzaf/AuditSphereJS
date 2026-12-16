# T020 client portal identity and first-reset slice — 2026-10-02

**Status:** DONE for T020's portal principal, credential, session and upload-authorization guard scope. Notification dispatch, abuse throttles and the later PBC upload endpoint remain in their separately tracked tasks.

## Change

- Added reviewed migration `202610020021_portal_auth` with separate `PortalUser`, engagement-scoped `PortalMembership`, one-use `PortalCredentialToken` and opaque `PortalSession` tables. Composite ownership keys bind portal memberships to the exact firm/client/engagement tuple. PostgreSQL checks enforce lower-case email, token purposes/digest shapes, valid versions, and payment-before-release/archive.
- Added invitation issue/redeem and password-reset token services. Raw 256-bit credentials are returned only to the caller for later delivery; PostgreSQL stores SHA-256 digests. Expired and consumed tokens fail closed, and issuing a replacement invalidates prior unused tokens.
- Added scrypt password storage, generic credential errors, eight-hour HttpOnly session cookies, a same-site CSRF double-submit value, exact `WEB_ORIGIN` checks on mutations, logout revocation and first-password session rotation. The internal staff guard continues to accept only the internal bearer credential.
- Added Angular 22 client sign-in/invitation/first-password/password-reset states using standalone components, Signals, Signal Forms and a cookie-backed API adapter. The component clears local state on sign-out and presents non-enumerating credential failures.
- The upload authorization service requires an active portal principal, cleared advance, completed first password, and an un-released/unarchived/unrevoked engagement membership. The T075 upload API still needs to call this service.

## Verification

| Check | Result |
| --- | --- |
| `pnpm verify:task -- T020` | Passed: server build and PostgreSQL 18.6/Fastify portal acceptance test (1/1). |
| Angular MCP `run_target web build` | Passed after removing manually set `required` attributes managed by Signal Forms. |
| Angular MCP `run_target web test` | Passed: 37 tests across 7 files, including invitation → first-password → sign-out and password-reset UI flows. |
| Built-in browser `http://localhost:4200/portal` | Portal sign-in loaded, reset form opened, and required inputs rendered; no real client credential was used. |
| `pnpm verify:affected` | Passed: boundaries, server/test TypeScript, Angular production build and 81 Vitest unit tests across 18 files. |

## Limits

- The migration has been applied to the local PostgreSQL development database and isolated Testcontainers only; no production database was changed.
- `apps/api/tests/portal-auth.integration.ts` is registered in `pnpm test:integration`; the full integration suite was not rerun in this increment.
- No portal user, invitation, membership, password, or client business record was created in the local development database. The integration test uses synthetic disposable PostgreSQL fixtures.
- Invitation and reset token delivery must be connected to the durable notification outbox in T037. Reset/login request throttles belong with the T029 abuse controls. No PBC upload endpoint exists yet; T075 must apply `assertPortalUploadAllowed` in its domain mutation transaction.
- Reset expiration and single-use replay are also verified through the Fastify HTTP endpoint; tokens never appear in response bodies after completion.
- Live Microsoft tenant acceptance was not needed or performed for this local-password portal slice. No credentials, tenant settings or provider permissions changed.

## T020 scope closure — 2026-10-03

- Extended the PostgreSQL/Fastify acceptance test to prove released engagements cannot receive new invitations, and revoked memberships or inactive portal users cannot pass the upload guard or receive replacement invitations. The existing fixture also proves denial for unpaid, first-reset-pending, released and archived memberships.
- Updated `issuePortalInvitation` to reject released memberships consistently with the release-time upload freeze and invitation redemption gate.
- `pnpm verify:task -- T020` passed: server build plus the PostgreSQL 18.6/Fastify portal acceptance test (1 passed, 0 failed, 0 skipped).
- `pnpm verify:affected` passed: module/browser boundaries, server and test typechecks, Angular build, and 81 Vitest tests across 18 files. Angular CLI MCP `web:test` passed 43/43.
- This closes T020's stated outcome and AC1–AC3. Email/reset delivery remains T037, login/reset abuse throttling remains T029, and applying the guard at the actual PBC upload API remains T075. Those cross-task items are still open; no invitation or client identity was created in the local or Microsoft tenant.

## Built-in browser portal UI smoke — 2026-10-03

- Opened `http://localhost:4200/portal` in the built-in browser. The sign-in screen rendered with required email/password fields and a disabled submit button while empty.
- Switched to the one-time invitation form and the reset-code/new-password form; both rendered their expected required fields and remained non-submittable while empty.
- This was a UI-only check. No credential, invitation/reset token, or account identifier was entered; no authentication request or portal mutation was submitted.
- The user-supplied tenant-roster screenshot identifies the designated account as Client X, while the portal uses local invitation/password authentication separate from Entra staff SSO. No local portal user, membership, invitation, or credential was created; T020's live client-account authentication is not established by this smoke.

## 2026-12-15 · Operational portal access after a recall

R006, R020, R021 and R080. The reference checks `Security/AuthorizationDecision.cs` and `Documents/ClientPortalService.cs` for each operational client scope. In this implementation, `packages/server/src/modules/commercial/activation-evidence.ts` exposes the current conversion check through `commercial/public.ts`. For converted clients, access requires the intent's activated engagement and source proposal, current paid advance, independent current decision and the historical accepted letter. Unconverted clients keep the original membership and payment checks.

`packages/server/src/platform/portal-auth.ts` checks commercial evidence on invitation issue, redemption and operational upload authorization. The existing proposal-only credential path remains available for D32. `platform/realtime/authorization.ts` uses the same repeatable-read operational check for joins and subscription revalidation. D02 freezes workspace operations in countdown or archive, even if membership timestamps lag. Released package downloads have separate requirements. No schema, contract, dependency, provider or tenant changes.

The initial `bun --bun run verify:task -- T020` passed the single Fastify and PostgreSQL 18.6 integration test in 91.68 seconds, including the lagging membership cases. Teardown logged SQLSTATE 57P01 because `apps/api/tests/portal-auth.integration.ts` imported both source and built modules, leaving a second pool. The fixture now obtains the controller, database and services from the same server build.

`bun scripts/run-bun-tests.mjs --integration apps/api/tests/fee-payments-ui.integration.ts` passed 1 of 1 in 157.21 seconds with `RUN_ACTIVATION_BROWSER=1`. The nested Chromium comparison and recovery passed in 29.0 seconds. An operational membership in a different year could not open that year's workspace. An open membership on the paid engagement permitted invitation issue, upload authorization and a realtime join. After independent approval of a QAR 0.01 reversal the membership was byte-for-byte unchanged in the fixture. Upload authorization, joins, replacement invitations and redemption of the outstanding token all failed. No session or extra credential was issued. The test calls join authorization directly. Live socket eviction and provider recovery remain separate checks.

The follow-up `bun --bun run verify:task -- T020` exited 0 with 1 test, 0 failures in 89.44 seconds and no pool error. The real Fastify sign-in produced a session whose identity was denied an upload and realtime join on an unpaid period. The prior working-tree `verify:affected` passed 212 tests with 81,506 assertions. Lint and contracts passed. The final fixture consolidation and unpaid-period sign-in assertions followed those checks.

## 2026-12-15 · C24 portal finance reads and receipt download

Compared the source `UiEndpoints.Portal.cs`, `ClientPortalFinanceQuery.cs`, `FirmReceivablesAgingPolicy`, `CommercialDocumentService.cs` and Angular finance decoders. The target routes use the existing portal identity after password rotation. New HttpOnly cookies cover only the UI portal and commercial document routes. The existing staff download branch retains priority when a staff cookie is present. It never falls back to another identity on denial.

The scope is narrower than .NET's optional client-wide grants. Each agreement must match an operational engagement membership before pagination. A user with memberships spanning multiple active firms is refused because there is no current portal firm selector. Both read paths recheck the session, membership versions and commercial clearance after the repeatable-read snapshot. Invoice totals use only recorded allocations on the correct account less approved reversals. Credits affect invoice collection and aging. The agreement balance follows the source cash-only calculation. Official receipt downloads verify exact client, engagement, proposal and quotation lineage and SHA-256. Vouchers are private.

`bun scripts/run-bun-tests.mjs packages/server/tests/portal-finance.test.ts` passed 2 tests and 22 assertions including six-digit PostgreSQL timestamp precision and agreement-bound receipt cursors. `bun scripts/run-bun-tests.mjs --integration apps/api/tests/fee-payments-ui.integration.ts` passed one real PostgreSQL 18.6 and Fastify scenario in 194.35 seconds. Staff-only and first-reset credentials were rejected. For a QAR 20,000 fee, QAR 9,999.99 and QAR 0.01 settled the advance with QAR 10,000 remaining on the agreement. The two receipt pages returned different allocations and the same verified settlement file. Release denied access. A pending recall retained the finance view. Approval of the recall removed the agreement and denied direct receipt and document access while membership remained unchanged.

No migration, package or versioned Swagger change. The test creates explicit memberships and presents the portal session cookie over HTTP. It does not prove automatic provisioning, portal shell navigation, end-to-end cookie delivery, production identity, credit-note permutations, concurrent revocation during the read, multi-firm selection or provider delivery. Portal shell, requests and validated packages need their own data and verification.

`bun --bun run verify:task -- T020` passed the Fastify authentication suite in 94.42 seconds, including cookie paths and logout expiry. `verify:affected` initially failed TS18048 in the new cookie assertion. After explicitly asserting the cookie exists, `bun --bun run verify:affected` passed with 230 tests, 81,662 assertions and both Angular builds. `bun --bun run lint`, `bun --bun run contracts:check` and `bun scripts/verify-ci-workflow.mjs` passed.

### 2026-12-16 — Client report decisions

bun --bun run verify:task -- T020 passed. [C10](../C10/handoff.md) records migration 202612160088, portal authentication, decision recovery and rollback limits. The sealed PDF endpoint uses the expensive-read budget.

### 2026-12-16 — Figures-only portal acknowledgement

bun --bun run verify:task -- T020 passed. [CP-22](../C10/handoff.md) records scoped participant access, durable evidence and the separate report chain.

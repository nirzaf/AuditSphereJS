# Parity progress log

Append-only. Newest last. Each entry names the commit, what changed, and how it was checked.

## 2026-12-14
- `147af9e` F01: acceptance review completeness and independence fixed (`docs/evidence/F01/handoff.md`).
- Parity register `docs/parity/README.md` and generated source inventory `docs/parity/source/` (AuditSphere 693fb4d6: 108 routes, 859 operations, 1,711 schemas).
- `9179f2c` U1: source Angular UI ported unchanged as `apps/ui` (builds in the Bun workspace; `bun run test:ui` 2276/2281, five failures are a source-side spec gap in `features/accounting/presentation.spec.ts`).
- U1: server-side UI cookie session (D-P2). `StaffSession` table (token digest only), `User.displayName`, `/auth/sign-in` for the development identity with same-origin return URLs, `/api/ui/session` and `/api/ui/sign-out` in the source wire shape, `StaffSessionGuard` (session-bound XSRF on unsafe methods, revocation via `IdentitySessionRevocation`, firm from current grants), `UiErrorFilter` keeping `{ code, message }` for `/api/ui`. Checked by `apps/api/tests/staff-ui-session.integration.ts`. Microsoft sign-in answers 503 until the server-side OIDC flow is ported.
- U1: portfolio landing and menu availability. `/api/ui/workspace-availability` (destinations limited to ported, readable areas; tasks, reviews and templates `not_enabled`; `validForMs` capped by the earliest expiring grant), `/api/ui/portfolio/workspace` and `/api/ui/portfolio/export` (formula-safe CSV, 1,000-client limit) in the source wire shape. Visibility is membership plus a current `ENGAGEMENT_READ` grant inside the session firm. Checked by `apps/api/tests/portfolio-ui.integration.ts` and live through the UI proxy, where the UI's own `decodePortfolioWorkspace` accepts the response.

# T053 handoff — contact roles and routing preferences

Status: `IN_REVIEW` (independent review pending). Contacts carry MANAGING_DIRECTOR/CFO_FD/AUDIT_LIAISON roles with one primary contact per role (partial unique index); document categories map deterministically to roles (`documentCategoryRole` in contracts; `packages/server/src/modules/commercial/contacts.ts`).

- AC1: PROPOSAL/ENGAGEMENT_LETTER/DELIVERABLE route to the MD/GM, INVOICE/RECEIPT to the CFO/FD, PBC/CONFIRMATION to the audit liaison (proven).
- AC2: a missing primary recipient blocks dispatch with an explicit error instead of choosing any email (proven).
- AC3: a captured recipient snapshot survives later contact edits unchanged (proven).

Commands: `pnpm verify:task -- T053`.

## Response contract and OpenAPI follow-up — 2026-10-05

Contact creation/list and routing snapshots now have explicit response schemas and generated OpenAPI success responses. List projections omit persistence-only firm/creator fields and serialize timestamps to ISO strings. `pnpm contracts:check`, `apps/api/tests/contracts.integration.ts` and the shared `tests/commercial-crm.integration.ts` passed; `pnpm verify:affected` passed with 30 Vitest files/137 tests and an Angular production build. Receipt dispatch wiring to T037 remains open, so T053 stays `IN_REVIEW`.

## 2026-12-15 · Scoped CRM reads and writes on main

T052, T053 and T054, R007–R010. In `packages/server/src/modules/commercial` the engagement controller `commercial-controller.ts` passes the authenticated actor to `contacts.ts`, `directory.ts` and `leads.ts`. The internal guard requires engagement read permission. Both directory queries now limit results to that engagement's client unless the actor has current firm-wide commercial authority. This also protects nested contact details and parent references. A manager scoped to the engagement can edit its own profile and routing contacts. Creating an unrelated client, changing the corporate tree or managing firm leads requires firm authority. Relationship creation verifies the parent belongs to the same firm.

The same `firmCommercialAuthority` function already protects the source-compatible lead routes. The legacy routes now require that authority before reading or changing the prospect pipeline. The denials precede writes. No new grant, dependency, database migration, external dispatch or response schema change.

`tests/commercial-crm.integration.ts` uses two staff members with different grants, the engagement client and separate holding and subsidiary records. A scoped actor cannot list the holding contact directly or through the client list, edit the holding, add a recipient, link a parent, create an entity, list firm leads or add one. The firm manager can see the second entity. Existing snapshot, routing and commercial assertions remain enabled. `bun --bun run verify:task -- T053` ran one PostgreSQL 18.6 suite on Bun 1.4.5 and exited 0 in 79.55 seconds of test time. No provider delivery, consent or bounce handling was tested.

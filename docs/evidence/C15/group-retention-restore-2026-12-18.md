# C15 · Group deliverable retention and isolated restore (18 December 2026)

This is a bounded synthetic verification of **Step V (Group retention)** in the [practice-management lifecycle](../../../PRACTICE_MANAGEMENT_LIFECYCLE.md).

## What is verified

- **Archived deliverable retention & download:** An independently issued `GROUP_DELIVERABLE_V1` artifact archived via `POST /api/ui/consolidation/scopes/:scopeId/deliverables/:deliverableId/archive` is served read-only via `GET /api/ui/consolidation/scopes/:scopeId/deliverables/issued/download` with `Cache-Control: no-store` and matching SHA-256 `ETag`.
- **Isolated restore verification:** [`verifyAndRestoreGroupDeliverable`](../../../packages/server/src/modules/fieldwork/group-deliverables.ts) verifies the exact `SHA-256` digest, `GROUP_DELIVERABLE_V1` schema, `firmId`, `groupId`, and `scopeVersionId` before writing `group-deliverable.json` and `retention-manifest.json` to an isolated temporary directory.
- **Negative boundaries:** Wrong-firm expectations and tampered deliverable bytes throw before creating or writing any file into the target restore directory.

## Commands and observed results

- `bun scripts/run-bun-tests.ts --integration apps/api/tests/intercompany-ui.integration.ts` — passed **1/1** in **7.86 s** (**8.08 s** wall) on Testcontainers PostgreSQL 18.6 + live NestJS/Fastify HTTP.

## Explicit boundaries and non-claims

- Uses synthetic firms, consolidation scopes, and disposable Testcontainers PostgreSQL 18.6 only.
- Does **not** verify live Microsoft Purview retention labels, SharePoint custody, multi-period group retention policy automation, or live tenant deployment.

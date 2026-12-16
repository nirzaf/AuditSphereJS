# C14 · Native bookkeeping setup and counterparties

Reference: AuditSphere 68b7367. The original profile and client routes already exist; this change extends their behavior and maps the five client-scoped counterparty list, detail, create, propose and independent review operations. This is a constrained native mode, **not** a ledger conversion or a posting workflow.

## Setup and limits

The opt-in `AUDITSPHERE_NATIVE_BOOKKEEPING_ENABLED=true` flag is off by default. It never assigns permissions. Use only a new client with no existing accounting profile or reporting periods. With the flag off, native writes and client data access through the new party routes fail closed. A previously established native profile remains distinguishable and cannot silently become an external source.

* A current unconditional client-level BOOKKEEPING decision is required. The latest row must belong to the exact firm and client, not an engagement or opportunity, and carry the current client generation, decision actor, timestamp, template and snapshot digest. Older positive answers, conditional or stale decisions, and an unrelated service cannot substitute. A new profile binds the exact reviewed decision ID.
* A current matching internal reviewer or approver seat plus separate firm- or client-wide FIELDWORK_WRITE and NATIVE_BOOKKEEPING_PROFILE grants are required. Only first setup is available. A private database scope barrier prevents a concurrent external reporting-period creation and native setup from both succeeding.
* No existing external period, book, ledger or trial balance is repurposed. No default grants, client communications, provider calls, accounting postings or cutover are introduced.

## Client master data

`/api/ui/accounting/clients/{clientId}/counterparties` exposes a scoped, zero-based catalogue (25 by default, 100 maximum) and explicit, reviewed creation. CUSTOMER and SUPPLIER include BOTH. Legal name and country screen duplicates using normalized keys. External system and reference must occur together or both be absent. Their scoped identity is a database-derived, unambiguous UTF-8 tuple digest, not a compatible external provider identifier or a claim to reproduce the .NET hash bytes.

The `/{partyId}` view includes the effective amendment independently of the current history page. A reviewed `/amendments` request proposes contact and display changes against the effective revision. The original legal identity is immutable. A different authorized user decides the exact proposal and revision through `/{amendmentId}/review`. Competing proposals are allowed; only one can advance an effective revision. A stale competitor can be rejected, not approved. Requests do not fabricate idempotency keys or retry a lost acknowledgement.

Access requires the exact seat and client-wide work grant plus COUNTERPARTY_MANAGE for creation and amendment or COUNTERPARTY_REVIEW for an independent reviewer. Either authorizes reads. Existing scoped history can remain readable when a mandate is no longer active, with mutation disabled. Signed-in scope, current mandate and grants are checked again before returning reads or committing writes. The new records are append-only. PostgreSQL compares normalized keys rather than accepting caller assertions.

## Reproduction

* `apps/api/tests/client-acceptance-ui.integration.ts`: separate synthetic client, actual checklist answers and required evidence uploads, authorized acceptance, separate native setup, duplicates, scoped grants, non-self review, competing proposals, rejection, immutable effective state and revocation. PostgreSQL 18.6, migrations 120–121.
* `RUN_BOOKKEEPING_PROFILE_BROWSER=1` or `RUN_BOOKKEEPING_PARTIES_BROWSER=1` on that fixture with production Angular assets: review a first profile, or create a supplier, propose a revision and approve under an independent user. The browser uses real authenticated loopback requests only.
* `packages/server/tests/counterparty-input.test.ts` covers normalization, length bounds, invalid identity fields, exact Int64 revisions and paging. Angular accounting workspace and counterparty tests cover both native markers and unchanged legacy contracts.

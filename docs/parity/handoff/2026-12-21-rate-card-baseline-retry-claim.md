# STE charge-out baseline retry

Sole integration writer, based on `2e2223c9`. Scope: rate-card baseline setup in `packages/server/src/modules/practice/rate-cards-ui.ts`, existing signed-in `apps/api/tests/rate-cards-ui.integration.ts`, and T139 evidence. Preserve exact approved amounts, existing firm scope, draft and independent-review policy, ordinary manual revisions and historical rates. Exercise two ordinary simultaneous setup requests using the synthetic signed-in PostgreSQL fixture; do not alter collaborator-owned intake, browser/UI, schema, permissions or operations.

The change is limited to atomic baseline setup and uses the already-existing same-firm authority and lock. No policy, provider, original repository or UI change. See [T139 evidence](../../evidence/T139/ste-baseline-retry-2026-12-21.md).

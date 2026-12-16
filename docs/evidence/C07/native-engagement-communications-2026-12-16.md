# Engagement communications: supported records

`GET /api/ui/engagements/{id}/communications` projects two native sources
for the signed-in engagement manager. It is **not** the complete .NET
timeline: the response deliberately returns `supportedCount` and
`unsupportedSources`, not a fabricated `totalCount`. PBC provider email and
audit-deliverable notifications are not represented. An empty result means
no records from the supported sources, not proof that nobody was contacted.

- The manager must have the active role, exact engagement membership and
  current scoped grants for engagement read, review resolution and external
  communication read. A fresh authority snapshot and session check precede
  return. Responses are not cacheable.
- Routed correspondence is recorded dispatch only. A commercial notice
  must trace to the engagement's proposal or fee milestone. A voucher also
  requires the matching payment, voucher document, agreement and quotation.
  Neither provider hand-off nor provider acceptance counts as delivery.
  Message bodies, routing evidence and payment details are not returned.
- Count and newest 200 rows use one authorized snapshot, ordered by
  timestamp descending, UUID ascending and source. See the authenticated
  `fee-payments-ui.integration.ts` and `engagement-communications.spec.ts`
  for the scope, ordering and disclosure contracts.
- There is no outbox or provider call. Historical client requests and
  unsent drafts never create communications in this timeline.

The local Chromium journey opens the engagement's messages panel through
the production Angular build and a real Fastify API backed by isolated
PostgreSQL 18.6. It checks the 200 rendered rows, queued and recorded
statuses, visible source exclusions and a separate denied staff session.
It uses synthetic records, not provider or production transactions.

[Parity matrix](../../parity/README.md)

# OPS-03 / AC-49 · Preserve historical receivables across upgrade and restore

The normal [local upgrade rehearsal](../../runbooks/local-services.md#isolated-schema-upgrade-rehearsal) now inserts two posted invoices **before** it takes the old-schema backup. The invoices have the same visible client name and invoice number but belong to distinct firms, clients and billing accounts. They have separate currencies, exact receipt/allocation, approved reversal, issued credit, and independently approved and rejected due-date revisions. The approved due date stays 12 January 2027. The later rejected date remains visible history, not an effective extension.

| Synthetic scope | Total | Applied receipt | Approved reversal | Issued credit | Open balance |
| --- | ---: | ---: | ---: | ---: | ---: |
| QAR firm | 9,007,199,254,740.991231 | 0.333333 | 0.111111 | 0.000001 | 9,007,199,254,740.769008 |
| USD firm | 1.000005 | 0.100004 | 0.010003 | 0.000002 | 0.910002 |

`bun --bun run migration:rehearse` compares the identifiers, versioned terms and actors, and exact six-place balances and timestamps after the forward migration and replay, in each independently restored logical backup, and in the upgraded source after both restores. These are the same [historical receivables reconciliation rules](receivables-settlement-aggregation-2026-12-21.md), now checked on records present at the upgrade boundary, not populated afterwards. The fixture does not use a caller-supplied database URL.

On Bun 1.5.0 and PostgreSQL 18.6, the exact 108 → 324 rehearsal completed in 22.06 seconds. The old-schema dump/restore took 78/1,550 ms; the upgraded dump/restore took 202/5,537 ms. These are fixture timings, not recovery targets.

The scope is synthetic PostgreSQL schema upgrade and logical recovery only. It does not prove a full .NET data extract/import, staging load, production timing, point-in-time recovery, external backup custody or any release authorization. Those gates remain open.

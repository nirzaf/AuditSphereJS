# Native nonbillable practice time

Reference: AuditSphere `bf9f44137377c850af4f750dc42fd75f71a67755`,
`PracticeTimeService.cs` (draft, submit, return and independent approval).
The later source revision `68b736788a1b960d3b3ad8da80909b102e636d7d`
changes tests and release machinery, not the practice-time implementation.

## Storage boundary

Migration 108 keeps immutable drafts and their append-only event streams separate
from priced `PracticeTimeEntry` records. A draft never becomes billable here,
even after an independent approval. Existing pricing, unbilled-time and invoice
projections do not read this stream. There is no import or synthetic backfill.

Each origin pins its exact firm, client, engagement, task, native binding and
assignment, phase, risk and mapping snapshots. The database rejects mismatched
lineage, missing origins, held or closed tasks and overlaps by firm, owner and
work date. Intervals are half open. A return requires a reason; resubmission
advances the round without replacing history. The owner cannot approve or return
their own work. Role and session authorization remain service responsibilities.

The PostgreSQL workflow-task integration fixture exercises adjacent and competing
intervals, inconsistent scope, missing origin rollback, review races, event order,
self-review and mutation refusal. The migration rehearsal checks local role
permissions and restores a disposable dump. This is not a live migration.
Retain the additive tables and the existing parent constraints on application
rollback; do not delete approved history or convert it into priced entries.

[MIT License](../../../LICENSE)

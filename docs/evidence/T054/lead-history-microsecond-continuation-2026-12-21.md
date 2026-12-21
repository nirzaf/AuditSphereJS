# Lead activity history keeps the exact retained timestamp

The [pinned .NET lead workspace](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/CommercialWorkspaceQuery.cs#L123-L159) pages activity by the exact stored timestamp and event ID, displaying each page in chronological order. On JS `4e37c455`, the signed-in lead detail returned `403 crm.invalid` when it was given its own older-history key for an event stored with sub-millisecond precision.

The corrected read returns the exact retained timestamp and uses it for the anchor and exclusive comparison in the same firm/lead repeatable-read snapshot. An equivalent offset still identifies the same UTC instant, and millisecond values keep their previous wire format. Existing commercial authority, chronological display, legacy history-gap marker and append-only records are unchanged. Opportunity pagination and all workflow writes are outside this change. The board now uses the same timestamp helper with unchanged behavior.

The signed-in PostgreSQL fixture retains 202 synthetic discovery events, including an exact timestamp tie across the page boundary. The newest page displays 200; the older page recovers the two remaining events in order with their original opportunity references and no duplicates. The event count remains 202 after the reads. Re-run both the lead detail and board regressions plus shared CRM and lead workbench via `bun --bun run verify:task -- T054`.

No schema, role policy, signing, provider, deployment or newly verified acceptance claims.

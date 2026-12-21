# Lead detail can continue its retained opportunity list

The [pinned .NET lead workspace](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/CommercialWorkspaceQuery.cs#L52-L83) pages one lead's opportunities by descending creation timestamp and ascending ID. On JS `a694cdd3`, an ordinary signed-in request for the next page returned `403 crm.invalid` when the page's last card had sub-millisecond precision in PostgreSQL. The board and the lead's separately paged event history were already fixed; their changes did not update this list.

The opportunity projection now emits the exact stored timestamp and validates the anchor inside the same authorized firm/lead repeatable-read snapshot. It keeps the existing millisecond timestamp format and uses the precise comparison for the exclusive boundary. Opportunity ID sorts ascending on an exact tie, even though the adjacent activity-history list sorts equal-timestamp events the opposite way.

The signed-in PostgreSQL regression covers 202 synthetic retained opportunities across pages of 100, 100 and 2, with an exact timestamp tie across the first boundary. It compares every returned ID and timestamp, with no duplicates or omissions. The same test still checks the independent activity history and existing proposal/evaluation read. Verify with `bun --bun run verify:task -- T054`.

No change to app roles, proposal approvals, opportunity state, schema, UI, external services or deployment.

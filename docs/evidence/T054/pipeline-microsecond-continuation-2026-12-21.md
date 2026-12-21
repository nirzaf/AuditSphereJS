# Pipeline Load more keeps the exact card order

The [pinned .NET pipeline query](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/CommercialPipelineQuery.cs#L93-L114) uses the exact stored creation timestamp and opportunity ID when continuing a filtered stage. On JS `3f763f08` the signed-in board could return HTTP 400 for its own next-page request: an opportunity kept six fractional digits in PostgreSQL, but the response and cursor comparison used the millisecond JavaScript Date.

The board now emits the exact timestamp for each opportunity and compares the same stored tuple in its repeatable-read transaction. Existing millisecond timestamps keep their wire format. Filters, exact anchor validation, creation-time/ID order, and authorization are unchanged. A timestamp expressed with a different offset is converted to the same UTC instant without dropping its precision.

The existing signed-in PostgreSQL board fixture now pages 12 synthetic opportunities within one millisecond, including two tied exactly across the page boundary. It verifies all IDs and precise timestamp values, no duplicates or gaps, matching summaries, offset round-tripping, and rejection of a timestamp that differs from the selected card. Ordinary millisecond, filtering and authority tests remain in the same suite. Run `bun --bun run verify:task -- T054`.

No other opportunity pagination surface, workflow, role, UI, schema or deployment changed.

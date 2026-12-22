# Filter resource allocation options before loading labels

22 December 2026. The pinned [.NET resource planning workspace](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/ResourcePlanningWorkspaceQuery.cs#L14-L24)
selects only active engagements from the planner's firm. AuditSphereJS used to
fetch every firm engagement and then remove ineligible options after doing the
related client projection. The same firm filter now includes the canonical
active lifecycle states in PostgreSQL. The existing label, ordinal ordering,
ID tie-breaker, limit of 200 and final authority check are unchanged. Sorting
and limiting stay together in the reader to preserve the established ordering,
rather than using an environment-dependent database collation.

The signed-in fixture verifies 447 engagements in its disposable firm; 206
are in options-eligible lifecycle states. PostgreSQL's option predicate can
return these 206 eligible candidates instead of 447 firm candidates. The HTTP
response contains the exact first 200 labels after sorting, with two equal labels
ordered by ID. Draft, completed and archived history sort before eligible
options in the fixture but cannot consume a slot. The capacity grid in the
same response remains identical. These are fixture cardinalities, not measured
query bytes, elapsed time, or a staging performance claim. Nothing changes
staff assignments, planning commands, lifecycle state, or tenant permissions.
No acceptance, external-provider, or replacement count changes.

Local verification: the real signed-in PostgreSQL resource-plan integration
passed (14.097 s total); unchanged Angular resource-plan component tests
passed 16/16 (7.337 s). The full affected gate passed strict TypeScript, both
production Angular builds and 640 Bun tests (51.729 s). Contracts, lint, fresh
migrated TypedSQL, CI workflow, traceability and the 991-package dependency
audit also passed. No new browser or live load claim.

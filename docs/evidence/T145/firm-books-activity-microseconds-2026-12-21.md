# T145/C22 · Firm books activity in exact posting order

The pinned [AuditSphere firm-books query](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/FirmOperationsServices.cs#L929-L979) orders operating activity by posting instant before breaking ties with journal, account and line. Its report identity also includes that instant. AuditSphereJS already stores six fractional digits in PostgreSQL, but displayed dates came through JavaScript `Date`; sorting on them erased differences within a millisecond.

The signed-in synthetic fixture has 99 earlier activity lines and two balanced postings at `07:00:00.123100Z` and `07:00:00.123900Z`, with journal numbers in the opposite order. Against the unchanged service, the later posting incorrectly ended page one and the earlier posting started page two. The corrected query orders on exact database microseconds before the existing tie-breakers and binds the same exact value into the report identity. Page one, its continuation and CSV now agree on the two entries; they keep the same 101 activity lines, QAR 104 revenue and balanced accounts. The HTTP/CSV date presentation, decimal arithmetic, firm scope, posting rules and stored rows are unchanged.

A first page loaded before this release has the older snapshot identity. It must be reloaded before requesting another page or exporting; the existing stale-report response handles this. Rolling back the code has the same refresh requirement. The date-order fixture creates the source-shaped posting once in isolated PostgreSQL 18.6 with the normal balance constraint active; it does not change immutable rows. It does not claim a live finance rehearsal, direct execution of the original .NET app, or acceptance-counter promotion.

## Executed checks

- `bun --bun run verify:task -- T145`: server build and OpenAPI comparison, one PostgreSQL reconciliation test and two Angular report tests passed.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/firm-trial-balance-ui.integration.ts`: original ordering failed as described; the corrected signed-in fixture passed with the unchanged balance, denial, export and stale-report checks.
- `bun --bun run verify:affected`: strict compilation, both production Angular builds and 611 Bun tests passed on the exact code.

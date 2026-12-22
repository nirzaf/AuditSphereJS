# Exact calendar dates for client relationships and routing

22 December 2026. Baseline `70ac1a8b373b40b6e2c9a0b7e61a3e8568e29eb4`,
C04/T052. The pinned .NET source parses
[relationship dates](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Api/Ui/UiEndpoints.ClientRelationships.cs#L249-L267)
and [routing dates](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Api/Ui/UiEndpoints.ClientRelationships.cs#L343-L361)
as civil days, and [uses a valid as-of day](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Api/Ui/UiEndpoints.ClientRelationships.cs#L407-L425)
instead of defaulting to today. This slice covers valid four-digit ISO dates
that the JS UI already sends, not every .NET culture-dependent input format.

The former JS parser used JavaScript's 1900-based `Date.UTC` behavior for
years 0 through 99. It treated a valid low year as invalid; resolving an
authorized historical routing consequently selected today's recipient in the
synthetic signed-in baseline. Both readers now share the existing Commercial
date-only helper. It checks the exact rendered calendar date without shifting
the year. Blanks, truly malformed dates, reversed ranges, authorization,
and case/format rules are unchanged. A routing resolution is a read, not a
dispatch. No contact, permission, role or communication policy changes.

The two signed-in fixtures use only synthetic records. They compare the exact
days stored and returned by PostgreSQL, the `EXPIRED` hierarchy state, both
inclusive boundaries of a historical contact assignment, and the absence of a
matching route just after it expires. A four-digit leap-year assignment is
preserved; year zero and a nonexistent leap day are refused. Invalid as-of
input keeps the existing fallback, distinguishing it from real historical
data. The original .NET HTTP application was not run. No production data,
provider, release, or broader acceptance claim.

Verification: the signed-in routing and relationship tests passed on separate
disposable migrated PostgreSQL fixtures (28.408 s combined). The T052
commercial CRM and client archive regression passed (29.699 s). The existing
Angular client-relationships component tests passed 20/20 (19.745 s); no new
browser journey is claimed. The affected gate passed strict server/test/tool
TypeScript, both production Angular builds and 641 Bun tests (58.286 s).
Lint, contracts, freshly migrated TypedSQL, workflow, traceability and the
991-package dependency audit passed.

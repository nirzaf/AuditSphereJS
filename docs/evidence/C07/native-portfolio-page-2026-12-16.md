# Native portfolio: scoped client page and dashboard

The client page (`GET /api/ui/portfolio`) groups only engagements for
which an active staff member has a matching seat and a current read
grant. Search, totals and paging apply to this authorized set. The
ordered basis, including off-page engagements, is verified again
before returning the page. A grant alone does not expose clients
without a readable engagement; that is narrower than the .NET cohort.

The dashboard (`GET /api/ui/portfolio/workspace`) marks responses
with `nativePortfolioMetrics: true`. Open holds and queued or running
engagement operations cover the full authorized engagement scope,
not just the displayed search results or page. The latter count does
not represent all .NET durable operations. It excludes failed,
unknown and terminal operations, as well as unrelated outbox rows.

The tenant indicator reflects one recorded active Microsoft connection
with verified consent, activation and verification timestamps for the
current firm. It neither reads credentials nor checks provider health.
The native view marks unavailable release and package data explicitly.
Compatibility zero or empty fields are not evidence of no outstanding
releases or packages.

See `portfolio-ui.integration.ts` and `portfolio-workspace.spec.ts` for
the authorization, paging and display contracts.

Local Chromium opened the production Angular dashboard against a
real Fastify and PostgreSQL 18.6 fixture. The three operations and two
open holds stayed visible through the client search; unrelated clients
stayed hidden, and the unsupported indicators stayed unavailable.
No Microsoft tenant or external system was contacted.

[Parity matrix](../../parity/README.md)

## Retained legal client names

The [reference portfolio](https://github.com/nirzaf/AuditSphere/blob/f79de08aeea38d7f080c02f94804ecea6064563d/src/AuditSphereOps.Application/Practice/PortfolioQuery.cs#L30-L43) uses legal names for search, ordering and display. The target uses the retained legal name across the scoped client page, workspace, CSV and context picker. Legacy rows without one still use their existing name; the eligible clients and engagements are unchanged. The CSV still protects formula-like names.

The [synthetic PostgreSQL fixture](../../../apps/api/tests/portfolio-ui.integration.ts) reproduced the error before the change: searching for the legal name found zero clients instead of one. The same HTTP fixture passed in 6.75 s after the fix. It verified all four surfaces, paging and UUID lookup, legacy fallback, and exclusion of same- and other-firm records with the same legal name. No new endpoint, production data, or whole-group parity is claimed.

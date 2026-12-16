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

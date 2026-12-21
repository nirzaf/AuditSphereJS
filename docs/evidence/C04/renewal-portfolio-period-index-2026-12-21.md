# AC-07 · Scope annual renewal period checks to the client and service

The pinned [AuditSphere renewal query](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/PortfolioQuery.Renewals.cs#L54-L90) tests exact periods and overlaps for the same client and service route. `EXISTS` takes precedence over `OVERLAP`; only where neither applies do the existing due-date categories determine the status.

The JS query now groups retained periods by that exact client/service identity in the pass that finds the latest qualifying annual source. It no longer scans every returned historical period for every annual candidate. A short or unprofiled period remains relevant to overlap without becoming an annual source. This reduces application-side comparisons, not the number of historical rows read from PostgreSQL. No change to preparation scopes, fees, date rules, signed terms, or client state.

A signed-in PostgreSQL fixture exercises 28 authorized clients, each with older retained history. Two clients sharing the same date and legal name cross the 25-item page boundary by source engagement ID. Both pages preserve the matching 28-row count (25 overdue, 2 exists, 1 overlap) with no duplicate or missing sources. The same totals accompany the overlap filter. An exact successor beats another overlap, and a short period for another service does not block renewal. Existing exact-fee, year-boundary, and normal next-period preparation evidence remain in the same suites.

No performance target, staging migration, external verification, rollout or new checklist classification is claimed.

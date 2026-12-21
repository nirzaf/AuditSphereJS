# Planning budget actuals include independently approved no-charge time

**Scope:** T142 / R076, C08 planning read. This corrects the hours and charge-out interpretation of D-P51; it does not change rates, billing, budget approvals, or time-entry permissions. No schema, API contract, or Angular changes.

## Source and target

- The pinned [.NET planning query](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/EngagementPlanningQuery.cs#L31-L45) delegates to the budget breakdown. [Its budget calculation](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/PracticeTimeService.cs#L87-L124) includes approved no-charge and nonbillable duration at zero charge-out cost, groups by phase and risk, and keeps unknown or mixed billable cost unavailable.
- The existing JS `GET /api/ui/engagements/{id}/planning` now reads the latest approved budget, the unsuperseded priced ledger, and only currently APPROVED native nonbillable entries in the same firm, client and engagement. Native phase and risk come from the immutable time snapshot; duration and approval state come from its current projection. Native narrative and identities are not returned. Legacy priced snapshots retain the existing lack of risk attribution, existing rate/currency evidence, and rounding. Neither a no-charge entry nor the absence of a rate converts unknown billable cost into a known value.

## Reproduction and evidence bounds

The signed-in engagement-budgets integration uses a disposable migrated PostgreSQL database. On the previous implementation and the expanded fixture, `GET /planning` returns 121 minutes instead of 166; its UNASSIGNED row returns 30 instead of 75 minutes. With the correction, the signed-in route returns 166 minutes, including exactly 45 independently approved native minutes. The separate 60-minute draft stays excluded, and the priced total remains QAR 605. The existing priced correction still excludes the original 600-minute value. The unit regression also distinguishes a no-charge-only row from a row with an unknown billable rate. Re-run the calculation, signed-in PostgreSQL budget and practice-economics checks with `bun --bun run verify:task -- T142`.

This is a synthetic JS regression compared to pinned .NET source logic, not a same-data .NET runtime replay or end-to-end replacement claim.

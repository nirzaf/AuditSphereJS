# Exact amount per unbilled time entry

22 December 2026. Baseline: `4cd363a1ebc64aee94b3fe3682bad113cedeb61a`.
Scope: C22, T140/T147, the existing AC-39 captured-value policy. This is a
read-model and stored-snapshot correctness repair, not a change to charge-out
rates, approved time, billed amounts, recognized WIP, or professional policy.

## Source and observed issue

The pinned [.NET standard-value rule](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/FirmUnbilledTimeQuery.cs#L296-L309)
rounds minutes × captured hourly rate ÷ 60 once, to six decimal places using
[half-to-even](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Domain/Shared/Kernel.cs#L102-L112).
JS previously rounded an intermediate through the default Prisma Decimal
precision. For a synthetic rate of QAR `900000000000.000001` over 1,440
minutes it calculated `21600000000000.000023`. PostgreSQL 18.6's old
trigger obtained `21600000000000000024` micro-units but then reduced the
scale when dividing that integer by 1,000,000. The real signed-in fixture
was blocked before its report assertion: the old trigger refused the exact
stored amount with SQLSTATE 23514.

The new migration changes arithmetic inside that same insert guard only.
It compares exact integer micro-units, with half-to-even ties handled using
the quotient and remainder. It keeps the rate, grade, scope, missing-rate and
immutability checks. The report reuses the existing exact time-value helper
and still computes its own standard value from the captured rate and minutes.

## Synthetic verification

| Duration | PostgreSQL stored and signed-in JS-reported QAR | Standalone .NET 11 arithmetic |
| :--- | :--- | :--- |
| 30 minutes (tie rounds down to even) | `450000000000.000000` | `450000000000.000000` |
| 90 minutes (tie rounds up to even) | `1350000000000.000002` | `1350000000000.000002` |
| 1,440 minutes (exact micro-units) | `21600000000000.000024` | `21600000000000.000024` |
| 1,560 minutes across three dates | `23400000000000.000026` | `23400000000000.000026` |

The signed-in fixture checks the finance endpoint against the rows PostgreSQL
actually stored, refuses an inexact insert, and reads the whole subtotal.
The isolated .NET calculation executed the pinned arithmetic expression and
rounding method, not the whole original HTTP application. Existing tests
still verify unknown captured rates, billing classifications and complete
subtotals across pages. No stored rows are rewritten by the migration. If an
earlier snapshot already contains a rounded amount, any provenance review or
historical correction requires a separate decision. No staged or live
migration was run, and no acceptance or replacement count changes.

Local gates: `verify:affected` passed strict server, test and tool TypeScript,
both production Angular builds, and 639 Bun tests (46.253 s). T147 passed
(27.645 s), including fresh PostgreSQL receivables and signed-in billing; T140
passed (12.825 s), including the existing time-entry database invariants.
The unchanged Angular unbilled-time spec passed all six tests (10.60 s);
this is a component check, not a new browser journey for the exact amounts.
Lint, canonical contracts, migrated TypedSQL, workflow and traceability
checks passed; the dependency audit found no moderate-or-higher findings
among 991 packages.

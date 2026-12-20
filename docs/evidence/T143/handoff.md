# T143 · M5-02 · AC-40 · Contract realization, 2026-12-20

The initial control review at 9836fba7 covered contribution and billing but
missed the distinct contract realization percentage in requirements.html.
This follow-up on main (base f099b641) adds the missing calculation and display.
It retains D07, the D25 contribution label and both pre-existing billing ratios.

The practice analytics endpoint now returns nullable decimal text in
`contractRealizationPercent`. It divides the agreed fee by lifetime approved
billable standard value in contract currency using existing decimal percentage
rounding. The Angular contract comparison tolerates an absent field from older
servers. Missing contracts, incomplete captured rates and zero denominators
produce no percentage. No migration, posting, rate or permission changed.

- Baseline on ee0050f5 passed both analytics HTTP suites and 12 Angular tests.
- Bun 1.5.0 on f099b641 plus this change passed `bun --bun run verify:task -- T143`
  (server build, contracts, seven contribution cases, two disposable PostgreSQL
  18.6 HTTP suites and 12 Angular tests). QAR 20,000 / 25,000 gave 80% while
  billed ratios stayed 22.5% and 18%. No approved time and a missing historical
  rate both yielded null.
- `bun --bun run verify:affected` passed both production builds, type checks,
  boundaries and 572 unit tests. `bun --bun run lint` and
  `bun scripts/verify-ci-workflow.ts` passed.
- Playwright CLI against the built UI with synthetic local responses at 390×844
  and 1440×900 showed 66.7% beside the 50% billing preview and n/a for missing
  data. The table scrolled within its container. After supplying the fixture's
  missing navigation response, the final page showed no console errors or HTTP
  failures. This was separate from the PostgreSQL API checks.

Professional sign-off and production acceptance remain external. The additive
field and column can be reverted together without changing stored financial data.

## 2026-12-20 · Measure independent work-program review attempts

The [pinned original practice analytics](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/FirmOperationsServices.cs#L400-L422) counts both reviewed and changes-required decisions in the requested period and measures each against the exact submitted revision. AuditSphereJS already retained both decisions from work-program reviews; the existing Practice analytics read counted only separate manual-procedure approvals.

The same authenticated Practice API now includes independently accepted and returned work-program attempts. Historical returns survive later acceptance. A duration needs the exact preceding submitted revision and valid chronology; excluded records do not contribute to the mean. The UTC range applies to the decision, not the submission, and the engagement cursor does not change the firm-wide count. The existing manual-review population and report permissions remain unchanged. Timing is operational only and does not establish review quality or audit clearance.

The signed-in regression against unchanged `fe000dff` received zero decisions after real submit, return, resubmit and accept commands. Fixed-clock PostgreSQL fixtures cover a prior-month submission, the exclusive upper decision boundary, a missing matching revision, reversed chronology, and half-even rounding (5.25 to 5.2 hours). No UI, authorization, reviewer workflow, accounting policy, provider or acceptance classification changed.

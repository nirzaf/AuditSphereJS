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

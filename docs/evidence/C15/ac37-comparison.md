# AC-37 intercompany comparison

The reference is AuditSphere commit `1f452b1068fc9efd1fe51c02a2d6eb97b07c2941`. Local tests used synthetic data in disposable loopback databases. The reference required .NET SDK 11.0.101 with locked restore and PostgreSQL 19.0. AuditSphereJS uses Bun 1.5.0 and PostgreSQL 18.6. No production connection, provider or customer data was used.

## Reference checks on 2026-12-20

The following three tests passed unmodified in `tests/AuditSphereOps.Api.Tests/ConsolidationWorkspaceApiTests.cs`. All three passed again with the fixture changes below. Only tests in the disposable reference checkout were edited. Application code was unchanged.

- `IntercompanyMatches_RequireIndependentCurrentGroupReviewAndHistory` also submitted the existing outside-perimeter pair (seller 1200.123456, buyer -1200) with matched amount 1200.000001 and required HTTP 400.
- `ConsolidationJournalApproval_ReservesEachMatchOnceAndRollsBackConflictingMultiMatch` used the IC-2 approved match below for its concurrent approval case. Both competing journals linked both AR and AP lines to this match, with a 0.000001 debit and equal credit. Exactly one approval succeeded and one returned HTTP 409. The original independent reviewer, reservation and rollback assertions remained in place.
- `ScopeWorkspace_EliminationJournals_CanCreateReturnResubmitAndApprove` exercised the original elimination journal lifecycle.

For the read-side comparison, add an xUnit fact inside the reference `ConsolidationQueryTests` class using its existing `PgTestSchema.CreateAsync()`, `SeedAsync(pg)`, `Actor(f.Manager, "Partner")` and `AuditSphereDbContext(pg.Options)`. Seed these two submitted matches in order one second apart for the same firm, group, scope and pair of fixture clients. Use RECEIVABLE_PAYABLE, AR, AP, H1, QAR, GROUPED, group G1, reason Timing and evidence Tie out. Store each signed difference as the decimal sum of its two sides.

| Reference | Seller | Buyer | Matched | Difference | Residual |
| --- | ---: | ---: | ---: | ---: | ---: |
| IC-2 | 1200.123456 | -1200 | 1200 | 0.123456 | 0.123456 |
| IC-3 | 1200 | -1200.123456 | 1200 | -0.123456 | 0.123456 |

The added fact `AuditSphereJsGroupedQarComparison` passed. It called `ConsolidationQuery.GetIntercompanyExceptionsAsync(db, actor, f.ScopeId, true, 2, 1)` and asserted two unresolved matches, net 0, gross 0.246912, and exactly IC-3 with difference -0.123456 and residual 0.123456 on page two. This checks the read model independently from the approval race. The systems generate their own IDs and actor records.

## AuditSphereJS and browser checks

On an isolated main checkout based on `f0a78895` with the new row assertions and active audit source display changes, run `bun scripts/run-bun-tests.ts --integration apps/api/tests/intercompany-ui.integration.ts` with `RUN_MATCH_BROWSER=1`, `AUDITSPHERE_NODE_BIN` pointing to Node 26.15.0 and `AUDITSPHERE_REFERENCE_BUILD` pointing to the independently compiled reference UI. Build the reference with its original angular.json and the pinned workspace Angular dependencies as described in the C06 handoff. Both screens read the same local Fastify API. The .NET checks above used independent PostgreSQL fixtures with matching financial inputs.

The test passed in 90.14 seconds. The second page matched all five reference assertions. Overmatching by 0.000001 was rejected, the competing approvals returned 200 and 409, and the rejected multi-match journal left no partial review. Chromium passed both sessions, including byte comparisons of the reference and target intercompany and journal regions at 390 and 1440 pixels. Earlier local runs hit the migration and parent test timeouts. The isolated rerun retained all timeouts and the rate-limit wait. D10 and live group custody remain open.

## 2026-12-20 · Duplicate source claims and split elimination lines

The earlier comparison proved exclusive journal reservation by match ID. A second
match ID could still claim the same transaction, and a balanced journal could
exceed its match across several lines. Against d2433441 the original suite passed
but the new over-limit journal and both concurrent submissions all returned 200.

The follow-up on main through 45170134 uses the existing firm write lock.
Within a perimeter, source identity uses the submitted transaction reference,
ordered counterparties, taxonomy pair, account nature, period and currency.
A change of grouping, evidence or amount cannot reclaim that source. This
assumes distinct source references for distinct transactions. Matching does
not infer that two different references are aliases. The existing immutable
match retains its residual. No migration or change to historical records.

With Bun 1.5.0, PostgreSQL 18.6 and the compiled Fastify application:

- `bun scripts/run-bun-tests.ts --integration apps/api/tests/intercompany-ui.integration.ts`
  passed. Competing submissions gave 200 and 409. A replay with revised metadata
  gave 409. Separate debit and credit tests rejected 1,200.000001 against 1,200
  with HTTP 400 and no stored journal. Two 600 lines per side were accepted.
  The new boundary draft raised the expected draft-inclusive journal count to
  six. Approved journals remained three.
- With the same command and browser settings above, both Playwright comparisons
  passed using Node 26.15.0 and the retained reference UI build. The fixture
  exercised match history, journal review and run approval. The .NET API suite
  was not rerun for these additional destination checks.
- The same integration runner passed consolidation-ui, consolidation-period-alignment-ui
  and advanced-consolidation-ui under apps/api/tests. `bun --bun run verify:affected`
  passed both Angular builds, type checks and 572 unit tests. Lint, contract
  checks, CI workflow checks, lifecycle and traceability checks passed.

D10 retains the supported profiles. Foreign-currency perimeter approval still
requires verified translation inputs and results under group-capability.ts.

## Match pairs in calculation and offline restore

At base `e80f425`, two new regressions demonstrated that unrelated seller and buyer IDs could offset in a balanced run. An offline fixture changed both occurrences of the buyer ID, recalculated the manifest and file hashes, and still published the report. This tests internal consistency with a supplied digest. It does not establish independent custody.

The shared calculator now requires one seller and one buyer per automatic match with the same account nature and absolute six-place amount. It compares IDs case-insensitively without changing serialized values. Tests cover reversed input order, a one-millionth discrepancy offset by another match, duplicate IDs in mixed case, zero amounts and valid multiple pairs. The restore test checks that no files are published on rejection and the original report restores successfully. The existing .NET hash fixture remains unchanged.

Journal lines retain their separate validation because they may be split and the v1 manifest omits the parent journal ID. The check does not infer source approvals, change signed balance rules or authorize new D10 cases.

Local verification passed lint, affected builds and type checks, 651 unit tests, contract checks and five PostgreSQL integration suites (intercompany, consolidation, period alignment, scope correction and advanced consolidation). With RUN_MATCH_BROWSER=1 and RUN_TRANSLATION_BROWSER=maker, five Chromium runs covered match history, group roll-forward and component translation. The malformed pair cases were exercised in the calculator and offline restore tests.

# Native audit engagement progress (partial)

Comparator: .NET `AuditSphere` at `bf9f44137377c850af4f750dc42fd75f71a67755`,
`EngagementProgressQuery.GetAsync` (blob `f098dee7046e96ac7a5ca149fa54c475aff91459`)
and `EngagementProgressCalculator.Calculate` (blob `b1eebdfcd20f1c02424e779084d0e29bacec115e`).

## Scope

`GET /api/ui/engagements/{id}/progress` measures work done, not approval to
issue a report. It covers `FinancialStatementAudit` with [commercial stages and
initial planning](commercial-lifecycle-2026-12-16.md). The caller needs both
engagement read access on a matching assignment and scoped task work authority.
A repeatable-read snapshot supplies the workload, current dependency graph and
lifecycle gates. A second snapshot checks both grants before returning any figures.
Detailed commercial reasons and links require firm-wide management authority in
both reads; otherwise the tracker gives a restricted message and a generic hold
gate where applicable.

The supported workload is native manually created workflow tasks with exact
creation records, plus unbound time records in the unassigned phase. Required
steps determine the percentage. An empty denominator displays a dash. Completing
every required task with an outstanding gate returns 99%, not 100%. Optional
steps are separate, a held task has no action link, and a completed prerequisite
must remain current through its predecessor chain.

Unknown bindings, mixed retained period tasks, a broken or cyclic graph, more
than 500 tasks or 4,000 edges, unsupported routes and later lifecycle states
return `409 progress.evidence-unsupported` instead of misleading counts. The
calculator has synthetic conditional/rework vectors; this does not certify an
actual template, PBC, review, professional N/A or evidence-rule workflow.
No progress operation authorizes a release.

## Reproduction and evidence

* [Calculator vectors](../../../packages/server/tests/engagement-progress-calculator.test.ts)
  cover classification, denominator, ordering, prerequisites, holds and gates.
* [Creation](../../../apps/api/tests/engagement-creation-ui.integration.ts)
  and [fee payments](../../../apps/api/tests/fee-payments-ui.integration.ts)
  passed with authenticated NestJS, real PostgreSQL 18.6 and synthetic records
  (local PostgreSQL startup substituted for Testcontainers). The tests exercise
  create, suspend, resume and complete; independent grant revocation; cross-client
  and foreign-firm refusal; redacted holds; exact activation; pending uploads;
  withdrawal and unsupported states. The Angular tracker passed 16 TestBed
  cases using mocked HTTP.
* Run the creation test with `RUN_PROGRESS_BROWSER=1` after building the UI,
  installing Playwright Chromium and providing PostgreSQL via Testcontainers.
  Set `AUDITSPHERE_REFERENCE_BUILD` to the extracted source UI browser directory
  to additionally compare both builds. [The browser test](../../../scripts/parity/progress.live.ts)
  exercises a real logged-in engagement page with one completed task and a
  restricted open gate. Both Angular builds used the same live NestJS fixture,
  **not** a running .NET API.
* The .NET repository's [source build](https://github.com/nirzaf/AuditSphere/actions/runs/49841280435)
  supplied artifact `17020183358`, ZIP SHA-256
  `4aaa0349e8404c9fe29a1e772ea119d194c15a29ba55cdb87bfaf3304a6a6239`.
  Playwright with Debian Chromium 156 produced byte-identical expanded tracker
  screenshots at 390 px (`7aae0687100fd34e6c23530359f9f643ecf9a363bba62dd04c8fb501df42177d`)
  and 1,440 px (`1a5a7f997c25c7504838ce0fdf9e21ba01ea7b7a2dad8dd3b164348734d26fad`).
  These are paired-run digests, not stable golden images: the panel includes the
  evaluation time. Only that panel and state were compared. The local browser
  differs from the Playwright download. No production rollout was tested.

## Client and portfolio audit summaries (partial)

The client (50/page) and portfolio (10/page) GETs follow the source
`PortfolioQuery.Progress.cs` and `PortfolioQuery.Scope.cs` at the revision
above for ordering, zero-based pages, totals before paging and summary-only
steps. The port intentionally requires a live membership and **both** matching
engagement read and work grants before counting. No accessible engagement is
403, not an empty grant-only workspace. This is narrower than the source.
Read and recheck the complete bounded visible scope, including off-page IDs,
and recheck on-page detail authority and staff session before returning totals.
Reject more than 100 visible assignments, mixed unsupported services/states
or an unprovable on-page workload with an explicit 409. No hidden row counts,
partial gate details or inferred completion are returned.

The PostgreSQL engagement creation suite covers both pages, empty next pages,
redaction, invalid paging, unsupported mixed services, period order, foreign
scope and loss of each grant. The optional browser run above also loaded the
signed-in client and portfolio lists. The paired Angular builds against the
same NestJS fixture produced identical summary captures (SHA-256):

| Panel | 390 px | 1,440 px |
| --- | --- | --- |
| Client | `cfa83f9a3cf756c891cce8dfcb767024128c719baa3c1b1309db6e51ba6a39ce` | `d6f156263e1d94107a849a671bfe9efdefec8acf78038526fba2e8297d8aae72` |
| Portfolio | `290163b0e43e7ec59980ecacddbbfda8c1596fe821eff56eefccfdb7770d27e2` | `8af019622c9e407d14304ded4d1c3c66dbb18ac2281f16f0a7edc097371c6aeb` |

These comparisons do not exercise a .NET database or establish coverage of all states.

## Grouped tracker and drill-down (partial)

[Client progress query](https://github.com/nirzaf/AuditSphere/blob/bf9f44137377c850af4f750dc42fd75f71a67755/src/AuditSphereOps.Application/Practice/PortfolioQuery.ClientProgress.cs)
is the comparison basis. Both grouped routes filter only the scoped cohort
described above. Each page contains at most ten clients or ten engagements.
Client rows preview at most three engagements, ordered by descending period
end and then ID. Service options reflect the authorized set before filtering.
The API checks the session, scope and every contributing identity again before
returning the response. Unsupported matched services or lifecycle states
return a conflict, never partial totals. Task-level evidence is evaluated only
for the rendered summaries. Source grant-only clients with no qualifying
engagements remain outside the target scope; name sorting is ordinal, not
verified against every database collation. This is not full portfolio parity.

The PostgreSQL creation fixture exercises both actual GETs, the fourth
engagement beyond a three-row preview, empty pages, inclusive date overlap,
mixed-case search, archive filtering, tenant refusal and invalid filters.
The Angular portfolio workspace file passed 22 tests. The optional Playwright
run above opened the real grouped tracker, expanded four engagements
and filtered the totals down to one client and two overlapping engagements.
The drill-down table matched the same source build at 390 px
(`fa8ea37f238266e4d4662f8690cbc274fa6e032a15e3ce2b1e2bb1a95a96fc6b`)
and 1,440 px
(`63011e23c57283e962007be869890a268459817ddaeb34fedfe0179f0449d61c`).
The comparison excludes the changing evaluation timestamp outside the table.

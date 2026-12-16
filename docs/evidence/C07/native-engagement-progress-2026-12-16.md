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
This change does not expose client/portfolio lists or authorize a release.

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

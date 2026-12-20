# AC-48 · Queued statement and large package read-back

Local synthetic exercise based on main `17a62e92`. No production data or provider calls.

A reviewed chart with 305 accounts uses four requests because each accepts at most
100 accounts. The additional 300 asset balances form 100 balanced journals
(+1, +2, −3 QAR). The fixture reads all 308 ledger lines over 13 pages and
checks the original statement totals. The standard five-account case remains
the default.

The browser initially showed an unsupported response after the canonical text
job completed. The package API returned 200 with 25,546 characters of report
text. The general Angular string decoder rejected anything over 20,000. Only
the staff package artifact now uses the same one-million-character ceiling as
the layout result JSON. This is a local UI bound, not a new server guarantee.
Ordinary text and all server limits remain unchanged.

Run after building the UI with the repository's pinned Node available for Playwright.

```sh
RUN_CANDIDATE_BROWSER=1 RUN_LARGE_STATEMENT=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts
```

The larger workload initially received HTTP 429 on the later comparative layout
publication. The scale fixture now allows one request window to elapse from
intake before that publication. Elapsed suite time includes pacing and setup.

## Limits

A separate 500-account layout attempt received HTTP 400 at draft submission.
The normalized lines alone exceed the 120,000-character command limit. The
500-line schema limit does not guarantee a draft of that size fits. The
[2,500-row direct render](ac48-statement-size.md) exercises a separate envelope.
Staging load, agreed production targets and live alerting remain open.

## Local results

The default integration run passed in 75.29 s. The large run passed in
117.34 s including Playwright candidate promotion and retained PDF reopening
(8.6 s) and authorized queue preview (1.7 s). These are test durations, not
service latency measurements. Downloaded PDF (543,874 bytes), DOCX (6,702)
and XLSX (11,675) matched sealed receipt hashes and preserved all 300 added
labels in order. ExcelJS also checked each added signed current value.

Verification passed with Bun 1.5.0 and Playwright on Node 26.15.0:
`verify:affected` (builds and 569 tests), `lint`, `contracts:check`,
`test:ui --include='**/accounting/package.spec.ts'` (13 tests), the
`packages/server/tests/pdf-renderer.integration.ts` suite (5 tests),
traceability and CI workflow checks. Revert this milestone to restore the
previous staff decoder and fixtures. No migration or API contract change.

## Editor preflight follow-up

The Angular editor now measures the reviewed command before sending it,
including the request ID, version fence, JSON escaping and empty-list
normalization. The 120,000-character receipt ceiling and the separate 500-line
schema limit remain enforced by the server. Local tab draft recovery remains
separate from submitting a reviewed command.

The Angular layout suite exercises the boundary and one character over, and
checks that an oversized command creates no pending intent or HTTP request.
With the UI built and pinned Playwright Node available, reproduce the browser
exercise against the disposable integration fixture with:

```sh
bun --bun run test:ui --include='**/accounting/statement-layouts.spec.ts'
RUN_LAYOUT_SIZE_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts
```

Playwright opened a validated successor, added ten reference-heavy groups,
observed the warning and disabled save, then removed one group. The remaining
edits survived, the alert cleared and review was required again. This exercise
checks size handling only. It does not publish the synthetic references or
prove a 500-line draft can be saved.

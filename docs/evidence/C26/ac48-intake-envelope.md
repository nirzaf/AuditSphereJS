# AC-48 intake measurements, 2026-12-20

**Proposed single-file sizes were refused.** The small workloads establish that each synthetic format parses. The proposed workloads hit admission limits before the five-minute performance budget could be evaluated. This is a local parser measurement only.

Run `bun scripts/parity/intake-envelope.ts` after frozen installation and server build. The diagnostic writes JSON and exits 1 if any sample is refused, returns fewer rows than requested or exceeds 300 seconds. An unexpected parser error propagates. Run `bun test tests/intake-envelope.test.ts` for the measurement regression tests.

Base `78df8e48`, Bun 1.5.0, macOS arm64, 12 logical CPUs, 24 GiB RAM. Three fresh processes used the listed order with no warm-up. The table reports median elapsed milliseconds from the parser call through counting returned rows or receiving a refusal. Generation and UTF-8 encoding were excluded. One synthetic period, alternating exact positive and negative 1.000001 amounts, unique account codes and ten lines per GL journal. All three processes exited 1 and agreed on every accepted count and reason.

| Profile | Requested rows | Bytes | Accepted rows | Median ms | Result |
| --- | ---: | ---: | ---: | ---: | --- |
| Workbook CSV | 50,000 | 1,525,024 | 50,000 | 53.389 | Parsed |
| Workbook CSV | 100,000 | 3,050,024 | 0 | 78.040 | 50,000-row limit |
| Period TB | 20,000 | 830,081 | 20,000 | 58.492 | Parsed |
| Period TB | 100,000 | 4,150,081 | 0 | 90.237 | 20,000 rows per period |
| Interactive GL | 5,000 | 471,859 | 5,000 | 27.045 | Parsed |
| Interactive GL | 5,002 | 472,049 | 0 | 17.388 | 5,000-row limit |
| Interactive GL | 250,000 | 24,916,859 | 0 | 0.074 | 10,000,000-byte limit |

No parser, worker, upload or security limits changed. Confirm the proposed envelope with the owner. Larger workloads require an approved import path with whole-source reconciliation, stable digests, retry safety and bounded resource use. Separately measure persistence, queue processing, mixed sessions, reports, browser latency and alert delivery in staging. These measurements do not certify any of those stages.

## 2026-12-21 multi-period persistence and retry

**One 100,000-row CSV passed locally across five distinct annual reporting periods.** The single-period trial balance, workbook and ledger refusals above still apply. No admission limit changed. This workload uses five annual trial balances for one client and engagement. Never divide a single accounting period into fictitious periods to fit a limit.

At base `52ef3b22` on macOS arm64, 12 logical CPUs, 24 GiB RAM, Bun 1.5.0 and isolated PostgreSQL 18.6, run after building the server with Docker available.

```sh
RUN_LARGE_PERIOD_INTAKE=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts
```

The fixture creates five reporting periods (2041–2045) and submits one 4,450,081-byte CSV through the signed-in multipart endpoint. Each period has 20,000 accounts, alternating positive and negative amounts equal in magnitude to the year plus 0.000001 QAR. A separate trial with seven decimal places on the last row returned the precision error for row 20,000 in 2045. Import returned 400 and the engagement's dataset count stayed unchanged.

| Corrected file | Preview ms | Import ms | Validation ms | Through validation ms | Retry ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Initial run before adding the error case | 262 | 6,243 | 155 | 6,659 | 309 |
| Full run including the preceding error case | 249 | 6,248 | 140 | 6,636 | 302 |

Intervals are rounded up separately. Totals start before preview and include import and the direct validation worker call, excluding fixture generation, the preceding refusal, human review time, retry and subsequent SQL assertions. Local validation ran immediately with no scheduling delay. Both measurements were below the proposed five-minute target for this file.

The retry reused the review and file bytes after validation. Each of the five sealed datasets retained the original file hash, a matching canonical CSV hash, the same dataset and operation IDs, one seal audit event and no independent source decision. No new validation work remained. PostgreSQL checks compared every account code, source line, entity, currency and signed amount, with exact zero net per period. Technical validation does not authorize a reporting source.

The default CI fixture uses ten rows per year and the same assertions. The standalone `bun scripts/parity/intake-envelope.ts` diagnostic still exited 1 for the unsupported sizes. A 100,000-row single-period file and 250,000-row GL file remain outside the measured passing profile. Peak memory, cancellation during import and staging workloads remain unverified here. D08 scope still needs owner agreement.

## 2026-12-21 disconnected accounting uploads

The trial balance and general ledger HTTP handlers now send a cancellation signal to the existing bounded parser when the response closes prematurely. A fully received request body can close normally before processing ends, so only premature response closure triggers this signal. Both importers check cancellation after the client lock, between row batches and before leaving the write transaction. A detected disconnect rolls back the active transaction. Trial balance intake also checks before each subsequent period. Previously committed periods remain sealed.

On the unchanged server at cfc64f32 a signed-in trial balance import committed two datasets after a confirmed disconnect while blocked on the client lock. The PostgreSQL regression suite now disconnects a real loopback client during both client-lock acquisition and row insertion for each importer. It waits for the blocked PostgreSQL virtual transaction to end before counting datasets and batches. Tracking a connection PID in an earlier test attempt could mistake another pooled query for the blocked transaction.

The four cancellations left zero trial balance datasets and zero ledger batches before retry. Concurrent retries with the same reviewed bytes succeeded. The separate 100,000-row five-period case passed in the same suite, taking 6,673 ms through validation and 357 ms for the retry. These measurements used the previous fixture and host configuration. See the [task evidence](../T044/handoff.md#2026-12-21--accounting-upload-disconnects) for verification commands.

Cancellation is cooperative. A database statement in flight can finish before the application checks the signal. If a proxy keeps the connection open or commit wins the race, a client disconnect cannot guarantee rollback. Reconcile the exact file before retrying any uncertain import. This test did not interrupt the five-period file between commits or measure production proxy behavior.

## 2026-12-21 staff cancellation and partial recovery

Trial balance and GL upload screens offer **Cancel import** while a reviewed write is in flight. Cancelling unsubscribes from the HTTP request. It does not certify rollback. Read the persisted receipts for the original file, acknowledge the result and review the exact file again before submitting outstanding work. A previous refresh cannot substitute for this read. A fully retained import needs no repeat submission.

The PostgreSQL integration fixture locks only the second reporting period of a separate three-period file. The test disconnects after the second insert waits on its foreign key. After that transaction ends, the first period alone is sealed. The worker validates that first period before reconciliation. The original review revision remains usable. Appending a newline and submitting the earlier receipt returns 409 and leaves only one dataset. Retrying the exact reviewed bytes preserves the first dataset and validation operation IDs, leaves one seal audit event for that period, and queues exactly two additional validations. The resulting three datasets contain all six expected rows.

The test ran with RUN_LARGE_PERIOD_INTAKE=1 on Bun 1.5.0 and disposable PostgreSQL 18.6 in 62.93s. The separate 100,000-row case completed through validation in 6,813 ms and replayed in 301 ms. That larger file was not the interrupted file. The earlier disconnect tests and their limits still apply.

## 2026-12-21 partial rejection recovery

A multi-period rejection does not establish whether an earlier period committed. The source MultiPeriodTrialBalanceService.ImportAsync reports earlier imports on a subsequent failure. The target retains the metadata checkpoint and requires the staff member to read the original file's current receipts. It clears the stale preview on a definitive refusal. Staff must acknowledge the result and review again before retry. A single-period definitive refusal still clears its pending marker.

Automated Chromium submitted a balanced synthetic CSV for 2021 and 2022 with the same split accounting rows in both periods. The real isolated API returned HTTP 400 with code import.duplicate. The previous preview was removed. Reading persisted receipts showed 2021 sealed and 2022 unimported. Acknowledgement enabled fresh review and left submission disabled. The duplicate content rule remains in force. Retrying identical conflicting content would still fail. This exercise does not establish an approved import workload or staging behavior.

## 2026-12-22 interactive ledger persistence and retry

On base `dc193006` with the new fixture, Bun 1.5.0 and disposable PostgreSQL 18.6, run
`bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts`
after `bun --bun run build:server`. The existing CI suite exercises this fixture by default.

The authenticated API accepted a 548,614-byte synthetic CSV with 1,000 balanced
journals and 5,000 postings. Each journal carried four debits of 1.000001 and
one credit of 4.000004. The test checked the original file hash and exact totals
during preview, import and replay. PostgreSQL held one sealed batch, 1,000
journals, 5,000 lines, debits and credits of 4000.004000 each, a zero functional
net and one seal event. The manifest matched every expected journal and line
pair with explicit manual and year-end flags. Replaying the original review
returned the same batch ID and normalized digest.

Two balanced previews independently exceeded one limit. Splitting a debit
produced 5,001 lines in 1,000 journals. A separate file contained 1,001 journals
in 2,002 lines. Both returned HTTP 400 with the corresponding limit message.
The batch count was unchanged after all previews.

One local run measured 84 ms for preview including the batch count check,
1,571 ms for import and 142 ms for retry, rounded up from elapsed time around
the HTTP calls and response assertions. Generation and post-retry database
checks were excluded. This sample does not establish sustained staging
performance, peak memory or 250,000-line acceptance. Admission limits remain
unchanged. Reverting the test and evidence changes requires no data migration.

## 2026-12-22 — Sparse trial balance memory

A short row under a wide header previously allocated a value for every
omitted cell before checking the size of the split file. Period intake
now keeps the supplied cells and adds missing delimiters only while the
canonical evidence fits. It continues validating rows after the byte
limit so a later row error retains its original precedence.

Against `bea442dc` on macOS arm64, Bun 1.5.0, 12 logical CPUs and 24 GiB RAM,
each value is the median of three fresh processes without warm-up. Time
covers `parseIntakeCsv` only. Peak RSS is Bun's process-wide
`process.resourceUsage().maxRSS` in KiB, including fixture construction.

| Rows | Source bytes | Before ms | After ms | Before KiB | After KiB | Result on both |
| ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 9,000 | 282,360 | 225 | 58 | 219,392 | 74,848 | Exact zero net and identical split and normalized hashes |
| 10,000 | 312,860 | 244 | 54 | 251,648 | 58,928 | Split evidence exceeded 10 MB |

To repeat, use the signed-net header from `packages/server/tests/period-intake.test.ts`
with 1,000 additional columns named Extra0 through Extra999 in order.
For each zero-based index i, emit `2026,A,i,Cash,amount,QAR` with i as
unpadded decimal and amount alternating 1.000001 and -1.000001, positive
first. Join header and rows with LF without a final newline, encode as UTF-8
and run once per process. The 9,000-row split SHA-256 was
`ab1360554db1c572d7754c939e105e19521b1645594efdba86a3f2f3cac714db`
and normalized digest was
`1d97a9db4d4d22dd0e7d4fd2b1ee9a4fabc35f8690b5b6c749b9af5ae658c853`.

This measures a sparse input shape. Existing admission limits, the proposed
single-period and GL targets, and staging acceptance remain unchanged.

## Incremental ledger fingerprints

On 2026-12-23 the ledger parser changed how it supplies the canonical JSON
to SHA-256. It hashes each ordered journal header and posting as it goes.
The parser still holds the CSV, journal objects and sorted references.
It no longer builds the entire escaped JSON string or a list of all encoded
postings. The financial values, sort order, SHA-256 algorithm, two worker
slots and admission limits are unchanged.

Compared with 4bb522f on macOS arm64, 12 logical CPUs, 24 GiB, Bun 1.5.0.
Medians of 15 fresh processes per version per shape, alternating baseline
then candidate. Parse times round up to whole milliseconds and exclude
generation. Peak RSS is the maximum resident set size in bytes from macOS
`/usr/bin/time -l` through process exit, including generation and runtime.
The earlier comparison with Bun's maxRSS sampled at parser return excluded
shutdown and is not used for the table.

| 5,000 postings | CSV bytes | Before ms | After ms | Before peak bytes | After peak bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| 500 journals, empty parties | 427999 | 26 | 26 | 67092480 | 63389696 |
| 500 journals, Arabic identifiers | 4427999 | 159 | 158 | 164659200 | 124567552 |
| One journal, Arabic identifiers | 4419099 | 164 | 158 | 362070016 | 123535360 |

Use the reverse-ordered fixture in packages/server/tests/ledger-csv.test.ts.
For the empty case replace the two Arabic values with empty strings and keep
the delimiter. For the single journal use J0 throughout. Join with LF, encode
as UTF-8, clear the generation array and call Bun.gc(true) before timing
parseLedgerCsv. Both digests matched the baseline in all three shapes across
the 90 timed processes. The regression test pins the 500-journal Arabic
case alongside the independent System.Text.Json reference test.

Eight ledger tests, lint and verify:affected (646 unit tests) passed.
The period-intake integration passed in 121.26 s with RUN_INTAKE_BROWSER,
RUN_DIMENSION_BROWSER and RUN_LARGE_PERIOD_INTAKE set to 1, including
six automated browser checks. The 5,000-line GL preview/import/retry took
71/1238/72 ms. The 100,000-row five-period TB reached validation in 5965 ms.
These are local samples. The 250,000-line GL target remains unverified.
Reverting the parser change restores the prior allocation pattern and
requires no migration or regeneration of stored digests.

## Numbered ledger preflight

At base 612c2eb on macOS arm64 with 12 logical CPUs, 24 GiB and Bun
1.5.0, run `/usr/bin/time -l bun scripts/parity/ledger-stream.ts`.
This synthetic, in-process check generates and reviews one logical ledger
in 50 bounded CSV parts. It never creates a persisted batch. It does not
change the interactive refusal for a single 250,000-line CSV.

The reference ClientAccountingService.GeneralLedger.cs uses zero-based
numbers and gl-import.stream.v2 with ordered number:digest lines. The
review checks the declared counts against the source ceilings of 10,000
parts, 100,000 journals and 500,000 postings. Each part stays inside the
smaller interactive parser bounds. This local reader requires consecutive
delivery of new parts, whole journals and identical bytes for retries.
It retains identity sets and part hashes across the stream. Memory grows
with the number and length of distinct identifiers. Abort is cooperative
between parts. The caller must interrupt any pending source read.

Three fresh processes took 2872, 2895 and 2868 ms including generation,
initial digest computation, repeat parsing, validation, duplicate detection
and totals. Whole-process peak RSS was 240025600, 275333120 and 273334272
bytes respectively. Each run replayed part 24 once. There were 25,000
journals and 250,000 postings, debit and credit each 125000.125000 QAR.
A separate Python serialization of the synthetic journals in ordinal order
produced the same stream SHA-256 as all three runs,
`185fbc1df87884736abc9a4384e90e09a0d20fe11d4ab614b8a49c621e774036`.

The 11 focused ledger tests cover changed retries, cross-part identity
collisions, incomplete counts, late precision errors, metadata completeness
and cancellation. Lint, verify:affected with 649 unit tests and the existing
PostgreSQL period-intake integration passed. That integration still exercises
5,000 GL lines. No UI or schema changed. Revert the helper, script and tests
together. Authorized staged upload, persistent retry after process loss,
atomic publication, read-back and staging acceptance remain open.

## Private PostgreSQL ledger staging

On 2026-12-23 at base c45180f, the authenticated period-intake fixture
split two balanced journals across two parts. It tested missing CSRF,
read-only access, a different engagement, skipped numbering, changed
bytes, a conflicting declaration, concurrent identical writes, progress
for an unknown stream and exact retry. After the first HTTP listener
closed, a second listener recovered the first part hash and count from
PostgreSQL and accepted the second part. Both original byte sequences
matched. Two audit events and zero published ledger batches were present.

The service rechecks current FIELDWORK_WRITE scope under the intake lock.
PostgreSQL checks the raw byte count and SHA-256. API staging access is
SELECT and INSERT only. Migration rehearsal tested absence of API edit,
delete and truncate rights and worker and report read access. The 100 MB
per uploader and engagement limit is a provisional operational safeguard.
No cleanup policy is inferred from D02. No production migration or data
operation ran.

Reproduce with Bun 1.5.0, disposable PostgreSQL 18.6, lint, verify:affected
(649 unit tests), contracts:check, migration:rehearse (108 to 334, replay,
roles, restore), and RUN_INTAKE_BROWSER=1 RUN_DIMENSION_BROWSER=1 with
`bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts`.
The suite passed in 113.97 seconds with six automated browser checks of
existing workflows. The new routes were tested via HTTP. The listener
restart did not restart the process or database. Whole-stream validation
of stored parts, process-loss recovery, publication, UI and 250,000-line
persistence still need verification.

## Stored ledger review and process recovery

On 2026-12-23 at base a516f6e with this change, run the following after
the server build, with Bun 1.5.0 and disposable PostgreSQL 18.6 on macOS
arm64, 12 logical CPUs and 24 GiB RAM.

```sh
RUN_STAGED_GL=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts
```

The default test now starts two separate loopback API processes using
the provisioned auditsphere_api role. The first committed a part, refused
an incomplete review and exited. The next process recovered the count
and hash, staged the second part and returned repeatable totals and
revision. The test also exercises missing CSRF, a read-only reviewer,
duplicate journals across parts and changed accounting dimensions.
PostgreSQL remained online. This tests loss of API process state after
a clean exit, not an abrupt database crash.

The opt-in test used a separate restricted API process for 50 parts of
5,000 postings each. One listener served all 50 previews and 50 staged
writes. Each ten parts consumed the per-IP upload budget. Four 60.5-second
waits were included in the time from CSV generation through final HTTP
review. No rate policy changed. The local run measured 248,671 ms through
storage and 2,745 ms for authenticated read-back and stream checks,
251,416 ms total. Subsequent database assertions were outside this timer.

PostgreSQL held 28,844,360 source bytes, 50,000 journals and 250,000
lines by staged counts, and 50 staging audit events. The review reparsed
every stored part and matched its hash and declaration. Debits and credits
were each 200000.200000 QAR. The stream digest matched the ordered
receipt manifest. No ledger batch was published. The five-minute comparison
applies only through local review. It excludes publication, concurrent load
and production-scale storage. The sealed batch and risk provenance tables
still enforce smaller limits. Preserve these safeguards until a versioned
publication path supports full read-back and rollback.

Lint, test type checking, verify:affected (649 unit tests), contracts:check,
the independent in-memory fixture and traceability passed. The intake
suite passed again in 119.39 seconds with RUN_INTAKE_BROWSER=1 and
RUN_DIMENSION_BROWSER=1, including six automated Chromium checks of
existing workflows. The new review endpoint was exercised over HTTP.

## Atomic stream publication

The numbered ledger exercise now includes publication. Reproduce on an
isolated host after a server build with the RUN_STAGED_GL command above.
The same restricted API role and production upload limits apply. The large
fixture uses a separate engagement and distinct journal numbers from the
single-file test. Four 60.5-second pauses are included. The timer starts
before generation and stops after the publication receipt. SQL population
checks, the repeat request and downstream reads are separate.

At base a7d096d the first trial exceeded five minutes. PostgreSQL planned
a nested loop with the batch as its only inner index condition and journal
identity as a join filter. The disposable update was canceled after more
than three minutes in the seal statement and the test failed with HTTP 500.
The replacement counts balanced nonempty journal groups once. The composite
batch/journal foreign key and checked journal count exclude missing journals.
The test sends both an empty journal and two individually unbalanced journals
with zero overall net through the database guard.

A second run published in 277,148 ms but the suite subsequently failed with
Prisma P2029 in a consolidation fixture that expanded all journal keys at once.
Both the fixture and the completeness worker now page 1,000 journals at a
time. The fixture still hashes every journal and line, and the worker still
checks population counts. Paging limits query parameters. The worker retains
the projected population for its calculation.

The final local suite passed in 333.23 seconds with PostgreSQL 18.6,
Bun 1.5.0 and the same 12 logical CPUs and 24 GiB RAM as above.
The 28,875,965-byte workload comprised 50 parts, 50,000 journals and
250,000 lines. Upload and staging took 248,591 ms, review 2,690 ms and
publication 25,763 ms. Total time through the receipt was **277,042 ms**
before rounding the individual intervals. This met the proposed five-minute
target for one locally staged stream. It does not measure an unpartitioned
CSV, production infrastructure or a concurrent client mix.

PostgreSQL held one sealed batch with the reviewed source digest, 50,000
journals, 250,000 postings, equal debit and credit of 200000.200000 QAR,
zero functional net and one seal event. An exact retry returned the same
receipt. The completeness reader returned every journal and posting.
The separate smaller case verified rollback when the audit insert failed,
concurrent publication retries, missing manifest refusal, immutability,
a rejected stale revision, and evidence counts before source acceptance.
No single-file validation or size limit was relaxed.

## Multi-part browser recovery

The Angular GL upload page accepts pre-split CSV parts. Save the upload
ID before leaving the page. Resume with the same staff account and
engagement, compare the last stored file hash and continue with the next
part. Leaving retains saved data. Automatic disposal awaits D02.

The local Chromium intake test saved one part, reloaded, resumed by ID,
saved a second part and reviewed 8.000002 QAR per side. It dropped the
successful publish response and retried the reviewed revision, receiving
the same sealed batch ID. The initial fixture reused line IDs across
parts and was refused during review. The passing fixture uses distinct
IDs. The 250,000-line measurement above was through HTTP. Browser scale,
staging concurrency and independent journal-risk attestation remain open.

## Full-size browser recovery

On 2026-12-23, automated Chromium uploaded 50 pre-split 5,000-line
CSV files (27,692,160 bytes) to one local API listener. The test reloaded
after part 25, resumed by ID, reviewed both totals, dropped the successful
publication response and obtained the same sealed batch ID on retry.
Disposable PostgreSQL contained one matching sealed batch, 50 retained
parts, 50,000 journals, 250,000 lines, debit and credit of 200000.200000
QAR each, zero functional net and one seal event.

From entry of the expected counts through the recovered receipt, elapsed
time was 344.310 seconds. Five 60.5-second waits included an initial
fresh rate window after earlier uploads. The remaining time includes
browser interactions, generation, upload, review and publication. This
is a single local user with synthetic data and no risk columns. Staging
concurrency, representative client data and risk attestation remain open.

With the Angular and server builds, reference bundle, pinned browser
runtime and disposable integration environment available, reproduce with

```sh
RUN_INTAKE_BROWSER=1 RUN_STAGED_GL_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts
```

The full integration passed in 462.28 seconds including five Chromium
cases. Default browser runs keep the two-part recovery fixture.

## Stream flag proof

Migration 202612230003 adds a compact flag manifest for newly reviewed
explicit streams. The parser and PostgreSQL independently compute the
same root over journal IDs, line IDs and explicit manual and year-end
flags. See the [encoding and eligibility rules](../../../packages/server/src/modules/fieldwork/README.md#publishing-a-reviewed-stream).
An injected manual-flag reversal prevented publication of a balanced
ledger. A valid retry created one immutable proof and one seal. No old
stream was upgraded. This check establishes the recorded values only.
Professional judgment and independent acceptance remain separate.

The first large run returned HTTP 500 during proof insertion. EXPLAIN for
an unseen batch estimated one row and chose a nested loop with only the
batch key in the inner index condition. With nested loops discouraged
inside the trigger, EXPLAIN used a merge on journal ID. The same 250,000
line, 50,000 journal explicit HTTP workload passed in 277.843 s including
rate waits, with 2.722 s review and 26.285 s publication. The integration
checked proof shape, revision, counts, dataset digest, totals, exact retry,
one seal and completeness read-back. This population exceeds the existing
5,000-journal interactive risk limit. Staging concurrency remains open.

The separate two-journal stream ran through independent acceptance,
analysis and recording. Chromium exercised calculation-only access and
separate recording authority. The test harness now isolates those modes
when both are requested. Reproduce in the disposable integration setup
with these two runs.

```sh
RUN_STAGED_GL=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts
RUN_STREAM_RISK=1 RUN_JOURNAL_RISK_BROWSER=1 RUN_JOURNAL_RISK_FLAG_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts
```

Migration rehearsal passed from 108 through 336 with role checks, replay
and restore. Apply the migration before upgrading writers. On rollback
retain the schema, immutable proofs, batches and parts. Stop new attested
stream submissions until compatible readers and writers are restored.

## Incremental completeness proof

The worker now folds each complete journal into exact six-place account
movements, date bounds and exception counts while reading 1,000-journal
pages. It retains one page and the distinct account totals instead of
keeping all postings and a flattened copy. Memory still depends on page
width, account cardinality and trial balance size. The original transaction,
authority recheck, Decimal6 arithmetic and v2 digest ordering remain in place.
Reverting the worker and calculation together requires no data changes.

Local Bun 1.5.0, macOS arm64, 12 logical CPUs and 24 GiB RAM. Three fresh
processes per version called the compiled proofJournals and ledgerCompleteness
with a synthetic page reader, 50,000 journals dated 2025-05-01, each with four
1.000001 debits to 001 and one -4.000004 credit to 003, matching closing
balances and no opening balance. Timing includes page construction through
calculation. The SHA-256 of JSON.stringify(result) was identical in all six
runs (80d8c82c8325f2089826e33dbc7e7ccec5db445e7c73fe88a90026a923686320).

| Version | Elapsed ms | Median process peak RSS in bytes (/usr/bin/time -l) |
| --- | --- | ---: |
| 160d26e | 79, 77, 74 | 596623360 |
| Incremental | 43, 43, 44 | 575373312 |

These measurements include process startup in RSS and exclude database I/O.
The separate disposable PostgreSQL integration ran as follows after server build.

```sh
RUN_STAGED_GL=1 RUN_LARGE_PERIOD_INTAKE=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts
```

The 50-part ledger took 277,289 ms through publication including rate waits.
The subsequent proof read verified 50,000 journals, 250,000 lines, zero journal
exceptions and account movements of 200000.200000 and -200000.200000 QAR.
Proof read-back and replay are outside the publication timer. The five-period
100,000-row trial balance took 5,984 ms through validation and 291 ms to retry.
The entire integration passed in 340.15 seconds. Lint, affected builds, 659
unit tests and contract checks passed. Staging concurrency, single-period
100,000-row admission and single-file interactive ledger limits remain open.

## Trial balance CSV allocation

Period intake now compacts private CSV rows in column order, releases groups
after processing and reuses the 128 single-byte v3 length prefixes. Workbook
rows are copied before compaction. The CSV library still materializes the
input before grouping. Period overflow discards the group's references while
continuing structural checks. No admission limits or digest versions changed.

Bun 1.5.0, macOS arm64, 12 logical CPUs, 24 GiB RAM. Eight fresh processes
per version and profile alternated version order. Both ran TypeScript with
the same compiled Decimal6 module. Each row below shows median parser time
and whole-process maximum resident bytes from /usr/bin/time -l, including
fixture creation and output hashing in memory measurements only.

| 100,000 rows | bf22cda ms | Updated ms | bf22cda bytes | Updated bytes |
| --- | ---: | ---: | ---: | ---: |
| Five periods | 194 | 181 | 298827776 | 247152640 |
| One refused period | 83 | 79.5 | 122191872 | 119496704 |

Use the signed-net header in period-intake.test.ts. For zero-based i use
2041 + floor(i / 20000) or constant 2041, HQ, account i+1 padded to eight
digits, Synthetic, alternating 1.000001 and -1.000001 starting positive,
QAR and a blank mapping. LF without final newline gives 4,150,080 bytes.
SHA-256 of JSON.stringify(parseIntakeCsv(bytes)) matched across all runs
for each profile. Regression tests pin 127/128-byte UTF-8 fields, workbook
ownership and structural errors after overflow.

Lint, affected builds, 661 unit tests and contracts passed. With
RUN_LARGE_PERIOD_INTAKE=1 the disposable period-intake-ui integration
validated the separate five-period 4,450,081-byte fixture in 5,946 ms
and replayed it in 274 ms. Single-period admission still requires a
review of mapping and journal account limits. Staging remains open.
Reverting needs no stored data or schema changes.

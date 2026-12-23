# T131 · Signature-based archive deadlines

## 2026-12-22 · M4-08 and AC-34

Base `39d0bf8d`. The former scheduler added 60 elapsed days to the release
transition. The completion view calculated the UTC signature-date target
separately. The same original PostgreSQL fixture passed before the change
because it expected release time. With a simulated seven-day delay the old
scheduler returned 2027-02-27T00:24:26.782Z for a target of 2027-02-20T00:00:00.000Z.
Changing a database default did not move the transition timestamp supplied
by Prisma. A fixture-only insert trigger shifted that timestamp and the test
checks the delay before comparing dates. No production trigger or migration.

For new final releases, reporting reads the approval bound to the exact
issued bundle. Governance uses the [T004 implementation default](../../decisions/T004-records-defaults.md)
and records approval ID, approval instant and due date in the transition,
audit event and initial enforcement payload. Scheduling still commits with
release. Holds and retry preserve the due date. Replaying release cannot
schedule a second deadline.

Partner readiness and canonical state can use matching retained dates if
the schedule is missing. Readiness supplies no digest in that case. Without
a verified date it returns HTTP 409 with `COMPLIANCE_DEADLINE_MISSING`.
Existing scheduled records take precedence. No historical record was rewritten.
The time boundary alone cannot prove a committed freeze or secondary copy.

### Verification

Bun 1.5.0, PostgreSQL 18.6 Testcontainers and synthetic staff on loopback.
The isolated restore uses local test data only.

- `bun --bun run build:server` and `bun scripts/run-bun-tests.ts --integration tests/compliance-archive-deadline.integration.ts` passed before the test change. The delayed-release regression then failed against the old scheduler.
- `bun --bun run verify:task -- T004` and `bun --bun run verify:task -- T028` passed policy, guarded lifecycle and API contract checks.
- `bun --bun run lint`, `bun --bun run verify:affected` (625 tests, server, both Angular builds and type checks), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.
- `bun --bun run verify:task -- T131` passed six clock tests and four PostgreSQL suites. They cover a delayed release, replay, the millisecond before and instant of expiry, missing schedules, role checks, hold deferral, a failed freeze, authorized rearm, all 11 lifecycle states and isolated archive restore with restricted API read-back.
- `RUN_ARCHIVE_CLOCK_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-deliverables-early-lock-amendments-ui.integration.ts` passed with pinned Node 26.15.0 for Playwright. Chromium displayed the exact signed approval and matching deadline and policy dates at 390 pixels and after reload at 1440 pixels. Early lock was visible with no discrepancy or overdue warning, console error or failing HTTP response.

### Limits and rollback

Keep T131 in progress. This verifies scheduling on release and the explicit
commit boundary. Independent prevention of all content changes during a
worker outage, handling an overdue signature before release, the professional
report-date comparison and external retention still require evidence.
Records owners should reconcile older deadlines that differ from the
signature target under D02. Never silently reset the timer. No live provider
or tenant action. Reverting the application restores the former scheduling
calculation for subsequent releases. Retain all committed schedules and
review intervening releases with the Records owner before rollback.

## 2026-12-22 · M4-08 / K · Overdue content protection

Reproduced on 554ba8f6 with a disposable PostgreSQL 18.6 countdown and no
worker. The register still offered recording after expiry. Synced through
465975f8. Governance now compares the earliest scoped enforcement deadline
with the write clock. Practice applies it to internal notes, statutory
milestone revisions, task commands, dependencies and evidence rules.
An expired schedule leaves the lifecycle in countdown until freeze commits.
No schema, grant policy, external provider or contract changes.

- `bun scripts/run-bun-tests.ts --integration apps/api/tests/communication-register-ui.integration.ts apps/api/tests/statutory-milestones-ui.integration.ts apps/api/tests/workflow-tasks-ui.integration.ts apps/api/tests/workflow-templates-ui.integration.ts` passed all four. Covered one millisecond before, at and after cutoff, later duplicate schedule, missing schedule, sibling isolation, retained receipts, changed replay refusal, unchanged revisions and refusal audit without note content.
- `bun --bun node_modules/@angular/cli/bin/ng.js test ui --watch=false --include="**/engagement-communications.spec.ts"` passed 10 tests.
- `RUN_OVERDUE_REGISTER_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/communication-register-ui.integration.ts` with AUDITSPHERE_NODE_BIN pointing to pinned Node 26.15.0 passed. Automated Chromium at 390 and 1440 pixels paged through notes in both directions, with no form or false freeze message. The synthetic reviewer has engagement membership and no commercial grant. The harness checks the four expected adjacent 403 responses and the workflow 409 for absent release evidence. No unexpected console or HTTP errors.
- Bun 1.5.0 lint, verify:affected (both Angular builds, type checks and 625 Bun tests), contracts:check, traceability check and CI workflow verification passed.

Keep the remaining write inventory, pre-release timing, historical D02
discrepancies and external archive verification open. Reverting this code
would restore the outage gap. Preserve all deadlines, receipts and audits.

`bun --bun run verify:task -- T131` passed the archive clock, compliance
deadline, commercial onboarding, canonical state, release, archive export
and isolated restore checks, including restricted API read-back.

## 2026-12-22 · M4-08 · Engagement task creation

On 4d96869a the existing workflow task test passed. A new simulated outage
then returned HTTP 200 and created an engagement task from the unpriced time
screen after expiry. The practice service now locks the scoped engagement and
checks the governance deadline after authorization. The workspace applies
the same rule to task creation options while keeping prior time history
readable. No change to booked hours, approval, pricing, grants or schemas.

- With Bun 1.5.0 and disposable PostgreSQL 18.6, `RUN_NATIVE_TIME_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/workflow-tasks-ui.integration.ts` passed with AUDITSPHERE_NODE_BIN pointing to Node 26.15.0. A missing deadline, overdue deadline despite a later schedule, and archived state deny creation. A future schedule allows it. Cross-client denial remains 403. The failed overdue request added neither a task nor its origin. Chromium checked the manager's choices and completed the staff and independent review journey for the active engagement. The archive and browser scenario uses a fresh secured listener after the combined fixture hit HTTP 429.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/workflow-templates-ui.integration.ts` passed. A previously executable plan became unavailable after expiry. Direct execution with a fresh digest was refused, task count stayed unchanged and the earlier receipt replayed. The statutory milestone and communications register suites also passed, including the injected before/at/after deadline assertions.
- `bun --bun run verify:task -- T131` passed, including archive export, physical recovery and restricted API read-back.

The deferred client request path was inspected in source only. It requires
an active pre-release engagement. Wider write coverage, historical D02
review and live retention remain open. Application rollback restores the
standalone task creation gap. Retain tasks, origin records and schedules.

Lint, verify:affected (type checking, both Angular builds and 625 Bun tests), contracts:check, traceability and CI workflow checks passed.

## 2026-12-22 · M4-08 · Deferred client evidence requests

The source-only finding above now has PostgreSQL coverage. Starting from
11884594, the fee integration fixture reviews an eligible deferred request
and a request pack, then changes only the disposable engagement stage.
During both countdown and archived read-only, previews and submissions
using the previously reviewed digests returned HTTP 409 `gate.blocked`.
Counts of links, task activity, drafts, draft communications, outbound mail
and outbox events stayed unchanged. Restoring the active fixture allowed
the same reviewed commands to succeed. No production service changes,
schema changes, live delivery or external signing.

- `RUN_DEFERRED_PBC_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/fee-payments-ui.integration.ts` passed before and after with Bun 1.5.0, PostgreSQL 18.6 and AUDITSPHERE_NODE_BIN set to pinned Node 26.15.0. Automated Chromium exercised active deferral without dispatch. API assertions exercised the two restricted states. This fixture simulates stages and does not prove release concurrency.
- `bun --bun run verify:task -- T131` passed including release, isolated restore and restricted archive download. Lint, verify:affected (both Angular builds and 625 Bun tests), contracts:check, traceability and CI workflow checks passed.

Removing these test cases would lose the regression coverage. Live SharePoint
and retention evidence, historical D02 review and other write paths remain open.

## 2026-12-22 · M4-08 · Task queue

On 239cb811 the workflow tasks integration and active queue browser journey passed. The added HTTP assertion then failed because the team queue allowed a due date change with no countdown deadline, while task details and commands already blocked it. The practice queue now selects the earliest scoped enforcement deadline with each authorized engagement and evaluates the shared governance rule at the queue request time. It retains rows and revisions. No per-task deadline query, migration, contract, financial calculation or lifecycle change.

With Bun 1.5.0, PostgreSQL 18.6 and AUDITSPHERE_NODE_BIN pointing to Node 26.15.0:

- `RUN_NATIVE_QUEUE_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/workflow-tasks-ui.integration.ts` passed. Authorized active and future-deadline tasks retained editing. Missing evidence, an overdue schedule alongside a future one and committed archival returned all seven mutation flags false. Chromium verified staff visibility, holds and exact task links on active work.
- `RUN_NATIVE_TASK_REOPEN_READ_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/workflow-dependencies-ui.integration.ts` passed, including the separate Chromium reopening test skipped by the first fixture.

Archive-specific results are HTTP assertions. Rollback restores the inaccurate queue flags. Existing command checks remain in place. Historical D02 reconciliation and external retention remain open.

`bun --bun run verify:task -- T131`, `bun --bun run lint`, `bun --bun run verify:affected` (626 unit tests, both Angular builds), `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.

## 2026-12-22 · M4-08 · Archive retry deadlines

Base f0a5612d, Bun 1.5.0, disposable PostgreSQL. The existing compliance deadline integration passed in 25.75 s. After adding a later failed enforcement attempt and an informational entry with the same event name, the Partner readiness assertion failed on the selected deadline ID.

Governance now selects the earliest enforcement due date and latest enforcement attempt in one database statement. Partner readiness and rearm, canonical state, completion and the release-specific workflow use this selection. The workflow also restricts the query to the recorded release transition. Existing content restrictions and monitoring already use the earliest enforcement date. No schedule history, grant, API, migration, worker or retention policy changed.

After the server build, `bun scripts/run-bun-tests.ts --integration tests/compliance-archive-deadline.integration.ts` passed in 26.49 s. The approved Partner retry referenced the latest failure and preserved the first cutoff. The reviewer remained denied. Replay produced one audit event, and only the committed freeze cleared overdue status.

- `RUN_ARCHIVE_CLOCK_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-deliverables-early-lock-amendments-ui.integration.ts` passed in 12.72 s with pinned Node 26.15.0 for Playwright. Chromium at 390 pixels and after reload at 1440 pixels showed the signed approval and original due date despite a later informational row. No console or response errors. HTTP checks retained the enforcement ID, denied the reviewer, rejected a stale digest, and kept the workflow linked to its release despite unrelated later evidence.
- `bun --bun run verify:task -- T131` passed six clock tests and four PostgreSQL suites including local recovery and restricted archive download. Lint, verify:affected (630 tests, type checks and both Angular builds), contracts:check, traceability and CI workflow verification passed.

Reverting the selection would restore the inconsistent deadline and retry behavior. Preserve existing records. Historical discrepancies, other write paths and live retention verification remain open.

## 2026-12-22 · M4-08 · Content before final release

Base `71d4e47e`, Bun 1.5.0 and disposable PostgreSQL. The existing
`bun scripts/run-bun-tests.ts --integration tests/compliance-archive-deadline.integration.ts`
passed in 13.49 s. With the isolated process clock advanced to the UTC
day-60 cutoff after Partner authorization, the added test failed because the
communications register still offered a new entry.

The governance content guard now checks the current authorization transition
and its pinned opinion, approval and report digests. The task queue and time
workspace use one batch for their authorized pending releases. No date is
inferred from a draft, a different approval or the passage of time alone.
The scheduling transaction remains tied to release. No schema, contract,
permission, provider or retention change.

The focused regression passed after the server build in 27.67 s. The
register was writable before expiry and rejected a new entry at the cutoff
without losing the original receipt. The fixture had no scheduled deadline
and remained in DELIVERABLE_RELEASE. The clock was restored before exercising
the normal release, deferred enforcement, retry and committed freeze.

- `bun --bun run verify:task -- T131` passed all six clock checks and four PostgreSQL suites, including the expanded wrong-client, single retained note and refusal audit assertions and isolated archive recovery.
- `RUN_NATIVE_QUEUE_BROWSER=1 RUN_NATIVE_TIME_BROWSER=1 RUN_OVERDUE_REGISTER_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/workflow-tasks-ui.integration.ts apps/api/tests/communication-register-ui.integration.ts apps/api/tests/statutory-milestones-ui.integration.ts apps/api/tests/workflow-templates-ui.integration.ts` passed. HTTP assertions withheld task editing, due-date changes and time task creation on a release stage without authorization evidence. Automated Chromium covered active queue and time workflows and the overdue countdown register, not the simulated pre-release instant.
- `RUN_NATIVE_TASK_REOPEN_READ_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/workflow-dependencies-ui.integration.ts` passed the separate Chromium reopening case skipped in the queue fixture. Playwright used pinned Node 26.15.0 via AUDITSPHERE_NODE_BIN.
- Lint, verify:affected (both Angular builds, type checks and 630 Bun tests), contracts:check, traceability and CI workflow checks passed. The test project compiled again after the added audit assertions.

Reverting the guard would reopen the pending-release window. Historical
approvals lacking the transition evidence require review. This check does
not establish a pre-release lifecycle lock, coverage of every other write
path or external records acceptance.

## 2026-12-22 · M4-08 · Pending assembly review

Base 5ef7b1fd, Bun 1.5.0. The original completion suite passed 55 tests and
the PostgreSQL compliance fixture passed. The added assertion failed
because the completion workspace supplied no status for pending assembly.

The staff completion response adds a nullable `pendingReleaseAssembly` with
the content guard's authorization cutoff and server-computed status. At
day 60 an overdue warning can coexist with no scheduled job. Missing or
mismatched evidence has no target date. Completion displays the portal
upload freeze as a receipt. Its release ID is not a workpaper reservation.
A workpaper ID can still be entered before assembly. No schema, lifecycle,
authority or provider change. Older responses remain readable.

- `bun --bun run test:ui --include=apps/ui/src/app/features/audit/completion.spec.ts` passed 59 tests including pending, overdue, unverified, legacy and reservation behavior.
- `RUN_ARCHIVE_CLOCK_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-deliverables-early-lock-amendments-ui.integration.ts` passed in 36.30 s against the production UI build, PostgreSQL 18.6 and pinned Node 26.15.0 for Playwright. Two automated Chromium journeys at 390 and 1440 pixels covered the pending and scheduled stages, exact UTC cutoff, reload, absence of a portal unlock control and absence of console or HTTP errors. The overdue and unmatched branches were exercised in PostgreSQL and Angular tests.
- Lint, verify:affected (both Angular builds, type checks and 630 unit tests), contracts:check, traceability and CI workflow checks passed. The final edits were rechecked with the production UI build, Angular tests, lint and test and tool compilation.

Reverting the API and UI change together removes the pending notice and
restores the misleading portal action. External custody and D02 remain open.

`bun --bun run verify:task -- T131` passed six clock tests and four PostgreSQL suites. The expanded fixture checked one millisecond before and at expiry, refused a caller without sibling scope, returned no date after authorized inspection of that sibling's mismatched approval, and cleared pending assembly on release. Recovery included restricted download from the isolated copy.

## 2026-12-22 · Release approval and assembly

[The two-approval PostgreSQL regression](../T129/handoff.md#2026-12-22--authorized-report-at-release)
checks that a different approval of the same opinion cannot become the basis
of a new deadline. Existing schedules remain unchanged pending D02 review.

## 2026-12-22 · Post-signing workprogram

[WF-20-10 cutoff checks](../T092/handoff.md#2026-12-22--post-signing-procedure-cutoff)
cover the period after authorization and before scheduling. An overdue
procedure remains readable without allowing further submission or review.

## 2026-12-22 · Pending release and fieldwork intake

[Six fieldwork actions and three receipt replays](../T093/handoff.md#2026-12-22--pending-release-fieldwork)
now exercise a missing authorization transition through authenticated local HTTP.

## 2026-12-22 · Release-specific archive attempts

Base `81f97eb4`. The existing deadline and archive fixtures passed on the
preceding milestone. The new PostgreSQL regressions showed that a worker
could apply a deadline naming another transition and that completion selected
the wrong deadline after an unrelated schedule was inserted.

Governance now checks the enforcement event, classification and scope, then
compares any explicit release ID to the recorded human release before a
scheduled lock. A mismatch throws so the scheduler can record a failure.
The database transition supplies the actor. Completion, readiness, canonical
state and rearm ignore attempts explicitly linked to another release. Legacy
untagged rows remain supported for AC-54. No records are changed retroactively.
No historical dates or retention rules are reinterpreted.

The first corrected run reached the receipt count assertion. The added
cancelled fixture brings the retained count to six. The regression still
checks the one rearm event, the original cutoff and the exact prior ID.

### Restricted worker verification

On a separate disposable PostgreSQL 18.6 database, the local role provisioner
ran in an isolated temporary directory after migration. A connection as
`auditsphere_worker` could read `pending_release_approval_days`. Read-only
column probes for the scoped hold predicate and release lookup both returned
SQLSTATE 42501. Reading transition evidence was also denied. The service
fixtures use a test owner, so their success does not prove the provisioned
worker can perform the freeze. No live role was changed. A worker permission
decision and restricted-role execution evidence remain pending.

### Local verification

- `RUN_ARCHIVE_CLOCK_BROWSER=1 bun --bun run verify:task -- T093` passed four suites, including the archived completion deadline ID and two automated Playwright views.
- `bun --bun run verify:task -- T131` passed six clock tests and four PostgreSQL suites. A mismatched transition, firm, client, event or classification could not create a lock. A separate cancelled attempt did not replace the failed release in the partner and canonical reads or redirect the retry.
- Lint, verify:affected (types, both Angular builds and 631 tests), contracts:check, traceability and CI workflow checks passed on Bun 1.5.0.
- This change does not filter the independent engagement-wide operational metrics by transition. Reconcile mismatched historical rows under D02. To roll back, suspend affected jobs before reverting the application change and retain all deadlines, failures and release receipts.

## 2026-12-22 · Report identity during assembly

Base `c96a3611`, M4-08 and T131 AC3. The baseline PostgreSQL deliverables
suite passed. Adding a newer retained signature from another opinion made
the original signing instant disappear in completion. The separate workflow
summary could also pair the new signature with an earlier bundle.

During DELIVERABLE_RELEASE the completion workspace and workflow now resolve
the authorization transition, including its version, approval ID, opinion ID
and both report hashes. After release the workspace uses the approved bundle's
own signature and opinion for the assembly clock. It checks the manifest
digest, upload freeze instant and archive lock linkage through the retained
workflow history. This read is independent of the recent bundle list.

No migration, API shape change, recalculation of existing schedules or external
operation. Reverting the reporting changes together would restore the risk
of displaying an unrelated signature. Preserve all approvals and bundles.

Local checks on Bun 1.5.0 with disposable PostgreSQL 18.6 and the pinned Node 26.15.0 Playwright runner

- `RUN_RELEASE_BROWSER=1 bun --bun run verify:task -- T129` passed all three integration suites. The candidate journey rejected mismatched manifest bytes, verified the original digest, refreshed the checkpoint at mobile width and issued against the authorized approval ID.
- `RUN_ARCHIVE_CLOCK_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-deliverables-early-lock-amendments-ui.integration.ts` passed direct assembly with a newer unrelated signature. Automated Playwright checked pending assembly and countdown at 390 and 1440 pixels. The service checks confirmed the original signing instant, certificate classification and signed digest through archive lock.
- `bun --bun run lint`, `bun --bun run verify:affected` (both Angular builds, type checks and 631 unit tests), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.
- `bun --bun run verify:task -- T131` passed six clock tests and four integration suites, including mismatched scope, canonical state derivation, archive export and isolated restore. This does not resolve the restricted worker privileges described above.

## 2026-12-22 · Retained release summary

[CI run 50993525192](https://github.com/nirzaf/AuditSphereJS/actions/runs/50993525192)
failed integration shard 7 on `7398c7a6`. The local AC-34 PostgreSQL suite
reproduced the missing workflow summary. The fixture has a retained bundle
and an unverified external copy but no authorization transition. Requiring
the transition for the read hid the blocked copy warning.

The pending workflow can read a unique scoped receipt in the absence of
transition history. It uses the receipt's own signature. Invalid authorization
history or ambiguous receipts still yield no summary. This exception is
limited to readback. It cannot issue a release, calculate a new deadline,
authorize editing or establish an external copy. T131 now runs the AC-34
archive copy suite. No schema, access, provider or contract change. Reverting
the read change would hide the warning for these records again.

Type checking caught the new assertions before the summary declaration.
After moving them to the readback, `RUN_ARCHIVE_COPY_BROWSER=1 bun --bun run verify:task -- T131`
passed six clock tests and five isolated integration suites, including AC-34
with the local copy browser checks. The unique receipt returned the blocked
warning and no deadline. Two competing receipts and an inconsistent transition
each produced no summary. The automated pending and countdown Playwright
journeys also passed with `RUN_ARCHIVE_CLOCK_BROWSER=1` on the deliverables
integration. Lint, verify:affected (types, Angular builds and 631 unit tests),
contracts:check, traceability and CI workflow checks passed. No live copy was made.

## 2026-12-22 — Records profiles and the engagement lock

On 695a8e0b the disposable PostgreSQL deliverables fixture returned FROZEN
instead of SCHEDULED during COMPLIANCE_COUNTDOWN when a second records
profile was frozen. The completion read in audit-completion.ts now uses
the engagement state for the engagement lock. Individual profile statuses,
portal upload restrictions, enforcement, permissions and D02 are unchanged.
No migration or transport change.

The first retry loaded the prior compiled server while the build was still
running and repeated the failure. After the server build completed,
`RUN_ARCHIVE_CLOCK_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-deliverables-early-lock-amendments-ui.integration.ts`
passed on Bun 1.5.0. The countdown had no freeze timestamp, the committed
lock remained FROZEN despite a newer open profile, and both automated
Chromium journeys passed at 390 and 1440 pixels. Lint, verify:affected
(both Angular builds and 631 unit tests), contracts:check, traceability
and workflow verification passed. This does not attest provider retention.

`RUN_ARCHIVE_COPY_BROWSER=1 bun --bun run verify:task -- T131` also
passed all six clock tests and five isolated integration suites.

## 2026-12-22 · Release deadline scope for content changes

Base a32f221c, Bun 1.5.0 and PostgreSQL 18.6 Testcontainers. In the isolated
workflow task fixture a countdown had only a future enforcement deadline
naming an unrelated final release. The time workspace returned one selectable
engagement and creating a standalone task returned HTTP 200. The regression
failed in 28.43 s.

The shared governance check now uses the release predicate from archive
review for individual commands and the authorized task and time lists.
It takes the earliest matching enforcement deadline per firm, client and
engagement. Historical objects without a release reference retain the
existing compatibility path. No matching deadline means unverified and
blocks new edits. No scheduler, role, migration, API or retention change.
Reverting the check would let an unrelated schedule authorize edits again.

The focused workflow test passed after the initial fix (23.34 s). It checks
that the time selector excludes the engagement, standalone task creation and
due date changes are denied, the team queue withholds actions and an eligible
legacy deadline still permits editing before expiry. The existing overdue
case keeps history and receipt replay available.

The first expanded run failed the operational oldest-deadline metric after
the test inserted an earlier unrelated schedule. Operational monitoring
intentionally spans the engagement. The test now isolates that schedule in
a rolled-back transaction and preserves the original metric assertion.
The release stayed writable on day 59 and became overdue at the cutoff.

- `RUN_NATIVE_QUEUE_BROWSER=1 RUN_NATIVE_TIME_BROWSER=1 bun --bun run verify:task -- T131` passed six clock checks and six isolated PostgreSQL suites, including the added workflow task suite. The two automated Chromium journeys used the pinned Node 26.15.0 fallback for queue and time workflows. The mismatched release was verified through PostgreSQL and HTTP.
- `bun --bun run test:ui --include=apps/ui/src/app/features/practice/native-work-queue.spec.ts --include=apps/ui/src/app/features/practice/time-tracker-ui.spec.ts --include=apps/ui/src/app/features/engagements/exact-workflow-task.spec.ts` passed 33 tests.
- Lint, verify:affected (both Angular builds, type checks and 637 unit tests), contracts:check, traceability and CI workflow verification passed again after synchronizing 4b2c0d5a.

No production roles or schedules were changed. Restricted worker execution,
historical reconciliation under D02 and live retention remain open.

## 2026-12-22 — Archive retry without a recorded release

On base `8fc0d358`, a scoped Partner could retry a failed legacy deadline
in countdown without a recorded final package transition. The API returned
HTTP 200 and wrote a null release reference. The worker requires a matching
release before freezing.

Governance now reads the release ID in the same snapshot as the enforcement
attempt. The clock retains overdue evidence and refers the missing transition
to the Records owner. Early lock withholds its readiness digest. A new retry
returns HTTP 409 without scheduling another job or recording a rearm event.
Previous receipt handling is unchanged. The local test then recorded a
release and confirmed the same request could schedule a retry with that
release ID and the original due date. No historical rows, role grants,
contracts, migrations or professional defaults were changed.

- `bun scripts/run-bun-tests.ts --integration tests/commercial-onboarding.integration.ts` reproduced the HTTP 200 on the old service and passed after the fix on disposable PostgreSQL 18.6. The synthetic staff session exercised the readiness and rearm routes.
- `bun test packages/server/tests/archive-assembly-clock.test.ts` passed seven tests. `bun --bun run lint`, `bun --bun run verify:affected` (641 tests, type checks and both Angular builds), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed on Bun 1.5.0.
- `RUN_ARCHIVE_COPY_BROWSER=1 bun --bun run verify:task -- T131` passed all seven clock checks and six integration suites, including valid Partner retries, archive restoration and workflow task restrictions.
- `bun --bun run test:ui --include=apps/ui/src/app/features/audit/completion.spec.ts` passed 59 tests. `RUN_ARCHIVE_CLOCK_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-deliverables-early-lock-amendments-ui.integration.ts` passed both Chromium checks for pending and released signature deadlines using Node 26.15.0 for Playwright. The orphaned retry was exercised through the API and clock tests only.

This does not establish restricted worker access or live retention. Reverting the governance guard would allow new retries without the necessary release evidence.

## 2026-12-22 — Recorded archive lock time

Base `70ac1a8b`, Bun 1.5.0 and disposable PostgreSQL 18.6. After a manual
Partner lock, the old completion projection returned null for the freeze
time although a committed lock transition existed. A scheduler completion
can also record a later no-op.

The reporting module now carries the existing linked transition's creation
time from `records-archive.ts` through `audit-completion.ts` to
`archive-assembly-clock.ts`. It keeps the scheduler timestamp separate.
Without matching lock and release evidence, no freeze date is inferred.
The engagement lifecycle remains authoritative for read-only state. No
contract, database, write, permission, retention or provider behavior changed.

- `bun test packages/server/tests/archive-assembly-clock.test.ts` passed seven tests covering missing evidence, a different job completion, a lock without a schedule and an unfrozen engagement.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-deliverables-early-lock-amendments-ui.integration.ts` failed on the previous service with a null timestamp. With `RUN_ARCHIVE_CLOCK_BROWSER=1` and the pinned Node 26.15.0 Playwright runner, the corrected service passed in 86.57 s. Chromium checked pending release, countdown and manual lock at 390 and 1440 pixels. The exact lock time remained correct in the subsequent service read after amendments and an unrelated later release.
- `bun --bun run lint`, `bun --bun run verify:affected` (641 tests, type checks and both Angular builds), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.
- Two T131 runs timed out during Prisma fixture setup, first in commercial onboarding and then in archive recovery. An additional run lost access to dependency and build files when the checkout moved. Neither the timeouts nor the tests were relaxed.
- Applied the identical ten-file patch to a fresh `main` checkout at `dda3bfc2`. After `bun install --frozen-lockfile --ignore-scripts --no-cache` with isolated caches and disposable settings, all checks above passed again. `RUN_ARCHIVE_COPY_BROWSER=1 bun --bun run verify:task -- T131` passed seven clock tests and six integration suites. Automatic freeze read-back matched the lock transition timestamp. Manual lock and both preceding stages passed in Chromium.

Restricted worker permission verification and live SharePoint retention remain open.

## 2026-12-22 — Archive retry receipts

On `3f70072`, the Partner retry endpoint returned HTTP 200 for a stored
request key and rationale belonging to a job linked to another release.
The disposable PostgreSQL regression failed in 11.65 s. The normal attempt
lookup already excluded the other release. The separate receipt lookup
trusted the key, rationale and presence of a predecessor string.

Governance now validates the stored enforcement job against the current
release, engagement, request key, rationale and original cutoff. It reads
the predecessor in the same firm, client and engagement to verify that the
archive enforcement attempt actually failed. A legacy predecessor without
a release ID remains eligible. An explicit reference must match.

After the server build, `bun scripts/run-bun-tests.ts --integration tests/commercial-onboarding.integration.ts`
passed in 9.40 s. The assigned Partner replayed a valid retry after a legacy
failure. Nine conflicting receipts returned HTTP 409 with idempotency.conflict.
The checks covered the current and previous release IDs, absent and nonfailed
predecessors, deadline drift, engagement and request IDs, classification and
event type. Only one rearm event existed and the conflicts added no jobs.

No data repair, worker grants, retention changes or live provider operations
were performed. Preserve inconsistent rows for Records review. Reverting this
check would allow an unrelated job to be reported as the requested retry.

Lint, verify:affected (641 unit tests, type checks and both Angular builds),
traceability and CI workflow validation passed. On Bun 1.5.0,
`RUN_ARCHIVE_COPY_BROWSER=1 bun --bun run verify:task -- T131` passed
contract validation, seven clock tests and all six integration suites.
The browser checks exercised archive-copy status with simulated providers.
Retry behavior was verified through the authenticated API.

## Restricted worker hold deferral

On 2026-12-22 at `de0cf7e`, the PostgreSQL 18.6 deadline integration passed
in 13.76 s with the fixture owner. Running the same due handler under the
provisioned local worker failed in 14.42 s with SQLSTATE 42501 on
`EngagementHold`. It filtered on firm and client columns outside the
worker's grants. No hold reason or additional permission is required.

The handler now checks for one unreleased hold by the locked, globally
unique engagement ID after validating the deadline's firm, client, event
and classification. The database enforces the composite hold foreign key.
The regression uses the local role provisioner on a disposable database
named `auditsphere` with a temporary settings directory. It sets the
transaction role to `auditsphere_worker`, verifies that hold reasons are
unreadable, rejects mismatched firm and client IDs and checks the deferred
result. The direct handler test passed in 20.55 s after rebuilding.

The scheduled handler also runs as the worker during deferral. The original
deadline remains overdue and its successor retains the original due date.
The test owner still provides the remaining fixture setup and ordinary
successful freeze. To exercise the post-hold retry under the restricted role
after building, run

```sh
RUN_RESTRICTED_ARCHIVE_FREEZE=1 bun scripts/run-bun-tests.ts --integration tests/compliance-archive-deadline.integration.ts
```

This check **failed** in 15.43 s on the committed release lookup with
SQLSTATE 42501 on `EngagementTransition`. A direct post-hold probe also
failed there. The processor emitted the scheduled freeze failure event.
Before rethrowing the underlying error the regression verified countdown,
a reviewed archive and no lock transition. A failed attempt cannot establish
read-only state. The worker needs a decision on access to the release ID,
actor, engagement, command, source and destination states and creation time.
It does not need the transition evidence body for this read. Later writes
under that role remain unverified. No grants or historical records changed.
Reverting the query would restore the earlier denial during hold deferral.

On Bun 1.5.0, lint, verify:affected (641 unit tests, type checks and both
Angular builds), traceability and CI workflow validation passed.
`RUN_ARCHIVE_COPY_BROWSER=1 bun --bun run verify:task -- T131` passed
contracts, seven clock tests and all six integration suites. The normal
deadline fixture passed in 17.58 s including worker deferral and the
owner-backed final freeze. Automated browser checks covered archive-copy
status with simulated providers. The separate restricted final freeze
check above remains failed.

## Completed job without a freeze

On 2026-12-22 at `b2c9dd5`, a disposable PostgreSQL 18.6 fixture ran a
legacy archive job without a recorded release. The queue completed and
the engagement stayed in countdown. The Partner readiness API reported
only a generic overdue message. The focused regression failed in 13.19 s.

The archive deadline view now calls for Records review when the selected
job completed and the file remains in countdown. A completed job remains
ineligible for rearm. A committed freeze clears this warning. The existing
worker snapshot counts countdown engagements whose latest enforcement
attempt completed, even before expiry. As with other [operational
counts](../../runbooks/queue-monitor.md#archive-deadlines), it spans the
engagement. Readiness checks the current release separately. No new grants,
job mutations, provider actions or retention decisions. Rolling back removes
the warning and requires manual reconciliation of completed jobs.

Bun 1.5.0 lint, verify:affected (641 tests, strict checks and both Angular
builds), traceability and workflow validation passed. With
`RUN_ARCHIVE_COPY_BROWSER=1 bun --bun run verify:task -- T131`, contracts,
seven clock tests and six integration suites passed. Commercial onboarding
(12.06 s) verified the Partner API warning, absent lock digest, disabled
retry and one aggregate observation without the engagement ID. The deadline
suite (15.97 s) checked zero through ordinary processing and committed lock.
The automated browser checks covered archive-copy status. The new warning
was exercised at the API and metric boundaries. Restricted worker final
freeze and production alert delivery remain unverified.

## Canonical archive evidence

At 594db57 the canonical report accepted a later lock with no release
reference and surfaced OBSERVED from a stored status plus an unsupported
digest. Both new regression tests failed against that revision.

Canonical reporting now checks that the latest lock transition has a
later engagement version than the current release and names that release
transition. An inconsistent lock remains visible in history but cannot
satisfy the countdown exit. The report shares the archive and workflow
rule for interpreting local copy requests. Unsupported results display
BLOCKED_EXTERNAL. No history, grants, deadlines or provider data change.

The disposable canonical state suite covers missing and unrelated release
references, a non-advancing version and an ordinary Partner lock. The
compliance deadline suite checks a scheduled freeze. The archive-copy
suite checks unsupported results in canonical state and the existing
Chromium archive detail and verification plan. Live provider receipts,
restricted worker final freeze and historical reconciliation remain open.
Rolling back the report would restore both misleading readings.

## Freeze receipts, amendments and exports

At d6eec2d an engagement marked ARCHIVED_READ_ONLY without a lock
returned HTTP 200 for Partner readiness, completion and an amendment
request. The workflow already refused it. The original export also
accepted a mismatch between declared and actual entry counts. The
supplementary document command accepted an unrelated original ID.

The release and lock must match and the lock version must advance.
An inconsistent archived file remains read-only. Readiness and completion
refuse an unverified freeze with 409 archive.freeze-unverified. Returning
an empty clock would offer the workpaper editing action. Records must
reconcile the history. Amendment requests, approval, closure and document
issuance check the committed freeze under the engagement lock. Issuance
checks the original release ID and bundle manifest digest before recording
the reference. It does not verify the contents of a new external document.

Export still permits a reviewed archive before final freeze. It checks
the same scoped independent review, entry count, version and digest as
copy planning, then verifies each payload before building the export.
No archive data, deadlines, provider configuration or role grants changed.
A rollback would reopen the false receipt and incorrect reference paths.

Bun lint, verify:affected (649 unit tests and both Angular builds),
contract and OpenAPI checks passed. Disposable PostgreSQL suites covered
early lock and amendments, release/export and isolated restore, archive
copies, compliance deadline, canonical state, commercial onboarding,
communications and audit completion. RUN_ARCHIVE_CLOCK_BROWSER=1 and
RUN_ARCHIVE_COPY_BROWSER=1 exercised the existing Chromium clock and
copy views. The new refusal cases ran through HTTP and service tests.
The restricted worker final freeze, historical D02 decisions and live
secondary archive verification remain open.

## Signed schedule consistency

On c9f3c68 the disposable AC-34 fixture moved the scheduled instant to day 59
while retaining the signed day-60 deadline. The expected rejection failed.
The handler now checks the engagement and complete signed schedule against
the UTC 60-day calculation before deferral or freeze. Legacy schedules and
Partner retries without a signature clock retain their previous behavior.
This checks internal consistency only. It does not independently authenticate
the signature approval against the committed release.

Lint, verify:affected (657 passing unit tests), contracts:check and T131
with RUN_ARCHIVE_COPY_BROWSER=1 passed. Coverage includes a leap year,
one-millisecond offsets, partial evidence, a conflicting engagement, the
early freeze regression and held jobs. Commercial onboarding also passed.

The separate RUN_RESTRICTED_ARCHIVE_FREEZE=1 integration run still failed
after hold removal with SQLSTATE 42501 on EngagementTransition. Restricted
release lookup requires a reviewed authority decision. D02 and external
custody remain open. No grants or stored schedules changed. Reverting this
guard would reopen the early freeze risk.

## Partner retry signature evidence

At 15bc89d the disposable AC-34 test found no signature approval ID on a
Partner retry of a signed release. The API now reads the committed transition
for that engagement and carries only its approval ID, signing timestamp and
archive cutoff into the retry alongside the existing retry receipt. It checks
the original enforcement cutoff against the 60-day calculation. Legacy
release objects with no clock fields remain eligible. Partial or conflicting
clocks require review and return a conflict before scheduling.

Lint, verify:affected (658 unit tests), contracts:check and T131 with
RUN_ARCHIVE_COPY_BROWSER=1 passed. The AC-54 API fixture received 409 for
a day-59 cutoff with one failed job and no audit event. The AC-34 fixture
verified the signed retry payload, rejected a shifted due date and exercised
replay and successful freeze under fixture authority. Existing jobs are
unchanged. Reverting would drop clock evidence from future retries.
Restricted post-hold execution, D02 and live archive custody remain open.

## 2026-12-23 · Restricted worker final freeze

Base `6e17248`, Bun 1.5.0, disposable PostgreSQL 18.6 from the existing
deadline fixture, synthetic data.

The provisioned `auditsphere_worker` login could not read the committed package
release, so the automatic 60-day freeze failed with SQLSTATE 42501 on
`EngagementTransition`. The local role provisioner now grants SELECT on `id`,
`actorId`, `engagementId`, `command`, `fromState`, `toState` and `createdAt`
only. Release evidence, reason text, updates and deletes stay denied. No
service code, schema, migration or deadline record changed.

The deadline integration now always runs the post-hold retry under the worker
role. The `RUN_RESTRICTED_ARCHIVE_FREEZE` switch is removed. It froze the
engagement and the reviewed archive and completed the rearmed deadline. It
also asserts the four denied privileges.

- `bun scripts/run-bun-tests.ts --integration tests/compliance-archive-deadline.integration.ts`: 1 pass, 0 fail.
- `bun --bun run verify:task -- T131`: exit 0.
- `bun --bun run verify:affected`: exit 0, 667 pass, 0 fail.
- `bun --bun run lint`, `bun --bun run typecheck`, `bun scripts/verify-ci-workflow.ts`: passed.

Deployment action: rerun `bun --bun run db:roles` (or apply the same column
grant) on every environment that uses these roles. None was changed here.
The test sets the role inside the fixture's transaction. It does not sign in
with a separate worker password or exercise a deployed database. Historical
D02 discrepancies, other write paths and live secondary archive retention
remain open, so M4-08 stays Partial.

## 2026-12-23 · R23-D02 report date, Doha clock, assembly and retention

Base `bb5a3e4`, Bun 1.5.0, disposable PostgreSQL 18.6, synthetic data.

What changed:

- Signing records a report date separately from the signature time. The Partner
  chooses it on the completion screen; it defaults to the signing day in Doha.
  It cannot be later than the signing day, or earlier than the Partner
  clearance, the representation letter date or a required quality review
  concurrence. Migration `202612230009_report_date` adds the column and a
  constraint for new rows. Older approvals keep a null date.
- The signed PDF prints the report date. The unsigned report a reviewer reads
  carries none, and signing first proves the undated report still reproduces
  its recorded hash.
- The file closes 60 days after the earlier of the two dates, at Doha midnight.
  The release transition, scheduled job, readiness, completion view, release
  cutoff and worker metric use the same rule. Clocks recorded before this
  change keep their original UTC signature date and still validate.
- Assembly after release is administrative only. A review of the writers found
  that the versioned risk and materiality services did not check the stage.
  They now refuse with `AUDIT_WORK_CLOSED`. Review notes and completion
  writers already refused. Notes, tasks, milestones and time stay open until
  the deadline. After closure only linked addenda are accepted.
- Files are kept for ten years. No code deletes one, a database trigger refuses
  deletion of an engagement or its documents by any login, and the API login
  lost its unused DELETE grants. The archive panel states the rule. The setup
  guide suggested seven years; it now says ten.
- The completion workspace called the report `AUDIT_REPORT` while the screen
  showed Sign and Check signature only for `INDEPENDENT_AUDITORS_REPORT`, so
  neither button could appear with real data. The server now uses the screen's
  value.

Checks:

- Integration, all pass: compliance-archive-deadline, audit-completion-gates-ui,
  audit-release-archive-ui, audit-completion-releases-bundles-ui,
  audit-deliverables-early-lock-amendments-ui, admin-m365-pbc-records-copies-ui,
  acceptance-reporting-profiles-freeze-ui, canonical-state-derivation,
  commercial-onboarding, risk, materiality-persistence, lifecycle.
- `scripts/parity/rehearse-worker-monitor.ts` and `rehearse-upgrade.ts`
  (108 to 342 migrations with restore): exit 0.
- `bun --bun run test:ui`: 2689 pass. `verify:affected`, `lint`,
  `contracts:check` and `verify-ci-workflow`: exit 0.

Deployment: apply the migration, then rerun `bun --bun run db:roles`.

Limits: the adopted rule does not say when the ten years start, so no
retain-until date is calculated. That stays with the open legal check of
Article 37 of Law 8 of 2020. Disposal has no screen; it is a written Partner
decision outside the system. Purview retention and provider protection were
not observed.

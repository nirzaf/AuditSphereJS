# T113 · Holding notices and critical confirmation evidence

At b4d3ad7 the completion API emitted PENDING but Angular required
READY_TO_DISPATCH. The command persisted a notice without queuing mail.
The new reviewer availability assertion failed in 14.79 s on disposable
PostgreSQL. The existing browser fixture also lacked PeriodIntakeController
for the completion page's fieldwork read. Registering the real controller
resolved that 404 without excluding any network failures.

The completion screen offers authorized reviewers and approvers a local
recording action. It reports the stored count separately from changed
outstanding cases. The historical dispatch route and DISPATCHED wire
value remain for compatibility. Neither establishes sending or receipt.
New audit events use AUDIT_HOLDING_LETTER_RECORDED. Historical events
are unchanged. Unkeyed retries under the engagement lock reuse the latest
notice covering the same case IDs. Explicit keys keep their original
receipt semantics. New notices stop at issue, countdown or archive.

Run `bun --bun run ng build ui` before
`RUN_RELEASE_BROWSER=1 bun --bun run verify:task -- T113`. The synthetic
browser fixture permits one specified POST on the loopback API and
rejects other writes. The read-only helper still rejects all writes.
The release suite checks preparer denial, concurrent retries, audit count
and post-issue refusal. The [completion suite](../C17/d05-critical-response-2026-12-20.md)
checks whether current response evidence supports independent clearance.

The notice stores case references and a digest. External delivery and
approved follow-ups remain open.
[Staff response entry and independent review](../T112/handoff.md) followed this milestone.
Do not accept reviewer identity from a submitted form. D05 remains interim.
Reverting restores the unreachable action and misleading delivery wording.
Preserve historical receipts and both event names during reconciliation.

Bun 1.5.0 lint, verify:affected (643 Bun tests, type checks and both
Angular builds), 59 Angular completion tests, contracts, traceability and
CI workflow checks passed. Without a browser, concurrent initial requests
returned one record (16.34 s). With RUN_RELEASE_BROWSER=1, T113 passed
the set test, completion (22.87 s) and release (16.16 s). Automated Chromium
verified reviewer availability, clicked at 390 × 844, checked the no-email
message and reloaded to verify persistence and absence of the action.
T129 also passed release, freeze and isolated recovery (15.72 s, 12.78 s,
55.35 s). All fixtures were local and synthetic.

## Management review copy

At 09dd883 a reviewer could record a notice but could not obtain a
letter listing the outstanding respondents. The new availability
assertion failed in 11.36 s. The first implementation set attachment
headers before checking authorization. Fastify returned 500 on the
preparer refusal. The controller now sets file headers only after
authorization and session revalidation.

The completion screen links to a printable UTF-8 text review copy for
an authorized reviewer or approver. Download rechecks the latest notice
and access in a repeatable-read transaction. The letter names management,
the current audit period, the notice date and each outstanding area and
respondent. It omits internal identifiers, balances, contact sources and
review comments. The stored digest covers the engagement, ordered case
IDs and count. It does not certify the text or historical client name.
This is a current review copy. No email, delivery event, signed document
or immutable copy is created.

A changed set, invalid digest, missing period, hold or release prevents
download. The snapshot detects more than 2,000 cases. Recording and
review-copy generation then stop to avoid representing a partial list as
complete. The existing dashboard limit remains. Removing this change
removes the download and incomplete-list protection. Existing notice
records, digest format and database permissions are unchanged.

Bun 1.5.0 lint, verify:affected (644 tests, strict checks, both Angular
builds), 59 Angular completion tests, contracts, traceability and workflow
checks passed. With RUN_RELEASE_BROWSER=1, T113 passed digest checks,
completion (11.58 s) and release (12.82 s). Chromium downloaded and read
the synthetic file at 390 × 844. API checks covered plain text, scope,
omitted internal data, cache controls, missing session, preparer, wrong
engagement, foreign firm, unknown notice, resolved case and final issue.
The truncation guard was unit tested with an incomplete snapshot. A
2,001-case database fixture followed in the next milestone. T129 passed including isolated
archive recovery (37.13 s). No external delivery was attempted.

## Confirmation counts above the dashboard limit

At 33b721f the new PostgreSQL 18.6 regression failed in 17.35 s.
The review copy had 2,000 lines for 2,000 cases. After one further
registration the API refused to record or download a partial notice,
but Manager Review still reported 2,000 open confirmations for 2,001
outstanding cases.

The fieldwork query now determines each case's status once and counts
open cases over the full scoped result before limiting the rows returned
to the dashboard. The existing distinction between critical response
evidence and ordinary approval remains. Both the manager summary and
its blocker use that full count. A window count detects incomplete lists
even when the number of open cases falls below the display limit.
Returning to the old query would undercount cases outside the visible set.

The [boundary test](../../../apps/api/tests/confirmation-limit.integration.ts)
and the existing release test use the same [fixture](../../../apps/api/tests/audit-completion-release-fixture.ts)
in separate processes and databases. The fixture registers batches through
the normal database triggers. It checks review-copy size, a stale download,
a refused second write, the retained notice count and the manager blocker.
One ordinary approval leaves 2,000 open out of 2,001 registered. T113 and
the CI integration matrix include both scenarios. No production records,
permissions, migrations or delivery policies changed.

Bun 1.5.0 lint, verify:affected (644 unit tests, strict type checks and
both production Angular builds), workflow validation and traceability
passed. With RUN_RELEASE_BROWSER=1, T113 passed completion (15.13 s),
the isolated boundary suite (13.33 s) and release (16.60 s). T129 passed
release, freeze and isolated archive recovery (11.68 s, 18.93 s, 49.08 s).
The boundary assertions used HTTP and PostgreSQL. Automated Chromium
covered the ordinary recording and download workflow.

## Register and release agreement

On 6a87596 an approved critical request with a subsequent reliable
independent review still appeared as outstanding in the manual register.
The PostgreSQL regression failed in 12.16 s with one outstanding instead
of zero. The register was counting the critical flag alone. The
Outstanding filter also returned every admitted record.

Manager Review and the manual register now use the same status expression
for each scoped case. The register counts unresolved critical cases in
the authorized activation before filtering and paging. Critical retains
reviewed cases. Outstanding excludes them until later evidence reopens the
case. Ordinary approved requests follow the existing Manager Review rule.
The screen distinguishes request approval, independent response review
and unverified dispatch. A review status never proves external delivery.
Response content and actor IDs from the review are excluded from the new
projection. Angular rejects missing status, resolved drafts and counts
below the visible unresolved critical cases.

This change adds no permissions or response writes. Reverting restores
the inaccurate count and filter. The owner subsequently authorized grant reuse for
[manual response assessment](../T112/handoff.md). No change
to D05, live provider status or release authorization.

Bun 1.5.0 lint, verify:affected (644 tests, strict type checks and both
Angular builds), 21 Angular confirmation tests, contracts, traceability
and workflow checks passed. T113 with RUN_RELEASE_BROWSER=1 passed the
completion, limit and release suites (23.50 s, 13.38 s, 22.38 s).
PostgreSQL assertions covered a pending request, an empty second page,
independent resolution and reopening after a later unreliable assessment.
Chromium checked the reviewed row, empty Outstanding filter, Critical
filter and case detail at 390 × 844. The fee integration with
RUN_NATIVE_CONFIRMATIONS_BROWSER=1 passed in 160.06 s, including the
existing Playwright preparation, approval and criticality workflow
(5.4 s). All identities and cases were synthetic.

## Response authority and assembly cutoff

The owner selected the existing preparation and approval grants. Direct response entry requires active membership, read access and NATIVE_CONFIRMATION_PREPARE. A supplied independent reviewer also needs active reviewer or approver membership, read access and NATIVE_CONFIRMATION_APPROVE. The completion gates integration reproduced a write without approval permission before the fix and now rejects either missing grant with 403.

The release fixture exercised the unavailable holding-letter action in Chromium and verified HTTP 409 with no new notice or audit when the signed report cannot be verified. Existing keyed and unkeyed receipts and review copies remain available. At the exact signature-based deadline, both a new notice and a reliable assessment were refused under the engagement lock. Counts stayed unchanged and the critical case remained outstanding. These local checks do not establish external dispatch, custody or D05 approval.

## Held engagements and archived clients

The direct assessment service accepted a reliable response during a professional hold in the pre-fix completion gates test. With the engagement locked, the service now rejects an unreleased hold (ENGAGEMENT_HELD) and an archived client (CLIENT_ARCHIVED). The PostgreSQL regression verifies both 409 responses, the unchanged historical revision count and unresolved Partner clearance. After release of the hold and restoration of the disposable client, the existing response and clearance sequence succeeds. No external provider is involved.

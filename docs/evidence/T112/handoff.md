# T112 · Manual response observations and independent assessment

## Authority and scope

On 2026-12-22 the owner selected existing preparation and approval grants
for recording and independently reviewing responses. This decision applies
to M3-06. It does not authorize dispatch, provider access or a change to
the interim D05 critical confirmation rule.

For an approved request on the current activation, use the confirmation
register and open the case. Staff with NATIVE_CONFIRMATION_PREPARE can
record a direct reply, a forwarded copy or nonresponse. Record the
dispatch reference, channel, reference to the retained original or
nonresponse evidence, authenticity assessment and any confirmed amount.
Never enter passwords, access tokens or signed download URLs. The
application never follows a free-text reference. Only linked, finalized
uploads support verified download.

A different staff member with NATIVE_CONFIRMATION_APPROVE can inspect
the observation, check the original and independent contact details,
review the signed difference (confirmed less booked) and record a
conclusion. A forwarded copy cannot be accepted as a verified direct
reply. Nonresponse, pending assessment and rejection leave the case open.
A new response supersedes the earlier conclusion without changing it.
The current detail identifies the actors and time of the latest revision.
Prior revisions and audit events remain append-only in PostgreSQL.
Review authority does not grant the ability to send messages.

## Controls

The existing session, current firm, membership, activation, onboarding,
hold, engagement state, write grants and approval checks apply. Server
code resolves both staff IDs and rejects actor fields in submitted data.
The request token, case revision and latest response revision bind the
commands. The engagement lock serializes assessment, clearance and issue.
The reviewer cannot modify the observation. A stale revision fails closed.
Both amounts use decimal strings and PostgreSQL numeric(19,6). An
out-of-range difference is refused. The UI excludes response fields from
tab draft storage. No original file is ingested or relayed by this form.

## Deployment and rollback

Migration 202612220003_confirmation_response_observation adds a nullable
JSONB evidence column and permits a pending outcome on the existing
append-only table. It preserves prior rows, grants and identity checks.
Apply it through the normal reviewed migration path before running the
updated API. Keep the matching UI and API together. During rollback
preserve the new column, checks, evidence and events. Reconcile pending
responses before reverting readers that do not understand pending work.
No production migration, external send or live tenant operation was run.

## Verification

At 246c4c3 the new API regression received 404 instead of rejecting an
actor override with 400 (13.68 s with the proposed migration). The
release fixture then refused entry with 409 because onboarding was
incomplete. That refusal remains tested. The fee fixture provides the
fully onboarded engagement. All tests use synthetic identities and
disposable PostgreSQL 18.6 databases.

Build the UI before running
`RUN_NATIVE_CONFIRMATIONS_BROWSER=1 RUN_RELEASE_BROWSER=1 bun --bun run verify:task -- T112`.
Use T113 for the holding notice and critical clearance checks. External
routing, original-file custody, provider acceptance and D05
professional approval remain open. This evidence does not establish live
respondent identity.

Local regression run on the change based on 246c4c3 passed lint,
affected builds and 644 tests, 22 Angular tests and T112, T113 and T129.
The T112 fee integration passed in 154.26 s including the 8.3 s browser
scenario. The preparer recorded a response and a different reviewer used
a mobile viewport. Reload preserved the reviewed revision, distinct actor
IDs and the signed difference of -0.000001 QAR. API checks included
self-review with both grants, stale revisions, revoked access and actor
override attempts. T129 included isolated archive restore and readback.

## Previous response revisions

The case detail uses one scoped query for the current response, ten
previous revisions and one extra row to detect older history. Only a
preparer or reviewer with current access receives these details. Expand
Previous response revisions to inspect earlier source assessments,
dispatch references, amounts, decisions and actor IDs. These entries
cannot be acted on. Earlier records without structured evidence do not
acquire inferred references. The register and release checks still use
the latest response alone. This view does not page through older entries. Deploy the API and UI together. No additional
migration or grant is required for history.

## Reminder evidence

When documenting a nonresponse or reply, a preparer can include one
previously sent reminder per observation. Enter the UTC calendar date,
channel and retained evidence reference together. Leave all three blank
when no reminder is being recorded. For repeated follow-ups without a
reply, record each as a new nonresponse observation. This supersedes the
current assessment and keeps the case outstanding. Do not overwrite a
reviewed reply merely to add historical correspondence.

A reviewer sees the recorded reminder alongside the dispatch and response
references. Review copies the observation without modifying the reminder.
The existing response revision, actor, access, review and audit controls
apply. A reminder does not dispatch mail, prove delivery, schedule future
work or clear a case. Automatic routing and original evidence custody
remain open.

The existing JSON evidence field stores the optional reminder. No schema
migration is needed beyond 202612220003. Deploy compatible API readers
before enabling reminder entry. Older strict readers reject the added
field. Keep the updated reader during rollback once entries exist and
preserve all append-only records.

## Alternative procedures for a nonresponse

For an approved non-critical case, select Record response evidence and
No response. Enter both the procedures performed and a retained evidence
reference, or omit both to record only nonresponse. A preparer cannot
attach alternative work to a direct or forwarded reply. The alternative
review option is available only to a different authorized reviewer on
the current request and observation.

The reviewer records an independent conclusion and chooses Sufficient
evidence or Further work required. Sufficient work records
ALTERNATIVE_PROCEDURES_REVIEWED. Insufficient work retains NO_RESPONSE
and requires a new observation before another review. Neither decision
asserts a reliable external reply. The original observation, its
reference and subsequent conclusion remain append-only. A later critical
designation cannot rely on this work to meet the interim D05 gate.
No new grants or database migration are needed. Keep the compatible API
reader during rollback because older strict evidence readers do not
recognize the optional alternative object. Retain all original evidence.

## Original upload receipts

For a direct or forwarded response, the preparer may copy the document
version ID and SHA-256 from their finalized fieldwork upload receipt.
Provide both values or leave both blank. No-response observations cannot
include an original reply. A forwarded copy remains a forwarded copy.

On submission and independent review the server matches the receipt
against the original preparer, firm, client, engagement, fieldwork
category, finalized upload, immutable document version and referenced
storage object. It checks the recorded byte count, storage reference and
digest across the corresponding records. Staff can compare the version
and hash on the latest observation and its history. No provider locator
is returned. Editing the receipt requires fresh acknowledgement.

This is a metadata check. It does not fetch bytes, authenticate a
respondent or establish that the document belongs to this specific
inquiry. Independently inspect the retained original using existing
authorized access. The confirmation form does not upload files. Direct delivery and live custody verification remain open.

Deploy the compatible API reader before the UI. Keep the updated reader
if rolling back after new entries because older strict readers reject the
optional original field. The Prisma upload default now matches the
existing 15,000,000-byte database default, check and service limit.
No database migration or access change is required for this increment.

## Verified original downloads

Choose Download original file on the current assessment, or expand
Previous response revisions and select a linked revision. Only staff
with current confirmation preparation or review access and the required
engagement access can retrieve a file. A criticality grant alone is
insufficient. Refresh the case if its latest response has changed.

The CSRF-protected request binds the displayed case token, head revision,
selected revision, document version and digest. The server resolves the
link from the scoped response and verifies the finalized upload receipt.
The platform stages the file, checks byte count and SHA-256, and audits
access. Before streaming, the server checks the case and receipt again
and confirms the staff session. A failed check discards staged content.
The browser checks the selected case, revision, document version, digest
header and session before saving. No storage locator is sent to the UI.

Deploy API and UI together. No migration or new grant is required.
Removing the download controls does not change retained evidence.
T034 covers the shared download service. T112 covers local storage
simulation and the staff register. Neither establishes live provider
custody, respondent identity or actual delivery.

## 2026-12-23 — Response grant regression check

The disposable PostgreSQL fee-payments-ui integration passed. Its
response-assessments cases exercise preparer entry and separate reviewer
assessment, reject the reverse grant uses and wrong engagement with 403,
and reject stale observations. No role expansion was required. External
delivery, live custody and D05 remain pending.

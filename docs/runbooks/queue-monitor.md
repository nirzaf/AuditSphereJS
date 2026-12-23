# Queue failure triage (OPS-04, AC-48)

Route worker events with `owner=application-operations` to the application
operations rotation. This label identifies a role. Operations still needs to
confirm the recipient and exercise delivery and acknowledgement in staging.

| Event | Interpretation and response |
| --- | --- |
| `dependency.health_transition` for Redis | On `down`, check connectivity, capacity and persistence. On `up`, confirm both queues drain and the PostgreSQL relay catches up. |
| `queue.publish_failed` | The relay could not confirm publication. Inspect the durable outbox by correlation ID. Allow automatic retry with the same job ID. A timed-out publish may already have reached Redis. |
| `queue.delivery_failed` with `RETRY_SCHEDULED` | The worker scheduled another automatic attempt. Inspect and correlate the retained job if needed; do not enqueue a duplicate. |
| `queue.delivery_failed` with `TERMINAL` | BullMQ recorded a final failure for this delivery, which can happen before all configured retries. Escalate to application operations, check the current Redis and PostgreSQL records, and use only the operation's authorized retry or reconciliation path. |
| `queue.delivery_failed` with `UNKNOWN` | The event did not establish what happened next. Inspect the retained job and the durable operation record before deciding. The event is neither proof of retry nor permission to retry. |

The worker retains the existing text prefixes “Trial-balance worker delivery
failed” and “Deadline worker delivery failed”. Parse the JSON following the
prefix and filter on `queue=tb-import` or `queue=scheduled-deadlines`.
The attempt field reports BullMQ's completed attempt count.
Missing jobs have no attempt number. Malformed identifiers are omitted.
Each delivery failure links back to this runbook. Its disposition describes the
BullMQ transition at emission, not the current queue state, the durable business
outcome, or the effect of an external operation. The existing failed-attempt
counter is unchanged.

Before interpreting backlog counts, check the worker's sample age with
`time() - auditsphere_queue_snapshot_timestamp_seconds` for each expected worker
and queue. The worker starts a refresh every 15 seconds. The timestamp records
when the newest successful sample began, so a slow read counts toward its age.
An unsuccessful read leaves the last counts and timestamp intact. A queue has
no series before its first successful sample.

Treat a missing series, a future timestamp or an age above the approved limit as
unknown queue health. Check the worker scrape, clock synchronization and Redis
connectivity. Escalate to application operations and confirm a fresh sample for
both queues after recovery. A successful scrape alone cannot establish that the
queues are empty.

A fresh `auditsphere_queue_is_paused{queue="..."}` sample distinguishes a
globally paused queue (1) from one that is open (0), even when there are no
waiting or active jobs. Check planned maintenance and the responsible
operator before treating a pause as unintended. Jobs held by a global pause
are not represented by the existing waiting count or waiting age. The state
is observed separately from counts, so a concurrent pause/resume can take one
refresh to settle. A missing or stale series is unknown, not open. This signal
does not detect a locally paused individual worker, authorize resumption or
change alert thresholds.

Use `auditsphere_queue_jobs_total` for outcome trends,
`auditsphere_queue_jobs` for the sampled failed and waiting counts and
`auditsphere_queue_oldest_waiting_age_seconds` for backlog age. A failed
attempt can later succeed. Preserve the retained job and audit evidence.
Do not purge queues or recreate operations as a recovery shortcut.

An active queue can have no backlog and still be stuck. Read
`auditsphere_queue_oldest_active_age_seconds` with the sample timestamp and
the `active` count. It measures time since the current attempt started,
not time since the original enqueue, across at most 25 active jobs per queue.
An observed idle queue reports zero. An absent age with a fresh sample means
that the count and sampled rows disagreed or their attempt times were unusable;
check worker health and clocks rather than treating it as zero. A failed Redis
read keeps the prior sample, so check freshness first. The age is a bounded
sample, not a guarantee about unobserved jobs or permission to cancel or retry.
Only the queue name is a label. Application operations must approve an alert
threshold and verify delivery before relying on this metric in staging.

## Local check

Run `bun scripts/run-bun-tests.ts --integration tests/queue-runtime.integration.ts`
with Docker. The isolated Redis fixture distinguishes a retry from the final exhausted attempt,
then verifies a different job which BullMQ terminates on its first attempt despite
a budget of five. It also covers retained job inspection, duplicate enqueue and
reconnection. It checks the event payload
before log transport. It cannot verify an external pager or recipient.

## Uncertain external outcomes

Application operations owns triage. Scrape the worker's protected metrics
endpoint. At startup and every 60 seconds the worker reads the three current
PostgreSQL states in a single statement. An unfinished read prevents another
read from starting. No provider or Redis request is needed to collect the
counts.

1. Check `time() - auditsphere_uncertain_snapshot_timestamp_seconds` for
   each expected worker. Missing, future or stale samples mean coverage is
   unknown. Use the approved freshness threshold, allowing for the interval
   and scrape delay. Investigate `uncertain_outcomes.sample_failed`, worker
   health, clocks, PostgreSQL access and query latency. A failed sample leaves
   the previous counts and timestamp intact.
2. Route `auditsphere_uncertain_outcomes > 0` to application operations with
   the source and deployment. Every worker observes the same database.
   Do not sum replicas or infer unique incidents across sources. The gauge
   counts current UNKNOWN records across firms and historical Graph submissions
   whose unexpected 2xx or 3xx responses were classified as failures. It excludes
   resolved history and definite failures. No firm or recipient identifier is a metric label.
3. Use the authorized review for the affected firm. Preserve the operation
   ID, correlation ID, artifact version and provider receipt where available
   in restricted incident evidence. Never infer permission to resend from
   a metric or a missing receipt.

| Source | Review and recovery |
| --- | --- |
| `background_operation` | Inspect Result uncertain in Operations. Establish the external effect before a reviewed recovery action. Escalate unsupported kinds to their owning workspace. |
| `engagement_mail` | Check the outbound message and provider trace. An authorized reviewer records the reconciliation outcome and evidence against the current version. |
| `commercial_mail` | Check the original notification and delivery attempt with the commercial owner. Uncertain delivery cannot be rearmed. Escalate unresolved cases without creating another message. |

Migration `202612230005_uncertain_mail_monitor` must precede the updated worker.
The commercial gauge adds one aggregate from `ambiguous_commercial_mail_count`.
Only a queued or rejected notification whose latest attempt is a rejection
with the ambiguous code qualifies. The worker has no direct access to
commercial attempt rows. An engagement failure with that code counts once,
including after transition to UNKNOWN. A historical failure may need
[operator escalation](../microsoft365/verification-and-troubleshooting.md#graph-mail-retry-decisions).
Do not dismiss an increased count after upgrading as new provider activity.

Verify recovery with a fresh reading and the retained reconciliation evidence.
The gauge is a periodic observation. Keep existing audit history for outcomes
that change between samples. Independently test paging and acknowledgement.

For a local upgrade, rerun the local role provisioner in the development
environment. The monitoring query needs read access to commercial
`deliveryState` and the aggregate view, alongside existing background operation and outbound
message reads. Validate equivalent access separately before deployment.
Check query latency at the target volume and check that the worker emits
fresh samples. A role check does not establish mail-sending authority.

## Selected-site repository bindings

Application operations owns scrape health. The Microsoft 365 administrator
owns investigation of binding failures and configuration changes. The worker
reads local PostgreSQL evidence at startup and every 60 seconds, independently
of the uncertain-outcome query. A slow sample prevents overlapping reads of
the same signal. All replicas see the same database. Do not sum them.

1. Check `time() - auditsphere_binding_snapshot_timestamp_seconds` on each
   expected worker. Treat missing, future or overdue samples as unknown
   coverage. Use the approved scrape tolerance. On
   `repository_bindings.sample_failed`, check worker health, database access
   and latency. The old timestamp and values remain visible until recovery.
2. Read `auditsphere_repository_bindings` by `condition`. The `total` series
   counts recorded working selected-site bindings. Zero says nothing about
   workspaces that have never published a binding. Investigate any `failed`
   test or access mismatch, `future_test` clock anomaly or `drifted` target.
   A single record can meet multiple conditions. Drift means the binding
   no longer matches the firm's highest active consented revision and
   app-mediated site and drive, or the client workspace is no longer ready
   with its recorded tenant, drive and a remote folder.
3. Compare `time() - auditsphere_binding_oldest_verified_timestamp_seconds`
   with the approved retest interval. The series is absent when no binding
   currently records a successful test. A fresh scrape does not refresh
   permission evidence. No retest interval is assumed by the application.
4. In the authorized workspace administration view, reconcile the client,
   engagement, approved connection, site, drive and recorded folder. Review
   the latest probe evidence and any tenant-side grant changes. Follow the
   authorized verification action for the same target. Preserve incident
   evidence and check the next sample. Never retarget a binding, widen
   permissions or retry an uncertain write based on a metric.

These signals cannot establish live grant validity, detect every remote
change or prove that a replacement connection invalidated a previous grant.
No identifiers or failure details appear in metric labels.

## Archive deadlines

Scrape the protected worker listener. The worker samples PostgreSQL on
startup and every minute, independently of queue, mail and binding samples.
Use the following checks on each worker. Replicas see the same database,
so adding their counts would count the same engagements more than once.

1. Alert application operations if the worker is down, the series is absent,
   or `time() - auditsphere_archive_snapshot_timestamp_seconds` exceeds
   two sample intervals plus scrape delay. A failed query emits
   `archive_deadlines.sample_failed` and leaves the prior snapshot intact.
   Verify database connectivity, worker role access and clock alignment.
   A fresh HTTP scrape alone does not establish a current sample.
2. Escalate any `auditsphere_archive_deadlines{condition="missing"}` above
   zero to the records owner. This counts countdown engagements without an
   enforcement schedule. Verify release and signature evidence. Do not invent
   a new date, repair the database manually or assume no work is due.
3. Route a positive `auditsphere_archive_deadlines{condition="overdue"}` to
   the records owner and assigned Partner. This counts each engagement in
   countdown once from its earliest enforcement deadline, including the
   exact cutoff. Check the age with
   `time() - auditsphere_archive_oldest_due_timestamp_seconds`. This series
   disappears when no scheduled deadline is overdue.
4. Inspect the `failed` and `held` conditions on the same metric. They
   are subsets of overdue and may overlap. A failed latest attempt needs
   [freeze triage](#release-and-freeze-failures). An active hold requires
   review by its authorized owner. A retry can clear the failed flag while
   the original deadline remains overdue. Inspect the authorized engagement
   completion view before acting. Never release a hold or rerun a freeze
   based on counts alone.
5. Escalate a positive `auditsphere_archive_deadlines{condition="release_conflict"}`
   to the records owner, even before expiry. It counts each countdown engagement
   with multiple distinct explicit release references on archive enforcement
   jobs once. A later job for another release can mask a failed attempt in the
   engagement-wide `failed` count. Compare the recorded final release with
   the Partner readiness view and retained attempts before taking action.
   Preserve all jobs and evidence. A retry does not reconcile conflicting history.
   Informational jobs and absent references do not contribute to this comparison.
   Zero conflicts cannot establish that an individual reference is valid.
6. Escalate any `auditsphere_archive_deadlines{condition="completed_unfrozen"}`
   above zero to the records owner. The latest enforcement job completed
   while the engagement remains in countdown. This can happen when a
   legacy job finds no recorded final release. Check the operation result,
   release transition, outstanding attempts and lock history. A completed
   job cannot be rearmed as a failed attempt. Never infer a freeze from
   job completion or reset the cutoff to clear the warning.

Leaving countdown removes an engagement from this snapshot. Confirm the
committed lock, reviewed archive and external retention separately.
No engagement, firm, actor or evidence identifiers are metric labels.

### Reports awaiting final release

The same archive snapshot covers authorized reports in DELIVERABLE_RELEASE.
Use the snapshot freshness check above before interpreting either count.

- Escalate `auditsphere_archive_pending_release{condition="overdue"} > 0` to the
  assigned Partner and Records owner. The day-60 cutoff (Doha time) has arrived
  before final release. Check the approval and outstanding release gates.
  Keep the original artifacts intact. A pending release has no automatic
  freeze job to retry.
- Escalate `auditsphere_archive_pending_release{condition="unverified"} > 0` for
  authorization review. The current transition could not be matched to a
  scoped approval and the exact report digests. Do not infer a date from
  a previous opinion or a different engagement.
- When an engagement enters countdown it leaves both pending counts.
  Review scheduled enforcement separately. A zero count cannot establish
  that the report was delivered or that a lock committed.

Apply migration `202612220001_pending_release_monitor` before upgrading the
worker, then `202612230009_report_date`, which counts from the earlier Doha
report or signature day. Approvals without a report date keep their UTC day.
The totals are exposed through `public.pending_release_approval_days`. The worker needs SELECT on this
aggregate view only for this addition. The migration grants it to the existing
worker role and the local provisioner covers roles created after migration.
Never grant the worker direct access to report bytes or transition evidence
to repair a failed scrape.

## Rehearse worker sampling and recovery

Run `bun --bun run monitor:rehearse` from the repository root with Docker
available. Allow time for the server build, temporary service startup and
three full one-minute worker intervals. The command launches the compiled
worker on loopback, provisions disposable PostgreSQL, Redis and RustFS
instances and disables mail delivery. It requires no deployed database
or tenant settings.

The first authenticated scrape must show one unresolved operation and one
pending release with unverified authorization. The worker login must be
denied direct reads of transition evidence and signed report bytes.
Missing and incorrect credentials must return an empty 401 response. The
rehearsal starts with only the disposable Redis import queue globally paused.
The authenticated worker marks it paused even when idle and distinguishes the
open deadlines queue; after the fixture resumes it, a newer sample reports
both open. Neither the application nor the metric changes queue state.
Inside the disposable database only, the rehearsal removes read access to
commercial delivery state and hold release time. It creates a second unknown
operation and simulates a countdown with no enforcement schedule. Both failed
samples must preserve their last counts and timestamps and report an owner
and runbook. The binding sample must advance independently. After access is
restored, the worker must report two unknown operations and one missing
deadline with the unverified pending count cleared while the binding query loses access. Restoring binding access must
advance its timestamp on the next tick. The rehearsal then requests SIGTERM
and requires a clean exit.

This check exercises the worker and its metrics listener. Independently
verify the external scraper, missed-sample rule, on-call delivery and
acknowledgement before accepting production monitoring. The per-minute
schedule is real, so this command runs separately from the fast unit
tests and normal integration shards.

## Release and freeze failures

Route `audit.completion_failed` to `application-operations`. Use the correlation
ID with authorized API or worker records to find the attempt. Keep client,
actor, archive and document details in the restricted system. Do not forward
request bodies, database errors, credentials or signed bytes to the alert sink.

| Stage | Check before retry or escalation |
| --- | --- |
| `bundle` | Check for a committed release, its manifest, approval and portal notice. Ask the assigned Partner to reconcile the existing result before considering another issue request. |
| `release` | Check the release transition, receipt and enforcement deadline together. Resolve the infrastructure fault. The authorized actor can replay the original command with its original key and payload. |
| `manual-freeze` | Check engagement state, lock transition, reviewed archives and audit record. If still pending, the assigned Partner must refresh readiness and review all blockers before another lock. |
| `post-lock` | The manual lock already returned from its transaction. Check the committed lock and archive counts before taking any action. Escalate inconsistencies to the records owner. Never unlock or repeat a committed transition. |
| `scheduled-freeze` | Inspect the scheduled deadline, operation, holds and queue attempt. Allow a pending retry to finish. For a terminal failure, the assigned Partner can review and rearm through the deadline action. Retain the original failed attempt. |

If the scheduled freeze reports PostgreSQL permission denial, escalate to
the database and records owners before rearming. A successful hold deferral
or monitoring scrape does not establish access to the recorded release.
Reproduce the [restricted worker check](../evidence/T131/handoff.md#restricted-worker-hold-deferral)
on a disposable database. Preserve the failed deadline and verify the
committed engagement state. Never substitute a payload actor, run the
production worker as the database owner or broaden grants during triage.

These events report an exception at the named stage. Confirm the durable
outcome separately, particularly for an outer transaction or a connection loss.
A worker may also emit a queue failure for the same attempt. Group related
signals by correlation ID. A synthetic fallback ID cannot establish a missing
upstream link. Expected authorization refusals, stale reviews and ordinary
hold deferrals do not trigger this infrastructure alert. Support cannot
change evidence, release a hold or grant approval to resolve an incident.

## Interrupted uploads

Application operations owns `upload.disconnected`. Inspect increases in
`sum(increase(auditsphere_upload_disconnects_total[5m]))` on protected API
scrapes alongside completed upload responses in `auditsphere_http_requests_total`.
The counter covers matched upload-policy requests after envelope validation
whose connection closed before the server finished the response. A normal
HTTP refusal belongs in the status counters. A disconnect can also be an
intentional cancellation. Review sustained increases against the site's
baseline and check proxy timeouts, network interruptions and write contention.

Use the warning's correlation ID and time to locate the request in restricted
logs. Keep credentials, file bytes, raw URLs and financial rows out of support
tickets. A missing response leaves the commit outcome uncertain. Have the
authorized operator inspect retained receipts for the exact original file
and scope before retrying. Check each period separately. Preserve prior
seals, reconcile conflicting or incomplete receipts with the data owner and
retry only through the normal reviewed workflow. Never force a new upload
identity or bypass a hold to clear an alert.

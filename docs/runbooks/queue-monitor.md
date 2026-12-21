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

Use `auditsphere_queue_jobs_total` for outcome trends,
`auditsphere_queue_jobs` for the current failed and waiting counts and
`auditsphere_queue_oldest_waiting_age_seconds` for backlog age. A failed
attempt can later succeed. Preserve the retained job and audit evidence.
Do not purge queues or recreate operations as a recovery shortcut.

## Local check

Run `bun scripts/run-bun-tests.ts --integration tests/queue-runtime.integration.ts`
with Docker. The isolated Redis fixture distinguishes a retry from the final exhausted attempt,
then verifies a different job which BullMQ terminates on its first attempt despite
a budget of five. It also covers retained job inspection, duplicate enqueue and
reconnection. It checks the event payload
before log transport. It cannot verify an external pager or recipient.

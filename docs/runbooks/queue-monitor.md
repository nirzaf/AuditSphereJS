# Queue failure triage (OPS-04, AC-48)

Route worker events with `owner=application-operations` to the application
operations rotation. This label identifies a role. Operations still needs to
confirm the recipient and exercise delivery and acknowledgement in staging.

| Event | Interpretation and response |
| --- | --- |
| `dependency.health_transition` for Redis | On `down`, check connectivity, capacity and persistence. On `up`, confirm both queues drain and the PostgreSQL relay catches up. |
| `queue.publish_failed` | The relay could not confirm publication. Inspect the durable outbox by correlation ID. Allow automatic retry with the same job ID. A timed-out publish may already have reached Redis. |
| `queue.delivery_failed` | Inspect the retained job for the named queue and correlate its operation with PostgreSQL. The event records an attempt. Check whether the job is delayed, retrying, completed or failed before escalating. |

The worker retains the existing text prefixes “Trial-balance worker delivery
failed” and “Deadline worker delivery failed”. Parse the JSON following the
prefix and filter on `queue=tb-import` or `queue=scheduled-deadlines`.
The attempt field reports BullMQ's completed attempt count.
Missing jobs have no attempt number. Malformed identifiers are omitted.

Use `auditsphere_queue_jobs_total` for outcome trends,
`auditsphere_queue_jobs` for the current failed and waiting counts and
`auditsphere_queue_oldest_waiting_age_seconds` for backlog age. A failed
attempt can later succeed. Preserve the retained job and audit evidence.
Do not purge queues or recreate operations as a recovery shortcut.

## Local check

Run `bun scripts/run-bun-tests.ts --integration tests/queue-runtime.integration.ts`
with Docker. The isolated Redis fixture exercises two failed attempts, retained
job inspection, duplicate enqueue and reconnection. It checks the event payload
before log transport. It cannot verify an external pager or recipient.

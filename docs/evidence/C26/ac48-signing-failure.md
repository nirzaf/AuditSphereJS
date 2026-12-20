# AC-48 · Report signing failure telemetry

Based on main `fb12f495`. Signing runs in the authorized report approval
request. The API emits `report.signing_failed` with the application operations
role, failure stage and request correlation ID. This operational signal is
separate from the audit record of a successful approval.

| Stage | Operator response |
| --- | --- |
| `configuration` | Ask the authorized administrator to check the configured signing source and its availability. Keep the required signing policy in force. |
| `signing` | Check the signing service and runtime diagnostics for the correlated request. Preserve the approved source document. |
| `verification` | Hold release and escalate to the signing authority. Investigate the signed output before another approval attempt. |

Do not include credential locations, keys, report data or raw provider errors
in alerts. Route the event to `application-operations`. Operations must confirm
the recipient and exercise notification, acknowledgement and recovery in staging.

## Local evidence

Run after the server build with Docker available.

```sh
bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-deliverables-early-lock-amendments-ui.integration.ts
```

The baseline passed before telemetry was added. The extended fixture uses the
production correlation interceptor and a disposable PostgreSQL database.
Required signing without a configured certificate and optional signing with
a mismatched key each returned 409, emitted exactly one configuration event
with the corresponding response correlation ID, and created no approval.
The exact event assertions exclude other fields. A corrected synthetic pair
returned 200, produced a verified certificate signature and emitted no failure.

The fixture does not force an exception during PDF generation or verification.
It does not demonstrate live provider assurance, external alert delivery or D06
approval. No schema, signature policy or HTTP contract changed.

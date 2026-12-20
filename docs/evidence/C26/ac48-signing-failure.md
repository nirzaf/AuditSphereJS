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

The initial run did not force an exception during PDF generation or verification.
It does not demonstrate live provider assurance, external alert delivery or D06
approval. No schema, signature policy or HTTP contract changed.

## Signing and verification fault exercise

The same integration command on the follow-up to `a619144b` runs the
authorized Partner request against the compiled Nest application. Bun spies
in the isolated test process inject errors at one boundary at a time. Each
spy is restored in a finally block. No production fault switch is present.

| Condition | HTTP status | Failure event stage |
| --- | ---: | --- |
| Required certificate missing | 409 | configuration |
| Configured key mismatch | 409 | configuration |
| PDF signer throws | 500 | signing |
| Signature verifier throws | 500 | verification |
| Verifier returns UNREADABLE | 409 | verification |
| Unmodified local signer and verifier after recovery | 200 | none |

Each rejected request emitted one correlated failure event. The synthetic
provider detail was absent from the error responses and events. PostgreSQL
contained zero signature approvals and zero approval audit events for that
opinion after each rejection. After recovery it contained exactly one of each
and the reviewer saw a valid certificate signature. These results cover the
local request path. Live signing assurance and notification delivery remain open.

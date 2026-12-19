# AC-32 release-bundle delivery notice and uncertain-send recovery

Date: 2026-12-19. Writer: gap-reporting (task-20). Base: `a2220f03`.

## Files changed

- `packages/server/src/modules/reporting/audit-release.ts`
- `apps/api/tests/audit-completion-releases-bundles-ui.integration.ts`

No schema/migration, contract, package manifest, CI or traceability-register edits. `audit-release-candidates.ts`, `platform/notifications.ts` and `commercial-mail-delivery.ts` needed no change: candidate issue calls `issueAuditRelease`, and the existing dispatch/lease/UNKNOWN/reconcile plus recipient-recheck paths were reused.

## Behaviour

- `issueAuditRelease` resolves the current MANAGING_DIRECTOR contacts on an active COMMERCIAL routing (contact active and in its validity window, routing effective on the UTC day). When at least one exists, it queues a `DELIVERABLES` outbound notice in the same transaction with event key `release-bundle-delivery:<releaseId>`.
- The notice contains a `/portal` link derived from `WEB_ORIGIN`, the bundle ID and manifest SHA-256. It does not attach the ZIP; the immutable bundle remains behind the authorized download route.
- The existing `createRoutedNotification` requires the issuer to hold `EXTERNAL_COMMUNICATION_SEND`; the release now therefore needs that grant when an MD_GM contact is configured. If no eligible MD_GM contact exists, no outbound intent is queued and the release is not blocked (no recipient is invented).
- Send-time behaviour is the existing `dispatchPendingNotifications` path: requester capability recheck, current recipient snapshot recheck, 90-second send lease, UNKNOWN on ambiguous outcome, no automatic resend, authorized evidence-based reconciliation.

## Tests added (same existing release-bundle suite)

The suite seeds a MANAGING_DIRECTOR contact, a COMMERCIAL primary routing and the partner's `EXTERNAL_COMMUNICATION_SEND` / `RECONCILE` / `READ` grants, then asserts:

- exactly one QUEUED DELIVERABLES/GRAPH outbound notice, deterministic event key, MD_GM snapshot, `/portal` link, bundle id, short text (no ZIP attachment) and CREATED action;
- deactivating the contact before dispatch blocks with `MAIL_RECIPIENT_AUTHORITY_CHANGED` and zero provider calls;
- reactivating it, explicit retry, then an ambiguous Graph send gives `UNKNOWN` / `GRAPH_NETWORK_UNKNOWN`; another dispatch claims 0; `retryFailedOutbound` refuses UNKNOWN;
- `reconcileUnknownOutbound(..., 'SENT', evidence, reason)` moves it to `RECONCILED_SENT` with reconciliation action, RECONCILED_SENT attempt, deliveredAt, and no further send;
- the AuditDeliverableRelease row is unchanged by delivery outcomes.

## Commands and results

- `bun --bun run build:server` — pass (an initial failure was a concurrent, since-fixed `package-comparative.ts` edit by gap-fieldwork; after that build succeeded).
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-completion-releases-bundles-ui.integration.ts` — 1 pass, 0 fail (26.11 s).
- `bun scripts/run-bun-tests.ts --integration tests/notifications.integration.ts apps/api/tests/audit-completion-gates-ui.integration.ts` — 3 pass, 0 fail (notifications 2, completion-gates 1).
- `bunx tsc -p tsconfig.tests.json --noEmit` and `bunx eslint` on the two changed files — pass.

## Limits / follow-up

- The test uses a loopback Graph stand-in; it is not live Microsoft 365 mail acceptance. Provider acceptance is not proof of client receipt; portal acknowledgements remain the receipt evidence.
- No eligible MD_GM contact / routing means no notice, while release still succeeds. Whether release should be blocked without a client delivery contact is a product decision left open.
- With an eligible contact present, a releasing Partner now needs `EXTERNAL_COMMUNICATION_SEND`; without it the release transaction fails rather than dropping the notice. This coupling should be reviewed by the lead.
- No new schema columns; the outbound snapshot is the existing JSON snapshot. The current-contact model has no legacy verified flags, so an active in-window contact plus current role routing is the authority basis; selection and dispatch use the same conditions.
- Only contact deactivation was exercised for change-after-queue; routing revocation/effective-date change is covered by the shared notifications suite, not this release test.
- Full affected matrix and live-provider checks were not run. Shared traceability registers were not edited (lead to regenerate the AC-32 note).

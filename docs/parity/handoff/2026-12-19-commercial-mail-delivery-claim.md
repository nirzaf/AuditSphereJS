# Claim: commercial mail delivery (M.F.M Fazrin, 2026-12-19): done in a53de08 and a15fca7

Writer for these files until this note is removed or marked done:
- prisma/migrations/202612190001_commercial_mail_delivery (new, one writer)
- prisma/schema.prisma: the new `CommercialMailDeliveryAttempt` model and its back relations only
- packages/server/src/modules/commercial/commercial-mail-delivery.ts (new)
- packages/server/src/platform/notifications.ts: Graph attachment support and a token preflight
- packages/server/src/modules/commercial/fee-payments-ui.ts: export the existing recipient resolver
- packages/server/src/worker.ts: one timer for the delivery pass
- tests/commercial-mail-delivery.integration.ts (new; CI shard 6 and `test:integration`)

Source: AuditSphere 1f452b1 `CommercialMailDeliveryHandler` and `CommercialMailDiscovery`.
Today queued `CommercialNotification` rows (proposal dispatch, settlement receipt, payment voucher)
are never delivered. The pass rechecks the retained artifact and the recipient's current authority
inside the transaction that marks the mail DISPATCHED, sends outside any transaction, and records a
definite refusal as REJECTED and an ambiguous outcome as UNKNOWN. A crash mid-send becomes UNKNOWN
when the attempt lease expires; nothing is resent without reconciliation.
Closes the gap in 2026-12-19-outbound-mail-send-time-authority-gap.md for commercial mail.

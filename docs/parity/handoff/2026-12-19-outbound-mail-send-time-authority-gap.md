# Gap: outbound mail does not recheck authority at delivery (closed)

Recorded 2026-12-19 by M.F.M Fazrin. Status: closed 2026-12-20; see the last update.

## What the source does (AuditSphere 1f452b1)
- `CommercialMailDeliveryHandler` rechecks, just before delivery, that the proposal or payment
  recipient still holds authority (`ProposalRecipientAuthorityIsCurrentAsync`,
  `PaymentRecipientAuthorityIsCurrentAsync`) and fails the message with
  `mail-recipient-authority-changed` when it does not.
- `PbcMailDeliveryHandler` rechecks the recipient (`VerifyRecipientAsync`, code
  `pbc-recipient-no-longer-authorized`) and rechecks reminder eligibility while locking the target
  and again while executing the effect.

## What this codebase does
- `packages/server/src/platform/notifications.ts` `dispatchPendingNotifications` sends to the
  `recipientSnapshot` taken when the message was queued. It fences the claim (claim token and
  version) and turns an expired lease into UNKNOWN, but it does not recheck the recipient contact,
  its routing, or the requester's `EXTERNAL_COMMUNICATION_SEND` authority before `provider.send`.
- No business module queues messages through `createRoutedNotification` today; proposal dispatch
  records the send through `POST /api/ui/proposals/{id}/sent`, which does refuse a revoked
  commercial routing (AC-50 evidence). There is no PBC mail delivery handler.

## What a fix needs
1. Before `provider.send`, reload each snapshot recipient from `ClientContact` and its active
   `ClientContactRouting` for the routed purpose (active, inside its validity window, same email),
   and recheck the creator's `EXTERNAL_COMMUNICATION_SEND` for the engagement scope.
2. When either fails, finish the attempt as FAILED with a stable code
   (`MAIL_RECIPIENT_AUTHORITY_CHANGED`, `MAIL_REQUESTER_AUTHORITY_CHANGED`) and never call the
   provider. This is a definite refusal, not UNKNOWN.
3. Map the routing roles (`MD_GM`, `CFO_FD`, `AUDIT_LIAISON`) to the contact routing purposes, and
   change `tests/notifications.integration.ts` to queue against real contact and routing rows.
4. Add a revoke-after-queue case to the notification test and tag it `[AC-32] [AC-50]`.

Affects AC-32 (changed recipient authority revalidated before send) and AC-50.

## Update 2026-12-19: commercial mail delivered with the recheck
`packages/server/src/modules/commercial/commercial-mail-delivery.ts` now delivers queued
`CommercialNotification` rows (proposal, settlement receipt, payment voucher) and rechecks the retained
artifact and the recipient's current authority in the transaction that marks the mail DISPATCHED
(`COMMERCIAL_MAIL_RECIPIENT_AUTHORITY_CHANGED`, `COMMERCIAL_MAIL_ARTIFACT_MISMATCH`). Proven in
`apps/api/tests/commercial-mail-delivery.integration.ts` for proposals. Still open:
- the receipt and voucher recheck runs through the fee agreement's recipient resolver but has no
  integration test yet;
- a BLOCKED, REJECTED or UNKNOWN commercial email has no operator re-arm or reconciliation screen
  (the source re-arms through its operation commands);
- the role-routed notification dispatcher in `platform/notifications.ts` still sends from its
  queue-time snapshot (items 1 to 4 above).

## Update 2026-12-19 (later)
- Receipt and voucher rechecks are now exercised in `apps/api/tests/fee-payments-ui.integration.ts`.
- The role-routed dispatcher now rechecks the requester's `EXTERNAL_COMMUNICATION_SEND` before each
  send and fails the message with `MAIL_REQUESTER_AUTHORITY_CHANGED` (`tests/notifications.integration.ts`).
- Still open: its recipient snapshot is not rechecked against contact and routing rows, because its
  callers pass contact records directly and no business module queues through it yet.

## Update 2026-12-20: closed
- `recipientSnapshotsCurrent` in `platform/notifications.ts` (fbca87a, 4a7f85e) rechecks every snapshot contact, its dispatch role, frozen email, validity and active routing for the mapped purpose, with contact and routing rows locked FOR SHARE, and the dispatcher fails the message with `MAIL_RECIPIENT_AUTHORITY_CHANGED` before any provider call.
- Refused commercial mail can now be re-armed through reviewed operator commands (`2026-12-20-commercial-mail-rearm-claim.md`); an uncertain outcome is never resent.

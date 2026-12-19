# Gap: outbound mail does not recheck authority at delivery (open)

Recorded 2026-12-19 by M.F.M Fazrin. Status: open, not claimed for a fix yet.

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

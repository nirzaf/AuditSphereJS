# Claim: operator re-arm of refused commercial mail (2026-12-20)

Contributor: Claude Duet. Base: 0000e67. Status: done 2026-12-20; files released.

Source: `OperationCommandWorkspace` Retry over a `CommercialMailDeliveryHandler` durable operation (`CommercialWorkflowTests.cs` re-arms blocked commercial mail as an Administrator; `LockTargetAsync` says a refused or unknown outcome is re-attempted only through an explicit operator re-arm, and `ReconcileAsync` never resends an uncertain one).

Files:
- `prisma/migrations/202612200001_commercial_mail_rearm/migration.sql` (new; one writer)
- `prisma/schema.prisma` (new `CommercialMailRearm` model, back relation, `OperatorCommandEvent.commercialMailRearmId`)
- `packages/server/src/modules/microsoft365/operation-commands.ts`
- `packages/server/src/modules/commercial/commercial-mail-delivery.ts`
- `apps/api/tests/commercial-mail-delivery.integration.ts`

Plan: a commercial notification whose latest attempt is BLOCKED or REJECTED appears to the operator workspace as a re-armable operation; a reviewed Retry records an append-only re-arm bound to that attempt, and the worker attempts it once more under a fresh authority check. An UNKNOWN outcome is refused as reconciliation-only, so an uncertain email is never resent.

Checks: tsc, lint, the commercial mail and operator command integration suites.

## Result

Done. `commercial-mail-delivery.integration` re-arms a provider-refused email and sends it once more, re-arms an email blocked for revoked recipient authority and sees it refused again under the fresh check, refuses to re-arm an uncertain outcome (in the workspace and in the database), and refuses a repeat attempt without a re-arm, a second re-arm of one attempt and deleting a re-arm. The test fails with the uncertain-outcome blocker removed. `operator-commands-ui.integration`, tsc, test typecheck and lint pass.

Deliberate difference: the source accepts a re-arm of an uncertain mail operation and its reconciliation then blocks it again with `mail-delivery-outcome-uncertain`; here the re-arm itself is refused with that reason, so the same email is never resent either way.

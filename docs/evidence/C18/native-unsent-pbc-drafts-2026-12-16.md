# Unsent client-document requests: staff drafts only

Reference: AuditSphere `68b736788a1b960d3b3ad8da80909b102e636d7d`,
`Documents/PbcService.cs` (CreateRequestAsync) and
`Documents/PbcInboxWorkspaceQuery.cs` (the inbox defaults).

In a cleared engagement, open **Unsent PBC drafts**. The staff member must
hold an exact work seat and live read and work grants. They are the firm
owner. Choose a current client portal member and an independent reviewer
with current review authority. Confirm the objective, format and due date.

- The API reads and rechecks the staff session, active engagement, commercial
  clearance, holds, candidate roster and exact scope. It requires the
  reviewed snapshot digest and a request UUID. Draft listing is author-only,
  not an engagement-wide inbox.
- Migration `202612160111_native_pbc_drafts` retains a version-one draft
  with a content hash and one immutable REQUEST origin. It does not modify
  the imported PBC evidence table. The application role can insert only
  draft input columns and cannot update or delete the retained record.
- A lost response is resolved by an actor- and engagement-scoped receipt
  lookup, not a second POST. A negative lookup is not proof of non-delivery.
- This deliberately does **not** implement the original inbox POST, which
  also queues delivery. No email, portal invitation, follow-up task,
  upload, client acceptance, or provider transfer is created. No mapped
  source operation or proof of client access is claimed.

## Verification

Run `pbc-drafts.spec.ts` for the Angular input and response contracts and
`fee-payments-ui.integration.ts` against disposable PostgreSQL for a genuine
activated engagement. The fixture checks concurrent same-key saves,
altered and stale requests, immutable history, wrong participant or scope,
and loss of commercial clearance or grants. With a production Angular
build, set `RUN_PBC_DRAFT_BROWSER=1` for the loopback Chromium journey
through a real save, a dropped response, receipt lookup and reload.
The database rehearsal also checks restricted privileges and restore.

Roll out the forward migration, provision runtime permissions, then enable
the staff workflow feature. If a rollback is needed, disable the workflow
entry point and revert the app while retaining both append-only tables.

[Parity scope and status](../../parity/README.md)

# Manual confirmations before dispatch

Five mapped source operations: the scoped register and case reads, single and batch capture, and reviewed case actions. The active staff route is /app/engagements/:id/confirmations. The nativeManualPreDispatchOnly marker keeps this workflow separate from the legacy dispatch and bank interfaces.

An unheld, activated FSA scope, staff seat, current session epoch, engagement read, fieldwork write and the explicit scoped power are required for each command. NATIVE_CONFIRMATION_PREPARE admits a single declaration or an atomic batch of 1–100 LEGAL, RECEIVABLES or PAYABLES cases, with no procedure or linked booked source, exact signed six-place amounts and the engagement currency. The reference, respondent, booked amount and contact-validation source are staff declarations, not independently corroborated facts. Duplicate area/source/date identities cannot partially register a batch.

Migration 138 fixes each original registration and its case ordinals. Approval is internal only, requires a different reviewer with NATIVE_CONFIRMATION_APPROVE, and does not send anything. Only an explicit NATIVE_CONFIRMATION_CRITICALITY approver records the separate criticality rationale. Immutable actions use fresh actor-, register- and case-bound tokens. No standalone criticality shortcut, external response, delivery, alternative work, closure or reporting clearance is provided.

Use the synthetic PostgreSQL role/restore rehearsal and apps/api/tests/fee-payments-ui.integration.ts. With the production UI built, RUN_NATIVE_CONFIRMATIONS_BROWSER=1 exercises staff registration, approval and criticality against the real loopback API. Revoke dedicated grants to stop new actions; preserve all retained rows on rollback.

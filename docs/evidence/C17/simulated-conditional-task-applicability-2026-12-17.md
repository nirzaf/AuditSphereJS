# Conditional task applicability against a retained simulation receipt (17 December 2026)

This pilot covers five operations under `/api/ui/engagements/:engagementId/workflow/tasks/:taskId/applicability`: the current workspace, proposals, decisions, actor receipts and history. It is limited to one required template step with an exact conditional plan and the configured, independently accepted **simulated** client request. The policy is opt-in and the additional permissions are never implicit.

The plan, binding, template revision, condition digest, task revision, scope and original upload/transfer/acceptance identities stay linked. A missing link aborts the whole plan. A manager proposes against the current reviewed basis; a separate authorized manager approves or returns it and can revoke an approved decision. An assignment alone cannot take either action. Withdrawing the simulation policy blocks fresh proposal and approval without erasing retained history.

The synthetic fee-payments integration and optional `RUN_NATIVE_SIMULATED_TASK_APPLICABILITY_BROWSER=1` exercise a real activated engagement and a locally verified PDF. The browser drops one successful proposal response, looks it up by its original private key rather than posting twice, then uses another account to approve, revoke and inspect the three events. Direct checks cover missing linkage rollback, wrong request and actor, stale revision, missing assent, an active hold, exact replay and withdrawal.

The full team queue is tested again after policy withdrawal. The linked task remains required and in progress, alongside unrelated deferred work. The API can read only the structural plan columns required for that check; the disposable role rehearsal verifies the column set and denies direct decision-table access.

**Not a task exemption.** Every response identifies the limited simulation and `affectsTaskProgress: false`. Neither a decision nor its revocation completes or skips the task or sends another request. This is not verified provider storage or general workflow clearance.

This is bounded HTTP coverage on synthetic data. It does not certify a full replacement, enable a provider or deploy the API.

The [native engagement progress witness](conditional-task-progress-2026-12-21.md) shows the original template condition and independently verifies that the simulation does not remove the task from required work.
